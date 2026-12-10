// Iron Gate parity, batch A (Dec 9, 2026): Rides tabs, edit fields, bags and source, driver double-booking warning,
// sent texts list, change password and sign out everywhere. Runs on a local Worker with a throwaway D1.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";
const OWNER_PASS = "sample-owner-pass";
const root = new URL("..", import.meta.url).pathname;

function cookieOf(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next === undefined ? previous : next;
}

async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: cookieOf(response, session?.cookie || "") };
}
const sessionOf = (result) => ({ cookie: result.cookie, csrf: result.data.csrf || "" });

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", args, { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler exited " + code))));
  });
}

async function openOwner(worker, email, companyName, accountKind) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: OWNER_PASS, termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug, email };
}

const etDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

test("batch A: rides tabs, edit fields, double-booking, sent texts, password and sign out everywhere", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-a-"));
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A", "fleet");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B", "fleet");

    const mkClient = async (who, name) => (await call(worker, "/api/clients", { method: "POST", session: who.session, body: { name, phone: "404-555-0100" } })).data.client.id;
    const cA = await mkClient(A, "Avery Cole");
    const cB = await mkClient(B, "Other Fleet Rider");
    const ride = async (who, clientId, over = {}) => {
      const r = await call(worker, "/api/rides", { method: "POST", session: who.session, body: { clientId, date: etDay(3), time: "10:00", pickup: "1 Main St", dropoff: "ATL Airport", passengers: 2, fare: "100", ...over } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.ride;
    };

    // ---------- 1. Rides tabs ----------
    const today = etDay(0);
    const future = await ride(A, cA, { date: etDay(3), time: "09:00" });
    const todayRide = await ride(A, cA, { date: today, time: "23:30" });
    const pastUnpaid = await ride(A, cA, { date: etDay(-5), time: "08:00", fare: "80" });
    const pastPaid = await ride(A, cA, { date: etDay(-6), time: "08:00" });
    const cancelled = await ride(A, cA, { date: etDay(2), time: "11:00" });
    const inProgressPast = await ride(A, cA, { date: etDay(-1), time: "07:00" });
    const otherCompany = await ride(B, cB, { date: etDay(4) });
    assert.equal((await call(worker, `/api/rides/${pastPaid.id}`, { method: "PATCH", session: A.session, body: { payment: "paid" } })).status, 200);
    assert.equal((await call(worker, `/api/rides/${cancelled.id}/cancel`, { method: "POST", session: A.session, body: {} })).status, 200);
    assert.equal((await call(worker, `/api/rides/${inProgressPast.id}/progress`, { method: "POST", session: A.session, body: { step: "En route", from: "" } })).status, 200);
    // A booking-page request waiting for approval.
    await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3" }] } } });
    await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { preset: ["ATL"] } });
    const req = await call(worker, "/api/public/book/" + A.slug, { method: "POST", body: { name: "Pat Rider", phone: "404-555-0123", date: etDay(6), time: "10:00", tripType: "one-way", passengers: 2, vehicle: "suv", pickup: "12 Oak Lane, Roswell", dropoff: "500 Peachtree St, Atlanta" } });
    assert.equal(req.status, 201, JSON.stringify(req.data));
    // Completed unpaid ride.
    let from = "";
    for (const step of ["En route", "Arrived", "Picked up", "Completed"]) {
      await call(worker, `/api/rides/${pastUnpaid.id}/progress`, { method: "POST", session: A.session, body: { step, from } });
      from = step;
    }

    const ids = (res) => res.data.rides.map((r) => r.id);
    const tabUp = await call(worker, "/api/rides?tab=upcoming", { session: A.session });
    assert.equal(tabUp.status, 200);
    assert.equal(tabUp.data.today, today);
    assert.ok(ids(tabUp).includes(future.id));
    assert.ok(ids(tabUp).includes(todayRide.id), "today's ride is on Upcoming");
    assert.ok(ids(tabUp).includes(inProgressPast.id), "a ride already in progress stays visible even on a past date");
    assert.ok(tabUp.data.rides.some((r) => r.status === "requested"), "pending requests ride along");
    assert.ok(!ids(tabUp).includes(pastUnpaid.id), "past rides are not upcoming");
    assert.ok(!ids(tabUp).includes(pastPaid.id));
    assert.ok(!ids(tabUp).includes(cancelled.id), "cancelled rides never show on Upcoming");
    assert.ok(!ids(tabUp).includes(otherCompany.id), "another company's rides never show");
    // Upcoming runs soonest first.
    const upDates = tabUp.data.rides.filter((r) => r.status !== "requested").map((r) => r.date + r.time);
    assert.deepEqual([...upDates].sort(), upDates);

    const tabUnpaid = await call(worker, "/api/rides?tab=unpaid", { session: A.session });
    assert.ok(ids(tabUnpaid).includes(future.id) && ids(tabUnpaid).includes(pastUnpaid.id), "unpaid future and past rides");
    assert.ok(!ids(tabUnpaid).includes(pastPaid.id), "a paid past ride is not unpaid");
    assert.ok(!ids(tabUnpaid).includes(cancelled.id));
    assert.ok(ids(tabUnpaid).includes(todayRide.id));

    const tabAll = await call(worker, "/api/rides?tab=all", { session: A.session });
    for (const r of [future, todayRide, pastUnpaid, pastPaid, cancelled, inProgressPast]) assert.ok(ids(tabAll).includes(r.id), "All has " + r.id);
    assert.ok(!ids(tabAll).includes(otherCompany.id));
    assert.equal(tabAll.data.hasMore, false);

    // All is paged past 200 (the old cap), not cut off.
    const bulk = [];
    for (let i = 0; i < 205; i += 1) bulk.push(ride(A, cA, { date: etDay(-30 - (i % 5)), time: "06:" + String(i % 60).padStart(2, "0") }));
    await Promise.all(bulk.slice(0, 1));
    for (const p of bulk.slice(1)) await p;
    const page1 = await call(worker, "/api/rides?tab=all", { session: A.session });
    assert.equal(page1.data.rides.length, 200);
    assert.equal(page1.data.hasMore, true);
    const page2 = await call(worker, "/api/rides?tab=all&offset=200", { session: A.session });
    assert.ok(page2.data.rides.length >= 10, "second page carries the rest");
    assert.equal(page2.data.hasMore, false);
    const seen = new Set([...ids(page1), ...ids(page2)]);
    assert.equal(seen.size, page1.data.rides.length + page2.data.rides.length, "no ride repeats across pages");

    // No tab keeps the old single list; a junk tab does too.
    const plain = await call(worker, "/api/rides", { session: A.session });
    assert.equal(plain.data.today, undefined);
    assert.equal((await call(worker, "/api/rides?tab=bogus", { session: A.session })).data.today, undefined);

    // ---------- 4. bags + source at create, 3. edit fields ----------
    const sedan = await call(worker, "/api/drivers", { method: "POST", session: A.session, body: { name: "Dee Driver", vehicle: "Black Suburban", plate: "ATL 77" } });
    const dee = sedan.data.driver;
    const sam = (await call(worker, "/api/drivers", { method: "POST", session: A.session, body: { name: "Sam Lee", vehicle: "Sedan", plate: "B 12" } })).data.driver;
    const withExtras = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(10), time: "14:00", pickup: "1 Main St", dropoff: "ATL Airport", passengers: 3, fare: "120", bags: 4, source: "Phone", driverUserId: dee.id } });
    assert.equal(withExtras.status, 201, JSON.stringify(withExtras.data));
    const x = withExtras.data.ride;
    assert.equal(x.luggage, 4);
    assert.equal(x.source, "Phone");
    assert.equal(x.driverUserId, dee.id);
    assert.equal(x.driverVehicle, "Black Suburban");
    assert.equal(x.driverPlate, "ATL 77");
    const plainOwner = await ride(A, cA, { date: etDay(11) });
    assert.equal(plainOwner.source, "owner");
    assert.equal(plainOwner.luggage, null);
    const badBags = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(10), time: "16:00", pickup: "a", dropoff: "b", fare: "10", bags: 99 } });
    assert.equal(badBags.status, 400);
    assert.match(badBags.data.error, /bags/i);

    const edited = await call(worker, `/api/rides/${x.id}`, { method: "PATCH", session: A.session, body: { date: etDay(12), time: "15:30", pickup: "5 Oak St", dropoff: "Hartsfield-Jackson", passengers: 5, fare: "150.50", notes: "Two car seats", flight: "dl123", bags: 2, source: "Referral", payment: "invoiced" } });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    const e = edited.data.ride;
    assert.deepEqual([e.date, e.time, e.pickup, e.dropoff, e.passengers, e.fare, e.notes, e.flight, e.luggage, e.source, e.payment], [etDay(12), "15:30", "5 Oak St", "Hartsfield-Jackson", 5, "$150.50", "Two car seats", "DL123", 2, "Referral", "invoiced"]);
    assert.equal(e.driverUserId, dee.id, "editing leaves the driver alone");
    // A payment-only PATCH (Mark paid) leaves bags and source alone.
    const paid = await call(worker, `/api/rides/${x.id}`, { method: "PATCH", session: A.session, body: { payment: "paid" } });
    assert.equal(paid.data.ride.luggage, 2);
    assert.equal(paid.data.ride.source, "Referral");
    assert.equal(paid.data.ride.payment, "paid");
    const clearBags = await call(worker, `/api/rides/${x.id}`, { method: "PATCH", session: A.session, body: { bags: "" } });
    assert.equal(clearBags.data.ride.luggage, null);
    // Another company cannot edit this ride.
    assert.equal((await call(worker, `/api/rides/${x.id}`, { method: "PATCH", session: B.session, body: { notes: "x" } })).status, 404);

    // ---------- 5. double-booking warning ----------
    const day = etDay(20);
    const first = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: day, time: "10:00", pickup: "a st", dropoff: "b st", fare: "50", driverUserId: dee.id } });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const second = await ride(A, cA, { date: day, time: "11:30" });
    const assignClash = await call(worker, `/api/rides/${second.id}`, { method: "PATCH", session: A.session, body: { driverUserId: dee.id } });
    assert.equal(assignClash.status, 409);
    assert.equal(assignClash.data.conflict, true);
    assert.match(assignClash.data.error, /Dee already has a ride at 10:00 AM that day \(Avery Cole\)\./);
    assert.equal((await call(worker, `/api/rides/${second.id}`, { session: A.session })).data.ride.driverUserId, null, "nothing was assigned when warned");
    // A different driver is fine, and so is going ahead on purpose.
    assert.equal((await call(worker, `/api/rides/${second.id}`, { method: "PATCH", session: A.session, body: { driverUserId: sam.id } })).status, 200);
    const forced = await call(worker, `/api/rides/${second.id}`, { method: "PATCH", session: A.session, body: { driverUserId: dee.id, force: true } });
    assert.equal(forced.status, 200);
    assert.equal(forced.data.ride.driverUserId, dee.id);
    // Creating a ride with a busy driver warns the same way and writes nothing until forced.
    const before = (await call(worker, "/api/rides?tab=all", { session: A.session })).data.rides.length;
    const createClash = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: day, time: "10:45", pickup: "a", dropoff: "b", fare: "10", driverUserId: dee.id } });
    assert.equal(createClash.status, 409);
    assert.equal(createClash.data.conflict, true);
    assert.equal((await call(worker, "/api/rides?tab=all", { session: A.session })).data.rides.length, before);
    const createForced = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: day, time: "10:45", pickup: "a", dropoff: "b", fare: "10", driverUserId: dee.id, force: true } });
    assert.equal(createForced.status, 201);
    // Edge: exactly two hours apart is fine, one minute less is not. Cancelled rides never count.
    const day2 = etDay(21);
    await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: day2, time: "10:00", pickup: "a", dropoff: "b", fare: "10", driverUserId: sam.id } });
    const exact = await ride(A, cA, { date: day2, time: "12:00" });
    assert.equal((await call(worker, `/api/rides/${exact.id}`, { method: "PATCH", session: A.session, body: { driverUserId: sam.id } })).status, 200);
    const near = await ride(A, cA, { date: day2, time: "08:01" });
    assert.equal((await call(worker, `/api/rides/${near.id}`, { method: "PATCH", session: A.session, body: { driverUserId: sam.id } })).status, 409);
    await call(worker, `/api/rides/${exact.id}/cancel`, { method: "POST", session: A.session, body: {} });
    const afterCancel = await ride(A, cA, { date: day2, time: "12:30" });
    assert.equal((await call(worker, `/api/rides/${afterCancel.id}`, { method: "PATCH", session: A.session, body: { driverUserId: sam.id } })).status, 200, "12:30 only clashed with the cancelled 12:00 ride");
    // Moving an assigned ride into a clash warns too.
    const move = await call(worker, `/api/rides/${afterCancel.id}`, { method: "PATCH", session: A.session, body: { time: "10:30" } });
    assert.equal(move.status, 409);
    // Another fleet's driver rides never count against this fleet.
    const otherFleetRides = await call(worker, "/api/rides?tab=all", { session: B.session });
    assert.ok(otherFleetRides.data.rides.every((r) => r.clientName === "Other Fleet Rider"));

    // ---------- 7. sent texts ----------
    const t1 = Date.now() - 5000;
    const sql = [
      `INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, created_at) SELECT 'sms-a-1', u.company_id, '${x.id}', u.id, 'on_my_way', '0199', 'sent', ${t1} FROM users u WHERE u.email = 'owner-a@example.test'`,
      `INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) SELECT 'sms-a-2', u.company_id, '${x.id}', u.id, 'arrived', '0199', 'blocked', 'Texting is switched off on this server (SMS_MODE).', ${t1 + 1000} FROM users u WHERE u.email = 'owner-a@example.test'`,
      `INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, created_at) SELECT 'sms-b-1', u.company_id, NULL, u.id, 'on_my_way', '7777', 'sent', ${t1} FROM users u WHERE u.email = 'owner-b@example.test'`,
    ].join("; ");
    await run(["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command", sql]);
    const texts = await call(worker, "/api/sms/messages", { session: A.session });
    assert.equal(texts.status, 200, JSON.stringify(texts.data));
    assert.deepEqual(texts.data.texts.map((t) => t.id), ["sms-a-2", "sms-a-1"], "newest first, this company only");
    assert.equal(texts.data.texts[0].kindLabel, "Arrived");
    assert.equal(texts.data.texts[0].status, "blocked");
    assert.match(texts.data.texts[0].reason, /switched off/);
    assert.equal(texts.data.texts[1].reason, "");
    assert.equal(texts.data.texts[1].clientName, "Avery Cole");
    assert.equal(texts.data.texts[1].toLast4, "0199");
    assert.equal(JSON.stringify(texts.data).includes("404-555"), false, "no full phone number in the list");
    const textsB = await call(worker, "/api/sms/messages", { session: B.session });
    assert.deepEqual(textsB.data.texts.map((t) => t.id), ["sms-b-1"]);
    assert.equal((await call(worker, "/api/sms/messages")).status, 401);

    // ---------- drivers keep their limits ----------
    assert.equal((await call(worker, `/api/drivers/${dee.id}/passcode`, { method: "PUT", session: A.session, body: { passcode: "lake48" } })).status, 200);
    const driverIn = await call(worker, "/api/driver-login", { method: "POST", body: { company: A.slug, name: "Dee Driver", passcode: "lake48" } });
    assert.equal(driverIn.status, 200, JSON.stringify(driverIn.data));
    const D = sessionOf(driverIn);
    const mine = await call(worker, "/api/rides?tab=all", { session: D });
    assert.equal(mine.status, 200);
    assert.equal(mine.data.today, undefined, "drivers do not get the owner tabs");
    assert.ok(mine.data.rides.length > 0 && mine.data.rides.every((r) => r.driverUserId === dee.id), "only their own rides");
    assert.ok(mine.data.rides.every((r) => r.fare === undefined && r.clientPhone === undefined && r.driverPlate === undefined), "no fares, phones or owner fields");
    for (const [path, method, body] of [["/api/sms/messages", "GET"], ["/api/account/password", "POST", { currentPassword: "lake48", newPassword: "another-long-pass-1" }], ["/api/logout-all", "POST", {}], [`/api/rides/${second.id}`, "PATCH", { notes: "x" }]]) {
      const res = await call(worker, path, { method, session: D, body });
      assert.equal(res.status, 403, path);
    }

    // ---------- 8. change password and sign out everywhere ----------
    const login = async (email, password) => call(worker, "/api/login", { method: "POST", body: { email, password } });
    const other = await login("owner-a@example.test", OWNER_PASS);
    assert.equal(other.status, 200);
    const S2 = sessionOf(other);
    const pw = (session, body) => call(worker, "/api/account/password", { method: "POST", session, body });
    assert.equal((await call(worker, "/api/account/password", { method: "POST", body: {} })).status, 401);
    assert.equal((await call(worker, "/api/account/password", { method: "POST", session: { cookie: A.session.cookie, csrf: "" }, body: { currentPassword: OWNER_PASS, newPassword: "a-brand-new-pass-1" } })).status, 403, "needs the CSRF token");
    assert.equal((await pw(A.session, { currentPassword: "wrong-password-1", newPassword: "a-brand-new-pass-1" })).status, 401);
    assert.equal((await pw(A.session, { currentPassword: OWNER_PASS, newPassword: "short" })).status, 400);
    assert.equal((await pw(A.session, { currentPassword: OWNER_PASS, newPassword: OWNER_PASS })).status, 400);
    assert.equal((await pw(A.session, { currentPassword: OWNER_PASS, newPassword: "owner-a@example.test" })).status, 400);
    const changed = await pw(A.session, { currentPassword: OWNER_PASS, newPassword: "a-brand-new-pass-1" });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    assert.equal(JSON.stringify(changed.data).includes("a-brand-new-pass-1"), false);
    assert.equal((await call(worker, "/api/rides?tab=all", { session: A.session })).status, 200, "this phone stays signed in");
    assert.equal((await call(worker, "/api/me", { session: S2 })).status, 401, "other sessions are signed out");
    assert.equal((await login("owner-a@example.test", OWNER_PASS)).status, 401, "old password no longer works");
    const again = await login("owner-a@example.test", "a-brand-new-pass-1");
    assert.equal(again.status, 200);
    const S3 = sessionOf(again);
    // Sign out everywhere.
    assert.equal((await call(worker, "/api/logout-all", { method: "POST", session: { cookie: A.session.cookie, csrf: "" }, body: {} })).status, 403);
    const out = await call(worker, "/api/logout-all", { method: "POST", session: A.session, body: {} });
    assert.equal(out.status, 200);
    assert.equal((await call(worker, "/api/me", { session: A.session })).status, 401);
    assert.equal((await call(worker, "/api/me", { session: S3 })).status, 401);
    // Company B was not touched, and drivers of company A stay signed in (their sign-in is their own).
    assert.equal((await call(worker, "/api/me", { session: B.session })).status, 200);
    assert.equal((await call(worker, "/api/me", { session: D })).status, 200);
    // Wrong current passwords count toward the same lockout as sign-in.
    let last;
    for (let i = 0; i < 9; i += 1) last = await pw(B.session, { currentPassword: "nope-nope-nope-" + i, newPassword: "a-brand-new-pass-2" });
    assert.equal(last.status, 429);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
