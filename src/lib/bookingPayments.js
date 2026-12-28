// ============================================
// BOOKING PAYMENTS (shared)
// ============================================
// What happens when a customer's online booking payment goes through:
// mark the booking paid + confirmed, save the receipt and invoice, text the
// team, and send the customer their confirmation.
//
// Two places call this:
//   1. The Stripe webhook (/api/stripe/webhook) - the normal path.
//   2. The payment-success safety net (/api/stripe/confirm) - runs when the
//      customer lands back on the site, in case Stripe's notification never
//      arrives.
// The booking is "claimed" first (paid: false -> true in one database step),
// so only one caller ever does the work and nobody is texted twice.
// ============================================

import { config } from '../config';
import { notifyOwner, notifyCustomer, sendSMS, bookingConfirmationEmail, invoiceEmail, sendEmail } from './notifications';
import { todayDateString } from './dates';

export async function updateBooking(id, updates) {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

  const response = await fetch(
    `${supabaseUrl}/rest/v1/bookings?id=eq.${id}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Prefer': 'return=representation',
      },
      body: JSON.stringify(updates),
    }
  );

  if (response.ok) {
    const data = await response.json();
    console.log(`✅ Booking ${id} updated:`, Object.keys(updates).join(', '));
    return data[0];
  }
  console.error(`❌ updateBooking ${id} failed:`, await response.text());
  return null;
}

export async function getBooking(id) {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

  const response = await fetch(
    `${supabaseUrl}/rest/v1/bookings?id=eq.${id}`,
    {
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
      },
    }
  );

  if (response.ok) {
    const data = await response.json();
    return data[0];
  }
  return null;
}

export async function createTransaction(data) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://kingcitydisposal.com';

  // Idempotency: Stripe retries webhooks. If we already created a transaction
  // for this Stripe session, return it instead of inserting a duplicate.
  if (data.stripe_session_id) {
    try {
      const supabaseUrl = config.supabase.url;
      const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;
      const existingRes = await fetch(
        `${supabaseUrl}/rest/v1/transactions?stripe_session_id=eq.${encodeURIComponent(data.stripe_session_id)}&select=id,receipt_number`,
        {
          headers: {
            'apikey': supabaseKey,
            'Authorization': `Bearer ${supabaseKey}`,
          },
        }
      );
      if (existingRes.ok) {
        const existing = await existingRes.json();
        if (existing.length > 0) {
          console.log(`Transaction already exists for session ${data.stripe_session_id} - skipping duplicate`);
          return { transaction: existing[0], receipt_number: existing[0].receipt_number, already_existed: true };
        }
      }
    } catch (e) {
      // Don't block on the dedup check — proceed with creation; worst case
      // is the transactions endpoint itself catches the duplicate via DB constraint.
      console.error('Transaction dedup check failed:', e?.message || e);
    }
  }

  // Use the SUPABASE service role key as fallback internal secret in case
  // CRON_SECRET isn't configured — same pattern as docs upload route.
  const internalSecret = process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  try {
    const response = await fetch(`${siteUrl}/api/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-secret': internalSecret,
      },
      body: JSON.stringify(data),
    });

    if (response.ok) {
      return await response.json();
    }
    console.error('Transaction creation failed:', await response.text());
    return null;
  } catch (e) {
    console.error('Transaction error:', e);
    return null;
  }
}

