// ============================================
// NOTIFICATIONS LIBRARY
// ============================================
// Unified SMS and Email notification system
// Uses Twilio for SMS and Resend for Email
// ============================================

import { Resend } from 'resend';
import { config } from '../config';
import { formatCalendarDate } from './dates';

// ============================================
// HTML Escape Utility (XSS Prevention)
// ============================================
function escapeHtml(unsafe) {
  if (unsafe === null || unsafe === undefined) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Initialize Resend (email)
const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

// ============================================
// SMS via Twilio
// ============================================
export async function sendSMS(to, message) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_PHONE_NUMBER;

  if (!accountSid || !authToken || !from) {
    console.warn('Twilio not configured - skipping SMS');
    return { success: false, error: 'Twilio not configured' };
  }

  if (!to) {
    return { success: false, error: 'No phone number provided' };
  }

  // Format phone number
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

    if (response.ok) {
      const data = await response.json();
      return { success: true, sid: data.sid };
    } else {
      const error = await response.json();
      console.error('Twilio error:', error);
      return { success: false, error: error.message || 'SMS failed' };
    }
  } catch (e) {
    console.error('SMS error:', e);
    return { success: false, error: e.message };
  }
}

// ============================================
// Email via Resend
// ============================================
export async function sendEmail({ to, subject, html, text, replyTo, bcc }) {
  if (!resend) {
    console.warn('Resend not configured - skipping email');
    return { success: false, error: 'Resend not configured' };
  }

  if (!to) {
    return { success: false, error: 'No email address provided' };
  }

  const fromEmail = process.env.RESEND_FROM_EMAIL || `${config.businessName} <noreply@${process.env.RESEND_DOMAIN || 'resend.dev'}>`;

  // BCC owner on all emails if configured
  const bccList = bcc || process.env.OWNER_EMAIL || config.notifications?.bookingAlertEmail || null;

  // Normalize recipients: handle comma/semicolon-separated strings and arrays
  const normalizeRecipients = (input) => {
    if (!input) return [];
    if (Array.isArray(input)) {
      return input.flatMap(item => item.split(/[,;]\s*/)).map(e => e.trim()).filter(Boolean);
    }
    return input.split(/[,;]\s*/).map(e => e.trim()).filter(Boolean);
  };

  try {
    const emailPayload = {
      from: fromEmail,
      to: normalizeRecipients(to),
      subject,
      html,
      text,
      reply_to: replyTo || config.email,
    };

    if (bccList) {
      emailPayload.bcc = normalizeRecipients(bccList);
    }

    const { data, error } = await resend.emails.send(emailPayload);

    if (error) {
      console.error('Resend error:', error);
      return { success: false, error: error.message };
    }

    return { success: true, id: data?.id };
  } catch (e) {
    console.error('Email error:', e);
    return { success: false, error: e.message };
  }
}

// ============================================
// Notify Customer (SMS + Email)
// ============================================
export async function notifyCustomer({ phone, email, subject, smsMessage, emailHtml, emailText }) {
  const results = { sms: null, email: null };

  // Send SMS if phone provided
  if (phone && smsMessage) {
    results.sms = await sendSMS(phone, smsMessage);
  }

  // Send email if email provided
  if (email && (emailHtml || emailText)) {
    results.email = await sendEmail({
      to: email,
      subject: subject || `${config.businessName} - Update`,
      html: emailHtml,
      text: emailText,
    });
  }

  return results;
}

