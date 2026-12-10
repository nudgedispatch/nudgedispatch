// Concierge booking (phase 1, Dec 10, 2026). Pure helpers: no network, no D1.
// Hotel concierges book a guest's ride with any Nudge company that accepts concierge bookings.
// Settings live in cb_settings (migration 0030); every key has a code default here, so a missing row never breaks.

import { VEHICLE_CLASSES } from "./airport-booking.js";
import { readStops } from "./stops.js";
import { SOURCE_MAX } from "./ride-tools.js";

// Jesse (Dec 4 voice call, mockup v6): commission is "up to 10% of the fare, 10% is the cap".
export const COMMISSION_CEILING_BP = 1000;
export const COMMISSION_MODES = ["percent", "flat", "tiered"];
export const BUSY_MODES = ["return", "assign"];
export const RANK_KEYS = ["distance", "acceptance", "price"];

export const CB_DEFAULTS = Object.freeze({
  // percent: percentBp of the fare. flat: flatCents per ride. tiered: flatCents under thresholdCents, percentBp at or above.
  // Every mode is then capped at capBp of the fare (never above 10%) and, when set, at capCents.
  commission: Object.freeze({ mode: "percent", percentBp: 1000, flatCents: 700, thresholdCents: 10000, capBp: 1000, capCents: null }),
  // What happens when the driver a concierge asked for is busy: "return" the request to the concierge to choose again
  // (default, option b), or let the company "assign" another driver and tell the concierge (option a).
  busyDriver: "return",
  replyMinutes: 15,
  // Search: companies within searchMiles of the pickup; when fewer than minCompanies are found, widen to maxMiles (never past it).
  searchMiles: 5,
  maxMiles: 10,
  minCompanies: 5,
  maxShown: 5,
  // Ranking keys, in order. Default: nearest first, then the company that accepts the most concierge requests.
  ranking: Object.freeze(["distance", "acceptance"]),
  // Drivers never see the concierge commission unless this is turned on.
  driverSeesCommission: false,
  // Plan gate for "Accept concierge bookings". "stub" = every company whose booking page is open may turn it on.
  planGate: "stub",
});

const int = (v) => (Number.isInteger(v) ? v : Number.isFinite(Number(v)) && String(v).trim() !== "" && Number.isInteger(Number(v)) ? Number(v) : NaN);

