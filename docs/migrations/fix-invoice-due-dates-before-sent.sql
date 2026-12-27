-- ============================================
-- ONE-TIME REPAIR: due dates that are earlier than the day the invoice was sent
-- ============================================
-- Why: the old invoice form saved the due date as the "Date Set" (dumpster
-- drop day) or as the day the draft was written, so invoices that went out a
-- day or more later show a due date BEFORE the day they were sent.
-- The app no longer does this for new invoices. This script fixes the ones
-- that were already saved.
--
-- What it does: for each affected invoice, sets due_date to the day the
-- invoice was sent (Central time). Nothing else is touched. Late fees are not
-- affected (those run off Date Set, not the due date).
--
-- How to run: Supabase -> SQL Editor.
--   1. Run STEP 1 by itself. It only LISTS the invoices that would change.
--   2. If the list looks right, run STEP 2.
-- Safe to run more than once.
--
-- Not touched: void invoices, invoices with no sent date, and invoices brought
-- in through Import (their real send date is unknown, so they are left alone).

-- ============================================
-- STEP 1: PREVIEW (changes nothing)
-- ============================================
SELECT
  invoice_number,
  customer_name,
  status,
  invoice_date,
  due_date::date                                               AS due_date_now,
  (sent_at::timestamptz AT TIME ZONE 'America/Chicago')::date  AS sent_day,
  (sent_at::timestamptz AT TIME ZONE 'America/Chicago')::date  AS due_date_after_fix
FROM public.invoices
WHERE sent_at IS NOT NULL
  AND due_date IS NOT NULL
  AND due_date::date < (sent_at::timestamptz AT TIME ZONE 'America/Chicago')::date
  AND COALESCE(status, '') <> 'void'
  -- Imported invoices are saved with a created time of exactly midnight; skip them.
  AND to_char(created_at::timestamptz AT TIME ZONE 'UTC', 'HH24:MI:SS') <> '00:00:00'
ORDER BY sent_at DESC;

-- ============================================
-- STEP 2: APPLY THE FIX
-- ============================================
UPDATE public.invoices
SET due_date = (sent_at::timestamptz AT TIME ZONE 'America/Chicago')::date
WHERE sent_at IS NOT NULL
  AND due_date IS NOT NULL
  AND due_date::date < (sent_at::timestamptz AT TIME ZONE 'America/Chicago')::date
  AND COALESCE(status, '') <> 'void'
  AND to_char(created_at::timestamptz AT TIME ZONE 'UTC', 'HH24:MI:SS') <> '00:00:00';
