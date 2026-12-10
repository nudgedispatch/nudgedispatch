// Concierge booking, phase 1 part B (Dec 10, 2026): company search and compare, sending a request, the owner's
// inbox (Accept / Decline), the 15-minute reply window, and turning an accepted request into a normal ride.
//
// A request lives in cb_requests until the company accepts. Accept is a conditional claim (status 'sent' and still
// inside the reply window), then the client and an approved ride are written; if the ride insert fails, the claim is
// put back. The price the concierge saw is recomputed here from the company's own rate sheet; any price a browser
// sends is ignored. On accept that estimate becomes the ride's fare (locked). Trips with stops have no automatic
// estimate, so the owner types the price on accept.
//
// deps: functions from app/index.js (CB_DEPS).

import { CB_STATUS_LABELS, searchCompanies, readConciergeTrip, acceptanceRate, milesBetween, sourceTag, shortName } from "./concierge.js";
import { requireConcierge, loadCbSettings, cbReady, geocode, planAllows, CB_NOT_READY } from "./concierge-api.js";
import { pickupWhen, pickupArea, vapidConfigured } from "./push.js";
import { stopsToStored } from "./stops.js";
import { formatCents } from "./quote-engine.js";
import { vehiclesForPassengers, vehicleClassOf } from "./airport-booking.js";

const OPEN = ["sent", "accepted"];
const RETRY = ["declined", "expired", "returned"];
const DAY = 24 * 60 * 60 * 1e3;
const MAX_QUOTED = 15;
const MAX_VEHICLES = 4;

// Requests whose reply window passed become 'expired'. Run on every read and accept, and by the 5-minute cron.
export async function expireDue(env, now = Date.now()) {
  const r = await env.DB.prepare("UPDATE cb_requests SET status = 'expired', decided_at = reply_by, updated_at = ? WHERE status = 'sent' AND reply_by <= ?").bind(now, now).run();
  return r.meta.changes || 0;
}
export async function runCbExpiry(env) {
  if (!(await cbReady(env))) return { ready: false };
  return { ready: true, expired: await expireDue(env) };
}

function parseJson(text, fallback) {
  try { return JSON.parse(text || ""); } catch { return fallback; }
}
function rootOf(row) {
  return row.parent_id || row.id;
}

// Where the trip starts: the hotel's own point when the pickup is the hotel, otherwise a geocode.
async function pickupPoint(env, request, deps, who, pickup) {
  const p = pickup.toLowerCase().replace(/\s+/g, " ").trim();
  const addr = String(who.hotel_address || "").toLowerCase().replace(/\s+/g, " ").trim();
  const name = String(who.hotel_name || "").toLowerCase().trim();
  if (Number.isFinite(who.hotel_lat) && Number.isFinite(who.hotel_lng) && ((addr && p === addr) || (name && p.startsWith(name)))) {
    return { lat: who.hotel_lat, lng: who.hotel_lng };
  }
  return geocode(env, request, deps, pickup, "cb:" + who.hotel_id);
}

// Companies that tried this trip already and said no (or let it lapse) are left off the next search.
async function chainInfo(env, who, parentId) {
  if (!parentId) return { root: null, skip: [], open: false };
  const parent = await env.DB.prepare("SELECT id, parent_id, concierge_id FROM cb_requests WHERE id = ?").bind(parentId).first();
  if (!parent || parent.concierge_id !== who.concierge_id) return { error: "That earlier request was not found." };
  const root = rootOf(parent);
  const rows = (await env.DB.prepare("SELECT id, company_id, status, guest_phone FROM cb_requests WHERE (id = ? OR parent_id = ?) AND concierge_id = ?").bind(root, root, who.concierge_id).all()).results || [];
  const first = rows.find((r) => r.id === root);
  return {
    root,
    phone: first ? first.guest_phone || "" : "",
    skip: rows.filter((r) => r.status === "declined" || r.status === "expired").map((r) => r.company_id),
    open: rows.some((r) => OPEN.includes(r.status)),
  };
}