// ============================================
// Notify Owner + Billing + Operations
// ============================================
export async function notifyOwner(message, emailSubject = null, emailHtml = null) {
  const results = { sms: [], email: null };

  // SMS to all configured team numbers
  if (message) {
    const phones = [
      process.env.OWNER_PHONE,
      process.env.BILLING_PHONE,
      process.env.OPERATIONS_PHONE,
    ].filter(Boolean);

    // Remove duplicates (in case same number is set for multiple roles)
    const uniquePhones = [...new Set(phones.map(p => p.replace(/\D/g, '')))];

    const smsResults = await Promise.allSettled(
      uniquePhones.map(phone => sendSMS(phone, message))
    );

    results.sms = smsResults.map((r, i) => ({
      phone: uniquePhones[i],
      ...(r.status === 'fulfilled' ? r.value : { success: false, error: r.reason?.message }),
    }));
  }

  // Email to owner (optional)
  const ownerEmail = process.env.OWNER_EMAIL;
  if (ownerEmail && emailSubject) {
    results.email = await sendEmail({
      to: ownerEmail,
      subject: emailSubject,
      html: emailHtml || `<pre>${message}</pre>`,
      text: message,
    });
  }

  return results;
}

// ============================================
// Email Templates
// ============================================

// Booking Confirmation Email
export function bookingConfirmationEmail(booking) {
  const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);
  const dumpsterName = dumpster?.name || booking.dumpster_size;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Booking Confirmation</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #3d8b64; color: white; padding: 20px; border-radius: 8px 8px 0 0; text-align: center; }
    .content { background: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
    .details { background: white; padding: 15px; border-radius: 8px; margin: 15px 0; }
    .details-row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eee; }
    .details-row:last-child { border-bottom: none; }
    .label { color: #666; }
    .value { font-weight: 600; }
    .footer { text-align: center; padding: 20px; color: #666; font-size: 14px; }
    .btn { display: inline-block; background: #3d8b64; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; margin-top: 15px; }
  </style>
</head>
<body>
  <div class="header">
    <h1 style="margin: 0;">Booking Confirmed!</h1>
    <p style="margin: 5px 0 0;">Your dumpster rental is all set</p>
  </div>

  <div class="content">
    <p>Hi ${escapeHtml(booking.customer_name?.split(' ')[0]) || 'there'},</p>
    <p>Thank you for booking with ${escapeHtml(config.businessName)}! Here are your rental details:</p>

    <div class="details">
      <div class="details-row">
        <span class="label">Dumpster Size:</span>
        <span class="value">${escapeHtml(dumpsterName)}</span>
      </div>
      <div class="details-row">
        <span class="label">Delivery Date:</span>
        <span class="value">${escapeHtml(booking.delivery_date)}</span>
      </div>
      <div class="details-row">
        <span class="label">Rental Period:</span>
        <span class="value">${escapeHtml(booking.rental_duration)}</span>
      </div>
      <div class="details-row">
        <span class="label">Delivery Address:</span>
        <span class="value">${escapeHtml(booking.address)}</span>
      </div>
      ${booking.placement_notes ? `
      <div class="details-row">
        <span class="label">Placement Notes:</span>
        <span class="value">${escapeHtml(booking.placement_notes)}</span>
      </div>
      ` : ''}
      ${booking.base_price_cents ? `
      <div class="details-row">
        <span class="label">Rental Price:</span>
        <span class="value">$${(booking.base_price_cents / 100).toFixed(2)}</span>
      </div>
      ` : ''}
      ${booking.surcharge_cents > 0 ? `
      <div class="details-row">
        <span class="label">Special Item Fees:</span>
        <span class="value">$${(booking.surcharge_cents / 100).toFixed(2)}</span>
      </div>
      ` : ''}
      ${booking.tax_cents > 0 ? `
      <div class="details-row">
        <span class="label">Illinois Sales Tax:</span>
        <span class="value">$${(booking.tax_cents / 100).toFixed(2)}</span>
      </div>
      ` : ''}
      ${booking.stripe_fee_cents > 0 ? `
      <div class="details-row">
        <span class="label">Card Processing Fee:</span>
        <span class="value">$${(booking.stripe_fee_cents / 100).toFixed(2)}</span>
      </div>
      ` : ''}
      ${booking.price_cents ? `
      <div class="details-row" style="border-top: 2px solid #333; margin-top: 4px;">
        <span class="label" style="font-weight: bold;">Total Paid:</span>
        <span class="value" style="color: #3d8b64;">$${(booking.price_cents / 100).toFixed(2)}</span>
      </div>
      ` : ''}
    </div>

    <p><strong>What's Next?</strong></p>
    <ul>
      <li>We'll deliver between 8am-12pm on your delivery date</li>
      <li>Please ensure the placement area is clear and accessible</li>
      <li>We'll send a reminder the day before delivery</li>
    </ul>

    <p>Questions? Call us at <a href="tel:${config.phoneRaw}">${config.phone}</a> or reply to this email.</p>
  </div>

  <div class="footer">
    <p>${escapeHtml(config.businessName)}<br>
    ${escapeHtml(config.phone)}<br>
    ${escapeHtml(config.address?.city) || 'Southern Illinois'}</p>
  </div>
</body>
</html>
`;

  const text = `
Booking Confirmed!

Hi ${booking.customer_name?.split(' ')[0] || 'there'},

Thank you for booking with ${config.businessName}!

Dumpster: ${dumpsterName}
Delivery: ${booking.delivery_date}
Duration: ${booking.rental_duration}
Address: ${booking.address}
${booking.placement_notes ? `Placement: ${booking.placement_notes}` : ''}
${booking.base_price_cents ? `Rental Price: $${(booking.base_price_cents / 100).toFixed(2)}` : ''}
${booking.surcharge_cents > 0 ? `Special Item Fees: $${(booking.surcharge_cents / 100).toFixed(2)}` : ''}
${booking.tax_cents > 0 ? `Illinois Sales Tax: $${(booking.tax_cents / 100).toFixed(2)}` : ''}
${booking.stripe_fee_cents > 0 ? `Card Processing Fee: $${(booking.stripe_fee_cents / 100).toFixed(2)}` : ''}
${booking.price_cents ? `Total Paid: $${(booking.price_cents / 100).toFixed(2)}` : ''}

We'll deliver between 8am-12pm on your delivery date.
Please ensure the area is clear and accessible.

Questions? Call ${config.phone}

${config.businessName}
`;

  return { html, text };
}

// Invoice Email
export function invoiceEmail(invoice) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://kingcitydisposal.com';
  const invoiceUrl = `${siteUrl}/invoice/${invoice.invoice_number}`;
  const amount = `$${((invoice.total_cents || 0) / 100).toFixed(2)}`;

  // Parse line items for breakdown display
  let lineItems = [];
  try {
    lineItems = typeof invoice.line_items === 'string'
      ? JSON.parse(invoice.line_items)
      : (invoice.line_items || []);
  } catch (e) {
    console.error('Failed to parse line items:', e);
    lineItems = [];
  }

  const formatCurrency = (cents) => `$${((cents || 0) / 100).toFixed(2)}`;

  // Build line items HTML
  const lineItemsHtml = lineItems.length > 0 ? `
    <table style="width: 100%; border-collapse: collapse; margin: 15px 0;">
      <thead>
        <tr style="border-bottom: 2px solid #ddd;">
          <th style="text-align: left; padding: 8px 0; color: #666; font-weight: 600;">Description</th>
          <th style="text-align: right; padding: 8px 0; color: #666; font-weight: 600;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${lineItems.map(item => `
        <tr style="border-bottom: 1px solid #eee;">
          <td style="padding: 8px 0;">${escapeHtml(item.description || '')}</td>
          <td style="padding: 8px 0; text-align: right;">${formatCurrency(item.amount_cents || item.total_cents || 0)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot>
        <tr style="border-top: 2px solid #333;">
          <td style="padding: 10px 0; font-weight: bold; font-size: 16px;">Total</td>
          <td style="padding: 10px 0; text-align: right; font-weight: bold; font-size: 16px; color: #3d8b64;">${escapeHtml(amount)}</td>
        </tr>
      </tfoot>
    </table>` : `<div style="font-size: 32px; font-weight: bold; color: #3d8b64; text-align: center; margin: 20px 0;">${escapeHtml(amount)}</div>`;

  // Build line items text
  const lineItemsText = lineItems.length > 0
    ? lineItems.map(item => `  ${item.description}: ${formatCurrency(item.amount_cents || item.total_cents || 0)}`).join('\n') + `\n  ─────────────────────\n  Total: ${amount}`
    : `Amount Due: ${amount}`;

  const businessAddressLine = config.address
    ? `${config.address.street}, ${config.address.city}, ${config.address.state} ${config.address.zip}`
    : '';

  const billToHtml = (invoice.customer_name || invoice.customer_address) ? `
    <div style="margin: 15px 0; padding: 12px; background: #fff; border: 1px solid #eee; border-radius: 6px;">
      <p style="margin: 0 0 4px 0; font-size: 11px; color: #666; text-transform: uppercase; letter-spacing: 0.5px;">Bill To</p>
      ${invoice.customer_name ? `<p style="margin: 0; font-weight: 600;">${escapeHtml(invoice.customer_name)}</p>` : ''}
      ${invoice.customer_address ? `<p style="margin: 0; color: #555;">${escapeHtml(invoice.customer_address)}</p>` : ''}
    </div>` : '';

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #3d8b64; color: white; padding: 20px; border-radius: 8px 8px 0 0; text-align: center; }
    .header p { margin: 4px 0 0 0; font-size: 12px; opacity: 0.9; }
    .content { background: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
    .btn { display: inline-block; background: #3d8b64; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; }
    .footer { text-align: center; padding: 20px; color: #666; font-size: 14px; }
    .footer p { margin: 2px 0; }
  </style>
</head>
<body>
  <div class="header">
    <h1 style="margin: 0;">Invoice ${escapeHtml(invoice.invoice_number)}</h1>
    <p>${escapeHtml(config.businessName)}</p>
    ${businessAddressLine ? `<p>${escapeHtml(businessAddressLine)}</p>` : ''}
    <p>${escapeHtml(config.phone)}</p>
  </div>

  <div class="content">
    <p>Hi ${escapeHtml(invoice.customer_name?.split(' ')[0]) || 'there'},</p>
    <p>Here's your invoice from ${escapeHtml(config.businessName)}:</p>

    ${billToHtml}

    ${lineItemsHtml}

    ${invoice.due_date ? `<p style="text-align: center;">Due: ${formatCalendarDate(invoice.due_date, { month: 'long', day: 'numeric', year: 'numeric' })}</p>` : ''}

    <p style="text-align: center;">
      <a href="${escapeHtml(invoiceUrl)}" class="btn">View Invoice</a>
    </p>

    <p>Questions? Call us at <a href="tel:${config.phoneRaw}">${escapeHtml(config.phone)}</a></p>
  </div>

  <div class="footer">
    <p>${escapeHtml(config.businessName)}</p>
    ${businessAddressLine ? `<p>${escapeHtml(businessAddressLine)}</p>` : ''}
    <p>${escapeHtml(config.phone)}</p>
  </div>
</body>
</html>
`;

  const billToText = (invoice.customer_name || invoice.customer_address)
    ? `\nBill To:\n${invoice.customer_name || ''}${invoice.customer_address ? `\n${invoice.customer_address}` : ''}\n`
    : '';

  const text = `
Invoice ${invoice.invoice_number}
From: ${config.businessName}${businessAddressLine ? `\n${businessAddressLine}` : ''}
${config.phone}

Hi ${invoice.customer_name?.split(' ')[0] || 'there'},
${billToText}
${lineItemsText}
${invoice.due_date ? `\nDue Date: ${formatCalendarDate(invoice.due_date, { month: 'numeric', day: 'numeric', year: 'numeric' })}` : ''}

View Invoice: ${invoiceUrl}

Questions? Call ${config.phone}

${config.businessName}${businessAddressLine ? `\n${businessAddressLine}` : ''}
`;

  return { html, text };
}

// Payment Receipt Email
export function receiptEmail(transaction) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://kingcitydisposal.com';
  const receiptUrl = `${siteUrl}/receipt/${transaction.receipt_number}`;
  const amount = `$${((transaction.amount_cents || 0) / 100).toFixed(2)}`;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #22c55e; color: white; padding: 20px; border-radius: 8px 8px 0 0; text-align: center; }
    .content { background: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
    .amount { font-size: 32px; font-weight: bold; color: #22c55e; text-align: center; margin: 20px 0; }
    .btn { display: inline-block; background: #333; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; }
    .footer { text-align: center; padding: 20px; color: #666; font-size: 14px; }
  </style>
</head>
<body>
  <div class="header">
    <h1 style="margin: 0;">Payment Received</h1>
    <p style="margin: 5px 0 0;">Thank you for your payment!</p>
  </div>

  <div class="content">
    <p>Hi ${escapeHtml(transaction.customer_name?.split(' ')[0]) || 'there'},</p>
    <p>We've received your payment of:</p>

    <div class="amount">${escapeHtml(amount)}</div>

    <p style="text-align: center; color: #666;">
      Receipt #${escapeHtml(transaction.receipt_number)}<br>
      ${new Date(transaction.created_at || Date.now()).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
    </p>

    <p style="text-align: center;">
      <a href="${escapeHtml(receiptUrl)}" class="btn">View Receipt</a>
    </p>

    <p>Thank you for choosing ${escapeHtml(config.businessName)}!</p>
  </div>

  <div class="footer">
    <p>${escapeHtml(config.businessName)}<br>${escapeHtml(config.phone)}</p>
  </div>
</body>
</html>
`;

  const text = `
Payment Received!

Hi ${transaction.customer_name?.split(' ')[0] || 'there'},

Amount: ${amount}
Receipt #: ${transaction.receipt_number}
Date: ${new Date(transaction.created_at || Date.now()).toLocaleDateString()}

View Receipt: ${receiptUrl}

Thank you for choosing ${config.businessName}!
${config.phone}
`;

  return { html, text };
}

// Delivery Reminder Email
export function deliveryReminderEmail(booking) {
  const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);
  const dumpsterName = dumpster?.name || booking.dumpster_size;

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #3d8b64; color: white; padding: 20px; border-radius: 8px 8px 0 0; text-align: center; }
    .content { background: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
    .highlight { background: #fff3cd; border: 1px solid #ffc107; padding: 15px; border-radius: 8px; margin: 15px 0; }
    .footer { text-align: center; padding: 20px; color: #666; font-size: 14px; }
  </style>
</head>
<body>
  <div class="header">
    <h1 style="margin: 0;">Delivery Tomorrow!</h1>
  </div>

  <div class="content">
    <p>Hi ${escapeHtml(booking.customer_name?.split(' ')[0]) || 'there'},</p>

    <p>Just a reminder - your <strong>${escapeHtml(dumpsterName)}</strong> is scheduled for delivery <strong>TOMORROW</strong> between 8am-12pm.</p>

    <div class="highlight">
      <strong>Delivery Address:</strong><br>
      ${escapeHtml(booking.address)}
      ${booking.placement_notes ? `<br><br><strong>Placement:</strong> ${escapeHtml(booking.placement_notes)}` : ''}
    </div>

    <p><strong>Please make sure:</strong></p>
    <ul>
      <li>The placement area is clear of vehicles and obstacles</li>
      <li>There's enough clearance for our truck (12ft height, 20ft length)</li>
      <li>Any gates that need to be opened are accessible</li>
    </ul>

    <p>Questions? Call us at <a href="tel:${config.phoneRaw}">${escapeHtml(config.phone)}</a></p>
  </div>

  <div class="footer">
    <p>${escapeHtml(config.businessName)}</p>
  </div>
</body>
</html>
`;

  const text = `
Delivery Tomorrow!

Hi ${booking.customer_name?.split(' ')[0] || 'there'},

Your ${dumpsterName} is scheduled for delivery TOMORROW between 8am-12pm.

Address: ${booking.address}
${booking.placement_notes ? `Placement: ${booking.placement_notes}` : ''}

Please make sure the area is clear and accessible.

Questions? Call ${config.phone}

${config.businessName}
`;

  return { html, text };
}
