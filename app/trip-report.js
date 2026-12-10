// Owner trip report (migration 0025): driver hours, trip records with stops and step times, a rolling
// 90-day window, and CSV / print-ready HTML export. Pure helpers only; the D1 reads and writes and the
// HTTP handlers are in trip-report-api.js.
//
// Modeled on Iron Gate's "Time sheets" (crm-d1/worker/src/duty.js): an append-only, hash-chained duty log
// (On duty / Driving / On break / Off duty), point-in-time trip records written when a ride is assigned,
// completed or cancelled, America/New_York calendar days, and an export with a SHA-256 checksum.
// Not an ELD: nothing is recorded while the app is closed and there is no background tracker.

export const TZ = "America/New_York";
export const GENESIS = "GENESIS";
// The report shows the last 90 calendar days (today and the 89 before it). Rows are never purged;
// the window is a query filter, so raising this constant shows older rows that are already stored.
export const TRIP_REPORT_WINDOW_DAYS = 90;
// Scheduled trips a few weeks ahead can be listed too.
export const TRIP_REPORT_AHEAD_DAYS = 30;
export const DUTY_STATUSES = ["on_duty", "driving", "on_break", "off_duty"];
export const DUTY_LABELS = { on_duty: "On duty", driving: "Driving", on_break: "On break", off_duty: "Off duty" };
export const TRIP_KINDS = ["assigned", "completed", "cancelled"];
// Ride steps that start the driver's driving time: heading to the pickup, and the passenger getting in.
export const DRIVING_STEPS = new Set(["En route", "Picked up"]);
const WORK = new Set(["on_duty", "driving", "on_break"]);
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const enc = new TextEncoder();

export function isMissingReportSchema(error) {
  const text = error instanceof Error ? error.message + " " + String(error.cause || "") : String(error);
  return /no such table:\s*(?:\w+\.)?(duty_events|trip_snapshots|trip_report_exports)\b/i.test(text);
}

export function validYmd(value) {
  const m = YMD.exec(String(value || ""));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- America/New_York calendar days ----------
export function nyOffsetMs(utcMs) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(utcMs));
  const tz = (parts.find((p) => p.type === "timeZoneName") || {}).value || "";
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(tz);
  if (!m) throw new Error("timezone offset unavailable");
  return (m[1] === "-" ? -1 : 1) * ((Number(m[2]) * 60) + Number(m[3] || 0)) * 60000;
}

export function nyStartUtc(ymd) {
  const m = YMD.exec(ymd);
  if (!m) throw new Error("bad date");
  const y = +m[1], mo = +m[2], d = +m[3];
  let utc = Date.UTC(y, mo - 1, d, 12, 0, 0);
  for (let i = 0; i < 4; i++) utc = Date.UTC(y, mo - 1, d, 0, 0, 0) - nyOffsetMs(utc);
  return utc;
}

export function addDays(ymd, n) {
  const m = YMD.exec(ymd);
  if (!m) throw new Error("bad date");
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)).toISOString().slice(0, 10);
}

export function nyDate(ms) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms))) p[x.type] = x.value;
  return p.year + "-" + p.month + "-" + p.day;
}

export function formatEt(ms) {
  if (ms == null || ms === "" || !Number.isFinite(Number(ms))) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(Number(ms))) + " ET";
}

export function eachDate(from, to) {
  const out = [];
  for (let d = from, n = 0; d <= to && n < 400; d = addDays(d, 1), n++) out.push(d);
  return out;
}

// The window a request may read: [today - 89, today + 30]. A range outside it is clamped, never refused.
export function reportWindow(todayYmd, from, to) {
  const earliest = addDays(todayYmd, -(TRIP_REPORT_WINDOW_DAYS - 1));
  const latest = addDays(todayYmd, TRIP_REPORT_AHEAD_DAYS);
  let f = validYmd(from) ? from : addDays(todayYmd, -6);
  let t = validYmd(to) ? to : todayYmd;
  if (f > t) [f, t] = [t, f];
  let clamped = false;
  if (f < earliest) { f = earliest; clamped = true; }
  if (t < earliest) { t = earliest; clamped = true; }
  if (t > latest) { t = latest; clamped = true; }
  if (f > latest) { f = latest; clamped = true; }
  return { from: f, to: t, earliest, latest, today: todayYmd, windowDays: TRIP_REPORT_WINDOW_DAYS, clamped };
}

