// ============================================
// STRIPE WEBHOOK HANDLER (WITH TRANSACTIONS)
// ============================================
//
// Handles Stripe events:
// - checkout.session.completed → Mark booking as paid + create transaction
//
// Now includes:
// - Transaction/receipt creation
// - SMS receipt to customer
// - Receipt URL in notifications
//
// SETUP IN STRIPE:
// 1. Go to Developers → Webhooks
// 2. Add endpoint: https://yourdomain.com/api/stripe/webhook
// 3. Select events: checkout.session.completed
// 4. Copy signing secret to STRIPE_WEBHOOK_SECRET env var
//
// ============================================

import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { config } from '../../../../config';
import { notifyOwner, notifyCustomer, sendSMS, bookingConfirmationEmail, invoiceEmail, sendEmail } from '../../../../lib/notifications';
import { findInvoice, markInvoicePaid, recordTransaction, notifyInvoicePaid } from '../../../../lib/stripeBilling';
import { updateBooking, getBooking, createTransaction, finalizeBookingPayment } from '../../../../lib/bookingPayments';

// Initialize Stripe lazily to avoid build-time crash when env var is missing
let _stripe;
function getStripe() {
  if (!_stripe) {
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: '2023-10-16',
    });
  }
  return _stripe;
}

// ============================================
// HELPER FUNCTIONS
// ============================================
// Mark an invoice paid, resilient to missing optional columns. PostgREST
// rejects the ENTIRE update when any column in the body doesn't exist
// (payment_method / stripe_payment_intent_id may not be in the schema yet),
// which used to leave paid invoices showing "unpaid" on the website. Try the
// full update first, then retry with only the core columns.
async function patchInvoicePaid(query, { amountPaidCents, paymentIntentId }) {
  const supabaseUrl = config.supabase.url;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;
  const doPatch = (body) => fetch(
    `${supabaseUrl}/rest/v1/invoices?${query}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Prefer': 'return=representation',
      },
      body: JSON.stringify(body),
    }
  );

  const core = {
    status: 'paid',
    paid_at: new Date().toISOString(),
    amount_paid_cents: amountPaidCents,
  };
  let response = await doPatch({
    ...core,
    payment_method: 'stripe',
    stripe_payment_intent_id: paymentIntentId,
  });
  if (!response.ok) {
    const err = await response.text().catch(() => '');
    console.error(`patchInvoicePaid full update failed (${query}), retrying minimal:`, err.substring(0, 300));
    response = await doPatch(core);
  }
  return response;
}

// ============================================
// WEBHOOK HANDLER
// ============================================
export async function POST(request) {
  try {
    const body = await request.text();
    const signature = request.headers.get('stripe-signature');
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    // Verify signature using Stripe SDK
    let event;
    try {
      if (!webhookSecret) {
        console.error('STRIPE_WEBHOOK_SECRET not set - rejecting webhook for security');
        return NextResponse.json(
          { error: 'Webhook secret not configured' },
          { status: 500 }
        );
      }

      if (!signature) {
        console.error('Missing stripe-signature header');
        return NextResponse.json(
          { error: 'Missing signature' },
          { status: 400 }
        );
      }

      event = getStripe().webhooks.constructEvent(body, signature, webhookSecret);
    } catch (err) {
      console.error('Webhook signature verification failed:', err.message);
      return NextResponse.json(
        { error: `Webhook Error: ${err.message}` },
        { status: 400 }
      );
    }

    console.log(`Stripe webhook: ${event.type}`);

    // Handle checkout session completed
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const metadata = session.metadata || {};
      const bookingId = metadata.booking_id;
      const type = metadata.type || 'booking';
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://kingcitydisposal.com';

      // ========================================
      // NEW BOOKING PAYMENT
      // ========================================
      if (type === 'booking' && bookingId) {
        // Shared with the payment-success safety net (/api/stripe/confirm).
        // Whichever of the two gets there first does the work; the other skips,
        // so a Stripe retry can never text the customer or the team twice.
        await finalizeBookingPayment({ bookingId, session, siteUrl, source: 'webhook' });
      }

      // ========================================
      // EXTENSION PAYMENT
      // ========================================
      else if (type === 'extension' && bookingId) {
        const booking = await getBooking(bookingId);
        const extensionDays = parseInt(metadata.extension_days) || 7;

        if (booking) {
          const durationMatch = booking.rental_duration?.match(/(\d+)-day/);
          const currentDays = durationMatch ? parseInt(durationMatch[1]) : 10;
          const totalDays = currentDays + extensionDays;

          await updateBooking(bookingId, {
            rental_duration: `${totalDays}-day`,
            extension_paid: true,
            extension_paid_at: new Date().toISOString(),
            pickup_reminder_sent: null,
          });

          // Create transaction record
          const txResult = await createTransaction({
            booking_id: parseInt(bookingId),
            customer_name: booking.customer_name,
            customer_phone: booking.customer_phone,
            customer_email: booking.customer_email,
            amount_cents: session.amount_total,
            description: `${extensionDays}-Day Extension`,
            type: 'extension',
            service_address: booking.address,
            dumpster_size: booking.dumpster_size,
            rental_duration: `+${extensionDays} days`,
            stripe_session_id: session.id,
            stripe_payment_intent: session.payment_intent,
            payment_method: 'card',
            send_sms: true,
          });

          console.log(`Extension for ${bookingId} paid, receipt: ${txResult?.receipt_number}`);

          // Notify team
          try {
            await notifyOwner(
              `EXTENSION PAID!\n\n${booking.customer_name}\n${booking.address}\n\n+${extensionDays} days\nNew total: ${totalDays} days\n$${(session.amount_total / 100).toFixed(2)}\n\nReceipt: ${txResult?.receipt_number || 'Created'}`
            );
          } catch (e) {
            console.error('Team notification failed:', e);
          }
        }
      }

      // ========================================
      // OVERAGE PAYMENT
      // ========================================
      else if (type === 'overage' && bookingId) {
        const booking = await getBooking(bookingId);

        if (booking) {
          await updateBooking(bookingId, {
            overage_paid: true,
            overage_paid_at: new Date().toISOString(),
            pending_overage_amount: null,
            pending_overage_link: null,
          });

          // Create transaction record
          const txResult = await createTransaction({
            booking_id: parseInt(bookingId),
            customer_name: booking.customer_name,
            customer_phone: booking.customer_phone,
            customer_email: booking.customer_email,
            amount_cents: session.amount_total,
            description: `Weight Overage`,
            type: 'overage',
            service_address: booking.address,
            dumpster_size: booking.dumpster_size,
            stripe_session_id: session.id,
            stripe_payment_intent: session.payment_intent,
            payment_method: 'card',
            send_sms: true,
          });

          console.log(`Overage for ${bookingId} paid, receipt: ${txResult?.receipt_number}`);

          // Notify team
          try {
            await notifyOwner(
              `OVERAGE PAID!\n\n${booking.customer_name}\n${booking.address}\n\n$${(session.amount_total / 100).toFixed(2)}\n\nReceipt: ${txResult?.receipt_number || 'Created'}`
            );
          } catch (e) {
            console.error('Team notification failed:', e);
          }
        }
      }

      // ========================================
      // LATE FEE PAYMENT
      // ========================================
      else if (type === 'late_fee' && bookingId) {
        const booking = await getBooking(bookingId);

        if (booking) {
          await updateBooking(bookingId, {
            late_fee_paid: true,
            late_fee_paid_at: new Date().toISOString(),
            pending_late_fee: null,
          });

          // Create transaction record
          const txResult = await createTransaction({
            booking_id: parseInt(bookingId),
            customer_name: booking.customer_name,
            customer_phone: booking.customer_phone,
            customer_email: booking.customer_email,
            amount_cents: session.amount_total,
            description: `Late Fee`,
            type: 'late_fee',
            service_address: booking.address,
            dumpster_size: booking.dumpster_size,
            stripe_session_id: session.id,
            stripe_payment_intent: session.payment_intent,
            payment_method: 'card',
            send_sms: true,
          });

          console.log(`Late fee for ${bookingId} paid, receipt: ${txResult?.receipt_number}`);

          // Notify team
          try {
            await notifyOwner(
              `LATE FEE PAID!\n\n${booking.customer_name}\n${booking.address}\n\n$${(session.amount_total / 100).toFixed(2)}\n\nReceipt: ${txResult?.receipt_number || 'Created'}`
            );
          } catch (e) {
            console.error('Team notification failed:', e);
          }
        }
      }

      // ========================================
      // INVOICE PAYMENT
      // ========================================
      else if (type === 'invoice') {
        const invoiceId = metadata.invoice_id;
        const invoiceNumber = metadata.invoice_number;
        const supabaseUrl = config.supabase.url;
        const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

        if (invoiceId || invoiceNumber) {
          try {
            // Update invoice to paid
            const query = invoiceId
              ? `id=eq.${invoiceId}`
              : `invoice_number=eq.${invoiceNumber}`;

            // Idempotency: the /payment-success page also confirms payments
            // (safety net for when this webhook is down). If that already marked
            // the invoice paid, skip so we don't send duplicate notifications.
            // The transaction insert below is separately deduped by session id.
            try {
              const existingRes = await fetch(
                `${supabaseUrl}/rest/v1/invoices?${query}&select=status`,
                { headers: { 'apikey': supabaseKey, 'Authorization': `Bearer ${supabaseKey}` } }
              );
              if (existingRes.ok) {
                const [existing] = await existingRes.json();
                if (existing?.status === 'paid') {
                  console.log(`Invoice ${invoiceId || invoiceNumber} already marked paid - skipping duplicate webhook processing`);
                  return NextResponse.json({ received: true });
                }
              }
            } catch (e) {
              // Non-fatal — fall through and process normally.
            }

            const updateResponse = await patchInvoicePaid(query, {
              amountPaidCents: session.amount_total,
              paymentIntentId: session.payment_intent,
            });

            if (updateResponse.ok) {
              const [invoice] = await updateResponse.json();
              console.log(`Invoice ${invoice?.invoice_number || invoiceNumber} marked as PAID`);

              const priceDisplay = `$${(session.amount_total / 100).toFixed(2)}`;
              const customerName = session.customer_details?.name || metadata.customer_name || invoice?.customer_name || 'Customer';
              const customerPhone = metadata.customer_phone || invoice?.customer_phone;
              const customerEmail = session.customer_details?.email || metadata.customer_email || invoice?.customer_email;

              // Create transaction record so it shows in admin payments
              const txResult = await createTransaction({
                invoice_id: invoice?.id || parseInt(invoiceId),
                booking_id: invoice?.booking_id || null,
                customer_name: customerName,
                customer_phone: customerPhone,
                customer_email: customerEmail,
                amount_cents: session.amount_total,
                description: `Invoice ${invoice?.invoice_number || invoiceNumber}`,
                type: 'invoice',
                service_address: invoice?.service_address || '',
                stripe_session_id: session.id,
                stripe_payment_intent: session.payment_intent,
                payment_method: 'card',
                send_sms: !!customerPhone,
              });

              console.log(`Invoice payment transaction created, receipt: ${txResult?.receipt_number}`);

              // Notify owner
              await notifyOwner(
                `💰 INVOICE PAID!\n\nInvoice: ${invoice?.invoice_number || invoiceNumber}\nCustomer: ${customerName}\nAmount: ${priceDisplay}\n\nReceipt: ${txResult?.receipt_number || 'Created'}`
              );

              // Send confirmation to customer if email/phone available
              if (customerEmail || customerPhone) {
                await notifyCustomer({
                  phone: customerPhone,
                  email: customerEmail,
                  subject: `Payment Received - Invoice ${invoice?.invoice_number || invoiceNumber}`,
                  smsMessage: `✅ Payment received!\n\nInvoice: ${invoice?.invoice_number || invoiceNumber}\nAmount: ${priceDisplay}\n\nThank you for your business!\n\n${config.businessName}\n${config.billingPhone}`,
                  emailHtml: `<p>Thank you for your payment of ${priceDisplay} for invoice ${invoice?.invoice_number || invoiceNumber}.</p><p>Your payment has been processed successfully.</p><p>${config.businessName}<br>${config.billingPhone}</p>`,
                  emailText: `Thank you for your payment of ${priceDisplay} for invoice ${invoice?.invoice_number || invoiceNumber}.\n\nYour payment has been processed successfully.\n\n${config.businessName}\n${config.billingPhone}`,
                });
              }
            } else {
              console.error('Failed to update invoice:', await updateResponse.text());
            }
          } catch (e) {
            console.error('Invoice payment processing error:', e);
          }
        }
      }

      // ========================================
      // INVOICE BATCH PAYMENT (pay multiple invoices at once)
      // ========================================
      else if (type === 'invoice_batch') {
        const batchToken = metadata.batch_token;
        const supabaseUrl = config.supabase.url;
        const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

        let invoiceIds = [];
        try {
          invoiceIds = JSON.parse(metadata.invoice_ids || '[]');
        } catch (e) {
          invoiceIds = [];
        }

        try {
          // Load the batch (for contact info + idempotency)
          let batch = null;
          if (batchToken) {
            const bRes = await fetch(
              `${supabaseUrl}/rest/v1/payment_batches?token=eq.${encodeURIComponent(batchToken)}`,
              {
                headers: {
                  'apikey': supabaseKey,
                  'Authorization': `Bearer ${supabaseKey}`,
                },
              }
            );
            if (bRes.ok) {
              [batch] = await bRes.json();
            }
          }

          // Idempotency: Stripe retries webhooks. If already paid, stop.
          if (batch && batch.status === 'paid') {
            console.log(`Batch ${batchToken} already paid - skipping duplicate`);
            return NextResponse.json({ received: true });
          }

          const paidInvoices = [];

          for (const invId of invoiceIds) {
            const invRes = await fetch(
              `${supabaseUrl}/rest/v1/invoices?id=eq.${invId}`,
              {
                headers: {
                  'apikey': supabaseKey,
                  'Authorization': `Bearer ${supabaseKey}`,
                },
              }
            );
            if (!invRes.ok) continue;
            const [inv] = await invRes.json();
            if (!inv) continue;

            // Already paid (e.g. separately) — record it but don't double-charge/receipt
            if (inv.status === 'paid') {
              paidInvoices.push(inv);
              continue;
            }

            const balance = Math.max(0, (inv.total_cents || 0) - (inv.amount_paid_cents || 0));

            // Mark this invoice paid (resilient to missing optional columns)
            await patchInvoicePaid(`id=eq.${invId}`, {
              amountPaidCents: inv.total_cents,
              paymentIntentId: session.payment_intent,
            });

            // One receipt per invoice. Composite session id keeps the webhook
            // dedup working per-invoice (one real Stripe session, many invoices).
            await createTransaction({
              invoice_id: inv.id,
              booking_id: inv.booking_id || null,
              customer_name: inv.customer_name,
              customer_phone: inv.customer_phone,
              customer_email: inv.customer_email,
              amount_cents: balance,
              description: `Invoice ${inv.invoice_number}`,
              type: 'invoice',
              service_address: inv.service_address || '',
              stripe_session_id: `${session.id}:${inv.id}`,
              stripe_payment_intent: session.payment_intent,
              payment_method: 'card',
              send_sms: false, // one combined confirmation sent below
            });

            paidInvoices.push(inv);
          }

          // Mark the batch paid
          if (batchToken) {
            await fetch(
              `${supabaseUrl}/rest/v1/payment_batches?token=eq.${encodeURIComponent(batchToken)}`,
              {
                method: 'PATCH',
                headers: {
                  'Content-Type': 'application/json',
                  'apikey': supabaseKey,
                  'Authorization': `Bearer ${supabaseKey}`,
                },
                body: JSON.stringify({
                  status: 'paid',
                  paid_at: new Date().toISOString(),
                  stripe_session_id: session.id,
                }),
              }
            );
          }

          const priceDisplay = `$${(session.amount_total / 100).toFixed(2)}`;
          const customerName = session.customer_details?.name || metadata.customer_name || batch?.customer_name || 'Customer';
          const customerPhone = metadata.customer_phone || batch?.customer_phone;
          const customerEmail = session.customer_details?.email || metadata.customer_email || batch?.customer_email;
          const numbers = paidInvoices.map((i) => i.invoice_number).join(', ');

          console.log(`Batch ${batchToken} paid: ${numbers} (${priceDisplay})`);

          // Notify owner
          try {
            await notifyOwner(
              `💰 BATCH PAYMENT RECEIVED!\n\nCustomer: ${customerName}\nInvoices (${paidInvoices.length}): ${numbers}\nAmount: ${priceDisplay}`
            );
          } catch (e) {
            console.error('Team notification failed:', e);
          }

          // One combined confirmation to the customer
          if (customerEmail || customerPhone) {
            try {
              await notifyCustomer({
                phone: customerPhone,
                email: customerEmail,
                subject: `Payment Received - ${config.businessName}`,
                smsMessage: `✅ Payment received!\n\nInvoices: ${numbers}\nAmount: ${priceDisplay}\n\nThank you for your business!\n\n${config.businessName}\n${config.billingPhone}`,
                emailHtml: `<p>Thank you for your payment of ${priceDisplay}.</p><p>The following invoices are now paid: ${numbers}.</p><p>${config.businessName}<br>${config.billingPhone}</p>`,
                emailText: `Thank you for your payment of ${priceDisplay}.\n\nThe following invoices are now paid: ${numbers}.\n\n${config.businessName}\n${config.billingPhone}`,
              });
            } catch (e) {
              console.error('Customer confirmation failed:', e);
            }
          }
        } catch (e) {
          console.error('Batch payment processing error:', e);
        }
      }

      // ========================================
      // CUSTOM PAYMENT (no booking)
      // ========================================
      else if (type === 'custom') {
        const txResult = await createTransaction({
          customer_name: session.customer_details?.name || metadata.customer_name || 'Customer',
          customer_phone: metadata.customer_phone,
          customer_email: session.customer_details?.email || metadata.customer_email,
          amount_cents: session.amount_total,
          description: metadata.description || 'Custom Payment',
          type: 'custom',
          service_address: metadata.service_address,
          stripe_session_id: session.id,
          stripe_payment_intent: session.payment_intent,
          payment_method: 'card',
          send_sms: !!metadata.customer_phone,
        });

        console.log(`Custom payment received, receipt: ${txResult?.receipt_number}`);

        // Notify team
        try {
          await notifyOwner(
            `CUSTOM PAYMENT!\n\n${session.customer_details?.name || 'Customer'}\n$${(session.amount_total / 100).toFixed(2)}\n\n${metadata.description || ''}\n\nReceipt: ${txResult?.receipt_number || 'Created'}`
          );
        } catch (e) {
          console.error('Team notification failed:', e);
        }
      }
    }

    // Handle direct PaymentIntent payments (admin card charge / saved card).
    // Checkout-session payments are handled above via checkout.session.completed
    // — their PaymentIntents carry no invoice metadata, so this branch skips
    // them. Everything here is idempotent: markInvoicePaid no-ops when the
    // invoice is already paid, and recordTransaction dedupes on `pi_<id>`.
    if (event.type === 'payment_intent.succeeded') {
      const pi = event.data.object;
      const piMeta = pi.metadata || {};
      const invoiceRef = piMeta.invoice_id || piMeta.invoice_number;

      if (invoiceRef && (piMeta.source === 'admin_manual_charge' || piMeta.source === 'admin_saved_card' || piMeta.type === 'invoice')) {
        try {
          const invoice = await findInvoice({
            invoiceId: piMeta.invoice_id,
            invoiceNumber: piMeta.invoice_number,
          });

          if (invoice) {
            const { wasAlreadyPaid, invoice: updated } = await markInvoicePaid(invoice, {
              amountCents: pi.amount_received || pi.amount,
              paymentIntentId: pi.id,
              paymentMethod: 'card',
            });

            await recordTransaction({
              invoice_id: invoice.id,
              booking_id: invoice.booking_id || null,
              customer_name: invoice.customer_name,
              customer_phone: invoice.customer_phone,
              customer_email: invoice.customer_email,
              amount_cents: pi.amount_received || pi.amount,
              description: `Invoice ${invoice.invoice_number}`,
              type: 'invoice',
              service_address: invoice.service_address || null,
              stripe_session_id: `pi_${pi.id}`,
              stripe_payment_intent: pi.id,
              payment_method: 'card',
              send_sms: false,
            });

            if (!wasAlreadyPaid) {
              await notifyInvoicePaid(updated || invoice, pi.amount_received || pi.amount);
            }
            console.log(`Invoice ${invoice.invoice_number} marked paid via payment_intent.succeeded (${pi.id})`);
          } else {
            console.error(`payment_intent.succeeded: invoice not found for ref ${invoiceRef}`);
          }
        } catch (e) {
          console.error('payment_intent.succeeded processing error:', e);
        }
      }
    }

    return NextResponse.json({ received: true });

  } catch (error) {
    console.error('Webhook error:', error);
    return NextResponse.json(
      { error: error.message },
      { status: 500 }
    );
  }
}
