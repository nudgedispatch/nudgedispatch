// Two-leg round-trip booking container for Nudge Dispatch (Dec 19, 2026; migration 0033).
// Ported from the Iron Gate CRM two-leg model (crm-d1/worker/src/round-trip.js).
// Pure helpers, no D1: shared by app/index.js and unit tests.
//
// Every round trip that has a return time, or is marked on call, becomes one bookings row plus two
// rides rows (leg 1 outbound, leg 2 return) that share booking_id AND group_id. Legacy 0020 legs
// (group_id, no booking_id) and legacy same-day one-row round trips are untouched.

export const DEFAULT_LEG2_LOOKAHEAD_MIN = 90;
export const RETURN_MODES = ["scheduled", "on_call"];
export const LEG_OUTCOMES = ["", "completed", "cancelled", "no_show"];
export const BOOKING_ID_RE = /^BK-[0-9a-f]{16}$/;

const str = (v) => (v == null ? "" : String(v).trim());
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

export function bookingIdFor(seed) {
  const raw = String(seed || "").replace(/-/g, "").toLowerCase();
  const hex = /^[0-9a-f]{16,}$/.test(raw) ? raw.slice(0, 16) : crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  return "BK-" + hex;
}

// Reads return_on_call / returnOnCall / return_mode / returnMode from a request body.
// Returns true (on call), false (scheduled) or null (not sent).
export function readOnCallFlag(body) {
  if (!body || typeof body !== "object") return null;
  for (const key of ["returnOnCall", "return_on_call"]) {
    const v = body[key];
    if (v === true || v === "true" || v === 1 || v === "1" || v === "on") return true;
    if (v === false || v === "false" || v === 0 || v === "0") return false;
  }
  for (const key of ["returnMode", "return_mode"]) {
    const v = str(body[key]).toLowerCase();
    if (!v) continue;
    if (["on_call", "on-call", "on call", "text_when_ready", "text when ready"].includes(v)) return true;
    if (v === "scheduled") return false;
  }
  return null;
}

// Reads return_mirror_stops / returnMirrorStops / mirror_stops / mirrorStops. Default true.
export function readMirrorStopsFlag(body) {
  if (!body || typeof body !== "object") return true;
  for (const key of ["returnMirrorStops", "return_mirror_stops", "mirrorStops", "mirror_stops"]) {
    const v = body[key];
    if (v === undefined || v === null || v === "") continue;
    if (v === false || v === "false" || v === 0 || v === "0" || v === "off") return false;
    if (v === true || v === "true" || v === 1 || v === "1" || v === "on") return true;
  }
  return true;
}

// A round trip becomes a two-leg booking when it has a return date + time (same-day or later), or when
// it is on call. A round trip with no return details at all stays one row, as before.
export function wantsTwoLegBooking(tripType, returnDate, returnTime, onCall) {
  if (String(tripType || "") !== "round-trip") return false;
  if (onCall === true) return true;
  return DATE_RE.test(String(returnDate || "")) && TIME_RE.test(String(returnTime || ""));
}

export function normalizeReturnMode(onCall, returnTime) {
  if (onCall === true) return "on_call";
  return TIME_RE.test(String(returnTime || "")) ? "scheduled" : "on_call";
}

// Leg 2 defaults from leg 1 plus optional overrides.
//  - pickup defaults to leg 1's final destination (editable)
//  - stops default to leg 1's stops reversed (drop-offs) when mirrorStops, else none (editable)
//  - final drop-off defaults to leg 1's pickup but is never forced: an override always wins
export function buildLeg2Defaults(leg1, overrides = {}) {
  const o = overrides || {};
  const mirrorStops = o.mirrorStops !== false;
  const leg1Stops = Array.isArray(leg1.stops) ? leg1.stops.filter((s) => typeof s === "string" && s.trim()) : [];
  const pickup = str(o.pickup) || str(leg1.dropoff);
  const stops = Array.isArray(o.stops) ? o.stops.filter((s) => typeof s === "string" && s.trim()) : (mirrorStops ? leg1Stops.slice().reverse() : []);
  const dropoff = str(o.dropoff) || str(leg1.pickup);
  const returnMode = normalizeReturnMode(o.onCall, o.time);
  const date = DATE_RE.test(str(o.date)) ? str(o.date) : str(leg1.date);
  const time = returnMode === "on_call" ? "" : str(o.time);
  return { date, time, returnMode, pickup, dropoff, stops, mirrorStops };
}

export function isBookingLeg(row) {
  if (!row) return false;
  const leg = Number(row.leg);
  return !!str(row.booking_id ?? row.bookingId) && (leg === 1 || leg === 2);
}

// Independent leg lifecycle. Nudge ride values: approval requested/declined, status scheduled/completed/cancelled,
// progress '' -> En route -> Arrived -> Picked up -> (Dropped off) -> Completed.
export function legLifecycleStatus(ride) {
  if (!ride) return { key: "scheduled", label: "Scheduled" };
  const approval = str(ride.approval);
  const status = str(ride.status);
  const outcome = str(ride.leg_outcome ?? ride.legOutcome).toLowerCase();
  const progress = str(ride.progress);
  if (approval === "requested" || status === "requested") return { key: "pending_approval", label: "Pending approval" };
  if (approval === "declined" || status === "declined") return { key: "declined", label: "Declined" };
  if (status === "cancelled") {
    if (outcome === "no_show") return { key: "no_show", label: "No-show" };
    return { key: "cancelled", label: "Cancelled" };
  }
  if (status === "completed" || progress === "Completed") return { key: "completed", label: "Completed" };
  if (outcome === "no_show") return { key: "no_show", label: "No-show" };
  if (progress === "En route" || progress === "Arrived" || progress === "On my way") return { key: "en_route", label: "En route" };
  if (progress === "Picked up" || progress === "Dropped off") return { key: "in_progress", label: "In progress" };
  return { key: "scheduled", label: "Scheduled" };
}