async function acceptanceFor(env, ids, now) {
  if (!ids.length) return new Map();
  const marks = ids.map(() => "?").join(",");
  const rows = (await env.DB.prepare(
    `SELECT company_id, SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS acc,
            SUM(CASE WHEN status IN ('accepted', 'declined', 'expired') THEN 1 ELSE 0 END) AS dec
     FROM cb_requests WHERE company_id IN (${marks}) AND sent_at > ? GROUP BY company_id`
  ).bind(...ids, now - 90 * DAY).all()).results || [];
  return new Map(rows.map((r) => [r.company_id, acceptanceRate(r.acc, r.dec)]));
}

// Companies that can be asked at all: opted in, have a base point, and their booking page is open (plan gate stub).
async function nearbyCompanies(env, deps, point, settings, onlyId) {
  const box = settings.maxMiles / 50;
  const sql = `SELECT cs.company_id, cs.base_lat, cs.base_lng, cs.service_miles, cs.show_drivers, c.name, s.business_name, s.logo_data_url
     FROM cb_company_settings cs JOIN companies c ON c.id = cs.company_id LEFT JOIN invoice_settings s ON s.company_id = c.id
     WHERE cs.accept_bookings = 1 AND c.status = 'active' AND cs.base_lat IS NOT NULL AND cs.base_lng IS NOT NULL
       AND cs.base_lat BETWEEN ? AND ? AND cs.base_lng BETWEEN ? AND ?${onlyId ? " AND cs.company_id = ?" : ""} LIMIT 200`;
  const binds = [point.lat - box, point.lat + box, point.lng - box * 1.4, point.lng + box * 1.4];
  if (onlyId) binds.push(onlyId);
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  const out = [];
  for (const r of rows) {
    const miles = milesBetween(point, { lat: r.base_lat, lng: r.base_lng });
    if (!(miles <= settings.maxMiles && miles <= (Number(r.service_miles) || settings.maxMiles))) continue;
    out.push({ id: r.company_id, name: r.business_name || r.name || "Ride company", logo: r.logo_data_url || "", miles: Math.round(miles * 10) / 10, serviceMiles: Number(r.service_miles) || settings.maxMiles, showDrivers: !!r.show_drivers });
  }
  out.sort((a, b) => a.miles - b.miles);
  const open = [];
  for (const c of out) {
    if (open.length >= MAX_QUOTED) break;
    if (!planAllows(null, settings)) continue;
    if (!(await deps.cbCompanyOpen(env, c.id))) continue;
    open.push(c);
  }
  return open;
}

// Every vehicle this company offers that seats the party (and matches the chosen type), priced from its own sheet.
async function quoteCompany(env, request, deps, companyId, trip) {
  const saved = await deps.loadRateSheet(env, companyId);
  if (!(saved && saved.enabled && saved.sheet)) return { vehicles: [] };
  const settings = await deps.loadBookingSettings(env, companyId);
  const classes = await deps.fleetClassSet(env, companyId);
  let list = vehiclesForPassengers(deps.offeredVehicles(saved.sheet, classes, settings.capacities), trip.passengers, settings.capacities);
  if (trip.vehicleClass !== "any") list = list.filter((v) => vehicleClassOf(v.name) === trip.vehicleClass);
  list = list.slice(0, MAX_VEHICLES);
  const vehicles = [];
  for (const v of list) {
    const row = { id: v.id, name: v.name, vehicleClass: vehicleClassOf(v.name), seats: v.seats ?? null, estimateCents: null, estimate: "", basis: "", quote: null };
    if (!trip.stops.length) {
      const t = deps.readTrip({ tripType: "one-way", vehicle: v.id, pickup: trip.pickup, dropoff: trip.dropoff, passengers: trip.passengers }, saved.sheet);
      const q = await deps.quoteTrip(env, request, companyId, saved.sheet, t, true);
      if (!(q && q.available)) continue;
      row.estimateCents = q.totalCents;
      row.estimate = formatCents(q.totalCents);
      row.basis = q.label || "";
      row.quote = q;
    }
    vehicles.push(row);
  }
  vehicles.sort((a, b) => (a.estimateCents ?? Infinity) - (b.estimateCents ?? Infinity));
  return { vehicles };
}

