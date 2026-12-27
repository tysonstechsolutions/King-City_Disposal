// ============================================
// SEND INVOICE API
// ============================================
// Sends invoice link via SMS and Email

import { NextResponse } from 'next/server';
import { config } from '../../../../config';
import { sendEmail, invoiceEmail } from '../../../../lib/notifications';
import { requireAdminAuth } from '../../../../lib/adminAuth';
import { todayDateString, dateOnly, daysBetween, dueDateWhenSent, formatCalendarDate } from '../../../../lib/dates';

const supabaseUrl = config.supabase.url;
const getSupabaseKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

// ============================================
// SEND SMS
// ============================================
async function sendSMS(to, message) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_PHONE_NUMBER;

  if (!to) return { ok: false, error: 'no phone number' };
  if (!accountSid || !authToken || !from) return { ok: false, error: 'Twilio is not configured' };

  // Clean phone number
  let cleanPhone = to.replace(/\D/g, '');
  if (cleanPhone.length === 10) cleanPhone = '1' + cleanPhone;
  if (!cleanPhone.startsWith('+')) cleanPhone = '+' + cleanPhone;

  try {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
        },
        body: new URLSearchParams({ To: cleanPhone, From: from, Body: message }),
      }
    );
    if (response.ok) return { ok: true };
    const data = await response.json().catch(() => ({}));
    console.error('SMS error:', response.status, data);
    const reason = response.status === 401
      ? 'Twilio rejected the login (check TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN)'
      : data.message || `Twilio HTTP ${response.status}`;
    return { ok: false, error: reason };
  } catch (e) {
    console.error('SMS error:', e);
    return { ok: false, error: e.message || 'SMS request failed' };
  }
}

// ============================================
// SEND INVOICE
// ============================================
export async function POST(request) {
  const auth = await requireAdminAuth(request);
  if (!auth.authorized) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await request.json();
    const { invoice_id, reminder = false } = body;

    if (!invoice_id) {
      return NextResponse.json(
        { error: 'Invoice ID required' },
        { status: 400 }
      );
    }

    // Get invoice
    const response = await fetch(
      `${supabaseUrl}/rest/v1/invoices?id=eq.${invoice_id}`,
      {
        headers: {
          'apikey': getSupabaseKey(),
          'Authorization': `Bearer ${getSupabaseKey()}`,
        },
      }
    );

    if (!response.ok) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    const [invoice] = await response.json();
    if (!invoice) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://kingcitydisposal.com';
    const invoiceUrl = `${siteUrl}/invoice/${invoice.invoice_number}`;

    const formatCurrency = (cents) => `$${(cents / 100).toFixed(2)}`;
    const formatDate = (dateStr) => formatCalendarDate(dateStr, { month: 'short', day: 'numeric' });

    // An invoice can't be due before the customer has it. When a draft goes
    // out for the first time, a due date saved earlier than the send day (the
    // invoice was written a day or more before it was sent) moves up to the
    // day it is sent. Re-sends and reminders never change the due date, so an
    // invoice that is genuinely overdue stays overdue.
    const isFirstSend = invoice.status === 'draft';
    const sentAt = invoice.sent_at || new Date().toISOString();
    const storedDueDate = dateOnly(invoice.due_date);
    const dueDate = isFirstSend ? dueDateWhenSent(storedDueDate, sentAt) : storedDueDate;
    invoice.due_date = dueDate; // the text and email below show this date

    const today = todayDateString();

    // Build message
    let message;
    if (reminder) {
      // Whole calendar days past the due date, counted in Central time
      const daysOverdue = Math.max(0, daysBetween(dueDate, today) || 0);

      if (daysOverdue > 0) {
        message = `⚠️ PAYMENT OVERDUE

Invoice: ${invoice.invoice_number}
Amount Due: ${formatCurrency(invoice.balance_due_cents || invoice.total_cents)}

Your payment is ${daysOverdue} day${daysOverdue > 1 ? 's' : ''} overdue.

💳 Pay Now: ${invoiceUrl}

Questions? Reply to this text or call ${config.phone}

- ${config.businessName}`;
      } else {
        message = `📋 PAYMENT REMINDER

Invoice: ${invoice.invoice_number}
Amount Due: ${formatCurrency(invoice.balance_due_cents || invoice.total_cents)}
Due Date: ${formatDate(invoice.due_date) || 'Upon Receipt'}

💳 Pay Now: ${invoiceUrl}

- ${config.businessName}`;
      }
    } else {
      message = `📋 INVOICE FROM ${config.businessName.toUpperCase()}

Invoice: ${invoice.invoice_number}
Amount: ${formatCurrency(invoice.total_cents)}
Due: ${formatDate(invoice.due_date) || 'Upon Receipt'}

${invoice.service_address ? `📍 ${invoice.service_address}\n` : ''}${invoice.dumpster_size ? `🚛 ${invoice.dumpster_size}\n` : ''}
💳 View & Pay: ${invoiceUrl}

Questions? Reply to this text or call ${config.phone}

- ${config.businessName}`;
    }

    // Send SMS
    let smsSent = false;
    const deliveryErrors = [];
    if (invoice.customer_phone) {
      const sms = await sendSMS(invoice.customer_phone, message);
      smsSent = sms.ok;
      if (!sms.ok) deliveryErrors.push(`Text failed - ${sms.error}`);
    }

    // Send Email
    let emailSent = false;
    if (invoice.customer_email) {
      try {
        const { html, text } = invoiceEmail(invoice);
        const emailResult = await sendEmail({
          to: invoice.customer_email,
          subject: reminder
            ? `Payment ${dueDate && dueDate < today ? 'Overdue' : 'Reminder'}: Invoice ${invoice.invoice_number}`
            : `Invoice ${invoice.invoice_number} from ${config.businessName}`,
          html,
          text,
        });
        emailSent = emailResult.success;
        if (!emailResult.success) {
          console.error('Email send failed:', emailResult.error);
          deliveryErrors.push(`Email failed - ${emailResult.error?.message || emailResult.error || 'unknown error'}`);
        }
      } catch (e) {
        console.error('Email error:', e);
        deliveryErrors.push(`Email failed - ${e.message}`);
      }
    }

    // Update invoice status
    const updateData = {
      status: invoice.status === 'draft' ? 'sent' : invoice.status,
      sent_at: sentAt,
    };
    if (dueDate !== storedDueDate) {
      updateData.due_date = dueDate;
    }

    if (reminder) {
      updateData.reminder_count = (invoice.reminder_count || 0) + 1;
      updateData.last_reminder_sent_at = new Date().toISOString();
      
      // Schedule next reminder (3 days later)
      const nextReminder = new Date();
      nextReminder.setDate(nextReminder.getDate() + 3);
      updateData.next_reminder_at = nextReminder.toISOString();
    }

    await fetch(
      `${supabaseUrl}/rest/v1/invoices?id=eq.${invoice_id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'apikey': getSupabaseKey(),
          'Authorization': `Bearer ${getSupabaseKey()}`,
        },
        body: JSON.stringify(updateData),
      }
    );

    console.log(`✅ Invoice ${invoice.invoice_number} ${reminder ? 'reminder' : ''} sent - SMS: ${smsSent}, Email: ${emailSent}`);

    return NextResponse.json({
      success: true,
      sms_sent: smsSent,
      email_sent: emailSent,
      delivery_error: deliveryErrors.join('; ') || null,
      invoice_number: invoice.invoice_number,
      invoice_url: invoiceUrl,
    });

  } catch (error) {
    console.error('Send invoice error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