// Merge saved settings over the defaults. Returns { settings } or { error }. Unknown keys are refused.
export function validateSettings(input, base = CB_DEFAULTS) {
  const out = JSON.parse(JSON.stringify(base));
  if (input == null) return { settings: out };
  if (typeof input !== "object" || Array.isArray(input)) return { error: "Expected settings." };
  for (const key of Object.keys(input)) {
    if (!(key in CB_DEFAULTS)) return { error: `Unknown setting ${key}.` };
  }
  if (input.commission !== undefined) {
    const c = input.commission;
    if (!c || typeof c !== "object" || Array.isArray(c)) return { error: "commission: expected a rule." };
    const rule = { ...out.commission, ...c };
    if (!COMMISSION_MODES.includes(rule.mode)) return { error: "commission.mode must be percent, flat or tiered." };
    for (const k of ["percentBp", "flatCents", "thresholdCents", "capBp"]) {
      const n = int(rule[k]);
      if (!Number.isInteger(n) || n < 0) return { error: `commission.${k} must be a whole number of 0 or more.` };
      rule[k] = n;
    }
    if (rule.capBp > COMMISSION_CEILING_BP) return { error: "commission.capBp cannot be above 1000 (10% is the cap)." };
    if (rule.percentBp > rule.capBp) return { error: "commission.percentBp cannot be above the cap." };
    if (rule.flatCents > 100000) return { error: "commission.flatCents is too large." };
    if (rule.capCents !== null && rule.capCents !== undefined && rule.capCents !== "") {
      const n = int(rule.capCents);
      if (!Number.isInteger(n) || n < 0) return { error: "commission.capCents must be a whole number of 0 or more, or null." };
      rule.capCents = n;
    } else rule.capCents = null;
    out.commission = { mode: rule.mode, percentBp: rule.percentBp, flatCents: rule.flatCents, thresholdCents: rule.thresholdCents, capBp: rule.capBp, capCents: rule.capCents };
  }
  if (input.busyDriver !== undefined) {
    if (!BUSY_MODES.includes(input.busyDriver)) return { error: "busyDriver must be return or assign." };
    out.busyDriver = input.busyDriver;
  }
  for (const [k, lo, hi] of [["replyMinutes", 1, 120], ["minCompanies", 1, 20], ["maxShown", 1, 20]]) {
    if (input[k] === undefined) continue;
    const n = int(input[k]);
    if (!Number.isInteger(n) || n < lo || n > hi) return { error: `${k} must be a whole number from ${lo} to ${hi}.` };
    out[k] = n;
  }
  for (const k of ["searchMiles", "maxMiles"]) {
    if (input[k] === undefined) continue;
    const n = Number(input[k]);
    if (!Number.isFinite(n) || n <= 0 || n > 50) return { error: `${k} must be more than 0 and at most 50.` };
    out[k] = n;
  }
  if (out.searchMiles > out.maxMiles) return { error: "searchMiles cannot be more than maxMiles." };
  if (input.ranking !== undefined) {
    const r = input.ranking;
    if (!Array.isArray(r) || !r.length || r.length > RANK_KEYS.length || r.some((x) => !RANK_KEYS.includes(x)) || new Set(r).size !== r.length) {
      return { error: "ranking must list distance, acceptance and/or price, each once." };
    }
    out.ranking = r.slice();
  }
  if (input.driverSeesCommission !== undefined) {
    if (typeof input.driverSeesCommission !== "boolean") return { error: "driverSeesCommission must be true or false." };
    out.driverSeesCommission = input.driverSeesCommission;
  }
  if (input.planGate !== undefined) {
    if (input.planGate !== "stub") return { error: "planGate: only stub exists in phase 1." };
    out.planGate = "stub";
  }
  return { settings: out };
}

// Commission in cents for a completed ride's fare. Never more than capBp (max 10%) of the fare.
export function commissionCents(fareCents, rule = CB_DEFAULTS.commission) {
  const fare = Math.max(0, Math.round(Number(fareCents) || 0));
  if (!fare) return 0;
  const r = { ...CB_DEFAULTS.commission, ...(rule || {}) };
  let raw;
  if (r.mode === "flat") raw = r.flatCents;
  else if (r.mode === "tiered") raw = fare < r.thresholdCents ? r.flatCents : Math.round((fare * r.percentBp) / 10000);
  else raw = Math.round((fare * r.percentBp) / 10000);
  const capBp = Math.min(Number(r.capBp) || 0, COMMISSION_CEILING_BP);
  let cents = Math.min(raw, Math.floor((fare * capBp) / 10000));
  if (r.capCents !== null && r.capCents !== undefined) cents = Math.min(cents, r.capCents);
  return Math.max(0, cents);
}

const pct = (bp) => (bp % 100 ? (bp / 100).toFixed(2).replace(/0$/, "") : String(bp / 100)) + "%";
const usd = (c) => "$" + (c % 100 ? (c / 100).toFixed(2) : String(c / 100));
export function describeRule(rule = CB_DEFAULTS.commission) {
  const r = { ...CB_DEFAULTS.commission, ...(rule || {}) };
  let text;
  if (r.mode === "flat") text = `${usd(r.flatCents)} per completed ride`;
  else if (r.mode === "tiered") text = `${usd(r.flatCents)} on rides under ${usd(r.thresholdCents)}, ${pct(r.percentBp)} at ${usd(r.thresholdCents)} and up`;
  else text = r.percentBp === Math.min(r.capBp, COMMISSION_CEILING_BP) && r.percentBp === COMMISSION_CEILING_BP ? `Up to ${pct(r.percentBp)} of the fare (${pct(COMMISSION_CEILING_BP)} is the cap)` : `${pct(r.percentBp)} of the fare`;
  const caps = [];
  // A percent rule can never exceed its own cap (validateSettings refuses percentBp above capBp), so only say it otherwise.
  if (r.mode !== "percent") caps.push(`never more than ${pct(Math.min(r.capBp, COMMISSION_CEILING_BP))} of the fare`);
  if (r.capCents !== null && r.capCents !== undefined) caps.push(`at most ${usd(r.capCents)} a ride`);
  return caps.length ? `${text}, ${caps.join(" and ")}` : text;
}