function publicVehicle(v) {
  return { id: v.id, name: v.name, vehicleClass: v.vehicleClass, seats: v.seats, estimateCents: v.estimateCents, estimate: v.estimate, basis: v.basis };
}

function initials(name) {
  return String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "N";
}

// POST /api/concierge/search  { ...trip, parentId? } -> up to five companies with an estimate each.
export async function cbSearch(request, env, deps) {
  const who = await requireConcierge(request, env, deps, true);
  if (deps.isResponse(who)) return who;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const parsed = readConciergeTrip(body, deps.todayIso());
  if (parsed.error) return deps.fail(400, parsed.error);
  const trip = parsed.trip;
  if (!(await deps.limitHit(env, "cbsearch:" + who.concierge_id, 60, 60 * 60 * 1e3))) return deps.fail(429, "Too many searches. Wait a few minutes and try again.");
  await expireDue(env);
  const chain = await chainInfo(env, who, deps.str(body.parentId, 36));
  if (chain.error) return deps.fail(404, chain.error);
  if (chain.open) return deps.fail(409, "This trip is already with a company. Wait for their reply or cancel it first.");
  const settings = await loadCbSettings(env);
  const point = await pickupPoint(env, request, deps, who, trip.pickup);
  if (!point) return deps.fail(400, "We couldn't find that pickup on the map. Check the address and try again.");
  const now = Date.now();
  const near = (await nearbyCompanies(env, deps, point, settings)).filter((c) => !chain.skip.includes(c.id));
  const acc = await acceptanceFor(env, near.map((c) => c.id), now);
  const priced = [];
  for (const c of near) {
    const q = await quoteCompany(env, request, deps, c.id, trip);
    if (!q.vehicles.length) continue;
    priced.push({ ...c, acceptance: acc.get(c.id) ?? null, vehicles: q.vehicles, estimateCents: q.vehicles[0].estimateCents });
  }
  const result = searchCompanies(priced, settings, []);
  const extra = deps.cbSearchExtras ? await deps.cbSearchExtras(env, who, result.shown) : new Map();
  return deps.json({
    ok: true,
    radius: result.radius,
    widened: result.widened,
    found: result.found,
    hidden: result.hidden,
    none: result.none,
    skipped: chain.skip.length,
    stops: trip.stops.length > 0,
    replyMinutes: settings.replyMinutes,
    trip: { guestName: trip.guestName, pickup: trip.pickup, dropoff: trip.dropoff, stops: trip.stops, date: trip.date, time: trip.time, when: pickupWhen(trip.date, trip.time), passengers: trip.passengers, bags: trip.bags, flight: trip.flight, vehicleClass: trip.vehicleClass },
    companies: result.shown.map((c) => ({
      id: c.id,
      name: c.name,
      initials: initials(c.name),
      logo: c.logo.length <= 60000 ? c.logo : "",
      miles: c.miles,
      acceptance: c.acceptance,
      vehicles: c.vehicles.map(publicVehicle),
      ...(extra.get(c.id) || {}),
    })),
  });
}

