// HTTP handlers and D1 access for the owner trip report (migration 0025, app/trip-report.js).
// index.js passes its own auth and response helpers in `d` (authed, json, fail, isResponse, ownerOnly),
// so session, CSRF, billing-lock and company scoping stay the same as the rest of the app.
// Every query is scoped by company_id. A driver sees and writes only their own hours and trips.
import { parseStops } from "./trip-log.js";
import {
  TZ, GENESIS, DUTY_STATUSES, DUTY_LABELS, DRIVING_STEPS,
  isMissingReportSchema, sha256Hex, nyStartUtc, addDays, nyDate, eachDate, reportWindow, foldDay, addTotals,
  dutyMaterial, tripMaterial, verifyRows, parseJson, stagesFromRide, stopLogFromEntries, mergeStops,
  tripOut, groupTrips, tripTotals, buildCsv, buildHtml, exportTripRow,
} from "./trip-report.js";

const ID_RE = /^[0-9a-f-]{36}$/;
const SCHEMA_MISSING = "Database update needed before the trip report can record hours.";
const enc = new TextEncoder();

// ---------- people ----------
async function personFor(env, companyId, userId) {
  const row = await env.DB.prepare("SELECT name, vehicle, plate, deleted_at FROM drivers WHERE company_id = ? AND user_id = ?").bind(companyId, userId).first();
  if (row) return { name: row.name || "Driver", vehicle: row.vehicle || "", plate: row.plate || "", onRoster: !row.deleted_at, driver: true };
  return { name: "Owner", vehicle: "", plate: "", onRoster: false, driver: false };
}

async function roster(env, companyId) {
  const rows = await env.DB.prepare("SELECT user_id, name, vehicle, plate FROM drivers WHERE company_id = ? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE").bind(companyId).all();
  return rows.results || [];
}

// ---------- hash-chained inserts (one chain per company) ----------
async function insertChain(env, table, material, companyId, build) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    const prev = await env.DB.prepare("SELECT seq, row_hash FROM " + table + " WHERE company_id = ? ORDER BY seq DESC LIMIT 1").bind(companyId).first();
    const seq = prev ? Number(prev.seq) + 1 : 1;
    const row = build({ id: crypto.randomUUID(), company_id: companyId, seq, prev_hash: prev && prev.row_hash ? prev.row_hash : GENESIS });
    row.row_hash = await sha256Hex(material(row));
    const cols = Object.keys(row);
    try {
      await env.DB.prepare("INSERT INTO " + table + " (" + cols.join(", ") + ") VALUES (" + cols.map(() => "?").join(", ") + ")").bind(...cols.map((k) => (row[k] === undefined ? null : row[k]))).run();
      return row;
    } catch (error) {
      last = error;
      if (/UNIQUE/i.test(String(error && error.message)) && attempt < 4) continue;
      throw error;
    }
  }
  throw last;
}

function appendDuty(env, companyId, ev) {
  return insertChain(env, "duty_events", dutyMaterial, companyId, (base) => ({
    ...base, user_id: ev.userId, person_name: ev.name || "", status: ev.status, server_ts: ev.serverTs,
    client_ts: ev.clientTs ?? null, ride_id: ev.rideId || "", actor_user_id: ev.actorUserId,
    actor_role: ev.actorRole === "driver" ? "driver" : "owner", source: ev.source, reason: ev.reason || "",
    vehicle: ev.vehicle || "", plate: ev.plate || "",
  }));
}

function appendTrip(env, companyId, ev) {
  return insertChain(env, "trip_snapshots", tripMaterial, companyId, (base) => ({
    ...base, ride_id: ev.rideId, kind: ev.kind, user_id: ev.userId || "", driver_name: ev.driverName || "",
    vehicle: ev.vehicle || "", plate: ev.plate || "", passenger: ev.passenger || "", pickup: ev.pickup || "",
    dropoff: ev.dropoff || "", stops: ev.stops || "", trip_type: ev.tripType || "", scheduled_time: ev.scheduledTime || "",
    service_date: ev.serviceDate || "", stages: ev.stages || "", billed_hours: ev.billedHours ?? null,
    fare_cents: ev.fareCents ?? null, server_ts: ev.serverTs, actor_user_id: ev.actorUserId || "", actor_role: ev.actorRole || "",
  }));
}

async function latestDuty(env, companyId, userId) {
  return env.DB.prepare("SELECT * FROM duty_events WHERE company_id = ? AND user_id = ? ORDER BY seq DESC LIMIT 1").bind(companyId, userId).first();
}

