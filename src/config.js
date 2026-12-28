// ============================================
// KING CITY DISPOSAL - MASTER CONFIGURATION
// ============================================
// 
// 🎯 EVERYTHING is controlled from this ONE file.
// When you're ready to change something, do it here.
//
// ============================================

import { TOWNS } from './lib/townData.js';

export const config = {

  // ============================================
  // 🚧 BOOKING MAINTENANCE MODE
  // ============================================
  // Set to true to show "call us" message instead of booking form
  // Set to false when Stripe is set up and ready
  bookingMaintenance: false,
  bookingMaintenanceMessage: "Online booking is temporarily unavailable. Please call us to schedule your dumpster rental!",

  // ============================================
  // 📋 BUSINESS INFO — Change these anytime
  // ============================================
  businessName: "King City Disposal",
  tagline: "Fast, Reliable Dumpster Rentals in Southern Illinois",
  phone: "(618) 231-8481",           // Scheduling line
  phoneRaw: "6182318481",
  billingPhone: "(618) 231-8380",    // Billing line
  billingPhoneRaw: "6182318380",
  email: "Kingcitydisposal@gmail.com",
  // Billing/payment notification email — referenced by contact and customer-request API routes.
  // Kept at top level so callers can write config.billingEmail without drilling into notifications.
  billingEmail: "Kingcitydisposal@gmail.com",
  websiteUrl: process.env.NEXT_PUBLIC_SITE_URL || "https://www.kingcitydisposal.com",

  // ============================================
  // 🔍 GOOGLE SEARCH CONSOLE (CRITICAL FOR SEO!)
  // ============================================
  // ⚠️  THIS IS REQUIRED - Without this, you cannot:
  //     - See what keywords bring traffic to your site
  //     - Monitor your search rankings
  //     - Get alerts about crawl errors
  //     - Submit your sitemap to Google
  //
  // 📋 STEP-BY-STEP INSTRUCTIONS:
  //   1. Go to: https://search.google.com/search-console
  //   2. Click "Add property" → Choose "URL prefix"
  //   3. Enter: https://www.kingcitydisposal.com
  //   4. Select "HTML tag" verification method
  //   5. You'll see: <meta name="google-site-verification" content="XXXXXXX" />
  //   6. Copy ONLY the content value (the XXXXXXX part)
  //   7. Paste it below between the quotes
  //   8. Deploy your site, then click "Verify" in Search Console
  //
  // Example: googleSiteVerification: "abc123XYZ_your-verification-code",
  // Reads GOOGLE_SITE_VERIFICATION env var first so you can set it in Vercel
  // without having to commit changes to this file. Hard-coded value here is
  // a fallback for local dev.
  googleSiteVerification: process.env.GOOGLE_SITE_VERIFICATION || "", // ← Or paste it here

  address: {
    street: "16544 East Knox Road", // Internal use only - not displayed publicly
    city: "Mount Vernon",
    state: "IL",
    zip: "62864",
    hideFromPublic: true, // Don't show street address on website
  },
  
  // ============================================
  // 📧 NOTIFICATIONS — Where booking alerts go
  // ============================================
  notifications: {
    // Email to receive booking notifications
    bookingAlertEmail: "Kingcitydisposal@gmail.com",

    // ┌─────────────────────────────────────────┐
    // │  📱 SMS NOTIFICATION NUMBERS             │
    // │  These numbers get texted on new bookings│
    // │  Set in VERCEL → Environment Variables   │
    // └─────────────────────────────────────────┘
    // OWNER_PHONE       → Primary owner (format: +16185551234)
    // BILLING_PHONE     → Billing contact (format: +16185551234)
    // OPERATIONS_PHONE  → Operations/dispatch (format: +16185551234)
    //
    // All three get the new booking SMS. Set any or all of them.

    twilio: {
      enabled: true, // SMS notifications active
      // ADD THESE IN VERCEL → Settings → Environment Variables:
      // TWILIO_ACCOUNT_SID
      // TWILIO_AUTH_TOKEN
      // TWILIO_PHONE_NUMBER (format: +16185551234)
      // OWNER_PHONE (format: +16185551234)
      // BILLING_PHONE (format: +16185551234)
      // OPERATIONS_PHONE (format: +16185551234)
    },
  },
  
  // ============================================
  // 💳 PAYMENTS — Stripe setup
  // ============================================
  // 💳 STRIPE PAYMENTS
  // ============================================
  // REQUIRED ENV VARS: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
  payments: {
    enabled: true,

    // If true, customers MUST pay via Stripe before booking is saved
    requirePaymentUpfront: true,

    // Accepted payment methods
    methods: ["cash", "check", "venmo", "square", "card"],

    // Payment policy
    collectAt: "booking",     // Collect at time of booking
    requireDeposit: false,    // No deposits required
    paymentPlans: false,      // No payment plans

    // Late fees
    lateFeePercent: 5,        // 5% per month on overdue invoices
    lateFeeGraceDays: 30,     // Apply after 30 days overdue

    // Transaction fees passed to customer
    flatRentalTaxCents: 1688,          // Flat $16.88 rental tax (in cents)
    stripeProcessingRate: 0.029,       // 2.9%
    stripeProcessingFlat: 30,          // + $0.30 (in cents)
  },
  
  // ============================================
  // 🗄️ DATABASE — Supabase
  // ============================================
  // REQUIRED: Set these in Vercel environment variables
  // NEXT_PUBLIC_SUPABASE_URL
  // NEXT_PUBLIC_SUPABASE_ANON_KEY
  // SUPABASE_SERVICE_ROLE_KEY (for server-side operations)
  supabase: {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || "",
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
  },
  
  // ============================================
  // 🗺️ SERVICE AREA
  // ============================================
  // Service boundaries:
  //   35 miles (straight line) from Mount Vernon, IL.
  //   North: Kinmundy | South: West Frankfort | East: Enfield | West: Nashville, IL
  //   Core: Mount Vernon
  serviceRadius: 35, // miles from serviceAreaCenter
  serviceAreaCenter: {
    lat: 38.3173,  // Mount Vernon, IL (core service area)
    lng: -88.9031,
  },

  // Boundary towns (anything outside = extra charge or no service)
  serviceBoundary: {
    north: "Kinmundy",
    south: "West Frankfort",
    east: "Enfield",
    west: "Nashville",
    core: "Mount Vernon",
  },

  // Towns within service area
  serviceTowns: [
    // Core area
    "Mount Vernon", "Fairfield",
    // Within boundaries
    "Wayne City", "Cisne",
    "McLeansboro", "Enfield",
    "Benton", "West Frankfort", "Sesser", "Christopher",
    "Nashville", "Centralia", "Sandoval", "Odin",
    "Salem", "Kinmundy",
    "Flora", "Xenia",
    "Woodlawn", "Bluford", "Bonnie", "Dix", "Opdyke",
    "Waltonville", "Ina", "Nason", "Texico", "Belle Rive",
    "Kell", "Iuka"
  ],
  
  // ============================================
  // 🗺️ GOOGLE MAPS (for satellite maps)
  // ============================================
  // Set NEXT_PUBLIC_GOOGLE_MAPS_KEY in Vercel environment variables
  googleMaps: {
    apiKey: process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY || "",
  },
  
  // ============================================
  // 🚛 FLEET INVENTORY
  // ============================================
  // How many dumpsters of each size you own
  // This is used to prevent overbooking
  fleet: {
    '20yd': 10,  // Number of 20-yard dumpsters
    '30yd': 15,  // Number of 30-yard dumpsters
  },

  // ============================================
  // 🚛 DUMPSTER SIZES & PRICING
  // ============================================
  // Change prices anytime — whole site updates automatically
  dumpsters: [
    {
      id: "20yd",
      name: "20 Yard Dumpster",
      shortName: "20 Yard",
      description: "Our most popular size - great for medium renovations and large cleanouts",
      dimensions: {
        length: 22, // feet (for map rectangle)
        width: 8,   // feet (for map rectangle)
        height: 4,
        display: "22ft × 8ft × 4ft"
      },
      capacity: "20 cubic yards",
      wheelbarrowLoads: "~100 wheelbarrow loads",
      bestFor: [
        "Kitchen or bathroom remodel",
        "Flooring removal (whole house)",
        "Roof tear-off (up to 25 squares)",
        "Estate cleanout (full house)"
      ],
      // Which project types recommend this size
      recommendedFor: ["cleanout", "renovation", "roofing"],
      pricing: {
        "10-day": 550,
      },
      weightIncluded: "3 tons",
      weightLimit: 6000,      // 3 tons in lbs (for weight overage calc)
      overage: 125,           // $125/ton overage rate
      overageRate: 125,       // Alias for FAQ page
      weightOverage: 125,
      extensionRate: 100,     // $100 per week extension
      extensionNotDumped: 50, // $50/week if container not dumped
      image: "/images/20-yard.svg" // ← REPLACE WITH REAL PHOTO LATER
    },
    {
      id: "30yd",
      name: "30 Yard Dumpster",
      shortName: "30 Yard",
      description: "Big projects need big dumpsters - construction, major renovations, commercial jobs",
      dimensions: {
        length: 22, // feet (for map rectangle)
        width: 8,   // feet (for map rectangle)
        height: 6,
        display: "22ft × 8ft × 6ft"
      },
      capacity: "30 cubic yards",
      wheelbarrowLoads: "~150 wheelbarrow loads",
      bestFor: [
        "Major home renovation",
        "New construction debris",
        "Commercial cleanout",
        "Storm damage cleanup"
      ],
      // Which project types recommend this size
      recommendedFor: ["construction", "major-renovation", "commercial"],
      pricing: {
        "10-day": 650,
      },
      weightIncluded: "3 tons",
      weightLimit: 6000,      // 3 tons in lbs (for weight overage calc)
      overage: 125,           // $125/ton overage rate
      overageRate: 125,       // Alias for FAQ page
      weightOverage: 125,
      extensionRate: 100,     // $100 per week extension
      extensionNotDumped: 50, // $50/week if container not dumped
      image: "/images/30-yard.svg" // ← REPLACE WITH REAL PHOTO LATER
    }
  ],
  
  // ============================================
  // 📋 PROJECT TYPES (for chatbot recommendations)
  // ============================================
  projectTypes: [
    { id: "cleanout", label: "Cleanout", emoji: "🏠", description: "Garage, basement, estate", recommendedSize: "20yd" },
    { id: "renovation", label: "Renovation", emoji: "🔨", description: "Kitchen, bathroom, flooring", recommendedSize: "20yd" },
    { id: "roofing", label: "Roofing", emoji: "🏗️", description: "Shingle tear-off", recommendedSize: "20yd" },
    { id: "construction", label: "Construction", emoji: "🏢", description: "New build, addition", recommendedSize: "30yd" },
    { id: "other", label: "Other", emoji: "📦", description: "Something else", recommendedSize: null },
  ],
  
  // ============================================
  // ⏰ HOURS OF OPERATION
  // ============================================
  hours: {
    monday: "7:00 AM - 5:00 PM",
    tuesday: "7:00 AM - 5:00 PM",
    wednesday: "7:00 AM - 5:00 PM",
    thursday: "7:00 AM - 5:00 PM",
    friday: "7:00 AM - 5:00 PM",
    saturday: "8:00 AM - 12:00 PM",
    sunday: "Closed",
  },
  
  // ============================================
  // 🚫 PROHIBITED ITEMS (Illinois Law)
  // ============================================
  prohibitedItems: [
    { item: "Hazardous chemicals, paints, solvents", reason: "Illinois EPA banned" },
    { item: "Motor oil, antifreeze, transmission fluid", reason: "Liquid waste banned" },
    { item: "Batteries (car or household)", reason: "Lead-acid batteries banned since 1990" },
    { item: "Tires (any size)", reason: "Whole tires banned since 1994" },
    { item: "Appliances with Freon (refrigerators, AC, freezers)", reason: "Requires Freon removal cert" },
    { item: "Electronics (TVs, computers, monitors, printers)", reason: "E-waste banned since 2012" },
    { item: "Propane tanks, compressed gas cylinders", reason: "Explosion hazard" },
    { item: "Medical waste, sharps, needles", reason: "Biohazard" },
    { item: "Asbestos or asbestos-containing materials", reason: "Requires special disposal" },
    { item: "Fluorescent tubes/bulbs", reason: "Mercury content" },
    { item: "Yard waste (grass, leaves, brush)", reason: "Banned from landfills since 1990" },
    { item: "Liquids of any kind", reason: "No liquid waste in roll-offs" },
    { item: "Hot water heaters", reason: "White goods banned" },
    { item: "Railroad ties, treated wood", reason: "Chemical treatment" },
  ],
  
  // ============================================
  // 💰 SURCHARGE ITEMS
  // ============================================
  surchargeItems: [
    { item: "Mattress", fee: 40, unit: "each" },
    { item: "Box Spring", fee: 40, unit: "each" },
    { item: "Couch/Sofa", fee: 25, unit: "each" },
    { item: "Recliner/Upholstered Chair", fee: 25, unit: "each" },
    { item: "Concrete/Brick/Dirt", fee: null, unit: "Call for pricing (heavy material)" },
  ],
  
  // ============================================
  // 🔍 SEO SETTINGS
  // ============================================
  seo: {
    title: "Dumpster Rental Mount Vernon IL | From $550 | Same-Day Delivery", // ← update if the 20-yard price changes
    description: "Need a dumpster TODAY? Get same-day delivery in Mount Vernon & Southern IL! 20 & 30 yard roll-offs from $550. No hidden fees, 10-day rental included. Family owned, 5-star service. Call (618) 231-8481!",
    keywords: [
      // Primary location keywords
      "dumpster rental Mount Vernon IL",
      "dumpster rental Fairfield IL",
      "dumpster rental Centralia IL",
      "dumpster rental Southern Illinois",
      "roll-off dumpster rental near me",
      // Service keywords
      "20 yard dumpster rental",
      "30 yard dumpster rental",
      "construction dumpster rental",
      "demolition dumpster",
      "renovation dumpster rental",
      // Project-specific keywords
      "dumpster for roofing project",
      "dumpster for home cleanout",
      "estate cleanout dumpster",
      "garage cleanout dumpster",
      "remodel dumpster rental",
      // Commercial intent keywords
      "cheap dumpster rental Illinois",
      "affordable dumpster rental",
      "same day dumpster delivery",
      "rent a dumpster today",
      // Long-tail keywords
      "how much does a dumpster rental cost",
      "dumpster rental prices near me",
      "best dumpster rental company Southern Illinois",
      "local dumpster rental service",
      "residential dumpster rental"
    ]
  },
  
  // ============================================
  // 🌐 SOCIAL MEDIA & REVIEWS (IMPORTANT FOR SEO!)
  // ============================================
  // ⚠️  THESE LINKS APPEAR IN GOOGLE'S KNOWLEDGE PANEL
  //     Having real links improves your local search presence
  //
  // 📋 STEP-BY-STEP:
  //   FACEBOOK:
  //   1. Go to: facebook.com/pages/create
  //   2. Choose "Local Business or Place"
  //   3. Fill in your business info
  //   4. Copy your page URL (e.g., facebook.com/kingcitydisposal)
  //
  //   GOOGLE BUSINESS:
  //   1. Go to: business.google.com
  //   2. Search for "King City Disposal Mount Vernon IL"
  //   3. Claim your listing or create a new one
  //   4. Complete your profile with hours, photos, services
  //   5. Copy your profile URL from the dashboard
  //
  //   INSTAGRAM (optional):
  //   1. Create an account at instagram.com
  //   2. Post photos of your dumpsters, jobs, team
  //
  social: {
    facebook: "#", // ← Replace with: "https://facebook.com/kingcitydisposal"
    instagram: "#", // ← Replace with: "https://instagram.com/kingcitydisposal"
    google: "#", // ← Replace with your Google Business Profile URL
  },

  // ============================================
  // 📍 GOOGLE PLACE ID (For Review Links)
  // ============================================
  // TODO: Find your Google Place ID:
  //   1. Go to: https://developers.google.com/maps/documentation/javascript/examples/places-placeid-finder
  //   2. Search for "King City Disposal Mount Vernon IL"
  //   3. Copy the Place ID (looks like: ChIJ...)
  //   4. Paste it below
  googlePlaceId: "", // ← PASTE YOUR PLACE ID HERE

  // ============================================
  // ⭐ REVIEWS (Update as you get Google reviews)
  // ============================================
  reviews: {
    rating: "5.0",
    count: 12, // ← Update this as you get Google reviews
  },

  // ============================================
  // 👤 OWNER INFO (For E-E-A-T / Trust signals)
  // ============================================
  owner: {
    name: "King City Disposal Team",
    title: "Owners",
    description: "Locally owned and operated dumpster rental company serving Southern Illinois with reliable, transparent service.",
  },

  // ============================================
  // 📍 ROUTE OPTIMIZATION
  // ============================================
  routing: {
    dailyTextTime: "05:30", // 5:30 AM
    // ┌─────────────────────────────────────────┐
    // │  🔌 PLUG IN LATER: Route optimization   │
    // │  This will send daily route texts       │
    // │  Requires Twilio to be enabled first    │
    // └─────────────────────────────────────────┘
    enabled: false, // ← FLIP TO true WHEN TWILIO IS READY
  },
  
  // ============================================
  // 🔐 ADMIN SETTINGS
  // ============================================
  // REQUIRED: Set ADMIN_PASSWORD in Vercel environment variables (NOT NEXT_PUBLIC_)
  // The password is validated server-side only for security
  admin: {
    // Password is intentionally NOT exposed here - validated server-side only
    // Set ADMIN_PASSWORD environment variable in Vercel
  },
};