// POST /api/concierge/requests  { ...trip, companyId, vehicleId, driverId?, parentId? }
export async function cbSend(request, env, deps) {
  const who = await requireConcierge(request, env, deps, true);
  if (deps.isResponse(who)) return who;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const parsed = readConciergeTrip(body, deps.todayIso());
  if (parsed.error) return deps.fail(400, parsed.error);
  const trip = parsed.trip;
  const companyId = deps.str(body.companyId, 36);
  const vehicleId = deps.str(body.vehicleId, 40);
  if (!companyId || !vehicleId) return deps.fail(400, "Choose a company and a vehicle.");
  if (!(await deps.limitHit(env, "cbsend:" + who.concierge_id, 30, 60 * 60 * 1e3))) return deps.fail(429, "Too many requests. Wait a few minutes and try again.");
  await expireDue(env);
  const chain = await chainInfo(env, who, deps.str(body.parentId, 36));
  if (chain.error) return deps.fail(404, chain.error);
  if (chain.open) return deps.fail(409, "This trip is already with a company. Wait for their reply or cancel it first.");
  if (chain.skip.includes(companyId)) return deps.fail(409, "That company already passed on this trip. Choose another company.");
  // Sending the same trip on keeps the guest's phone from the first request (it is never sent back to the browser).
  if (chain.root && !trip.guestPhone && body.keepPhone === true) trip.guestPhone = chain.phone;
  const settings = await loadCbSettings(env);
  const point = await pickupPoint(env, request, deps, who, trip.pickup);
  if (!point) return deps.fail(400, "We couldn't find that pickup on the map. Check the address and try again.");
  const company = (await nearbyCompanies(env, deps, point, settings, companyId))[0];
  if (!company) return deps.fail(409, "That company can't take concierge rides for this pickup right now. Choose another company.");
  const q = await quoteCompany(env, request, deps, companyId, trip);
  const vehicle = q.vehicles.find((v) => v.id === vehicleId);
  if (!vehicle) return deps.fail(409, "That vehicle is not available for this trip. Search again.");
  let driverId = null;
  if (body.driverId) {
    if (!deps.cbCheckDriver) return deps.fail(400, "Choosing a driver is not available yet.");
    const check = await deps.cbCheckDriver(env, companyId, deps.str(body.driverId, 36), company);
    if (check.error) return deps.fail(409, check.error);
    driverId = check.driverId;
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const stored = { ...trip, guestPhone: undefined };
  await env.DB.prepare(
    `INSERT INTO cb_requests (id, parent_id, concierge_id, hotel_id, company_id, status, trip_json, guest_name, guest_phone, pickup_date, pickup_time,
       vehicle_id, vehicle_name, estimate_cents, estimate_json, requested_driver_id, busy_mode, reply_by, sent_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, chain.root, who.concierge_id, who.hotel_id, companyId, JSON.stringify(stored), trip.guestName, trip.guestPhone || "", trip.date, trip.time,
    vehicle.id, vehicle.name, vehicle.estimateCents, vehicle.quote ? deps.bookingQuoteJson(vehicle.quote, now) : null, driverId, settings.busyDriver,
    now + settings.replyMinutes * 60 * 1e3, now, now, now
  ).run();
  if (vapidConfigured(env)) deps.inBackground(request, () => notifyOwners(env, deps, companyId, id));
  const row = await env.DB.prepare("SELECT * FROM cb_requests WHERE id = ?").bind(id).first();
  return deps.json({ ok: true, request: await conciergeRequestJson(env, row, company.name, now) }, 201);
}

// Lock-screen content for the owner: pickup day, time and city only.
export function conciergeAlertPayload(row) {
  const when = pickupWhen(row.pickup_date, row.pickup_time);
  const trip = parseJson(row.trip_json, {});
  const area = pickupArea(trip.pickup);
  const detail = [when ? `Pickup ${when}` : "", area].filter(Boolean).join(" · ");
  return { v: 1, kind: "concierge", rideId: "", tag: "cb-" + row.id, company: "", title: "Concierge request", body: detail || "Open Nudge to reply.", url: "/#/rides", requireInteraction: true };
}

async function notifyOwners(env, deps, companyId, requestId) {
  const row = await env.DB.prepare("SELECT id, status, pickup_date, pickup_time, trip_json FROM cb_requests WHERE id = ?").bind(requestId).first();
  if (!row || row.status !== "sent") return null;
  const owners = (await env.DB.prepare(
    "SELECT DISTINCT m.user_id FROM memberships m JOIN push_subscriptions p ON p.company_id = m.company_id AND p.user_id = m.user_id WHERE m.company_id = ? AND m.role = 'owner'"
  ).bind(companyId).all()).results || [];
  const payload = conciergeAlertPayload(row);
  for (const o of owners) await deps.pushToUser(env, companyId, o.user_id, payload, { ttl: 15 * 60, urgency: "high", topic: String(requestId).replace(/-/g, "").slice(0, 32) });
  return owners.length;
}

async function rideView(env, row) {
  if (!row.ride_id) return null;
  const ride = await env.DB.prepare(
    `SELECT r.status, r.fare_cents, r.driver_user_id, d.name AS driver_name, d.vehicle AS driver_vehicle
     FROM rides r LEFT JOIN drivers d ON d.user_id = r.driver_user_id AND d.company_id = r.company_id WHERE r.id = ? AND r.company_id = ?`
  ).bind(row.ride_id, row.company_id).first();
  if (!ride) return { status: "deleted" };
  return { status: ride.status, driver: ride.driver_user_id ? shortName(ride.driver_name || "") || "Driver" : "", driverVehicle: ride.driver_user_id ? String(ride.driver_vehicle || "").slice(0, 60) : "" };
}

async function conciergeRequestJson(env, row, companyName, now) {
  const trip = parseJson(row.trip_json, {});
  const ride = await rideView(env, row);
  const label = ride && ride.status === "completed" ? "Completed" : ride && ride.status === "cancelled" ? "Ride cancelled" : CB_STATUS_LABELS[row.status] || row.status;
  return {
    id: row.id,
    root: rootOf(row),
    status: row.status,
    label,
    companyId: row.company_id,
    companyName: companyName || "",
    guestName: row.guest_name,
    pickup: trip.pickup || "",
    dropoff: trip.dropoff || "",
    stops: trip.stops || [],
    date: row.pickup_date,
    time: row.pickup_time,
    when: pickupWhen(row.pickup_date, row.pickup_time),
    passengers: trip.passengers || 1,
    bags: trip.bags || 0,
    flight: trip.flight || "",
    vehicleClass: trip.vehicleClass || "any",
    vehicleName: row.vehicle_name || "",
    estimateCents: row.estimate_cents,
    estimate: row.estimate_cents == null ? "" : formatCents(row.estimate_cents),
    lockedCents: row.locked_cents,
    locked: row.locked_cents == null ? "" : formatCents(row.locked_cents),
    replyBy: row.reply_by,
    secondsLeft: row.status === "sent" ? Math.max(0, Math.ceil((row.reply_by - now) / 1e3)) : 0,
    reason: row.reason || "",
    requestedDriverId: row.requested_driver_id || "",
    driverChanged: !!row.driver_changed,
    ride,
    canCancel: row.status === "sent",
    canResend: RETRY.includes(row.status),
    sentAt: row.sent_at,
  };
}

async function companyNames(env, ids) {
  const uniq = [...new Set(ids)].filter(Boolean);
  if (!uniq.length) return new Map();
  const rows = (await env.DB.prepare(
    `SELECT c.id, c.name, s.business_name FROM companies c LEFT JOIN invoice_settings s ON s.company_id = c.id WHERE c.id IN (${uniq.map(() => "?").join(",")})`
  ).bind(...uniq).all()).results || [];
  return new Map(rows.map((r) => [r.id, r.business_name || r.name || "Ride company"]));
}

// GET /api/concierge/requests -> the latest request of each trip from the last 30 days (and every upcoming one).
export async function cbList(request, env, deps) {
  const who = await requireConcierge(request, env, deps, false);
  if (deps.isResponse(who)) return who;
  const now = Date.now();
  await expireDue(env, now);
  const rows = (await env.DB.prepare(
    "SELECT * FROM cb_requests WHERE concierge_id = ? AND (created_at > ? OR pickup_date >= ?) ORDER BY created_at DESC LIMIT 300"
  ).bind(who.concierge_id, now - 30 * DAY, deps.todayIso()).all()).results || [];
  const seen = new Set();
  const latest = [];
  for (const r of rows) {
    const root = rootOf(r);
    if (seen.has(root)) continue;
    seen.add(root);
    latest.push(r);
  }
  const names = await companyNames(env, latest.map((r) => r.company_id));
  const out = [];
  for (const r of latest) out.push(await conciergeRequestJson(env, r, names.get(r.company_id), now));
  return deps.json({ ok: true, today: deps.todayIso(), requests: out });
}

// GET /api/concierge/requests/:id
export async function cbGet(request, env, deps, id) {
  const who = await requireConcierge(request, env, deps, false);
  if (deps.isResponse(who)) return who;
  const now = Date.now();
  await expireDue(env, now);
  const row = await env.DB.prepare("SELECT * FROM cb_requests WHERE id = ? AND concierge_id = ?").bind(id, who.concierge_id).first();
  if (!row) return deps.fail(404, "Request not found.");
  const names = await companyNames(env, [row.company_id]);
  const trip = parseJson(row.trip_json, {});
  // The trip again (without the phone) so "Send to another company" can search with it.
  const again = { guestFirst: trip.guestFirst, guestInitial: trip.guestInitial, pickup: trip.pickup, dropoff: trip.dropoff, stops: trip.stops || [], date: trip.date, time: trip.time, passengers: trip.passengers, bags: trip.bags, vehicleClass: trip.vehicleClass, flight: trip.flight };
  return deps.json({ ok: true, request: await conciergeRequestJson(env, row, names.get(row.company_id), now), trip: again, hasPhone: !!row.guest_phone });
}

// POST /api/concierge/requests/:id/cancel  (only while the company has not replied)
export async function cbCancel(request, env, deps, id) {
  const who = await requireConcierge(request, env, deps, true);
  if (deps.isResponse(who)) return who;
  const now = Date.now();
  await expireDue(env, now);
  const r = await env.DB.prepare("UPDATE cb_requests SET status = 'cancelled', decided_at = ?, updated_at = ? WHERE id = ? AND concierge_id = ? AND status = 'sent'").bind(now, now, id, who.concierge_id).run();
  if (!r.meta.changes) return deps.fail(409, "This request can't be cancelled now. The company may have already replied.");
  return deps.json({ ok: true });
}

// ---- Owner inbox ----
async function ownerUser(request, env, deps, mutate) {
  const user = await deps.authed(request, env, mutate);
  if (deps.isResponse(user)) return user;
  const denied = deps.ownerOnly(user);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  return user;
}

async function inboxJson(env, row, now, extra) {
  const trip = parseJson(row.trip_json, {});
  return {
    id: row.id,
    status: row.status,
    label: CB_STATUS_LABELS[row.status] || row.status,
    guestName: row.guest_name,
    pickup: trip.pickup || "",
    dropoff: trip.dropoff || "",
    stops: trip.stops || [],
    date: row.pickup_date,
    time: row.pickup_time,
    when: pickupWhen(row.pickup_date, row.pickup_time),
    passengers: trip.passengers || 1,
    bags: trip.bags || 0,
    flight: trip.flight || "",
    vehicleName: row.vehicle_name || "",
    estimateCents: row.estimate_cents,
    estimate: row.estimate_cents == null ? "" : formatCents(row.estimate_cents),
    needsPrice: row.estimate_cents == null,
    lockedCents: row.locked_cents,
    replyBy: row.reply_by,
    secondsLeft: row.status === "sent" ? Math.max(0, Math.ceil((row.reply_by - now) / 1e3)) : 0,
    source: sourceTag(row.full_name, row.hotel_name),
    concierge: shortName(row.full_name),
    hotel: row.hotel_name || "",
    reason: row.reason || "",
    rideId: row.ride_id || "",
    ...(extra || {}),
  };
}

// GET /api/concierge-inbox -> waiting requests, plus the last day's decided ones.
export async function ownerInbox(request, env, deps) {
  const user = await ownerUser(request, env, deps, false);
  if (deps.isResponse(user)) return user;
  const now = Date.now();
  await expireDue(env, now);
  const rows = (await env.DB.prepare(
    `SELECT r.*, k.full_name, h.name AS hotel_name FROM cb_requests r JOIN cb_concierges k ON k.id = r.concierge_id JOIN cb_hotels h ON h.id = r.hotel_id
     WHERE r.company_id = ? AND r.status <> 'cancelled' AND (r.status = 'sent' OR r.decided_at > ?) ORDER BY CASE WHEN r.status = 'sent' THEN 0 ELSE 1 END, r.reply_by LIMIT 50`
  ).bind(user.companyId, now - DAY).all()).results || [];
  const out = [];
  for (const r of rows) out.push(await inboxJson(env, r, now, deps.cbInboxExtras ? await deps.cbInboxExtras(env, user, r) : null));
  return deps.json({ ok: true, waiting: out.filter((r) => r.status === "sent").length, requests: out });
}

// POST /api/concierge-inbox/:id/decline  { reason? }
export async function ownerDecline(request, env, deps, id) {
  const user = await ownerUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const type = request.headers.get("content-type") || "";
  const body = type.toLowerCase().includes("application/json") ? await deps.readJson(request) : {};
  if (deps.isResponse(body)) return body;
  const now = Date.now();
  await expireDue(env, now);
  const r = await env.DB.prepare(
    "UPDATE cb_requests SET status = 'declined', reason = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'sent'"
  ).bind(deps.str(body.reason, 140), now, user.userId, now, id, user.companyId).run();
  if (!r.meta.changes) return deps.fail(409, await whyClosed(env, id, user.companyId));
  return deps.json({ ok: true });
}

async function whyClosed(env, id, companyId) {
  const row = await env.DB.prepare("SELECT status FROM cb_requests WHERE id = ? AND company_id = ?").bind(id, companyId).first();
  if (!row) return "Request not found.";
  if (row.status === "expired") return "This request expired. The reply window closed, so the concierge can send it to another company.";
  if (row.status === "cancelled") return "The concierge cancelled this request.";
  return "This request has already been answered.";
}

// POST /api/concierge-inbox/:id/accept  { fare? (only when there is no estimate), driverUserId? }
export async function ownerAccept(request, env, deps, id) {
  const user = await ownerUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const type = request.headers.get("content-type") || "";
  const body = type.toLowerCase().includes("application/json") ? await deps.readJson(request) : {};
  if (deps.isResponse(body)) return body;
  const now = Date.now();
  await expireDue(env, now);
  const row = await env.DB.prepare(
    `SELECT r.*, k.full_name, h.name AS hotel_name FROM cb_requests r JOIN cb_concierges k ON k.id = r.concierge_id JOIN cb_hotels h ON h.id = r.hotel_id
     WHERE r.id = ? AND r.company_id = ?`
  ).bind(id, user.companyId).first();
  if (!row) return deps.fail(404, "Request not found.");
  if (row.status !== "sent") return deps.fail(409, await whyClosed(env, id, user.companyId));
  const trial = await deps.companyTrial(env, user.companyId);
  if (trial && !trial.open) return deps.trialBlocked();
  // The price the concierge was shown is the price. Only a trip with stops (no estimate) takes a typed price.
  let fareCents = row.estimate_cents;
  if (fareCents == null) {
    const raw = typeof body.fare === "string" ? body.fare.trim() : body.fare;
    if (raw === undefined || raw === null || raw === "") return deps.fail(400, "Enter the price for this trip. It has stops, so there was no automatic estimate.");
    fareCents = deps.parseFare(raw);
    if (fareCents === null) return deps.fail(400, "Enter the price in dollars, such as 125 or 125.50.");
  }
  // Driver: the requested-driver rules (part C) run first; otherwise the owner's choice, or none yet.
  let pick = { driverId: user.accountKind === "individual" ? user.userId : null, status: "accepted", driverChanged: 0 };
  if (deps.cbPickDriver) {
    pick = await deps.cbPickDriver(env, user, row, body);
    if (pick.error) return pick.error;
  } else if (user.accountKind === "fleet" && body.driverUserId) {
    const chosen = await deps.scheduleDriverFor(env, user, deps.str(body.driverUserId, 36), { gate: true });
    if (chosen.error) return chosen.error;
    pick.driverId = chosen.driverId;
  }
  if (pick.status === "returned") {
    const back = await env.DB.prepare(
      "UPDATE cb_requests SET status = 'returned', reason = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'sent' AND reply_by > ?"
    ).bind(pick.reason || "The requested driver is busy.", now, user.userId, now, id, user.companyId, now).run();
    if (!back.meta.changes) return deps.fail(409, await whyClosed(env, id, user.companyId));
    return deps.json({ ok: true, returned: true, message: "Sent back to the concierge: the requested driver is busy. They can pick another driver or company." });
  }
  const rideId = crypto.randomUUID();
  const claim = await env.DB.prepare(
    `UPDATE cb_requests SET status = 'accepted', ride_id = ?, locked_cents = ?, assigned_driver_id = ?, driver_changed = ?, decided_at = ?, decided_by = ?, updated_at = ?
     WHERE id = ? AND company_id = ? AND status = 'sent' AND reply_by > ?`
  ).bind(rideId, fareCents, pick.driverId, pick.driverChanged ? 1 : 0, now, user.userId, now, id, user.companyId, now).run();
  if (!claim.meta.changes) return deps.fail(409, await whyClosed(env, id, user.companyId));
  const trip = parseJson(row.trip_json, {});
  try {
    const clientId = await clientFor(env, deps, user.companyId, row, now);
    const notes = `Concierge booking: ${shortName(row.full_name)} at ${row.hotel_name}. Price locked at ${formatCents(fareCents)} when accepted.`;
    await env.DB.prepare(
      `INSERT INTO rides (id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, approval, source, trip_type, vehicle_name, hours, quote_cents, quote_json, airport_json, luggage, stops_json, return_date, return_time, group_id, leg)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, 'approved', ?, 'one-way', ?, NULL, ?, ?, NULL, ?, ?, '', '', '', NULL)`
    ).bind(
      rideId, user.companyId, clientId, pick.driverId, row.pickup_date, row.pickup_time, trip.pickup || "", trip.dropoff || "", trip.passengers || 1, trip.flight || "",
      fareCents, notes, now, now, sourceTag(row.full_name, row.hotel_name), row.vehicle_name || "", row.estimate_cents, row.estimate_json, trip.bags || 0, stopsToStored(trip.stops || [])
    ).run();
    await deps.autoRestoreClient(env, user.companyId, clientId, rideId, user.userId, "concierge");
  } catch (error) {
    await env.DB.prepare("UPDATE cb_requests SET status = 'sent', ride_id = NULL, locked_cents = NULL, assigned_driver_id = NULL, driver_changed = 0, decided_at = NULL, decided_by = NULL, updated_at = ? WHERE id = ? AND ride_id = ?")
      .bind(Date.now(), id, rideId).run();
    throw error;
  }
  await deps.writeAudit(env, user.userId, "cb.request.accept", "ride", rideId, { requestId: id, companyId: user.companyId });
  if (pick.driverId) deps.queueRideAlert(request, env, user, rideId, pick.driverId, "assigned");
  return deps.json({ ok: true, rideId, fareCents, fare: formatCents(fareCents), driverChanged: !!pick.driverChanged, message: pick.message || "" });
}

async function clientFor(env, deps, companyId, row, now) {
  const phone = row.guest_phone || "";
  if (phone) {
    const rows = (await env.DB.prepare("SELECT id, phone FROM clients WHERE company_id = ? LIMIT 500").bind(companyId).all()).results || [];
    const match = rows.find((c) => deps.phonesMatch(c.phone, phone));
    if (match) return match.id;
  }
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO clients (id, company_id, name, phone, email, notes, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?)")
    .bind(id, companyId, row.guest_name, phone, `Hotel guest via concierge (${row.hotel_name || "hotel"}).`, now, now).run();
  return id;
}