async function generateInvoiceNumber() {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/rpc/generate_invoice_number`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
        },
        body: JSON.stringify({}),
      }
    );

    if (response.ok) {
      return await response.json();
    }
  } catch (e) {
    console.error('Error generating invoice number:', e);
  }

  // Fallback
  const now = new Date();
  const year = now.getFullYear();
  const random = Math.floor(Math.random() * 9999).toString().padStart(4, '0');
  return `INV-${year}-${random}`;
}

async function createInvoiceForBooking(booking, amountCents, metadata) {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

  // ⚠️ CRITICAL: Check if invoice already exists for this booking to prevent duplicates
  try {
    const checkResponse = await fetch(
      `${supabaseUrl}/rest/v1/invoices?booking_uuid=eq.${booking.id}`,
      {
        headers: {
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
        },
      }
    );

    if (checkResponse.ok) {
      const existing = await checkResponse.json();
      if (existing && existing.length > 0) {
        console.log(`Invoice already exists for booking ${booking.id}: ${existing[0].invoice_number} - skipping duplicate creation`);
        return existing[0]; // Return existing invoice instead of creating duplicate
      }
    }
  } catch (e) {
    console.error('Error checking for existing invoice:', e);
    // Continue to create invoice if check fails
  }

  const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);
  const dumpsterName = dumpster?.name || booking.dumpster_size;
  const invoiceNumber = await generateInvoiceNumber();

  const today = todayDateString(); // Central time (the server clock is UTC)

  // Build line items from metadata fee breakdown if available
  const basePriceCents = parseInt(metadata?.base_price_cents) || amountCents;
  const taxCents = parseInt(metadata?.tax_cents) || 0;
  const stripeFeeCents = parseInt(metadata?.stripe_fee_cents) || 0;
  const surchargeCents = parseInt(metadata?.surcharge_cents) || 0;

  const lineItems = [
    { description: `${dumpsterName} - ${booking.rental_duration} Rental`, amount_cents: basePriceCents },
  ];
  if (surchargeCents > 0) {
    lineItems.push({ description: 'Special Item Fees', amount_cents: surchargeCents });
  }
  if (taxCents > 0) {
    lineItems.push({ description: 'Illinois Sales Tax', amount_cents: taxCents });
  }
  if (stripeFeeCents > 0) {
    lineItems.push({ description: 'Card Processing Fee', amount_cents: stripeFeeCents });
  }

  const subtotalCents = basePriceCents + surchargeCents;
  const totalCents = basePriceCents + surchargeCents + taxCents + stripeFeeCents;

  const invoiceData = {
    invoice_number: invoiceNumber,
    booking_uuid: booking.id,
    customer_id: booking.customer_id || null,
    customer_name: booking.customer_name,
    customer_phone: booking.customer_phone,
    customer_email: booking.customer_email,
    customer_address: booking.customer_address || '',
    service_address: booking.address,
    service_description: `${dumpsterName} - ${booking.rental_duration} Rental`,
    dumpster_size: dumpsterName,
    rental_duration: booking.rental_duration,
    delivery_date: booking.delivery_date,
    invoice_date: today,
    date_set: booking.delivery_date || today,
    line_items: JSON.stringify(lineItems),
    subtotal_cents: subtotalCents,
    tax_cents: taxCents,
    cc_fee_cents: stripeFeeCents,
    discount_cents: 0,
    total_cents: totalCents,
    amount_paid_cents: amountCents,
    due_date: today,
    status: 'paid',
    paid_at: new Date().toISOString(),
    sent_at: new Date().toISOString(),
  };

  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/invoices`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(invoiceData),
      }
    );

    if (!response.ok) {
      console.error('Invoice creation failed:', await response.text());
      return null;
    }

    const [invoice] = await response.json();

    // Note: Skipping invoice_id linking due to UUID/bigint type mismatch
    // Invoices are linked by customer_phone + service_address + delivery_date
    console.log(`✅ Invoice ${invoiceNumber} created for booking ${booking.id}`);
    return invoice;
  } catch (e) {
    console.error('Invoice creation error:', e);
    return null;
  }
}