// ============================================
// HELPER FUNCTIONS (Don't edit these)
// ============================================

export function formatPhone(raw) {
  const cleaned = raw.replace(/\D/g, '');
  return `(${cleaned.slice(0,3)}) ${cleaned.slice(3,6)}-${cleaned.slice(6)}`;
}

export function getDumpsterById(id) {
  return config.dumpsters.find(d => d.id === id);
}

export function calculatePrice(dumpsterId, periodId) {
  const dumpster = getDumpsterById(dumpsterId);
  if (!dumpster) return null;
  return dumpster.pricing[periodId] || null;
}

// Straight-line miles between two points.
function milesApart(lat1, lng1, lat2, lng2) {
  const R = 3959; // Earth's radius in miles
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// How far past a listed town's center still counts as "in that town".
// Enfield and Flora sit just inside the service radius, so without this an
// address on the far side of town (or a rural address just outside it) was
// refused even though the site advertises service there.
const TOWN_GRACE_MILES = 5;

export function isInServiceArea(lat, lng) {
  const center = config.serviceAreaCenter;
  if (milesApart(center.lat, center.lng, lat, lng) <= config.serviceRadius) return true;

  return config.serviceTowns.some((name) => {
    const town = TOWNS[name];
    return !!town && milesApart(town.lat, town.lng, lat, lng) <= TOWN_GRACE_MILES;
  });
}

// What an online booking actually charges at checkout: the rental price plus
// any special-item fees, the flat rental tax and the card processing fee.
// The booking page, the chat widget and /api/book all use this one function
// so the total a customer sees is the total Stripe charges.
export function calculateCheckoutTotals(baseCents, surchargeCents = 0) {
  const base = Math.max(0, Math.round(baseCents || 0));
  const surcharges = Math.max(0, Math.round(surchargeCents || 0));
  const taxCents = config.payments.flatRentalTaxCents || 0;
  const rate = config.payments.stripeProcessingRate || 0;
  const flat = config.payments.stripeProcessingFlat || 0;
  const beforeFee = base + surcharges + taxCents;
  // Fee is sized so that after the card processor takes its cut, the
  // business still receives the full amount before the fee.
  const cardFeeCents = Math.round((beforeFee + flat) / (1 - rate) - beforeFee);
  return {
    baseCents: base,
    surchargeCents: surcharges,
    taxCents,
    cardFeeCents,
    totalCents: beforeFee + cardFeeCents,
  };
}

// Special-item fees (mattress, couch, ...) for the counts a customer entered,
// priced from config.surchargeItems. Items without a set fee are ignored.
export function calculateSurcharges(surcharges) {
  const lines = [];
  let totalCents = 0;
  Object.entries(surcharges || {}).forEach(([item, count]) => {
    const def = config.surchargeItems.find(s => s.item === item);
    const qty = Math.floor(Number(count) || 0);
    if (def && def.fee && qty > 0) {
      const cents = def.fee * 100 * qty;
      lines.push({ item: def.item, count: qty, cents });
      totalCents += cents;
    }
  });
  return { lines, totalCents };
}

export default config;
