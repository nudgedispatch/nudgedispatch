// Client ride messages (Dec 10, 2026): the ride-confirmation reminder and the post-ride thank-you.
// Pure functions only (no database, no network) so the timing rules can be tested with a fixed clock.
//
// Rules (Jesse, Dec 10, 2026):
//  - Confirmation goes out once per ride, `hours` (12 to 24, default 24) before pickup. A ride booked inside that window gets
//    it shortly after booking, but only when the pickup is more than 2 hours away; otherwise it is skipped.
//  - Quiet hours 9pm to 8am in the company's zone: nothing is sent. A send that lands in quiet hours moves to 8am, but never
//    later than 2 hours before pickup; if 8am is too late it moves back to 8:30pm the evening before; if that is already past, it is skipped.
//  - Thank-you goes out 30 to 60 minutes (default 45) after the ride is completed, moved to 8am when that is in quiet hours.
//  - Nothing is ever resent: callers record one row per ride and kind.

export const ZONE = "America/New_York";
export const QUIET = { startHour: 21, endHour: 8 };
export const BEFORE_QUIET_MIN = 30; // "back" send time = quiet start minus this many minutes (8:30pm)
export const MIN_LEAD_MS = 2 * 3600e3;
export const BOOKED_DELAY_MS = 5 * 60e3;
export const NOREPLY_HOURS = 3;
export const THANKS_MAX_AGE_MS = 36 * 3600e3;
export const CONFIRM_HOURS = { min: 12, max: 24, default: 24 };
export const THANKS_DELAY = { min: 30, max: 60, default: 45 };
export const TEXT_MAX = 300;

export const DEFAULTS = Object.freeze({
  confirmOn: false,
  confirmHours: CONFIRM_HOURS.default,
  noReplyFlag: true,
  confirmText: "",
  thanksOn: false,
  thanksDelayMin: THANKS_DELAY.default,
  thanksReview: true,
  thanksText: ""
});

export const DEFAULT_CONFIRM_TEXT = "{company}: Hi {name}, please confirm your pickup on {date} at {time} from {pickup}. Tap to say all is good or tell us what changed: {link}";
export const DEFAULT_THANKS_TEXT = "Thank you for riding with {company}! We look forward to driving you on your next trip.";
export const STOP_FOOTER = "Reply STOP to opt out.";

export const CONFIRM_FIELDS = ["name", "company", "date", "time", "pickup", "link"];
export const THANKS_FIELDS = ["name", "company", "review"];

export function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ---------- zone clock ----------
function parts(ms, zone) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, s: +p.second };
}

/** Wall clock date ("YYYY-MM-DD") and time ("HH:MM") in `zone` to unix ms. Handles daylight saving. Null when malformed. */
export function wallToUnix(date, time, zone = ZONE) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  const t = /^(\d{2}):(\d{2})$/.exec(time || "");
  if (!d || !t) return null;
  const want = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2], 0);
  const chk = new Date(want);
  if (chk.getUTCFullYear() !== +d[1] || chk.getUTCMonth() !== +d[2] - 1 || chk.getUTCDate() !== +d[3] || +t[1] > 23 || +t[2] > 59) return null;
  let utc = want;
  for (let i = 0; i < 4; i++) {
    const p = parts(utc, zone);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
    const diff = want - shown;
    if (diff === 0) return utc;
    utc += diff;
  }
  return utc;
}