// Mark the booking paid, but only if nobody has already. Returns:
//   'claimed'      - this call marked it paid; go ahead with receipts/texts
//   'already_paid' - someone else (webhook or safety net) already handled it
async function claimBookingPayment(bookingId, updates) {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}&or=(paid.is.null,paid.eq.false)`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(updates),
      }
    );
    if (response.ok) {
      const rows = await response.json();
      return Array.isArray(rows) && rows.length > 0 ? 'claimed' : 'already_paid';
    }
    console.error(`claimBookingPayment ${bookingId} failed:`, await response.text());
  } catch (e) {
    console.error(`claimBookingPayment ${bookingId} error:`, e?.message || e);
  }

  // The guarded update itself failed. A paid booking must never be left
  // showing unpaid, so fall back to the plain update and carry on.
  await updateBooking(bookingId, updates);
  return 'claimed';
}

// Returns { found, alreadyPaid }.
export async function finalizeBookingPayment({ bookingId, session, siteUrl, source = 'webhook' }) {
  const metadata = session.metadata || {};
  const paymentIntentId = typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent?.id || null;

  const booking = await getBooking(bookingId);
  if (!booking) {
    console.error(`finalizeBookingPayment: booking ${bookingId} not found (${source})`);
    return { found: false, alreadyPaid: false };
  }

  // Update booking as paid with actual amount paid
  const claim = await claimBookingPayment(bookingId, {
    paid: true,
    stripe_payment_id: session.id,
    status: 'confirmed',
    price_cents: session.amount_total,
  });
  if (claim === 'already_paid') {
    console.log(`Booking ${bookingId} already marked paid - nothing more to do (${source})`);
    return { found: true, alreadyPaid: true };
  }
  if (source !== 'webhook') {
    console.warn(`Booking ${bookingId} confirmed by the payment-success safety net - check that Stripe webhooks are arriving`);
  }

  // Get dumpster info
  const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);
  const dumpsterName = dumpster?.name || booking.dumpster_size;

  // Create transaction record
  const txResult = await createTransaction({
    booking_id: parseInt(bookingId),
    customer_name: booking.customer_name,
    customer_phone: booking.customer_phone,
    customer_email: booking.customer_email || session.customer_details?.email,
    amount_cents: session.amount_total,
    description: `${dumpsterName} - ${booking.rental_duration} Rental`,
    type: 'booking',
    service_address: booking.address,
    dumpster_size: dumpsterName,
    rental_duration: booking.rental_duration,
    delivery_date: booking.delivery_date,
    stripe_session_id: session.id,
    stripe_payment_intent: paymentIntentId,
    payment_method: 'card',
    send_sms: true,
  });

  console.log(`Booking ${bookingId} paid, receipt: ${txResult?.receipt_number}`);

  const priceDisplay = `$${(session.amount_total / 100).toFixed(2)}`;

  // Create invoice and text customer the link
  let invoice = null;
  try {
    invoice = await createInvoiceForBooking(booking, session.amount_total, session.metadata);

    // Note: Skipping invoice_id linking due to UUID/bigint type mismatch in schema
    // Invoices can be found by customer_phone + service_address + delivery_date

    if (invoice && booking.customer_phone) {
      const invoiceUrl = `${siteUrl}/invoice/${invoice.invoice_number}`;

      const invoiceSms = `📋 INVOICE FROM ${config.businessName.toUpperCase()}\n\nInvoice: ${invoice.invoice_number}\nAmount: ${priceDisplay}\n\n📍 ${booking.address}\n🚛 ${dumpsterName}\n📅 ${booking.delivery_date}\n\n💳 View Invoice: ${invoiceUrl}\n\nQuestions? Reply to this text or call ${config.phone}\n\n- ${config.businessName}`;

      await sendSMS(booking.customer_phone, invoiceSms);
      console.log(`Invoice SMS sent to ${booking.customer_phone} - ${invoice.invoice_number}`);
    }

    // Send invoice email if customer has email
    const customerEmail = booking.customer_email || session.customer_details?.email;
    if (invoice && customerEmail) {
      const { html, text } = invoiceEmail(invoice);
      await sendEmail({
        to: customerEmail,
        subject: `Invoice ${invoice.invoice_number} from ${config.businessName}`,
        html,
        text,
      });
    }
  } catch (e) {
    console.error('Invoice creation/send failed:', e);
  }

  // Notify team (owner + billing + operations)
  try {
    await notifyOwner(
      `PAYMENT RECEIVED!\n\n${booking.customer_name}\n📞 ${booking.customer_phone}\n📍 ${booking.address}\n\n📦 ${dumpsterName}\n📅 ${booking.delivery_date}\n⏱️ ${booking.rental_duration}\n💰 ${priceDisplay}\n\nReceipt: ${txResult?.receipt_number || 'Created'}${invoice ? `\nInvoice: ${invoice.invoice_number}` : ''}`
    );
  } catch (e) {
    console.error('Team notification failed:', e);
  }

  // Send customer confirmation SMS + Email (now that payment is confirmed)
  try {
    const customerEmail = booking.customer_email || session.customer_details?.email;
    const bookingForEmail = {
      customer_name: booking.customer_name,
      dumpster_size: booking.dumpster_size,
      delivery_date: booking.delivery_date,
      rental_duration: booking.rental_duration,
      address: booking.address,
      placement_notes: booking.placement_notes,
      price_cents: session.amount_total,
      base_price_cents: parseInt(metadata.base_price_cents) || 0,
      tax_cents: parseInt(metadata.tax_cents) || 0,
      stripe_fee_cents: parseInt(metadata.stripe_fee_cents) || 0,
      surcharge_cents: parseInt(metadata.surcharge_cents) || 0,
    };

    const { html, text } = bookingConfirmationEmail(bookingForEmail);

    await notifyCustomer({
      phone: booking.customer_phone,
      email: customerEmail,
      subject: `Booking Confirmed - ${config.businessName}`,
      smsMessage: `Thanks for booking with ${config.businessName}!\n\n📦 ${dumpsterName}\n📅 ${booking.delivery_date}\n📍 ${booking.address}\n💰 ${priceDisplay}\n\nWe'll deliver between 8am-12pm. Questions? Call ${config.phone}`,
      emailHtml: html,
      emailText: text,
    });
    console.log(`Customer confirmation sent to ${booking.customer_phone}`);
  } catch (e) {
    console.error('Customer confirmation failed:', e);
  }

  return { found: true, alreadyPaid: false };
}