// ---------- reading rides ----------
const LIVE_SELECT = `SELECT r.id AS ride_id, r.pickup_date, r.pickup_time, r.pickup, r.dropoff, r.stops_json, r.status, r.approval, r.progress,
  r.en_route_at, r.arrived_at, r.picked_up_at, r.completed_at, r.driver_user_id, r.fare_cents, r.trip_type, r.hours, r.updated_at,
  c.name AS client_name, drv.name AS driver_name, drv.vehicle AS driver_vehicle, drv.plate AS driver_plate
  FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
  LEFT JOIN drivers drv ON drv.user_id = r.driver_user_id AND drv.company_id = r.company_id`;

async function tripLogRows(env, companyId, rideId) {
  try {
    return (await env.DB.prepare("SELECT * FROM ride_trip_log WHERE company_id = ? AND ride_id = ? ORDER BY seq").bind(companyId, rideId).all()).results || [];
  } catch (error) {
    if (/no such table: ride_trip_log/i.test(String(error && error.message))) return [];
    throw error;
  }
}

function driverFields(ride) {
  return {
    userId: ride.driver_user_id || "",
    name: ride.driver_name || (ride.driver_user_id ? "Owner" : ""),
    vehicle: ride.driver_vehicle || "",
    plate: ride.driver_plate || "",
  };
}

// Writes the point-in-time record for a ride. Never throws: a missing table or a bad write must not fail
// the assignment, step or cancellation that caused it.
export async function snapshotRide(env, actor, rideId, kind) {
  try {
    const ride = await env.DB.prepare(LIVE_SELECT + " WHERE r.company_id = ? AND r.id = ?").bind(actor.companyId, rideId).first();
    if (!ride || ride.approval === "requested" || ride.approval === "declined") return null;
    const entries = await tripLogRows(env, actor.companyId, rideId);
    const stopLog = stopLogFromEntries(entries);
    const stages = JSON.stringify({ progress: ride.progress || "", stages: stagesFromRide(ride), stopLog });
    const who = driverFields(ride);
    if (kind === "assigned" && !who.userId) return null;
    const last = await env.DB.prepare("SELECT kind, user_id, stages FROM trip_snapshots WHERE company_id = ? AND ride_id = ? ORDER BY seq DESC LIMIT 1").bind(actor.companyId, rideId).first();
    if (last && last.kind === kind && last.user_id === who.userId && last.stages === stages) return null;
    return await appendTrip(env, actor.companyId, {
      rideId, kind, userId: who.userId, driverName: who.name, vehicle: who.vehicle, plate: who.plate,
      passenger: ride.client_name || "", pickup: ride.pickup || "", dropoff: ride.dropoff || "",
      stops: JSON.stringify(mergeStops(parseStops(ride.stops_json), stopLog)), tripType: ride.trip_type || "",
      scheduledTime: [ride.pickup_date, ride.pickup_time].filter(Boolean).join(" "), serviceDate: ride.pickup_date || "",
      stages, billedHours: ride.hours ?? null, fareCents: ride.fare_cents ?? null, serverTs: Date.now(),
      actorUserId: actor.userId, actorRole: actor.role === "driver" ? "driver" : "owner",
    });
  } catch (error) {
    if (!isMissingReportSchema(error)) console.log(JSON.stringify({ level: "error", msg: "trip snapshot", name: error instanceof Error ? error.name : "Error" }));
    return null;
  }
}

// Called after a progress step is saved. En route and Picked up start the driver's driving time;
// Completed writes the trip record. Never fails the step.
export async function recordRideStep(env, actor, ride, step, undo) {
  if (undo) return;
  try {
    if (DRIVING_STEPS.has(step)) {
      const userId = ride.driver_user_id || actor.userId;
      const latest = await latestDuty(env, actor.companyId, userId);
      if (!(latest && latest.status === "driving")) {
        const who = await personFor(env, actor.companyId, userId);
        await appendDuty(env, actor.companyId, {
          userId, name: who.name, status: "driving", serverTs: Date.now(), clientTs: null, rideId: ride.id,
          actorUserId: actor.userId, actorRole: actor.role, source: "ride_progress", reason: "", vehicle: who.vehicle, plate: who.plate,
        });
      }
    }
  } catch (error) {
    if (!isMissingReportSchema(error)) console.log(JSON.stringify({ level: "error", msg: "duty step", name: error instanceof Error ? error.name : "Error" }));
  }
  if (step === "Completed") await snapshotRide(env, actor, ride.id, "completed");
}

