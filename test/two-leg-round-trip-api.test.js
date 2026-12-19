import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

// Two-leg round-trip bookings (migration 0033), Dec 19, 2026.

const ADMIN = "test-admin-token";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}

async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = "Bearer " + ADMIN;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}

async function applyMigrations(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml"],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local migration exited " + code))));
  });
}

function d1(persistTo, sql) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml", "--json", "--command", sql],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) return reject(new Error("d1 execute exited " + code));
      try { resolve(JSON.parse(out)[0].results || []); } catch (e) { reject(e); }
    });
  });
}

const etDate = (d) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const etTime = (d) => d.toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24/, "00");
function futureDate(days) { return etDate(new Date(Date.now() + days * 864e5)); }

async function newCompany(worker, email, name, kind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName: name, accountKind: kind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  const session = { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}

async function addDriver(worker, session, name, email) {
  const r = await call(worker, "/api/drivers", { method: "POST", session, body: { name, email, passcode: "driverpass1" } });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.data));
  const list = await call(worker, "/api/drivers", { session });
  const d = (list.data.drivers || []).find((x) => x.name === name);
  const pass = await call(worker, "/api/drivers/" + (d && d.id) + "/passcode", { method: "PUT", session, body: { passcode: "driverpass1" } });
  assert.equal(pass.status, 200, JSON.stringify(pass.data));
  assert.ok(d, "driver " + name + " " + JSON.stringify(list.data));
  return d;
}

async function completeLeg(worker, session, rideId) {
  let from = "";
  for (const step of ["En route", "Arrived", "Picked up", "Completed"]) {
    const moved = await call(worker, "/api/rides/" + rideId + "/progress", { method: "POST", session, body: { step, from } });
    assert.equal(moved.status, 200, step + " " + JSON.stringify(moved.data));
    from = step;
  }
}

async function ridesFor(worker, session, phone) {
  const rides = await call(worker, "/api/rides?tab=all", { session });
  return (rides.data.rides || []).filter((r) => r.clientPhone === phone).sort((a, b) => (a.leg || 0) - (b.leg || 0));
}

async function bookingOf(worker, session, bookingId) {
  const r = await call(worker, "/api/bookings/" + bookingId, { session });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.booking;
}