const TERMINAL_LEG = new Set(["completed", "cancelled", "no_show", "declined"]);
const ACTIVE_LEG = new Set(["en_route", "in_progress"]);
const WAITING_LEG = new Set(["scheduled", "pending_approval"]);

// Booking-level status from its two legs. Between leg 1 finishing and leg 2 starting:
// { key: 'in_progress_return_pending', label: 'In progress — return pending' }.
export function deriveBookingStatus(leg1, leg2) {
  if (!leg1 && !leg2) return { key: "scheduled", label: "Scheduled" };
  if (!leg1 || !leg2) {
    const only = legLifecycleStatus(leg1 || leg2);
    return { key: only.key, label: only.label };
  }
  const s1 = legLifecycleStatus(leg1).key;
  const s2 = legLifecycleStatus(leg2).key;

  if (s1 === "pending_approval" && s2 === "pending_approval") return { key: "pending_approval", label: "Pending approval" };
  if (s1 === "declined" && s2 === "declined") return { key: "declined", label: "Declined" };
  if (ACTIVE_LEG.has(s1) || ACTIVE_LEG.has(s2)) return { key: "in_progress", label: "In progress" };
  if (s1 === "completed" && WAITING_LEG.has(s2)) return { key: "in_progress_return_pending", label: "In progress — return pending" };
  if ((s1 === "cancelled" || s1 === "no_show") && WAITING_LEG.has(s2)) return { key: "in_progress_return_pending", label: "In progress — return pending" };
  if (s1 === "completed" && s2 === "completed") return { key: "completed", label: "Completed" };
  if (TERMINAL_LEG.has(s1) && TERMINAL_LEG.has(s2)) {
    if (s1 === "completed" && s2 === "cancelled") return { key: "completed_partial", label: "Completed — return cancelled" };
    if (s1 === "completed" && s2 === "no_show") return { key: "completed_partial", label: "Completed — return no-show" };
    if (s1 === "cancelled" && s2 === "completed") return { key: "completed_partial", label: "Completed — outbound cancelled" };
    if (s1 === "no_show" && s2 === "completed") return { key: "completed_partial", label: "Completed — outbound no-show" };
    if (s1 === "declined" || s2 === "declined") {
      if (s1 === "completed" || s2 === "completed") return { key: "completed_partial", label: "Completed — one leg declined" };
      return { key: "declined", label: "Declined" };
    }
    if (s1 === "no_show" && s2 === "no_show") return { key: "no_show", label: "No-show" };
    if (s1 === "cancelled" || s2 === "cancelled") return { key: "cancelled", label: "Cancelled" };
    return { key: "completed_partial", label: "Completed" };
  }
  if (WAITING_LEG.has(s1) && WAITING_LEG.has(s2)) {
    if (s1 === "pending_approval" || s2 === "pending_approval") return { key: "pending_approval", label: "Pending approval" };
    return { key: "scheduled", label: "Scheduled" };
  }
  if (WAITING_LEG.has(s1) && (s2 === "cancelled" || s2 === "no_show" || s2 === "declined")) return { key: "scheduled", label: "Scheduled" };
  if (WAITING_LEG.has(s2) && s1 === "pending_approval") return { key: "pending_approval", label: "Pending approval" };
  return { key: "scheduled", label: "Scheduled" };
}

// America/New_York wall time -> epoch ms (DST aware). null when date/time missing or invalid.
export function nyPickupEpochMs(date, time) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(date));
  const tm = /^(\d{2}):(\d{2})$/.exec(str(time));
  if (!dm || !tm) return null;
  const y = +dm[1], mo = +dm[2], d = +dm[3], h = +tm[1], mi = +tm[2];
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  for (let i = 0; i < 2; i++) {
    const p = {};
    for (const part of fmt.formatToParts(new Date(guess))) p[part.type] = part.value;
    const hr = +p.hour === 24 ? 0 : +p.hour;
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, hr, +p.minute);
    guess += Date.UTC(y, mo - 1, d, h, mi) - shown;
  }
  return guess;
}

// Driver view: leg 2 of a two-leg booking shows only when it already started, the customer said they are
// ready (customer_ready_at), or its scheduled pickup is within lookaheadMinutes (default 90) or overdue.
// An on-call leg 2 with no customer_ready_at never shows early. Everything else always shows.
// Rows without booking_id (legacy 0020 legs included) always show.
export function shouldSurfaceLegInDriverView(ride, nowMs, { lookaheadMinutes = DEFAULT_LEG2_LOOKAHEAD_MIN } = {}) {
  if (!ride) return false;
  if (!str(ride.booking_id ?? ride.bookingId) || Number(ride.leg) !== 2) return true;
  if (str(ride.progress)) return true;
  if (str(ride.status) === "completed" || str(ride.status) === "cancelled") return true;
  if (str(ride.customer_ready_at ?? ride.customerReadyAt)) return true;
  const returnMode = str(ride.return_mode ?? ride.returnMode);
  const time = str(ride.pickup_time ?? ride.time);
  if (returnMode === "on_call" || !time) return false;
  const pickupMs = nyPickupEpochMs(ride.pickup_date ?? ride.date, time);
  if (pickupMs == null) return false;
  const windowMs = Math.max(0, Number(lookaheadMinutes) || DEFAULT_LEG2_LOOKAHEAD_MIN) * 60 * 1000;
  return pickupMs - nowMs <= windowMs;
}

// Owner-entered dollars -> whole cents, or null when blank, or undefined when invalid.
export function readMoneyCents(value) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const text = String(value).trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return undefined;
  return Math.round(Number(text) * 100);
}
