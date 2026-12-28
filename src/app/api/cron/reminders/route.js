// ============================================
// AUTOMATED REMINDERS CRON JOB
// ============================================
//
// Runs once a day (scheduled in vercel.json, 14:00 UTC = 8am CST / 9am CDT).
// Sends:
// - Day-before delivery reminders (bookings marked "confirmed")
// - Day-before pickup reminders (bookings marked "delivered")
// - Review requests 2 days after a job is completed - ONLY once a real
//   Google review link is set in config.js (social.google or googlePlaceId)
//
// Vercel only runs this when the CRON_SECRET environment variable is set
// (Vercel -> Project -> Settings -> Environment Variables). Without it every
// call is refused and nothing is sent.
//
// All dates are worked out in Central time, as plain YYYY-MM-DD calendar
// days (see src/lib/dates.js).
// ============================================

import { NextResponse } from 'next/server';
import { config } from '../../../../config';
import { sendSMS } from '../../../../lib/notifications';
import { todayDateString, addDays, dateOnly, dateInBusinessZone, daysBetween } from '../../../../lib/dates';

export const dynamic = 'force-dynamic';

const getSupabaseKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || config.supabase.anonKey;

// Verify cron secret
function verifyCronSecret(request) {
  const authHeader = request.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;
  return authHeader === `Bearer ${cronSecret}`;
}

// Query Supabase. Returns { ok, rows } so a failed query (for example a
// column that does not exist yet) is not mistaken for "nothing to send".
async function queryBookings(filter) {
  const supabaseUrl = config.supabase.url;

  const response = await fetch(
    `${supabaseUrl}/rest/v1/bookings?${filter}`,
    {
      headers: {
        'apikey': getSupabaseKey(),
        'Authorization': `Bearer ${getSupabaseKey()}`,
      },
    }
  );

  if (response.ok) {
    return { ok: true, rows: await response.json() };
  }
  return { ok: false, rows: [], error: (await response.text().catch(() => '')).slice(0, 200) };
}

// Bookings that still need a reminder. `sentColumn` records that the
// reminder went out. If that column is missing from the database, fall back
// to the plain query: this job runs once a day and each booking only
// qualifies on one day, so it still gets exactly one reminder.
async function bookingsNeedingReminder(filter, sentColumn, errors) {
  const tracked = await queryBookings(`${filter}&${sentColumn}=is.null`);
  if (tracked.ok) return tracked.rows;

  const plain = await queryBookings(filter);
  if (plain.ok) {
    errors.push(`"${sentColumn}" could not be read (${tracked.error}); sent reminders without it`);
    return plain.rows;
  }
  errors.push(`Booking lookup failed: ${plain.error}`);
  return [];
}

// Update booking
async function updateBooking(id, updates) {
  const supabaseUrl = config.supabase.url;

  await fetch(`${supabaseUrl}/rest/v1/bookings?id=eq.${id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': getSupabaseKey(),
      'Authorization': `Bearer ${getSupabaseKey()}`,
    },
    body: JSON.stringify(updates),
  });
}

// A real place for customers to leave a Google review, or null when none has
// been set up yet (config still holds the "#" placeholder).
function getReviewLink() {
  const profile = config.social?.google;
  if (profile && /^https?:\/\//.test(profile)) return profile;
  if (config.googlePlaceId) {
    return `https://search.google.com/local/writereview?placeid=${config.googlePlaceId}`;
  }
  return null;
}

const firstNameOf = (booking) => (booking.customer_name || '').split(' ')[0] || 'there';