// Straight-line miles between two map points.
export function milesBetween(a, b) {
  if (!a || !b || !Number.isFinite(a.lat) || !Number.isFinite(a.lng) || !Number.isFinite(b.lat) || !Number.isFinite(b.lng)) return null;
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Ranking is a list of keys. distance: nearest first (to 0.1 mi). acceptance: highest share of concierge requests
// accepted first (no history sorts after any history). price: lowest estimate first (no estimate last).
export function rankCompanies(list, keys = CB_DEFAULTS.ranking) {
  const cmp = {
    distance: (a, b) => Math.round(a.miles * 10) - Math.round(b.miles * 10),
    acceptance: (a, b) => (b.acceptance ?? -1) - (a.acceptance ?? -1),
    price: (a, b) => (a.estimateCents ?? Infinity) - (b.estimateCents ?? Infinity),
  };
  return list.slice().sort((a, b) => {
    for (const k of keys) {
      const d = cmp[k] ? cmp[k](a, b) : 0;
      if (d) return d < 0 ? -1 : 1;
    }
    return String(a.name || a.id).localeCompare(String(b.name || b.id));
  });
}

// candidates: [{ id, miles, serviceMiles, ... }]. A company qualifies when its own service area covers the pickup
// (miles <= serviceMiles) and it is inside the search radius. Search starts at searchMiles and widens to maxMiles when
// fewer than minCompanies qualify. Skips companies already tried on this booking.
export function searchCompanies(candidates, settings = CB_DEFAULTS, skipIds = []) {
  const s = { ...CB_DEFAULTS, ...(settings || {}) };
  const skip = new Set(skipIds);
  const covered = (candidates || []).filter((c) => !skip.has(c.id) && Number.isFinite(c.miles) && c.miles <= (Number(c.serviceMiles) || s.maxMiles));
  const within = (r) => covered.filter((c) => c.miles <= r + 1e-9);
  let radius = s.searchMiles;
  let pool = within(radius);
  let widened = false;
  if (pool.length < s.minCompanies && s.maxMiles > s.searchMiles) {
    radius = s.maxMiles;
    pool = within(radius);
    widened = true;
  }
  const ranked = rankCompanies(pool, s.ranking);
  return { shown: ranked.slice(0, s.maxShown), radius, widened, found: pool.length, hidden: Math.max(0, pool.length - s.maxShown), none: pool.length === 0 };
}

function cleanText(v, max) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  return String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// "Jordan Blake" -> "Jordan B."; "Cher" -> "Cher".
export function shortName(name) {
  const parts = cleanText(name, 80).split(" ").filter(Boolean);
  if (!parts.length) return "";
  const first = parts[0].slice(0, 40);
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}

// "Concierge · Maya T. · Avalon Hotel" fitted to the rides.source limit (the hotel name is shortened, never the prefix).
export function sourceTag(conciergeName, hotelName) {
  const head = `Concierge · ${shortName(conciergeName) || "Concierge"}`;
  const hotel = cleanText(hotelName, 120);
  if (!hotel) return head.slice(0, SOURCE_MAX);
  const room = SOURCE_MAX - head.length - 3;
  if (room < 4) return head.slice(0, SOURCE_MAX);
  return `${head} · ${hotel.length > room ? hotel.slice(0, room - 1).trimEnd() + "…" : hotel}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// The trip a concierge enters. Returns { trip } or { error }. Guest: first name and last initial only; phone optional.
export function readConciergeTrip(body, today) {
  const b = body && typeof body === "object" ? body : {};
  const first = cleanText(b.guestFirst, 40);
  const initial = cleanText(b.guestInitial, 2).replace(/[^A-Za-z]/g, "").slice(0, 1).toUpperCase();
  if (!first) return { error: "Enter the guest's first name." };
  if (!initial) return { error: "Enter the first letter of the guest's last name." };
  const phone = cleanText(b.guestPhone, 40);
  const digits = phone.replace(/\D/g, "");
  if (phone && (digits.length < 7 || digits.length > 15)) return { error: "Enter a valid phone for the guest, or leave it blank." };
  const pickup = cleanText(b.pickup, 200);
  const dropoff = cleanText(b.dropoff, 200);
  if (pickup.length < 4) return { error: "Enter the pickup address." };
  if (dropoff.length < 4) return { error: "Enter the drop-off address." };
  const stopsIn = readStops(b.stops);
  if (stopsIn.error) return { error: stopsIn.error };
  const date = cleanText(b.date, 10);
  const time = cleanText(b.time, 5);
  if (!DATE_RE.test(date)) return { error: "Enter the pickup date." };
  if (today && date < today) return { error: "Choose a pickup date of today or later." };
  if (!TIME_RE.test(time)) return { error: "Enter the pickup time." };
  const passengers = Number(b.passengers ?? 1);
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 14) return { error: "Enter passengers from 1 to 14." };
  const bagsRaw = b.bags === "" || b.bags == null ? 0 : Number(b.bags);
  if (!Number.isInteger(bagsRaw) || bagsRaw < 0 || bagsRaw > 30) return { error: "Enter bags from 0 to 30." };
  const vehicleClass = cleanText(b.vehicleClass, 20).toLowerCase() || "any";
  if (vehicleClass !== "any" && !VEHICLE_CLASSES.includes(vehicleClass)) return { error: "Choose a vehicle type." };
  const flight = cleanText(b.flight, 12).toUpperCase();
  if (flight && !/^[A-Z0-9]{2,3}\s?\d{1,5}[A-Z]?$/.test(flight)) return { error: "Enter the flight like DL 428, or leave it blank." };
  return {
    trip: {
      guestFirst: first, guestInitial: initial, guestName: `${first} ${initial}.`, guestPhone: phone,
      pickup, dropoff, stops: stopsIn.stops, date, time, passengers, bags: bagsRaw, vehicleClass, flight,
    },
  };
}

// "2026-12" for a time, in Eastern time (statements close by Eastern month).
export function earnedMonth(ms, zone = "America/New_York") {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit" }).formatToParts(new Date(ms));
  const y = p.find((x) => x.type === "year").value;
  const m = p.find((x) => x.type === "month").value;
  return `${y}-${m}`;
}

// Acceptance share from counts; null when there is no history yet.
export function acceptanceRate(accepted, decided) {
  const a = Number(accepted) || 0;
  const d = Number(decided) || 0;
  return d > 0 ? Math.round((a / d) * 100) / 100 : null;
}

// Local tests only (QUOTE_DEV_FAKE_ROUTE=1 on localhost): a made-up but stable map point near Alpharetta, GA.
// "@34.07,-84.29" at the end of an address pins the point exactly, so tests can place companies and pickups.
export function fakePoint(address, hashHex) {
  const pin = /@\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(address || ""));
  if (pin) return { lat: Number(pin[1]), lng: Number(pin[2]) };
  const h = parseInt(String(hashHex || "0").slice(0, 8), 16) || 0;
  const dLat = ((h % 2000) / 1000 - 1) * 0.12;
  const dLng = (((h >>> 11) % 2000) / 1000 - 1) * 0.12;
  return { lat: 34.0754 + dLat, lng: -84.2941 + dLng };
}

export const CB_STATUS_LABELS = Object.freeze({
  sent: "Waiting for the company",
  accepted: "Accepted",
  declined: "Declined",
  expired: "No reply in time",
  returned: "Requested driver busy",
  cancelled: "Cancelled",
  withdrawn: "Withdrawn",
});