// ---------- duty (hours) ----------
async function daySummary(env, companyId, userId, nowMs) {
  const date = nyDate(nowMs);
  const start = nyStartUtc(date);
  const end = nyStartUtc(addDays(date, 1));
  const carried = await env.DB.prepare("SELECT * FROM duty_events WHERE company_id = ? AND user_id = ? AND server_ts < ? ORDER BY seq DESC LIMIT 1").bind(companyId, userId, start).first();
  const inDay = (await env.DB.prepare("SELECT * FROM duty_events WHERE company_id = ? AND user_id = ? AND server_ts >= ? AND server_ts < ? ORDER BY seq").bind(companyId, userId, start, end).all()).results || [];
  const day = foldDay([...(carried ? [carried] : []), ...inDay], date, nowMs);
  const last = inDay.length ? inDay[inDay.length - 1] : carried;
  return { date, day, last, recorded: !!last };
}

function periodJson(p) {
  return { status: p.status, label: DUTY_LABELS[p.status] || p.status, start: p.start, end: p.end, ms: p.ms, vehicle: p.vehicle, plate: p.plate, running: !!p.running, throughMidnight: !!p.throughMidnight };
}

function eventJson(e) {
  return {
    seq: Number(e.seq), userId: e.user_id, name: e.person_name, status: e.status, label: DUTY_LABELS[e.status] || e.status,
    at: Number(e.server_ts), clientAt: e.client_ts == null ? null : Number(e.client_ts), rideId: e.ride_id || "",
    source: e.source, byOwner: e.actor_role === "owner", reason: e.reason || "", vehicle: e.vehicle || "", plate: e.plate || "",
  };
}

async function dutyJson(env, user, userId, nowMs, extra = {}) {
  const who = await personFor(env, user.companyId, userId);
  const s = await daySummary(env, user.companyId, userId, nowMs);
  return {
    ok: true, userId, name: who.name, vehicle: who.vehicle, plate: who.plate, timezone: TZ,
    status: s.last ? s.last.status : "off_duty", recorded: s.recorded, since: s.last ? Number(s.last.server_ts) : null,
    date: s.date, open: s.day.open, totals: s.day.totals, periods: s.day.periods.map(periodJson), events: s.day.events.map(eventJson), ...extra,
  };
}

export async function dutyMine(request, env, d) {
  const user = await d.authed(request, env, false);
  if (d.isResponse(user)) return user;
  try {
    return d.json(await dutyJson(env, user, user.userId, Date.now()));
  } catch (error) {
    if (isMissingReportSchema(error)) return d.json({ ok: true, schemaMissing: true, status: "off_duty", recorded: false, totals: { on_duty: 0, driving: 0, on_break: 0, off_duty: 0, total: 0 }, periods: [], events: [], timezone: TZ });
    throw error;
  }
}

function cleanClientTs(value) {
  if (value == null || value === "") return null;
  const t = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(t) ? Math.round(t) : undefined;
}

export async function dutyTap(request, env, d) {
  const user = await d.authed(request, env, true);
  if (d.isResponse(user)) return user;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return d.fail(400, "Bad request.");
  if (!DUTY_STATUSES.includes(body.status)) return d.fail(400, "Choose On duty, Driving, On break or Off duty.");
  const clientTs = cleanClientTs(body.clientAt);
  if (clientTs === undefined) return d.fail(400, "Bad time.");
  try {
    let rideId = "";
    if (body.rideId) {
      if (typeof body.rideId !== "string" || !ID_RE.test(body.rideId)) return d.fail(400, "Bad request.");
      const ride = user.role === "driver"
        ? await env.DB.prepare("SELECT id FROM rides WHERE company_id = ? AND id = ? AND driver_user_id = ?").bind(user.companyId, body.rideId, user.userId).first()
        : await env.DB.prepare("SELECT id FROM rides WHERE company_id = ? AND id = ?").bind(user.companyId, body.rideId).first();
      if (!ride) return d.fail(404, "Ride not found.");
      rideId = ride.id;
    }
    const latest = await latestDuty(env, user.companyId, user.userId);
    if (latest && latest.status === body.status) return d.json(await dutyJson(env, user, user.userId, Date.now(), { unchanged: true }));
    const who = await personFor(env, user.companyId, user.userId);
    await appendDuty(env, user.companyId, {
      userId: user.userId, name: who.name, status: body.status, serverTs: Date.now(), clientTs, rideId,
      actorUserId: user.userId, actorRole: user.role, source: "driver_tap", reason: "", vehicle: who.vehicle, plate: who.plate,
    });
    return d.json(await dutyJson(env, user, user.userId, Date.now()));
  } catch (error) {
    if (isMissingReportSchema(error)) return d.fail(409, SCHEMA_MISSING);
    throw error;
  }
}

