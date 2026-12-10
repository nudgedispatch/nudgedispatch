// Iron Gate parity, batch E (Dec 10, 2026): owner calendar feed (iCalendar, read only).
// Pure functions. The feed lists a company's confirmed rides as calendar events. It never carries a rider phone number,
// email, fare, payment, client note, or driver-only note. Riders appear as first name plus last initial.

export const FEED_ZONE = "America/New_York";
export const FEED_DAYS_BACK = 7;
export const FEED_DAYS_AHEAD = 180;
export const FEED_MAX_RIDES = 800;
export const FEED_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:" + FEED_ZONE,
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0500",
  "TZOFFSETTO:-0400",
  "TZNAME:EDT",
  "DTSTART:19700308T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0400",
  "TZOFFSETTO:-0500",
  "TZNAME:EST",
  "DTSTART:19701101T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE"
];

// RFC 5545 TEXT escaping. Control characters become spaces first, so a stray newline in an address can't add a property.
export function icsText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

// Lines are folded at 75 octets (not in the middle of a UTF-8 character).
export function foldLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      out.push(current);
      current = "";
      bytes = 0;
      limit = 74;
    }
    current += ch;
    bytes += n;
  }
  if (current) out.push(current);
  return out.join("\r\n ");
}

export function riderLabel(name) {
  const parts = String(name || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Rider";
  if (parts.length === 1) return parts[0].slice(0, 24);
  return parts[0].slice(0, 24) + " " + parts[parts.length - 1].charAt(0).toUpperCase() + ".";
}

function pad(n, width = 2) {
  return String(n).padStart(width, "0");
}

function localStamp(date, time, addMinutes = 0) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  const t = /^(\d{2}):(\d{2})$/.exec(String(time || ""));
  if (!d || !t) return "";
  const ms = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])) + addMinutes * 60000;
  const x = new Date(ms);
  return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00`;
}

function utcStamp(ms) {
  const x = new Date(Number(ms) > 0 ? Number(ms) : 0);
  return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}${pad(x.getUTCSeconds())}Z`;
}

function time12(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(t || ""));
  if (!m) return "";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

function firstName(name) {
  return String(name || "").trim().split(/\s+/)[0] || "";
}

function parseStops(json) {
  try {
    const list = JSON.parse(json || "[]");
    return Array.isArray(list) ? list.filter((s) => typeof s === "string" && s.trim()).slice(0, 5) : [];
  } catch {
    return [];
  }
}

function eventLines(ride, origin, nowMs, leg) {
  const isReturn = leg === "return";
  const date = isReturn ? ride.return_date : ride.pickup_date;
  const time = isReturn ? ride.return_time : ride.pickup_time;
  const start = localStamp(date, time);
  if (!start) return [];
  const minutes = !isReturn && ride.trip_type === "hourly" && Number(ride.hours) > 0 ? Math.min(24 * 60, Math.round(Number(ride.hours) * 60)) : 60;
  const from = isReturn ? ride.dropoff : ride.pickup;
  const to = isReturn ? ride.pickup : ride.dropoff;
  const stops = isReturn ? [] : parseStops(ride.stops_json);
  const lines = [`Pickup: ${from}`, ...stops.map((s, i) => `Stop ${i + 1}: ${s}`), `Drop-off: ${to}`, `Passengers: ${ride.passengers}`];
  if (ride.flight && !isReturn) lines.push(`Flight: ${ride.flight}`);
  const driver = riderLabel(ride.driver_name || "");
  lines.push(ride.driver_name ? `Driver: ${driver}` : "Driver: not assigned yet");
  if (origin) lines.push(`Open in Nudge: ${origin}/#/rides/${ride.id}`);
  const label = ride.trip_type === "hourly" ? "Hourly" : isReturn ? "Return pickup" : "Pickup";
  const summary = `${label} ${time12(time)} · ${riderLabel(ride.client_name)}${ride.driver_name ? " · " + firstName(ride.driver_name) : ""}`;
  const stamp = ride.updated_at > 0 ? ride.updated_at : nowMs;
  return [
    "BEGIN:VEVENT",
    `UID:${ride.id}${isReturn ? "-return" : ""}@nudge-dispatch`,
    `DTSTAMP:${utcStamp(stamp)}`,
    `LAST-MODIFIED:${utcStamp(stamp)}`,
    `DTSTART;TZID=${FEED_ZONE}:${start}`,
    `DTEND;TZID=${FEED_ZONE}:${localStamp(date, time, minutes)}`,
    `SUMMARY:${icsText(summary)}`,
    `LOCATION:${icsText(from)}`,
    `DESCRIPTION:${icsText(lines.join("\n"))}`,
    "STATUS:CONFIRMED",
    "TRANSP:OPAQUE",
    "END:VEVENT"
  ];
}

// rides: rows with id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, trip_type, hours, stops_json,
// return_date, return_time, updated_at, client_name, driver_name. Nothing else is read.
export function buildFeed({ companyName, rides, origin, nowMs = Date.now() }) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Nudge Dispatch//Owner calendar feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText((companyName || "Nudge") + " rides")}`,
    `X-WR-TIMEZONE:${FEED_ZONE}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT15M",
    "X-PUBLISHED-TTL:PT15M",
    ...VTIMEZONE
  ];
  for (const ride of rides || []) {
    lines.push(...eventLines(ride, origin, nowMs, "out"));
    // A same-day round trip is one ride with a return time: give the return its own event.
    if (ride.return_date && ride.return_time) lines.push(...eventLines(ride, origin, nowMs, "return"));
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