// ---------- duty periods ----------
function emptyTotals() {
  return { on_duty: 0, driving: 0, on_break: 0, off_duty: 0, total: 0 };
}

/**
 * Fold one person's duty events into America/New_York periods for one calendar day.
 * A period that crosses midnight is split. A day with work time and no off_duty event is left open:
 * midnight is not treated as an off-duty time. events: [{ status, server_ts (ms), seq, vehicle, plate }]
 */
export function foldDay(events, ymd, nowMs) {
  const start = nyStartUtc(ymd);
  const end = nyStartUtc(addDays(ymd, 1));
  const sorted = (events || []).slice().sort((a, b) => (a.server_ts - b.server_ts) || (Number(a.seq) - Number(b.seq)));
  let carried = null;
  const inDay = [];
  for (const e of sorted) {
    const t = Number(e.server_ts);
    if (!Number.isFinite(t)) continue;
    if (t < start) carried = e;
    else if (t < end) inDay.push(e);
  }
  if (!(nowMs > start)) return { open: false, periods: [], events: inDay, carried: carried ? carried.status : "", totals: emptyTotals() };
  const cap = Math.min(end, nowMs);
  const points = [];
  if (carried && carried.status !== "off_duty") points.push({ status: carried.status, at: start, vehicle: carried.vehicle || "", plate: carried.plate || "" });
  for (const e of inDay) points.push({ status: e.status, at: Number(e.server_ts), vehicle: e.vehicle || "", plate: e.plate || "" });
  const periods = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const nextAt = i + 1 < points.length ? points[i + 1].at : cap;
    const sliceStart = Math.max(p.at, start);
    const sliceEnd = Math.min(nextAt, cap);
    if (sliceEnd < sliceStart) continue;
    const running = p.status !== "off_duty" && i === points.length - 1 && sliceEnd === cap && cap < end;
    if (sliceEnd === sliceStart && p.status !== "off_duty" && !running) continue;
    periods.push({
      status: p.status, vehicle: p.vehicle, plate: p.plate, start: sliceStart, end: sliceEnd, ms: sliceEnd - sliceStart,
      throughMidnight: p.status !== "off_duty" && sliceEnd === end && end <= nowMs,
      running,
    });
  }
  const totals = emptyTotals();
  for (const p of periods) {
    totals[p.status] = (totals[p.status] || 0) + p.ms;
    if (WORK.has(p.status)) totals.total += p.ms;
  }
  const offToday = inDay.some((e) => e.status === "off_duty");
  const hadWork = periods.some((p) => WORK.has(p.status) && (p.ms > 0 || p.running || p.throughMidnight));
  return { open: hadWork && !offToday, periods, events: inDay, carried: carried ? carried.status : "", totals };
}

export function addTotals(a, b) {
  const out = emptyTotals();
  for (const k of Object.keys(out)) out[k] = (a[k] || 0) + (b[k] || 0);
  return out;
}

// ---------- hash chain (one chain per company) ----------
function canon(fields) {
  return "v1\n" + fields.map((v) => String(v == null ? "" : v).replace(/\r\n/g, "\n")).join("\n");
}

export function dutyMaterial(row) {
  return canon([
    row.company_id, row.seq, row.id, row.user_id, row.person_name, row.status, row.server_ts, row.client_ts,
    row.ride_id, row.actor_user_id, row.actor_role, row.source, row.reason, row.vehicle, row.plate, row.prev_hash,
  ]);
}

export function tripMaterial(row) {
  return canon([
    row.company_id, row.seq, row.id, row.ride_id, row.kind, row.user_id, row.driver_name, row.vehicle, row.plate,
    row.passenger, row.pickup, row.dropoff, row.stops, row.trip_type, row.scheduled_time, row.service_date, row.stages,
    row.billed_hours, row.fare_cents, row.server_ts, row.actor_user_id, row.actor_role, row.prev_hash,
  ]);
}

export async function verifyRows(rows, material) {
  const problems = [];
  let prev = GENESIS;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const seq = Number(row.seq);
    if (seq !== i + 1) problems.push({ seq, error: "sequence" });
    if (row.prev_hash !== prev) problems.push({ seq, error: "prev_hash" });
    if ((await sha256Hex(material(row))) !== row.row_hash) problems.push({ seq, error: "row_hash" });
    prev = row.row_hash;
  }
  return { ok: problems.length === 0, checked: rows.length, problems };
}