// Owner adds a new line with a reason. It never changes or deletes an earlier tap.
export async function dutyCorrect(request, env, d) {
  const user = await d.authed(request, env, true);
  if (d.isResponse(user)) return user;
  const denied = d.ownerOnly(user);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return d.fail(400, "Bad request.");
  const reason = String(body.reason == null ? "" : body.reason).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!reason || reason.length > 500) return d.fail(400, "A reason is required (up to 500 characters).");
  if (!DUTY_STATUSES.includes(body.status)) return d.fail(400, "Choose On duty, Driving, On break or Off duty.");
  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!ID_RE.test(userId)) return d.fail(400, "Choose the driver.");
  try {
    const member = await env.DB.prepare("SELECT 1 AS ok FROM memberships WHERE company_id = ? AND user_id = ?").bind(user.companyId, userId).first();
    if (!member) return d.fail(404, "That person is not in this company.");
    const who = await personFor(env, user.companyId, userId);
    const row = await appendDuty(env, user.companyId, {
      userId, name: who.name, status: body.status, serverTs: Date.now(), clientTs: null, rideId: "",
      actorUserId: user.userId, actorRole: "owner", source: "owner_correction", reason, vehicle: who.vehicle, plate: who.plate,
    });
    return d.json({ ok: true, event: eventJson(row) }, 201);
  } catch (error) {
    if (isMissingReportSchema(error)) return d.fail(409, SCHEMA_MISSING);
    throw error;
  }
}

// ---------- report ----------
function parseFilters(url, user) {
  const q = url.searchParams;
  const driver = user.role === "driver" ? user.userId : (q.get("driver") || "");
  return {
    from: q.get("from") || "", to: q.get("to") || "",
    driver: ID_RE.test(driver) ? driver : "", badDriver: !!driver && !ID_RE.test(driver),
    vehicle: String(q.get("vehicle") || "").trim().slice(0, 40).toLowerCase(),
    plate: String(q.get("plate") || "").trim().slice(0, 12).toLowerCase(),
  };
}

const matches = (row, f) =>
  (!f.vehicle || String(row.vehicle || "").trim().toLowerCase() === f.vehicle) && (!f.plate || String(row.plate || "").trim().toLowerCase() === f.plate);

async function loadDuty(env, companyId, win, f) {
  const start = nyStartUtc(win.from);
  const end = nyStartUtc(addDays(win.to, 1));
  const who = f.driver ? " AND e.user_id = ?" : "";
  const binds = [companyId, end, start, companyId, start];
  const sql = `SELECT * FROM duty_events e WHERE e.company_id = ? AND e.server_ts < ?${who}
    AND (e.server_ts >= ? OR e.seq = (SELECT MAX(x.seq) FROM duty_events x WHERE x.company_id = ? AND x.user_id = e.user_id AND x.server_ts < ?)) ORDER BY e.seq`;
  if (f.driver) binds.splice(2, 0, f.driver);
  return (await env.DB.prepare(sql).bind(...binds).all()).results || [];
}