// ============================================
// MAIN CRON HANDLER
// ============================================
export async function GET(request) {
  // Verify authorization
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const results = {
    deliveryReminders: 0,
    pickupReminders: 0,
    reviewRequests: 0,
    errors: [],
  };

  try {
    const today = todayDateString();        // Central time
    const tomorrowStr = addDays(today, 1);

    // ========================================
    // 1. DELIVERY REMINDERS (day before)
    // ========================================
    const deliveryBookings = await bookingsNeedingReminder(
      `delivery_date=eq.${tomorrowStr}&status=eq.confirmed`,
      'delivery_reminder_sent',
      results.errors
    );

    for (const booking of deliveryBookings) {
      try {
        const phone = booking.customer_phone;
        const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);

        const message = `Hi ${firstNameOf(booking)}! 🚛

Your ${dumpster?.name || 'dumpster'} arrives TOMORROW between 8am-12pm.

📍 ${booking.address}
${booking.placement_notes ? `📌 Placement: ${booking.placement_notes}` : ''}

Please make sure the area is clear and accessible.

Questions? Reply to this text or call ${config.phone}

- ${config.businessName}`;

        const result = await sendSMS(phone, message);
        if (result.success) {
          await updateBooking(booking.id, { delivery_reminder_sent: new Date().toISOString() });
          results.deliveryReminders++;
          console.log(`✅ Delivery reminder sent to ${booking.customer_name}`);
        }
      } catch (e) {
        results.errors.push(`Delivery reminder failed for ${booking.id}: ${e.message}`);
      }
    }

    // ========================================
    // 2. PICKUP REMINDERS (day before rental ends)
    // ========================================
    // Pickup day = delivery day + rental length (paid extensions are already
    // added to rental_duration).
    const pickupBookings = await bookingsNeedingReminder(
      `status=eq.delivered`,
      'pickup_reminder_sent',
      results.errors
    );

    for (const booking of pickupBookings) {
      try {
        const deliveryDay = dateOnly(booking.delivery_date);
        if (!deliveryDay) continue;
        const durationMatch = booking.rental_duration?.match(/(\d+)-day/);
        const rentalDays = durationMatch ? parseInt(durationMatch[1]) : 10;

        // Check if pickup is tomorrow
        if (addDays(deliveryDay, rentalDays) !== tomorrowStr) continue;

        const phone = booking.customer_phone;
        const dumpster = config.dumpsters.find(d => d.id === booking.dumpster_size);
        const dailyRate = dumpster?.dailyExtension || 20;

        const message = `Hi ${firstNameOf(booking)}! ⏰

Your rental ends TOMORROW. We'll pick up your ${dumpster?.name || 'dumpster'} between 8am-5pm.

📍 ${booking.address}

Need more time? Reply EXTEND for $${dailyRate}/day
All done? Make sure nothing is blocking the dumpster!

- ${config.businessName}`;

        const result = await sendSMS(phone, message);
        if (result.success) {
          await updateBooking(booking.id, { pickup_reminder_sent: new Date().toISOString() });
          results.pickupReminders++;
          console.log(`✅ Pickup reminder sent to ${booking.customer_name}`);
        }
      } catch (e) {
        results.errors.push(`Pickup reminder failed for ${booking.id}: ${e.message}`);
      }
    }

    // ========================================
    // 3. REVIEW REQUESTS (2 days after completion)
    // ========================================
    // Only with a real review link, and only for jobs finished in the last two
    // weeks, so switching this on never texts every past customer at once.
    const reviewLink = getReviewLink();
    if (reviewLink) {
      const completed = await queryBookings(`status=eq.completed&review_request_sent=is.null`);
      if (!completed.ok) {
        results.errors.push(`Review requests skipped: ${completed.error}`);
      }

      for (const booking of completed.rows) {
        try {
          const completedDay = dateInBusinessZone(booking.completed_at || booking.updated_at);
          const daysSinceCompletion = completedDay ? daysBetween(completedDay, today) : null;
          if (daysSinceCompletion === null || daysSinceCompletion < 2 || daysSinceCompletion > 14) continue;

          const phone = booking.customer_phone;

          const message = `Hi ${firstNameOf(booking)}! Thanks for choosing ${config.businessName}! 🙏

How did we do? We'd really appreciate a quick Google review - it helps other folks find us!

⭐ Leave a review: ${reviewLink}

Thanks again!
- The ${config.businessName} Team`;

          const result = await sendSMS(phone, message);
          if (result.success) {
            await updateBooking(booking.id, { review_request_sent: new Date().toISOString() });
            results.reviewRequests++;
            console.log(`✅ Review request sent to ${booking.customer_name}`);
          }
        } catch (e) {
          results.errors.push(`Review request failed for ${booking.id}: ${e.message}`);
        }
      }
    }

    console.log('📊 Reminder cron complete:', results);

    return NextResponse.json({
      success: true,
      ...results,
      reviewRequestsEnabled: !!reviewLink,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    console.error('Cron error:', error);
    return NextResponse.json({
      error: error.message,
      ...results,
    }, { status: 500 });
  }
}

// Also support POST for manual triggering
export async function POST(request) {
  return GET(request);
}
