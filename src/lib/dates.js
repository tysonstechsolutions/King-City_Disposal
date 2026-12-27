// ============================================
// CALENDAR DATE HELPERS
// ============================================
// Invoice dates (invoice_date, due_date, date_set) are calendar days: they have
// no time of day and no time zone. JavaScript's Date gets them wrong in two ways:
//
//   new Date('2026-12-15')              -> midnight UTC, which is still the
//                                          evening of Dec 14 in Illinois
//   new Date().toISOString().split('T') -> the UTC day, which is already
//                                          "tomorrow" after 6pm Central
//
// Either one moves a date by a day. Everything here keeps calendar days as
// plain YYYY-MM-DD strings, and only converts real moments (sent_at, "now")
// using the business time zone, so the answer is the same in the browser and
// on the server (which runs in UTC).

export const BUSINESS_TIME_ZONE = 'America/Chicago';

const STARTS_WITH_DATE = /^\d{4}-\d{2}-\d{2}/;

const pad = (n) => String(n).padStart(2, '0');

// The calendar day (YYYY-MM-DD) of a real moment, in the business time zone.
// Use for timestamps like sent_at / paid_at / created_at, and for "now".
export function dateInBusinessZone(moment = new Date()) {
  const d = moment instanceof Date ? moment : new Date(moment);
  if (Number.isNaN(d.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value;

  return `${get('year')}-${get('month')}-${get('day')}`;
}

// Today's calendar day (YYYY-MM-DD) in the business time zone.
export function todayDateString() {
  return dateInBusinessZone(new Date());
}

// The calendar day stored in a date field (invoice_date, due_date, date_set).
// Accepts 'YYYY-MM-DD' and also 'YYYY-MM-DDT00:00:00+00:00' (what the database
// returns if the column is a timestamp) and returns just 'YYYY-MM-DD'.
// Do NOT use this for real moments like sent_at - use dateInBusinessZone.
export function dateOnly(value) {
  if (!value) return null;
  const s = String(value);
  return STARTS_WITH_DATE.test(s) ? s.slice(0, 10) : null;
}

// Add whole days to a calendar day. addDays('2026-12-15', 15) -> '2026-12-30'
export function addDays(dateStr, days) {
  const base = dateOnly(dateStr);
  if (!base) return null;
  const [y, m, d] = base.split('-').map(Number);
  // Date.UTC + toISOString keeps this pure calendar math (no DST, no time zone).
  const result = new Date(Date.UTC(y, m - 1, d + (Number(days) || 0)));
  return `${result.getUTCFullYear()}-${pad(result.getUTCMonth() + 1)}-${pad(result.getUTCDate())}`;
}

// Whole days from one calendar day to another (positive when `to` is later).
export function daysBetween(fromDateStr, toDateStr) {
  const from = dateOnly(fromDateStr);
  const to = dateOnly(toDateStr);
  if (!from || !to) return null;
  const toUtc = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(to) - toUtc(from)) / (24 * 60 * 60 * 1000));
}

// Due date for a new invoice: the invoice date plus the payment terms.
// "Due on Receipt" (0 days) is due on the invoice date itself.
export function calculateDueDate(invoiceDate, paymentTermsDays = 0) {
  const start = dateOnly(invoiceDate) || todayDateString();
  const terms = Math.max(0, parseInt(paymentTermsDays, 10) || 0);
  return addDays(start, terms);
}

// An invoice can't be due before the customer has it. Given the stored due
// date and the moment the invoice was (first) sent, returns the due date to
// use: the stored one, or the day it was sent if the stored one is missing or
// earlier than that.
export function dueDateWhenSent(dueDate, sentAt) {
  const sentDay = dateInBusinessZone(sentAt || new Date()) || todayDateString();
  const due = dateOnly(dueDate);
  return !due || due < sentDay ? sentDay : due;
}

// Display a calendar-day field (invoice_date, due_date, date_set) exactly as
// stored - never shifted by the viewer's or the server's time zone.
export function formatCalendarDate(
  value,
  options = { month: 'short', day: 'numeric', year: 'numeric' }
) {
  const s = dateOnly(value);
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', options);
}

// For an invoice that was already sent with a due date EARLIER than the day
// it went out, returns the due date it should have (the send day, Central
// time). Returns null when there is nothing to fix.
// Skipped on purpose: void invoices, invoices never sent, and imported ones
// (Import saves a created time of exactly midnight UTC; their real send date
// is unknown, so their due date is left alone).
export function dueDateRepairFor(invoice) {
  if (!invoice || !invoice.sent_at || invoice.status === 'void') return null;
  const due = dateOnly(invoice.due_date);
  const sentDay = dateInBusinessZone(invoice.sent_at);
  if (!due || !sentDay || due >= sentDay) return null;

  const created = invoice.created_at ? new Date(invoice.created_at) : null;
  const imported = created && !Number.isNaN(created.getTime()) &&
    created.getUTCHours() === 0 && created.getUTCMinutes() === 0 &&
    created.getUTCSeconds() === 0 && created.getUTCMilliseconds() === 0;
  if (imported) return null;

  return sentDay;
}