async function loadTrips(env, companyId, win, f) {
  let schemaMissing = false;
  let snaps = [];
  try {
    const sql = "SELECT * FROM trip_snapshots WHERE company_id = ? AND service_date >= ? AND service_date <= ?" + (f.driver ? " AND user_id = ?" : "") + " ORDER BY seq";
    const binds = f.driver ? [companyId, win.from, win.to, f.driver] : [companyId, win.from, win.to];
    snaps = ((await env.DB.prepare(sql).bind(...binds).all()).results || []).map((r) => ({ ...r, kept: true }));
  } catch (error) {
    if (!isMissingReportSchema(error)) throw error;
    schemaMissing = true;
  }
  // Live rides with no record yet (made before the table existed, or not assigned a driver).
  const liveSql = LIVE_SELECT + ` WHERE r.company_id = ? AND r.pickup_date >= ? AND r.pickup_date <= ? AND r.approval NOT IN ('requested', 'declined')`
    + (f.driver ? " AND r.driver_user_id = ?" : "")
    + (schemaMissing ? "" : " AND NOT EXISTS (SELECT 1 FROM trip_snapshots s WHERE s.company_id = r.company_id AND s.ride_id = r.id)");
  const liveBinds = f.driver ? [companyId, win.from, win.to, f.driver] : [companyId, win.from, win.to];
  const liveRides = (await env.DB.prepare(liveSql).bind(...liveBinds).all()).results || [];
  const logs = new Map();
  if (liveRides.length) {
    try {
      const rows = (await env.DB.prepare(
        "SELECT l.* FROM ride_trip_log l JOIN rides r ON r.id = l.ride_id AND r.company_id = l.company_id WHERE l.company_id = ? AND r.pickup_date >= ? AND r.pickup_date <= ? ORDER BY l.ride_id, l.seq"
      ).bind(companyId, win.from, win.to).all()).results || [];
      for (const r of rows) logs.set(r.ride_id, [...(logs.get(r.ride_id) || []), r]);
    } catch (error) {
      if (!/no such table: ride_trip_log/i.test(String(error && error.message))) throw error;
    }
  }
  const live = liveRides.map((ride) => {
    const who = driverFields(ride);
    const stopLog = stopLogFromEntries(logs.get(ride.ride_id) || []);
    return {
      ride_id: ride.ride_id, kind: ride.status === "completed" ? "completed" : ride.status === "cancelled" ? "cancelled" : "scheduled",
      seq: null, user_id: who.userId, driver_name: who.name, vehicle: who.vehicle, plate: who.plate, passenger: ride.client_name || "",
      pickup: ride.pickup || "", dropoff: ride.dropoff || "", stops: JSON.stringify(parseStops(ride.stops_json)), trip_type: ride.trip_type || "",
      scheduled_time: [ride.pickup_date, ride.pickup_time].filter(Boolean).join(" "), service_date: ride.pickup_date || "",
      stages: JSON.stringify({ progress: ride.progress || "", stages: stagesFromRide(ride), stopLog }),
      billed_hours: ride.hours ?? null, fare_cents: ride.fare_cents ?? null, server_ts: null, actor_role: "", row_hash: "", kept: false,
    };
  });
  return { rows: [...snaps, ...live].filter((r) => matches(r, f)), schemaMissing };
}

export async function chainStatus(env, companyId) {
  const duty = (await env.DB.prepare("SELECT * FROM duty_events WHERE company_id = ? ORDER BY seq").bind(companyId).all()).results || [];
  const trips = (await env.DB.prepare("SELECT * FROM trip_snapshots WHERE company_id = ? ORDER BY seq").bind(companyId).all()).results || [];
  return { duty: await verifyRows(duty, dutyMaterial), trips: await verifyRows(trips, tripMaterial) };
}

async function buildBlocks(env, user, win, f, nowMs) {
  let events = [];
  try {
    events = await loadDuty(env, user.companyId, win, f);
  } catch (error) {
    if (!isMissingReportSchema(error)) throw error;
  }
  const people = new Map();
  const add = (id, name, vehicle, plate, onRoster) => {
    if (!people.has(id)) people.set(id, { userId: id, name: name || "Owner", vehicle: vehicle || "", plate: plate || "", onRoster: !!onRoster });
  };
  if (user.role === "driver") {
    const me = await personFor(env, user.companyId, user.userId);
    add(user.userId, me.name, me.vehicle, me.plate, true);
  } else {
    for (const r of await roster(env, user.companyId)) if (!f.driver || f.driver === r.user_id) add(r.user_id, r.name, r.vehicle, r.plate, true);
    if (user.accountKind === "individual" && (!f.driver || f.driver === user.userId)) add(user.userId, "Owner", "", "", true);
  }
  for (const e of events) if (!people.has(e.user_id)) add(e.user_id, e.person_name, e.vehicle, e.plate, false);
  const days = eachDate(win.from, win.to);
  const blocks = [];
  for (const person of people.values()) {
    const mine = events.filter((e) => e.user_id === person.userId && matches(e, f));
    for (const date of days) {
      const day = foldDay(mine, date, nowMs);
      blocks.push({ person, name: person.name, vehicle: person.vehicle, plate: person.plate, date, day });
    }
  }
  return { blocks, people: [...people.values()] };
}