// ---------- trips ----------
export function parseJson(text, fallback) {
  if (!text) return fallback;
  try {
    const value = JSON.parse(text);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

// Step times of a ride, from the timestamps the progress taps already store.
export function stagesFromRide(ride) {
  const out = [];
  const add = (stage, at) => { if (at != null && Number.isFinite(Number(at))) out.push({ stage, at: Number(at) }); };
  add("En route", ride.en_route_at);
  add("Arrived", ride.arrived_at);
  add("Picked up", ride.picked_up_at);
  add("Completed", ride.completed_at);
  return out;
}

// The stop log (planned stops, stops the driver added, Arrived / Departed taps) from ride_trip_log rows.
export function stopLogFromEntries(entries) {
  const bySeq = new Map((entries || []).map((e) => [e.seq, e]));
  const out = [];
  for (const e of entries || []) {
    if (e.kind === "stop") out.push({ kind: "stop", address: e.address || "", at: Number(e.created_at), source: e.source || "" });
    else if (e.kind === "arrived" || e.kind === "departed") {
      const ref = e.ref_seq != null ? bySeq.get(e.ref_seq) : null;
      out.push({ kind: e.kind, address: (ref && ref.address) || e.address || "", at: Number(e.created_at), source: e.source || "" });
    }
  }
  return out;
}

function minutes(ms) {
  return ms == null || !Number.isFinite(ms) ? null : Math.max(0, Math.round(ms / 60000));
}

// Wait = Arrived to Picked up. Trip = Picked up to Completed. Total = first step to Completed.
export function stageDurations(stages) {
  const at = {};
  for (const s of stages || []) if (s && s.stage && Number.isFinite(Number(s.at))) at[s.stage] = Number(s.at);
  const wait = at["Arrived"] != null && at["Picked up"] != null ? at["Picked up"] - at["Arrived"] : null;
  const trip = at["Picked up"] != null && at["Completed"] != null ? at["Completed"] - at["Picked up"] : null;
  const first = at["En route"] ?? at["Arrived"] ?? at["Picked up"];
  const total = first != null && at["Completed"] != null ? at["Completed"] - first : null;
  return { waitMin: minutes(wait), tripMin: minutes(trip), totalMin: minutes(total) };
}

// Per-stop dwell: Arrived to Departed for each address.
export function stopDwell(stopLog) {
  const open = new Map();
  const out = [];
  for (const e of stopLog || []) {
    if (e.kind === "arrived") open.set(e.address, e.at);
    if (e.kind === "departed" && open.has(e.address)) {
      out.push({ address: e.address, minutes: minutes(e.at - open.get(e.address)) });
      open.delete(e.address);
    }
  }
  return out;
}

export function mergeStops(planned, stopLog) {
  const out = [];
  const seen = new Set();
  for (const s of planned || []) if (typeof s === "string" && s.trim() && !seen.has(s)) { seen.add(s); out.push(s); }
  for (const e of stopLog || []) if (e.kind === "stop" && e.address && !seen.has(e.address)) { seen.add(e.address); out.push(e.address); }
  return out;
}

// One trip as the report shows it. `row` is a trip_snapshots row (kept: true) or a live ride (kept: false).
export function tripOut(row, { owner = true, kept = true } = {}) {
  const data = parseJson(row.stages, {});
  const stages = Array.isArray(data.stages) ? data.stages : [];
  const stopLog = Array.isArray(data.stopLog) ? data.stopLog : [];
  const stops = kept ? parseJson(row.stops, []) : mergeStops(parseJson(row.stops, []), stopLog);
  const out = {
    rideId: row.ride_id,
    kind: row.kind,
    seq: row.seq == null ? null : Number(row.seq),
    userId: row.user_id || "",
    driver: row.driver_name || "",
    vehicle: row.vehicle || "",
    plate: row.plate || "",
    passenger: row.passenger || "",
    pickup: row.pickup || "",
    dropoff: row.dropoff || "",
    stops: Array.isArray(stops) ? stops : [],
    tripType: row.trip_type || "",
    scheduledTime: row.scheduled_time || "",
    serviceDate: row.service_date || "",
    progress: data.progress || "",
    stages,
    stopLog,
    stopDwell: stopDwell(stopLog),
    ...stageDurations(stages),
    billedHours: row.billed_hours == null ? null : Number(row.billed_hours),
    recordedAt: row.server_ts == null ? null : Number(row.server_ts),
    kept,
  };
  if (owner) out.fareCents = row.fare_cents == null ? null : Number(row.fare_cents);
  return out;
}

// One entry per ride: the newest snapshot, with the earlier ones as history.
export function groupTrips(trips) {
  const byRide = new Map();
  for (const t of trips) {
    const list = byRide.get(t.rideId) || [];
    list.push(t);
    byRide.set(t.rideId, list);
  }
  const out = [];
  for (const list of byRide.values()) {
    list.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const last = list[list.length - 1];
    out.push({ ...last, history: list.map((t) => ({ kind: t.kind, at: t.recordedAt })) });
  }
  out.sort((a, b) => (a.serviceDate < b.serviceDate ? 1 : a.serviceDate > b.serviceDate ? -1 : (a.scheduledTime < b.scheduledTime ? 1 : a.scheduledTime > b.scheduledTime ? -1 : 0)));
  return out;
}

export function tripTotals(trips) {
  let completed = 0, cancelled = 0, stops = 0, waitMin = 0, tripMin = 0, billedHours = 0;
  for (const t of trips) {
    if (t.kind === "completed") completed++;
    if (t.kind === "cancelled") cancelled++;
    stops += t.stops.length;
    waitMin += t.waitMin || 0;
    tripMin += t.tripMin || 0;
    billedHours += t.billedHours || 0;
  }
  return { trips: trips.length, completed, cancelled, stops, waitMin, tripMin, billedHours };
}

// ---------- export files ----------
function csvCell(v) {
  let s = String(v == null ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
const csvRow = (cols) => cols.map(csvCell).join(",");

function escHtml(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const durMin = (ms) => Math.round(Number(ms || 0) / 60000);
const money = (cents) => (cents == null ? "" : (Number(cents) / 100).toFixed(2));
const stageText = (t) => t.stages.map((s) => s.stage + " " + formatEt(s.at)).join("; ");
const stopLogText = (t) => t.stopLog.map((e) => e.kind + " " + e.address + " " + formatEt(e.at)).join("; ");

export async function buildCsv(ctx) {
  const header = ["record_type", "person", "vehicle", "plate", "service_date", "status_or_kind", "start_utc", "end_utc", "start_et", "end_et", "minutes", "open", "through_midnight", "ride_id", "passenger", "pickup", "dropoff", "stops", "trip_type", "scheduled_time", "stage_times", "stop_log", "wait_min", "trip_min", "billed_hours", "fare", "actor", "source", "reason", "client_ts", "server_ts_utc", "seq", "row_hash"];
  const lines = [csvRow(header)];
  const meta = [
    ["timezone", TZ], ["from", ctx.from], ["to", ctx.to], ["window_days", String(TRIP_REPORT_WINDOW_DAYS)],
    ["person", ctx.personLabel || "all"], ["vehicle", ctx.vehicle || ""], ["plate", ctx.plate || ""], ["generated_at", new Date(ctx.generated).toISOString()],
    ["duty_chain", ctx.dutyChain.ok ? "ok" : "FAILED"], ["duty_chain_rows", String(ctx.dutyChain.checked)],
    ["trip_chain", ctx.tripChain.ok ? "ok" : "FAILED"], ["trip_chain_rows", String(ctx.tripChain.checked)],
    ["sha256_scope", "all bytes before the checksum row"],
    ["note", "Daily time record, not an electronic logging device. Hours are not recorded while the app is closed."],
  ];
  if (!ctx.dutyChain.ok) meta.push(["duty_chain_problems", JSON.stringify(ctx.dutyChain.problems)]);
  if (!ctx.tripChain.ok) meta.push(["trip_chain_problems", JSON.stringify(ctx.tripChain.problems)]);
  for (const [k, v] of meta) lines.push(csvRow(["meta", k, v]));
  const seen = new Set();
  for (const block of ctx.blocks) {
    for (const p of block.day.periods) {
      lines.push(csvRow(["period", block.name, p.vehicle || block.vehicle, p.plate || block.plate, block.date, p.status, new Date(p.start).toISOString(), new Date(p.end).toISOString(), formatEt(p.start), formatEt(p.end), String(durMin(p.ms)), block.day.open ? "open" : "closed", p.throughMidnight ? "yes" : ""]));
    }
    for (const e of block.day.events) {
      if (seen.has(e.seq)) continue;
      seen.add(e.seq);
      lines.push(csvRow(["event", e.person_name, e.vehicle, e.plate, block.date, e.status, "", "", "", "", "", "", "", e.ride_id, "", "", "", "", "", "", "", "", "", "", "", "", e.actor_role, e.source, e.reason, e.client_ts == null ? "" : new Date(Number(e.client_ts)).toISOString(), new Date(Number(e.server_ts)).toISOString(), String(e.seq), e.row_hash]));
    }
  }
  for (const t of ctx.trips) {
    lines.push(csvRow(["trip", t.driver_name, t.vehicle, t.plate, t.service_date, t.kind, "", "", "", "", "", "", "", t.ride_id, t.passenger, t.pickup, t.dropoff, t.stopsText, t.trip_type, t.scheduled_time, t.stageText, t.stopLogText, t.waitMin == null ? "" : String(t.waitMin), t.tripMin == null ? "" : String(t.tripMin), t.billed_hours == null ? "" : String(t.billed_hours), money(t.fare_cents), t.actor_role, "trip_snapshot", "", "", t.server_ts == null ? "" : new Date(Number(t.server_ts)).toISOString(), t.seq == null ? "" : String(t.seq), t.row_hash || ""]));
  }
  const payload = lines.join("\n") + "\n";
  const sha = await sha256Hex(payload);
  return { file: payload + "checksum," + sha + "\n", sha };
}

function chainText(c) {
  return c.ok ? "OK (" + c.checked + " rows)" : "FAILED at " + c.problems.map((p) => "seq " + p.seq + " " + p.error).join("; ");
}

export async function buildHtml(ctx) {
  const periodRows = [];
  const eventRows = [];
  const seen = new Set();
  for (const block of ctx.blocks) {
    for (const p of block.day.periods) {
      const note = p.throughMidnight ? " (through midnight, day left open, not an off-duty time)" : p.running ? " (through now)" : "";
      periodRows.push("<tr><td>" + escHtml(block.date) + "</td><td>" + escHtml(block.name) + "</td><td>" + escHtml(p.vehicle || block.vehicle) + "</td><td>" + escHtml(p.plate || block.plate) + "</td><td>" + escHtml(DUTY_LABELS[p.status] || p.status) + "</td><td>" + escHtml(formatEt(p.start)) + "</td><td>" + escHtml(formatEt(p.end)) + escHtml(note) + "</td><td>" + durMin(p.ms) + "</td><td>" + (block.day.open ? "OPEN" : "closed") + "</td></tr>");
    }
    for (const e of block.day.events) {
      if (seen.has(e.seq)) continue;
      seen.add(e.seq);
      eventRows.push("<tr><td>" + e.seq + "</td><td>" + escHtml(e.person_name) + "</td><td>" + escHtml(e.vehicle) + "</td><td>" + escHtml(e.plate) + "</td><td>" + escHtml(DUTY_LABELS[e.status] || e.status) + "</td><td>" + escHtml(formatEt(e.server_ts)) + "</td><td>" + escHtml(e.client_ts == null ? "" : formatEt(e.client_ts)) + "</td><td>" + escHtml(e.ride_id) + "</td><td>" + escHtml(e.actor_role) + "</td><td>" + escHtml(e.source) + "</td><td>" + escHtml(e.reason) + "</td><td><code>" + escHtml(e.row_hash) + "</code></td></tr>");
    }
  }
  const tripRows = ctx.trips.map((t) => "<tr><td>" + escHtml(t.service_date) + "</td><td>" + escHtml(t.kind) + "</td><td>" + escHtml(t.ride_id) + "</td><td>" + escHtml(t.driver_name) + "</td><td>" + escHtml(t.vehicle) + "</td><td>" + escHtml(t.plate) + "</td><td>" + escHtml(t.passenger) + "</td><td>" + escHtml(t.pickup) + "</td><td>" + escHtml(t.stopsText) + "</td><td>" + escHtml(t.dropoff) + "</td><td>" + escHtml(t.scheduled_time) + "</td><td>" + escHtml(t.stageText) + "</td><td>" + escHtml(t.stopLogText) + "</td><td>" + (t.waitMin == null ? "" : t.waitMin) + "</td><td>" + (t.tripMin == null ? "" : t.tripMin) + "</td><td>" + (t.billed_hours == null ? "" : escHtml(t.billed_hours)) + "</td><td>" + escHtml(money(t.fare_cents)) + "</td><td>" + escHtml(t.server_ts == null ? "not yet recorded" : formatEt(t.server_ts)) + "</td></tr>");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="only light">
<title>${escHtml(ctx.companyName)} trip report ${escHtml(ctx.from)} to ${escHtml(ctx.to)}</title>
<style>
  :root { color-scheme: only light; }
  body { margin: 24px; background: #fff; color: #111; font: 13px/1.4 Georgia, "Times New Roman", serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 22px 0 6px; }
  p { margin: 4px 0; }
  table { border-collapse: collapse; width: 100%; margin: 6px 0 12px; }
  th, td { border: 1px solid #ccc; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #f4f1e8; }
  code { font-size: 10px; word-break: break-all; }
  @page { margin: 0.6in; }
  @media print { body { margin: 0; } }
</style>
</head>
<body>
<h1>${escHtml(ctx.companyName)}: trip report and driver hours</h1>
<p>America/New_York. ${escHtml(ctx.from)} through ${escHtml(ctx.to)}. Person: ${escHtml(ctx.personLabel || "all")}. Vehicle: ${escHtml(ctx.vehicle || "any")}. Plate: ${escHtml(ctx.plate || "any")}.</p>
<p>Generated ${escHtml(formatEt(ctx.generated))}.</p>
<p>Duty hash chain: ${escHtml(chainText(ctx.dutyChain))}. Trip-record hash chain: ${escHtml(chainText(ctx.tripChain))}.</p>
<p>This file is print-ready HTML, not a PDF. Use the browser Print menu and choose Save as PDF.</p>
<p>This is a daily time record. It is not an electronic logging device and it does not record hours while the app is closed.</p>
<p>An open day has work time and no Off duty event that calendar day. Midnight does not close the day.</p>
<p>Trip rows are snapshots taken when a ride was assigned, completed, or cancelled. They remain if the live ride is later edited or deleted.</p>
<h2>Duty periods</h2>
<table><thead><tr><th>Date</th><th>Person</th><th>Vehicle</th><th>Plate</th><th>Status</th><th>Start</th><th>End</th><th>Minutes</th><th>Day</th></tr></thead><tbody>
${periodRows.join("") || '<tr><td colspan="9">No duty periods in this range.</td></tr>'}
</tbody></table>
<h2>Duty events</h2>
<table><thead><tr><th>Seq</th><th>Person</th><th>Vehicle</th><th>Plate</th><th>Status</th><th>Server time</th><th>Phone time</th><th>Ride</th><th>By</th><th>Source</th><th>Reason</th><th>Row hash</th></tr></thead><tbody>
${eventRows.join("") || '<tr><td colspan="12">No duty events in this range.</td></tr>'}
</tbody></table>
<h2>Trip records</h2>
<table><thead><tr><th>Service date</th><th>Kind</th><th>Ride</th><th>Driver</th><th>Vehicle</th><th>Plate</th><th>Passenger</th><th>Pickup</th><th>Stops</th><th>Drop-off</th><th>Scheduled</th><th>Step times</th><th>Stop log</th><th>Wait min</th><th>Trip min</th><th>Billed hours</th><th>Fare</th><th>Recorded</th></tr></thead><tbody>
${tripRows.join("") || '<tr><td colspan="18">No trip records in this range.</td></tr>'}
</tbody></table>
</body>
</html>
`;
  const sha = await sha256Hex(html);
  return { file: html + "<!-- sha256:" + sha + " -->\n", sha };
}

// Flattens a trip_snapshots row (or live ride row) with the text columns the export files use.
export function exportTripRow(row) {
  const t = tripOut(row, { owner: true, kept: row.kept !== false });
  return {
    ...row,
    stopsText: t.stops.join(" > "),
    stageText: stageText(t),
    stopLogText: stopLogText(t),
    waitMin: t.waitMin,
    tripMin: t.tripMin,
  };
}