const pad = (n) => String(n).padStart(2, "0");
function dateOf(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }
function shiftDate(p, days) {
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return dateOf(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function localDate(ms, zone = ZONE) {
  const p = parts(ms, zone);
  return dateOf(p.y, p.m, p.d);
}

export function inQuiet(ms, zone = ZONE, q = QUIET) {
  const h = parts(ms, zone).h;
  return h >= q.startHour || h < q.endHour;
}

/** The next moment quiet hours end (8am local). `ms` itself when it is not in quiet hours. */
export function nextQuietEnd(ms, zone = ZONE, q = QUIET) {
  if (!inQuiet(ms, zone, q)) return ms;
  const p = parts(ms, zone);
  const date = p.h >= q.startHour ? shiftDate(p, 1) : dateOf(p.y, p.m, p.d);
  return wallToUnix(date, `${pad(q.endHour)}:00`, zone);
}

/** The latest allowed moment before quiet hours begin (8:30pm local) for a time `ms` inside quiet hours. */
export function lastBeforeQuiet(ms, zone = ZONE, q = QUIET) {
  const p = parts(ms, zone);
  const date = p.h >= q.startHour ? dateOf(p.y, p.m, p.d) : shiftDate(p, -1);
  const mins = q.startHour * 60 - BEFORE_QUIET_MIN;
  return wallToUnix(date, `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`, zone);
}

// ---------- timing ----------
/**
 * Decide what to do with a confirmation reminder right now.
 * Returns { action: "send" | "wait" | "skip", at, reason }. `at` is the earliest allowed send time (ms) when known.
 * pickupMs: pickup instant. createdMs: when the ride was booked (or null). enabledAtMs: when the owner turned this on (or null).
 */
export function planConfirmation({ pickupMs, createdMs = null, enabledAtMs = null, hours = CONFIRM_HOURS.default, nowMs, zone = ZONE, q = QUIET }) {
  if (!Number.isFinite(pickupMs)) return { action: "skip", at: null, reason: "bad_pickup" };
  const h = clampInt(hours, CONFIRM_HOURS.min, CONFIRM_HOURS.max, CONFIRM_HOURS.default);
  const target = pickupMs - h * 3600e3;
  const cutoff = pickupMs - MIN_LEAD_MS;
  if (nowMs >= pickupMs) return { action: "skip", at: null, reason: "past" };
  // Rides that were booked before the owner turned this on, and whose reminder time had already passed, are not texted
  // at the moment of switching on.
  if (enabledAtMs && createdMs !== null && createdMs < enabledAtMs && target < enabledAtMs) return { action: "skip", at: null, reason: "before_enabled" };
  const base = createdMs !== null ? Math.max(target, createdMs + BOOKED_DELAY_MS) : target;
  let at = base;
  if (inQuiet(base, zone, q)) {
    const fwd = nextQuietEnd(base, zone, q);
    if (fwd <= cutoff) at = fwd;
    else {
      const back = lastBeforeQuiet(base, zone, q);
      const earliest = createdMs !== null ? createdMs + BOOKED_DELAY_MS : -Infinity;
      if (back >= earliest) at = back;
      else return { action: "skip", at: null, reason: "quiet_too_close" };
    }
  }
  if (at > cutoff) return { action: "skip", at, reason: "too_close" };
  if (nowMs < at) return { action: "wait", at, reason: "not_yet" };
  if (nowMs > cutoff) return { action: "skip", at, reason: "too_close" };
  if (inQuiet(nowMs, zone, q)) {
    const nxt = nextQuietEnd(nowMs, zone, q);
    if (nxt <= cutoff) return { action: "wait", at: nxt, reason: "quiet_hours" };
    return { action: "skip", at, reason: "quiet_too_close" };
  }
  return { action: "send", at, reason: "" };
}

/** Thank-you timing: `delayMin` after completion, moved to 8am when that lands in quiet hours. */
export function planThanks({ completedMs, enabledAtMs = null, delayMin = THANKS_DELAY.default, nowMs, zone = ZONE, q = QUIET }) {
  if (!Number.isFinite(completedMs)) return { action: "skip", at: null, reason: "not_completed" };
  if (enabledAtMs && completedMs < enabledAtMs) return { action: "skip", at: null, reason: "before_enabled" };
  const d = clampInt(delayMin, THANKS_DELAY.min, THANKS_DELAY.max, THANKS_DELAY.default);
  const at = nextQuietEnd(completedMs + d * 60e3, zone, q);
  if (nowMs - completedMs > THANKS_MAX_AGE_MS) return { action: "skip", at, reason: "too_late" };
  if (nowMs < at) return { action: "wait", at, reason: "not_yet" };
  if (inQuiet(nowMs, zone, q)) return { action: "wait", at: nextQuietEnd(nowMs, zone, q), reason: "quiet_hours" };
  return { action: "send", at, reason: "" };
}

/** True once a sent, unanswered confirmation should show "No reply" (a few hours before pickup, or after it). */
export function noReplyDue(pickupMs, nowMs) {
  return Number.isFinite(pickupMs) && nowMs >= pickupMs - NOREPLY_HOURS * 3600e3;
}

// ---------- messages ----------
function clean(value, max) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function templateProblem(text, allowed, requireNothing = true) {
  const s = String(text == null ? "" : text);
  if (s.length > TEXT_MAX) return `Keep the message under ${TEXT_MAX} characters.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return "The message has characters that cannot be texted.";
  if (/https?:\/\//i.test(s) || /\bwww\./i.test(s)) return "Do not type web links into the message. Use {link} or {review} instead.";
  for (const m of s.matchAll(/\{([^{}]*)\}/g)) {
    if (!allowed.includes(m[1])) return `{${m[1]}} is not a known field. You can use: ${allowed.map((x) => "{" + x + "}").join(", ")}.`;
  }
  if (/[{}]/.test(s.replace(/\{[^{}]*\}/g, ""))) return "A { or } in the message is not closed.";
  void requireNothing;
  return "";
}

function fill(template, vars) {
  return String(template).replace(/\{([a-z]+)\}/g, (all, key) => (key in vars ? vars[key] : all));
}

function tidy(text) {
  return String(text).replace(/[ \t]+/g, " ").replace(/ +([.,!?:;])/g, "$1").replace(/\s*\n\s*/g, "\n").trim();
}

function withFooter(text, footer = STOP_FOOTER) {
  return /\bSTOP\b/.test(text) ? text : `${text} ${footer}`;
}

export function shortPlace(address) {
  const s = clean(address, 200);
  const first = s.split(",")[0].trim() || s;
  return first.length > 40 ? first.slice(0, 39).trimEnd() + "…" : first;
}

export function dayLabel(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!m) return String(date || "");
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dt.getUTCDay()]} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m[2] - 1]} ${+m[3]}`;
}

export function clock12(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(t || "");
  if (!m) return String(t || "");
  const h = +m[1];
  return `${h % 12 || 12}:${m[2]} ${h >= 12 ? "PM" : "AM"}`;
}

/** The confirmation text. The link is always present: when the owner's own wording leaves out {link} it is added at the end. */
export function confirmMessage({ template = "", company, clientName, date, time, pickup, link }) {
  const first = clean(clientName, 60).split(" ")[0] || "there";
  const t = String(template || "").trim() || DEFAULT_CONFIRM_TEXT;
  const vars = { name: first, company: clean(company, 60) || "Your car service", date: dayLabel(date), time: clock12(time), pickup: shortPlace(pickup), link: String(link || "") };
  let body = tidy(fill(t, vars));
  if (!/\{link\}/.test(t)) body = `${body} ${vars.link}`;
  return withFooter(body);
}

/** The thank-you text. The review line is added only when the company has a review link and the owner has it switched on. */
export function thanksMessage({ template = "", company, clientName, reviewUrl = "", includeReview = true }) {
  const first = clean(clientName, 60).split(" ")[0] || "there";
  const t = String(template || "").trim() || DEFAULT_THANKS_TEXT;
  const url = includeReview ? clean(reviewUrl, 300) : "";
  const reviewLine = url ? `Leave us a review: ${url}` : "";
  const vars = { name: first, company: clean(company, 60) || "your car service", review: reviewLine };
  let body = tidy(fill(t, vars));
  if (reviewLine && !/\{review\}/.test(t)) body = `${body} ${reviewLine}`;
  return withFooter(body);
}

export function emailSubject(kind, company) {
  const c = clean(company, 60) || "Your car service";
  return kind === "confirm" ? `${c}: please confirm your ride` : `Thank you for riding with ${c}`;
}

/** Email copy for the fallback channel: the same words as the text, without the STOP line, with an opt-out line instead. */
export function emailBody(textMessage, optOutLine = "If you would rather not get these messages, reply to this email and let us know.") {
  return `${String(textMessage).replace(/\s*Reply STOP to opt out\.?$/, "")}\n\n${optOutLine}`;
}