export async function tripReport(request, env, d) {
  const user = await d.authed(request, env, false);
  if (d.isResponse(user)) return user;
  const url = new URL(request.url);
  const f = parseFilters(url, user);
  if (f.badDriver) return d.fail(400, "Choose a driver from the list.");
  const nowMs = Date.now();
  const win = reportWindow(nyDate(nowMs), f.from, f.to);
  const owner = user.role === "owner";
  const { blocks, people } = await buildBlocks(env, user, win, f, nowMs);
  const { rows, schemaMissing } = await loadTrips(env, user.companyId, win, f);
  const trips = groupTrips(rows.map((r) => tripOut(r, { owner, kept: r.kept })));
  const perPerson = people.map((p) => {
    const mine = blocks.filter((b) => b.person.userId === p.userId);
    const days = mine.filter((b) => b.day.periods.length || b.day.events.length).map((b) => ({
      date: b.date, open: b.day.open, totals: b.day.totals, periods: b.day.periods.map(periodJson), events: b.day.events.map(eventJson),
    })).reverse();
    let totals = { on_duty: 0, driving: 0, on_break: 0, off_duty: 0, total: 0 };
    for (const b of mine) totals = addTotals(totals, b.day.totals);
    return { userId: p.userId, name: p.name, vehicle: p.vehicle, plate: p.plate, onRoster: p.onRoster, totals, openDays: mine.filter((b) => b.day.open).length, days };
  }).filter((p) => p.onRoster || p.days.length);
  const out = {
    ok: true, timezone: TZ, role: user.role, window: win, schemaMissing,
    filters: { driver: f.driver, vehicle: f.vehicle, plate: f.plate },
    people: perPerson, trips, totals: tripTotals(trips),
    drivers: owner ? (await roster(env, user.companyId)).map((r) => ({ userId: r.user_id, name: r.name, vehicle: r.vehicle, plate: r.plate })) : [],
  };
  if (owner && url.searchParams.get("verify") === "1") {
    try {
      out.chain = await chainStatus(env, user.companyId);
    } catch (error) {
      if (!isMissingReportSchema(error)) throw error;
      out.chain = null;
    }
  }
  return d.json(out);
}

export async function tripReportExport(request, env, d) {
  const user = await d.authed(request, env, true);
  if (d.isResponse(user)) return user;
  const denied = d.ownerOnly(user);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return d.fail(400, "Bad request.");
  const format = body.format === "html" ? "html" : body.format === "csv" ? "csv" : "";
  if (!format) return d.fail(400, "Choose CSV or HTML.");
  const driver = typeof body.driver === "string" && body.driver ? body.driver : "";
  if (driver && !ID_RE.test(driver)) return d.fail(400, "Choose a driver from the list.");
  const f = {
    from: String(body.from || ""), to: String(body.to || ""), driver,
    vehicle: String(body.vehicle || "").trim().slice(0, 40).toLowerCase(), plate: String(body.plate || "").trim().slice(0, 12).toLowerCase(),
  };
  const nowMs = Date.now();
  const win = reportWindow(nyDate(nowMs), f.from, f.to);
  let chains;
  try {
    chains = await chainStatus(env, user.companyId);
  } catch (error) {
    if (isMissingReportSchema(error)) return d.fail(409, SCHEMA_MISSING);
    throw error;
  }
  const { blocks, people } = await buildBlocks(env, user, win, f, nowMs);
  const { rows } = await loadTrips(env, user.companyId, win, f);
  const personLabel = driver ? (people.find((p) => p.userId === driver) || {}).name || "driver" : "";
  const ctx = {
    companyName: user.companyName || "Nudge", from: win.from, to: win.to, personLabel, vehicle: body.vehicle ? String(body.vehicle).trim() : "", plate: body.plate ? String(body.plate).trim() : "",
    generated: nowMs, dutyChain: chains.duty, tripChain: chains.trips,
    blocks: blocks.filter((b) => b.day.periods.length || b.day.events.length), trips: rows.map(exportTripRow),
  };
  const built = format === "csv" ? await buildCsv(ctx) : await buildHtml(ctx);
  const chainOk = chains.duty.ok && chains.trips.ok;
  const byteLength = enc.encode(built.file).length;
  await env.DB.prepare(
    "INSERT INTO trip_report_exports (id, company_id, created_at, actor_user_id, date_from, date_to, driver_user_id, vehicle, plate, format, sha256, chain_ok, byte_length) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), user.companyId, nowMs, user.userId, win.from, win.to, driver, f.vehicle, f.plate, format, built.sha, chainOk ? 1 : 0, byteLength).run();
  return new Response(built.file, {
    status: 200,
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
      "Content-Disposition": 'attachment; filename="trip-report-' + win.from + "_" + win.to + (format === "csv" ? ".csv" : ".html") + '"',
      "X-Content-SHA256": built.sha,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

