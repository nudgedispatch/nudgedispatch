// Owner ride tools (Dec 9, 2026, Iron Gate parity batch A): small pure helpers with unit tests.
// No database or network access in here.

// A driver is "double-booked" when another live ride of theirs starts within this many minutes (same date).
export const DOUBLE_BOOK_WINDOW_MIN = 120;
// Rides list: how many rides one request returns on each tab.
export const RIDES_TAB_LIMIT = 500;
export const RIDES_ALL_PAGE = 200;
export const RIDES_TABS = ["upcoming", "unpaid", "all"];
// Booking-source label typed by the owner on a ride (Phone, Referral...). Plain text, not a list.
export const SOURCE_MAX = 40;
export const BAGS_MAX = 30;

export function timeToMinutes(value) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// rows: [{ id, pickup_time, client_name? }] for one driver on one date (live rides only).
// Returns the closest ride starting within the window, or null.
export function findDriverOverlap(rows, time, excludeId = "", windowMin = DOUBLE_BOOK_WINDOW_MIN) {
  const at = timeToMinutes(time);
  if (at === null) return null;
  let best = null;
  let bestGap = Infinity;
  for (const row of rows || []) {
    if (!row || row.id === excludeId) continue;
    const other = timeToMinutes(row.pickup_time);
    if (other === null) continue;
    const gap = Math.abs(other - at);
    if (gap < windowMin && gap < bestGap) {
      best = row;
      bestGap = gap;
    }
  }
  return best;
}

export function clock12(value) {
  const mins = timeToMinutes(value);
  if (mins === null) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM");
}

export function conflictMessage(driverName, overlap) {
  const who = String(driverName || "This driver").trim() || "This driver";
  return who + " already has a ride at " + clock12(overlap.pickup_time) + " that day" + (overlap.client_name ? " (" + overlap.client_name + ")" : "") + ".";
}

// Which tab a ride list request means. Anything else is the old behavior (newest first, one page).
export function ridesTab(value) {
  const v = String(value || "").toLowerCase();
  return RIDES_TABS.includes(v) ? v : "";
}

// Bags / luggage typed on the form. Blank is "not given". Returns { value, error }.
export function readBags(value) {
  if (value === undefined || value === null || value === "") return { value: null, error: "" };
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0 || n > BAGS_MAX) return { value: null, error: "Enter bags from 0 to " + BAGS_MAX + "." };
  return { value: n, error: "" };
}

export function readSource(value) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, SOURCE_MAX);
}

// New-password rules for the owner Change password form. Same bar as sign-up (12 to 200 characters).
export function newPasswordProblem(current, next, email) {
  if (typeof next !== "string" || next.length < 12 || next.length > 200) return "Use a new password between 12 and 200 characters.";
  if (String(next).toLowerCase() === String(email || "").toLowerCase()) return "Use a password that is not your email.";
  if (next === current) return "Choose a password that is different from your current one.";
  return "";
}