test("two-leg round-trip bookings: Jamie scenario, same-day/multi-day, 4 option combos, drivers, outcomes, fare split, booking invoice, tenants, legacy rows", { timeout: 600000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-two-leg-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const A = await newCompany(worker, "twoleg-a@example.test", "Two Leg Cars A");
    const B = await newCompany(worker, "twoleg-b@example.test", "Two Leg Cars B");
    await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { businessName: "Two Leg Cars A", prefix: "TL-" } });
    const book = (body, slug = A.slug) => call(worker, "/api/public/book/" + slug, { method: "POST", body });

    // ---------- Jamie scenario: multi-stop outbound, multi-day round trip ----------
    const jamieOut = futureDate(6);
    const jamieBack = futureDate(8);
    const jamie = await book({
      name: "Jamie Rivera", phone: "404-555-0301", date: jamieOut, time: "09:00", tripType: "round-trip", passengers: 3,
      pickup: "Jamie Home, 10 Oak St", dropoff: "Lake House, 900 Lake Rd",
      stops: ["Stop A - School", "Stop B - Office"],
      returnDate: jamieBack, returnTime: "16:00", returnMirrorStops: true,
    });
    assert.equal(jamie.status, 201, JSON.stringify(jamie.data));
    let legs = await ridesFor(worker, A.session, "404-555-0301");
    assert.equal(legs.length, 2, "round trip creates two legs");
    const [j1, j2] = legs;
    assert.ok(j1.bookingId && j1.bookingId === j2.bookingId, "legs share booking_id");
    assert.ok(j1.groupId && j1.groupId === j2.groupId, "legs share group_id (0020 link kept)");
    assert.deepEqual(j1.stops, ["Stop A - School", "Stop B - Office"]);
    assert.equal(j2.pickup, "Lake House, 900 Lake Rd", "leg 2 pickup defaults to leg 1 destination");
    assert.deepEqual(j2.stops, ["Stop B - Office", "Stop A - School"], "mirrored stops are reversed");
    assert.equal(j2.dropoff, "Jamie Home, 10 Oak St", "default final drop-off is leg 1 pickup, editable later");
    assert.equal(j2.returnMode, "scheduled");

    let bk = await bookingOf(worker, A.session, j1.bookingId);
    assert.equal(bk.status, "pending_approval");
    assert.equal(bk.legs.length, 2);

    const approve = await call(worker, "/api/rides/" + j1.id + "/approve", { method: "POST", session: A.session, body: { fare: "300" } });
    assert.equal(approve.status, 200, JSON.stringify(approve.data));
    legs = await ridesFor(worker, A.session, "404-555-0301");
    assert.deepEqual(legs.map((r) => r.status), ["scheduled", "scheduled"], "approving the booking approves both legs");
    assert.equal(legs[0].fareCents + legs[1].fareCents, 30000);
    bk = await bookingOf(worker, A.session, j1.bookingId);
    assert.equal(bk.status, "scheduled");
    assert.equal(bk.totalCents, 30000, "booking-level total");

    // Leg 2 drop-off edited independently: final drop-off is NOT forced back to leg 1 pickup.
    const editDrop = await call(worker, "/api/bookings/" + j1.bookingId + "/legs/2", { method: "PATCH", session: A.session, body: { dropoff: "Jamie Office, 5 Peachtree St", stops: ["Stop B - Office"] } });
    assert.equal(editDrop.status, 200, JSON.stringify(editDrop.data));
    const editedL2 = editDrop.data.booking.legs.find((l) => l.leg === 2);
    assert.equal(editedL2.dropoff, "Jamie Office, 5 Peachtree St");
    assert.deepEqual(editedL2.stops, ["Stop B - Office"], "reversed stops are editable");
    assert.equal(editDrop.data.booking.legs.find((l) => l.leg === 1).dropoff, "Lake House, 900 Lake Rd", "leg 1 unchanged");

    // Leg 1 completes -> booking "In progress — return pending".
    await completeLeg(worker, A.session, j1.id);
    bk = await bookingOf(worker, A.session, j1.bookingId);
    assert.equal(bk.statusLabel, "In progress — return pending");
    assert.equal(bk.legs.find((l) => l.leg === 1).legOutcome, "completed");

    // ---------- Same-day round trip + on call ----------
    const today = futureDate(9);
    const onCall = await book({ name: "Casey Oncall", phone: "404-555-0302", date: today, time: "10:00", tripType: "round-trip", passengers: 1, pickup: "Hotel", dropoff: "Venue", returnDate: today, returnOnCall: true });
    assert.equal(onCall.status, 201, JSON.stringify(onCall.data));
    legs = await ridesFor(worker, A.session, "404-555-0302");
    assert.equal(legs.length, 2, "same-day on-call round trip creates two legs");
    assert.equal(legs[1].returnMode, "on_call");
    assert.equal(legs[1].time, "");
    assert.equal(legs[1].date, today);

    // ---------- All 4 combinations scheduled/on_call x mirror true/false ----------
    const combos = [
      { onCall: false, mirror: true, phone: "404-555-0311" },
      { onCall: false, mirror: false, phone: "404-555-0312" },
      { onCall: true, mirror: true, phone: "404-555-0313" },
      { onCall: true, mirror: false, phone: "404-555-0314" },
    ];
    for (const c of combos) {
      const res = await book({
        name: "Combo Rider", phone: c.phone, date: futureDate(11), time: "08:00", tripType: "round-trip", passengers: 2,
        pickup: "P1", dropoff: "D1", stops: ["S1", "S2"], returnDate: futureDate(c.onCall ? 11 : 12),
        ...(c.onCall ? { return_on_call: true } : { returnTime: "19:00" }), return_mirror_stops: c.mirror,
      });
      assert.equal(res.status, 201, JSON.stringify(res.data));
      const ls = await ridesFor(worker, A.session, c.phone);
      assert.equal(ls.length, 2);
      assert.equal(ls[1].returnMode, c.onCall ? "on_call" : "scheduled");
      assert.equal(ls[1].time, c.onCall ? "" : "19:00");
      assert.deepEqual(ls[1].stops, c.mirror ? ["S2", "S1"] : [], "mirror=" + c.mirror);
      const b = await bookingOf(worker, A.session, ls[0].bookingId);
      assert.equal(b.mirrorStops, c.mirror);
      assert.equal(b.returnMode, c.onCall ? "on_call" : "scheduled");
    }

    // A round trip with no return details stays one row (unchanged behavior).
    const noReturn = await book({ name: "No Return", phone: "404-555-0315", date: futureDate(11), time: "08:00", tripType: "round-trip", passengers: 1, pickup: "P", dropoff: "D" });
    assert.equal(noReturn.status, 201);
    assert.equal((await ridesFor(worker, A.session, "404-555-0315")).length, 1);

    // ---------- Owner New ride: separate drivers per leg, fare split ----------
    const sam = await addDriver(worker, A.session, "Sam Driver", "sam-driver@example.test");
    const ria = await addDriver(worker, A.session, "Ria Driver", "ria-driver@example.test");
    const client = await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Owner Booked", phone: "404-555-0320" } });
    const created = await call(worker, "/api/rides", { method: "POST", session: A.session, body: {
      clientId: client.data.client.id, date: futureDate(13), time: "07:30", pickup: "Home", dropoff: "Airport", stops: ["Coffee"],
      passengers: 1, fare: "180.00", tripType: "round-trip", returnDate: futureDate(15), returnTime: "21:00",
      driverUserId: sam.id, returnDriverUserId: ria.id,
    } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.ok(created.data.returnRide);
    assert.equal(created.data.ride.driverUserId, sam.id);
    assert.equal(created.data.returnRide.driverUserId, ria.id, "leg 2 has its own driver");
    assert.deepEqual(created.data.returnRide.stops, ["Coffee"]);
    const ownerBookingId = created.data.ride.bookingId;
    assert.ok(ownerBookingId);

    // Reassign leg 2 driver independently through the booking leg route.
    const reassign = await call(worker, "/api/bookings/" + ownerBookingId + "/legs/1", { method: "PATCH", session: A.session, body: { driverUserId: ria.id, fareSplit: "100.00" } });
    assert.equal(reassign.status, 200, JSON.stringify(reassign.data));
    const split2 = await call(worker, "/api/bookings/" + ownerBookingId + "/legs/2", { method: "PATCH", session: A.session, body: { driverUserId: sam.id, fareSplit: "80.00" } });
    assert.equal(split2.status, 200, JSON.stringify(split2.data));
    bk = await bookingOf(worker, A.session, ownerBookingId);
    assert.equal(bk.legs.find((l) => l.leg === 1).driverUserId, ria.id);
    assert.equal(bk.legs.find((l) => l.leg === 2).driverUserId, sam.id);
    assert.equal(bk.legs.find((l) => l.leg === 1).fareSplitCents, 10000);
    assert.equal(bk.legs.find((l) => l.leg === 2).fareSplitCents, 8000);

    // ---------- Per-leg cancel / no-show does not cancel the other leg ----------
    const ob = bk.legs;
    const l1 = ob.find((l) => l.leg === 1), l2 = ob.find((l) => l.leg === 2);
    const ns = await call(worker, "/api/rides/" + l2.id + "/no-show", { method: "POST", session: A.session, body: {} });
    assert.equal(ns.status, 200, JSON.stringify(ns.data));
    bk = await bookingOf(worker, A.session, ownerBookingId);
    assert.equal(bk.legs.find((l) => l.leg === 2).legOutcome, "no_show");
    assert.equal(bk.legs.find((l) => l.leg === 1).status, "scheduled", "leg 1 not forced to cancel");
    assert.equal(bk.statusLabel, "Scheduled");
    await completeLeg(worker, A.session, l1.id);
    bk = await bookingOf(worker, A.session, ownerBookingId);
    assert.equal(bk.statusLabel, "Completed — return no-show");

    // Cancel leg 1 only on Jamie? Use combo booking instead.
    const comboLegs = await ridesFor(worker, A.session, "404-555-0311");
    for (const l of comboLegs) {
      const ap = await call(worker, "/api/rides/" + l.id + "/approve", { method: "POST", session: A.session, body: { fare: "100" } });
      if (l.leg === 1) assert.equal(ap.status, 200, JSON.stringify(ap.data));
    }
    const cancel1 = await call(worker, "/api/rides/" + comboLegs[0].id + "/cancel", { method: "POST", session: A.session, body: {} });
    assert.equal(cancel1.status, 200, JSON.stringify(cancel1.data));
    let cb = await bookingOf(worker, A.session, comboLegs[0].bookingId);
    assert.equal(cb.legs.find((l) => l.leg === 1).status, "cancelled");
    assert.equal(cb.legs.find((l) => l.leg === 1).legOutcome, "cancelled");
    assert.equal(cb.legs.find((l) => l.leg === 2).status, "scheduled", "cancelling leg 1 leaves leg 2 scheduled");

    // ---------- Booking-level invoice, per-ride invoices preserved ----------
    const early = await call(worker, "/api/bookings/" + j1.bookingId + "/invoice", { method: "POST", session: A.session, body: {} });
    assert.equal(early.status, 409, "no booking invoice while leg 2 is still open");
    await completeLeg(worker, A.session, j2.id);
    bk = await bookingOf(worker, A.session, j1.bookingId);
    assert.equal(bk.statusLabel, "Completed");
    const total = await call(worker, "/api/bookings/" + j1.bookingId, { method: "PATCH", session: A.session, body: { total: "320.00" } });
    assert.equal(total.status, 200, JSON.stringify(total.data));
    const binv = await call(worker, "/api/bookings/" + j1.bookingId + "/invoice", { method: "POST", session: A.session, body: {} });
    assert.equal(binv.status, 200, JSON.stringify(binv.data));
    assert.equal(binv.data.invoice.amountCents ?? binv.data.invoice.trip.fareCents, 32000, "booking invoice uses booking total");
    assert.match(binv.data.invoice.snapshotText, /Round trip booking/);
    assert.match(binv.data.invoice.snapshotText, /Leg 2 \(return\)/);
    const again = await call(worker, "/api/bookings/" + j1.bookingId + "/invoice", { method: "POST", session: A.session, body: {} });
    assert.equal(again.data.invoice.id, binv.data.invoice.id, "booking invoice is idempotent");
    // Per-ride invoice still works for a booking invoiced per leg (owner booked one).
    const perRide = await call(worker, "/api/rides/" + l1.id + "/invoice", { method: "POST", session: A.session, body: {} });
    assert.equal(perRide.status, 200, JSON.stringify(perRide.data));

    // ---------- Driver visibility gating ----------
    // Driver Sam is leg 2 of owner booking; leg 2 is days away -> hidden. Use a fresh booking with leg 2 soon.
    const soon = new Date(Date.now() + 45 * 60e3);
    const soonDate = etDate(soon), soonTime = etTime(soon);
    const soonClient = await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Soon Rider", phone: "404-555-0330" } });
    const soonRide = await call(worker, "/api/rides", { method: "POST", session: A.session, body: {
      clientId: soonClient.data.client.id, date: soonDate, time: "00:05", pickup: "Home", dropoff: "Office",
      passengers: 1, fare: "90.00", force: true, tripType: "round-trip", returnDate: soonDate, returnTime: soonTime, driverUserId: sam.id,
    } });
    assert.equal(soonRide.status, 201, JSON.stringify(soonRide.data));
    const farClient = await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Far Rider", phone: "404-555-0331" } });
    const farRide = await call(worker, "/api/rides", { method: "POST", session: A.session, body: {
      clientId: farClient.data.client.id, date: futureDate(3), time: "09:00", pickup: "Home", dropoff: "Office",
      passengers: 1, fare: "90.00", force: true, tripType: "round-trip", returnDate: futureDate(4), returnTime: "17:00", returnDriverUserId: sam.id, driverUserId: ria.id,
    } });
    assert.equal(farRide.status, 201, JSON.stringify(farRide.data));
    const ocClient = await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Call Rider", phone: "404-555-0332" } });
    const ocRide = await call(worker, "/api/rides", { method: "POST", session: A.session, body: {
      clientId: ocClient.data.client.id, date: soonDate, time: "00:05", pickup: "Home", dropoff: "Office",
      passengers: 1, fare: "90.00", force: true, tripType: "round-trip", returnOnCall: true, driverUserId: sam.id,
    } });
    assert.equal(ocRide.status, 201, JSON.stringify(ocRide.data));
    assert.equal(ocRide.data.returnRide.returnMode, "on_call");

    const samLogin = await call(worker, "/api/driver-login", { method: "POST", body: { company: A.slug, name: "Sam Driver", passcode: "driverpass1" } });
    assert.equal(samLogin.status, 200, "driver login " + JSON.stringify(samLogin.data));
    const samSession = { cookie: samLogin.cookie, csrf: samLogin.data.csrf || "" };
    const driverIds = async () => ((await call(worker, "/api/rides", { session: samSession })).data.rides || []).map((r) => r.id);
    let ids = await driverIds();
    assert.ok(ids.includes(soonRide.data.returnRide.id), "leg 2 within 90 min of pickup is shown");
    assert.ok(!ids.includes(farRide.data.returnRide.id), "leg 2 days away is hidden from its driver");
    assert.ok(!ids.includes(ocRide.data.returnRide.id), "on-call leg 2 hidden until customer ready");
    const hiddenGet = await call(worker, "/api/rides/" + farRide.data.returnRide.id, { session: samSession });
    assert.equal(hiddenGet.status, 404, "hidden leg 2 is not readable by its driver");
    const ownerSees = await call(worker, "/api/rides/" + farRide.data.returnRide.id, { session: A.session });
    assert.equal(ownerSees.status, 200, "owner always sees leg 2");

    const readyFar = await call(worker, "/api/bookings/" + farRide.data.ride.bookingId + "/customer-ready", { method: "POST", session: A.session, body: {} });
    assert.equal(readyFar.status, 200, JSON.stringify(readyFar.data));
    const readyOc = await call(worker, "/api/rides/" + ocRide.data.returnRide.id + "/customer-ready", { method: "POST", session: A.session, body: { time: "18:30" } });
    assert.equal(readyOc.status, 200, JSON.stringify(readyOc.data));
    ids = await driverIds();
    assert.ok(ids.includes(farRide.data.returnRide.id), "customer ready surfaces leg 2");
    assert.ok(ids.includes(ocRide.data.returnRide.id), "customer ready surfaces on-call leg 2");
    assert.equal(readyOc.data.ride.time, "18:30");

    // ---------- Multi-tenant isolation ----------
    const crossGet = await call(worker, "/api/bookings/" + j1.bookingId, { session: B.session });
    assert.equal(crossGet.status, 404);
    const crossPatch = await call(worker, "/api/bookings/" + j1.bookingId + "/legs/2", { method: "PATCH", session: B.session, body: { dropoff: "Hacked" } });
    assert.equal(crossPatch.status, 404);
    const crossReady = await call(worker, "/api/bookings/" + j1.bookingId + "/customer-ready", { method: "POST", session: B.session, body: {} });
    assert.equal(crossReady.status, 404);
    const bList = await call(worker, "/api/bookings", { session: B.session });
    assert.equal(bList.status, 200);
    assert.equal(bList.data.bookings.length, 0);
    const driverList = await call(worker, "/api/bookings", { session: samSession });
    assert.equal(driverList.status, 403, "drivers cannot list bookings");

    // ---------- Backwards compatibility: legacy 0020 group legs and legacy same-day single row ----------
    const legacyClient = (await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Legacy Rider", phone: "404-555-0340" } })).data.client.id;
    const comp = (await d1(persistTo, "SELECT company_id FROM clients WHERE id = '" + legacyClient + "'"))[0].company_id;
    const now = Date.now();
    const ins = (id, date, time, pickup, dropoff, group, leg, rd, rt) =>
      "INSERT INTO rides (id, company_id, client_id, pickup_date, pickup_time, pickup, dropoff, passengers, fare_cents, status, payment, created_at, updated_at, approval, trip_type, return_date, return_time, group_id, leg) VALUES ('" +
      id + "', '" + comp + "', '" + legacyClient + "', '" + date + "', '" + time + "', '" + pickup + "', '" + dropoff + "', 1, 5000, 'scheduled', 'unpaid', " + now + ", " + now + ", 'approved', 'round-trip', '" + rd + "', '" + rt + "', '" + group + "', " + leg + ")";
    const L1 = "11111111-1111-4111-8111-111111111111", L2 = "22222222-2222-4222-8222-222222222222", L3 = "33333333-3333-4333-8333-333333333333";
    await d1(persistTo, ins(L1, futureDate(2), "09:00", "A", "B", "RT-legacy00000001", 1, "", ""));
    await d1(persistTo, ins(L2, futureDate(5), "17:00", "B", "A", "RT-legacy00000001", 2, "", ""));
    await d1(persistTo, ins(L3, futureDate(2), "09:00", "A", "B", "", "NULL", futureDate(2), "18:00"));
    const legacy = await ridesFor(worker, A.session, "404-555-0340");
    assert.equal(legacy.length, 3);
    for (const r of legacy) assert.equal(r.bookingId, "", "legacy rows have no booking container");
    const legacyCancel = await call(worker, "/api/rides/" + L2 + "/cancel", { method: "POST", session: A.session, body: {} });
    assert.equal(legacyCancel.status, 200, JSON.stringify(legacyCancel.data));
    const legacySame = await call(worker, "/api/rides/" + L3, { session: A.session });
    assert.equal(legacySame.data.ride.returnDate, futureDate(2), "legacy same-day one-row round trip unchanged");
    const rows = await d1(persistTo, "SELECT COUNT(*) AS n FROM bookings WHERE company_id = '" + comp + "'");
    assert.ok(Number(rows[0].n) >= 1);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
