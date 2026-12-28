// ============================================
// CONTACT FORM SUBMISSION
// ============================================
// Receives messages from the public contact form, texts the owner's phone(s)
// and emails the billing inbox. The customer is only told "Message Sent" when
// at least one of those actually went out; otherwise they are asked to call,
// so a message can never silently disappear.

import { NextResponse } from 'next/server';
import { config } from '../../../config';
import { sendSMS, sendEmail, notifyOwner } from '../../../lib/notifications';
import { logger } from '../../../lib/logger';

export const dynamic = 'force-dynamic';

// Per-IP rate limit. In-memory only (per serverless instance), so this is
// a soft cap — but it's enough to slow bots without standing up Redis.
const ipHits = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT = 5;

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const last10Digits = (value) => String(value || '').replace(/\D/g, '').slice(-10);

// Text the team. Uses the same owner/billing/operations numbers as every
// other alert on the site. The old code texted the public business number
// instead; when that number is the Twilio line itself, Twilio refuses the
// message (a number cannot text itself) and nobody was told.
async function textTheTeam(message) {
  let delivered = false;

  try {
    const result = await notifyOwner(message);
    const attempts = result?.sms || [];
    delivered = attempts.some(r => r.success);
    if (!delivered) {
      logger.error('Contact form text not delivered to team numbers', null, {
        attempts: attempts.map(r => ({ phone: `***${last10Digits(r.phone).slice(-4)}`, error: r.error })),
      });
    }

    // Fallback: the public number, but only when it is a real phone (not the
    // Twilio sending number) and was not already tried above.
    const publicNumber = last10Digits(config.phoneRaw);
    const twilioNumber = last10Digits(process.env.TWILIO_PHONE_NUMBER);
    const alreadyTried = attempts.some(r => last10Digits(r.phone) === publicNumber);
    if (!delivered && publicNumber && publicNumber !== twilioNumber && !alreadyTried) {
      const fallback = await sendSMS(config.phoneRaw, message);
      delivered = !!fallback?.success;
    }
  } catch (e) {
    logger.error('Contact SMS failed', e);
  }

  return delivered;
}

export async function POST(request) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]
    || request.headers.get('x-real-ip')
    || 'unknown';

  const now = Date.now();
  const hits = (ipHits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    return NextResponse.json({ error: 'Too many requests, please try again shortly.' }, { status: 429 });
  }
  hits.push(now);
  ipHits.set(ip, hits);

  try {
    const body = await request.json();
    const name = String(body.name || '').trim().slice(0, 200);
    const phone = String(body.phone || '').trim().slice(0, 30);
    const email = String(body.email || '').trim().slice(0, 200);
    const message = String(body.message || '').trim().slice(0, 2000);

    if (!name || !message) {
      return NextResponse.json({ error: 'Name and message are required.' }, { status: 400 });
    }

    // Trivial honeypot: if the request includes a field named "website", drop it.
    if (body.website) {
      logger.warn('Contact form honeypot triggered', { ip });
      return NextResponse.json({ success: true }); // pretend success to bots
    }

    // Text to the team — short, no formatting tricks.
    const ownerSms = `📩 New contact form\n\n${name}\n${phone || 'no phone'}\n${email || 'no email'}\n\n${message.slice(0, 700)}`;
    const textDelivered = await textTheTeam(ownerSms);

    // Email to the billing inbox. Replying to it answers the customer directly.
    let emailDelivered = false;
    if (config.billingEmail) {
      try {
        const emailResult = await sendEmail({
          to: config.billingEmail,
          subject: `Contact form: ${name}`,
          replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
          html: `<div style="font-family:Arial,sans-serif">
            <h2>New contact form submission</h2>
            <p><strong>Name:</strong> ${escapeHtml(name)}</p>
            <p><strong>Phone:</strong> ${escapeHtml(phone) || '<em>none</em>'}</p>
            <p><strong>Email:</strong> ${escapeHtml(email) || '<em>none</em>'}</p>
            <p><strong>Message:</strong></p>
            <p style="white-space:pre-wrap;border-left:3px solid #ccc;padding-left:12px">${escapeHtml(message)}</p>
          </div>`,
          text: `New contact form\n\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\n\n${message}`,
        });
        emailDelivered = !!emailResult?.success;
        if (!emailDelivered) {
          logger.error('Contact email not delivered', null, { error: emailResult?.error });
        }
      } catch (e) {
        logger.error('Contact email failed', e);
      }
    }

    // Nothing reached the team: be honest so the customer calls instead of
    // waiting on a reply that will never come.
    if (!textDelivered && !emailDelivered) {
      logger.error('Contact form message reached nobody', null, { name, hasPhone: !!phone, hasEmail: !!email });
      return NextResponse.json(
        { error: `We couldn't send your message just now. Please call or text us at ${config.phone}.` },
        { status: 502 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    logger.error('Contact form error', error);
    return NextResponse.json(
      { error: `Something went wrong sending your message. Please call or text us at ${config.phone}.` },
      { status: 500 }
    );
  }
}
