// Assisted booking add-on: pure helpers (no Stripe calls, no D1). Testable with a fixed clock.
//
// What it is: an optional paid add-on, $10 per month, any Nudge company can switch on in More. The typed booking
// assistant (the nudge-chat Worker) fills the public booking form; the rider reviews it and sends the request.
//
// "Paid in full" (Jesse, Dec 3, 2026) means the SERVER sees the add-on paid, never the browser:
//   - grant 'none' (billed in Stripe): payingNow(company) is true (a live, paid Nudge subscription) AND the add-on's own
//     invoice line has been paid, recorded as assisted_booking_paid_through > now (set only by the Stripe webhook).
//   - grant 'paid': a platform admin recorded payment collected outside Stripe; paid_through must be in the future.
//   - grant 'comped': a platform admin waived the charge; paid_through, if set, must be in the future.
// The owner's switch (assisted_booking_enabled) ships off, and enabling it is refused until the above holds.
import { payingNow } from "./billing.js";

export const ASSISTED_BOOKING_PRICE_CENTS = 1000;
export const ASSISTED_BOOKING_PRICE_TEXT = "$10 per month";
export const ASSISTED_BOOKING_GRANTS = ["none", "paid", "comped"];
export const ASSISTED_NOT_PAID_NOTE = "Assisted booking can be turned on once it is paid for. It is " + ASSISTED_BOOKING_PRICE_TEXT + ". Contact your Nudge Dispatch contact to add it.";
export const ASSISTED_UNAVAILABLE_NOTE = "Assisted booking is not available yet. It will show here when it is ready.";
export const ASSISTED_CONFIG_MAX = { serviceArea: 200, fareNote: 200 };

function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; }

export function grantOf(company) {
  const g = String((company && company.assisted_booking_grant) || "none");
  return ASSISTED_BOOKING_GRANTS.includes(g) ? g : "none";
}

// { paid, how, through } for a companies row at time `now`.
export function assistedPaid(company, now = Date.now()) {
  if (!company) return { paid: false, how: "", through: null };
  const grant = grantOf(company);
  const through = num(company.assisted_booking_paid_through);
  if (grant === "comped") return { paid: !through || now < through, how: "comped", through };
  if (grant === "paid") return { paid: !!through && now < through, how: "grant", through };
  return { paid: payingNow(company, now) && !!through && now < through, how: "stripe", through };
}

export function assistedEnableProblem(company, now = Date.now()) {
  return assistedPaid(company, now).paid ? "" : ASSISTED_NOT_PAID_NOTE;
}

// The public page gets the assistant only when every check passes: switched on, paid right now.
export function assistedActive(company, now = Date.now()) {
  return Number(company && company.assisted_booking_enabled) === 1 && assistedPaid(company, now).paid;
}

function cleanLine(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f<>`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
// Owner input -> stored config, or { error }. Only these two plain-text lines; nothing else is stored.
export function sanitizeAssistedConfig(input) {
  if (input === undefined || input === null) return { config: defaultAssistedConfig() };
  if (typeof input !== "object" || Array.isArray(input)) return { error: "Send the assistant settings as an object." };
  for (const [k, max] of Object.entries(ASSISTED_CONFIG_MAX)) {
    if (input[k] !== undefined && typeof input[k] !== "string") return { error: k + " must be text." };
    if (typeof input[k] === "string" && input[k].trim().length > max) return { error: k + " can be up to " + max + " characters." };
  }
  return { config: { v: 1, serviceArea: cleanLine(input.serviceArea, ASSISTED_CONFIG_MAX.serviceArea), fareNote: cleanLine(input.fareNote, ASSISTED_CONFIG_MAX.fareNote) } };
}
export function defaultAssistedConfig() {
  return { v: 1, serviceArea: "", fareNote: "" };
}
export function parseAssistedConfig(text) {
  try { return sanitizeAssistedConfig(JSON.parse(text || "")).config || defaultAssistedConfig(); } catch { return defaultAssistedConfig(); }
}

// Stripe price id for the $10/month add-on. Config only (ASSISTED_BOOKING_PRICE_ID); "" until Jesse creates the price.
export function assistedPriceId(env) {
  const v = env && typeof env.ASSISTED_BOOKING_PRICE_ID === "string" ? env.ASSISTED_BOOKING_PRICE_ID.trim() : "";
  return /^price_[A-Za-z0-9]{8,64}$/.test(v) ? v : "";
}
// Origin of the nudge-chat Worker (NUDGE_CHAT_URL). "" = the assistant is not deployed, so it cannot be turned on.
export function assistedChatOrigin(env) {
  const v = env && typeof env.NUDGE_CHAT_URL === "string" ? env.NUDGE_CHAT_URL.trim() : "";
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost"))) return "";
    return u.origin;
  } catch { return ""; }
}

// Paid-through (ms) from a paid invoice, only for lines that carry the add-on price. null when the invoice has none.
// Handles both line shapes Stripe sends (price.id and pricing.price_details.price).
export function assistedLinePaidThrough(invoice, priceId) {
  if (!priceId) return null;
  let end = 0;
  const lines = (invoice && invoice.lines && invoice.lines.data) || [];
  for (const l of lines) {
    if (!l) continue;
    const id = (l.price && (typeof l.price === "string" ? l.price : l.price.id)) || (l.pricing && l.pricing.price_details && l.pricing.price_details.price) || "";
    if (id !== priceId) continue;
    const e = Number(l.period && l.period.end);
    if (e > end) end = e;
  }
  return end ? end * 1000 : null;
}

// Owner-facing state for More.
export function assistedJson(company, config, env, now = Date.now()) {
  const p = assistedPaid(company, now);
  const available = !!assistedChatOrigin(env);
  const enabled = Number(company && company.assisted_booking_enabled) === 1;
  const note = !available ? ASSISTED_UNAVAILABLE_NOTE : p.paid ? "" : ASSISTED_NOT_PAID_NOTE;
  const hasItem = grantOf(company) === "none" && !!(company && company.assisted_booking_item_id);
  return {
    pending: enabled && !p.paid && hasItem && available,
    enabled: enabled && p.paid && available,
    canEnable: available && (p.paid || (grantOf(company) === "none" && !!(company && company.stripe_subscription_id) && payingNow(company, now) && !!assistedPriceId(env))),
    paid: p.paid,
    paidThrough: p.through,
    grant: grantOf(company),
    renews: grantOf(company) === "none" && !!(company && company.assisted_booking_item_id),
    available,
    priceText: ASSISTED_BOOKING_PRICE_TEXT,
    note,
    config: config || defaultAssistedConfig(),
  };
}
