// Trip report API against a local Worker and local D1 only: hours (duty taps), automatic driving time,
// trip records with stops and step times, 90-day window, per-company and per-driver scoping,
// export, corrections, append-only triggers, and the missing-table fallback. Nothing touches live data.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, addDriver, applyMigrations, testConfig } from "./helpers-docs.js";

// Calendar-day arithmetic on the Eastern date, so a late-evening run or a DST change cannot shift the day.
function etDay(offset) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label) {
  for (let i = 0; i < 40; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  assert.fail("timed out waiting for " + label);
}

test("trip report: hours, trips with stops, 90-day window, scoping, export", { timeout: 400000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-tripreport-"));
  const cfg = testConfig("tripreport");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const ana = await addDriver(worker, A.session, A.slug, "Ana Cruz", "river77");
    const bob = await addDriver(worker, B.session, B.slug, "Bob Fox", "pine5555");
    const mkClient = async (who) => (await call(worker, "/api/clients", { method: "POST", session: who, body: { name: "Rita Rider", phone: "404-555-0188" } })).data.client.id;
    const clientA = await mkClient(A.session);
    const mk = async (who, clientId, body) => {
      const r = await call(worker, "/api/rides", { method: "POST", session: who, body: { clientId, date: etDay(0), time: "10:00", passengers: 1, fare: "50", ...body } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.ride;
    };
    const step = async (who, ride, s, from) => {
      const r = await call(worker, `/api/rides/${ride.id}/progress`, { method: "POST", session: who, body: { step: s, from } });
      assert.equal(r.status, 200, s + " " + JSON.stringify(r.data));
    };
    const report = (who, qs = "") => call(worker, "/api/trip-report" + qs, { session: who });
    const tap = (who, status, extra = {}) => call(worker, "/api/duty", { method: "POST", session: who, body: { status, clientAt: new Date().toISOString(), ...extra } });

    // ---- hours: taps, unchanged repeat, validation, auth ----
    assert.equal((await call(worker, "/api/duty")).status, 401);
    assert.equal((await call(worker, "/api/duty", { method: "POST", body: { status: "on_duty" } })).status, 401);
    let r = await call(worker, "/api/duty", { session: sam.session });
    assert.equal(r.status, 200);
    assert.equal(r.data.recorded, false);
    assert.equal(r.data.status, "off_duty");
    assert.equal((await tap(sam.session, "flying")).status, 400);
    assert.equal((await tap(sam.session, "on_duty", { clientAt: "not a time" })).status, 400);
    assert.equal((await call(worker, "/api/duty", { method: "POST", session: { cookie: sam.session.cookie }, body: { status: "on_duty" } })).status, 403, "CSRF required");
    r = await tap(sam.session, "on_duty");
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, "on_duty");
    assert.equal(r.data.name, "Sam Lee");
    assert.equal(r.data.open, true);
    assert.equal((await tap(sam.session, "on_duty")).data.unchanged, true);
    assert.equal((await tap(sam.session, "on_duty", { rideId: "00000000-0000-0000-0000-000000000000" })).status, 404);

    // ---- a multi-stop ride: assigned snapshot, driving starts at En route, stop log, completed snapshot ----
    const multi = await mk(A.session, clientA, { pickup: "100 Main St", dropoff: "ATL Airport", tripType: "one-way", stops: ["Stop X", "Stop Y"], driverUserId: sam.id });
    let rep = await until(async () => {
      const x = await report(A.session);
      return x.data.trips.find((t) => t.rideId === multi.id && t.kind === "assigned") && x;
    }, "assigned snapshot");
    assert.equal(rep.data.trips.find((t) => t.rideId === multi.id).driver, "Sam Lee");
    assert.deepEqual(rep.data.trips.find((t) => t.rideId === multi.id).stops, ["Stop X", "Stop Y"]);
    await step(sam.session, multi, "En route", "");
    assert.equal((await call(worker, "/api/duty", { session: sam.session })).data.status, "driving", "En route starts driving time");
    await step(sam.session, multi, "Arrived", "En route");
    await step(sam.session, multi, "Picked up", "Arrived");
    const lg = (body) => call(worker, `/api/rides/${multi.id}/trip-log`, { method: "POST", session: sam.session, body });
    assert.equal((await lg({ kind: "stop", address: "Extra stop" })).status, 201);
    assert.equal((await lg({ kind: "arrived", refSeq: 2 })).status, 201);
    await sleep(30);
    assert.equal((await lg({ kind: "departed", refSeq: 2 })).status, 201);
    await step(sam.session, multi, "Completed", "Picked up");
    rep = await report(A.session);
    const trip = rep.data.trips.find((t) => t.rideId === multi.id);
    assert.equal(trip.kind, "completed");
    assert.deepEqual(trip.history.map((h) => h.kind), ["assigned", "completed"]);
    assert.deepEqual(trip.stops, ["Stop X", "Stop Y", "Extra stop"], "planned and driver-added stops");
    assert.deepEqual(trip.stages.map((s) => s.stage), ["En route", "Arrived", "Picked up", "Completed"]);
    assert.deepEqual(trip.stopLog.filter((e) => e.kind !== "stop").map((e) => [e.kind, e.address]), [["arrived", "Stop X"], ["departed", "Stop X"]]);
    assert.equal(trip.stopDwell.length, 1);
    assert.equal(trip.fareCents, 5000, "owner sees the fare");
    assert.equal(trip.kept, true);
    assert.ok(trip.totalMin != null && trip.recordedAt > 0);
    const samRow = rep.data.people.find((p) => p.userId === sam.id);
    assert.ok(samRow.totals.driving >= 0 && samRow.days.length === 1);
    assert.equal(samRow.openDays, 1, "no Off duty tap yet: the day is open");
    assert.ok(samRow.days[0].events.some((e) => e.source === "ride_progress" && e.status === "driving"));
    await tap(sam.session, "off_duty");
    rep = await report(A.session);
    assert.equal(rep.data.people.find((p) => p.userId === sam.id).openDays, 0);

    // ---- cancelled ride keeps a record; a deleted ride's record survives ----
    const cancelled = await mk(A.session, clientA, { pickup: "1 A St", dropoff: "2 B St", driverUserId: ana.id, date: etDay(1) });
    await until(async () => (await report(A.session, `?from=${etDay(0)}&to=${etDay(2)}`)).data.trips.find((t) => t.rideId === cancelled.id), "ana assigned");
    assert.equal((await call(worker, `/api/rides/${cancelled.id}/cancel`, { method: "POST", session: A.session, body: {} })).status, 200);
    rep = await report(A.session, `?from=${etDay(0)}&to=${etDay(2)}`);
    let ct = rep.data.trips.find((t) => t.rideId === cancelled.id);
    assert.equal(ct.kind, "cancelled");
    assert.deepEqual(ct.history.map((h) => h.kind), ["assigned", "cancelled"]);
    await sql(persistTo, cfg.file, `PRAGMA foreign_keys = OFF; DELETE FROM rides WHERE id = '${cancelled.id}';`);
    rep = await report(A.session, `?from=${etDay(0)}&to=${etDay(2)}`);
    ct = rep.data.trips.find((t) => t.rideId === cancelled.id);
    assert.ok(ct && ct.kept, "the kept record outlives the deleted ride");

    // ---- a live ride that has no record yet still shows, marked as live ----
    const live = await mk(A.session, clientA, { pickup: "9 L St", dropoff: "8 M St", date: etDay(2) });
    rep = await report(A.session, `?from=${etDay(0)}&to=${etDay(3)}`);
    const lt = rep.data.trips.find((t) => t.rideId === live.id);
    assert.equal(lt.kept, false);
    assert.equal(lt.driver, "");

    // ---- scoping: driver sees only their own, no fares, no other drivers ----
    const anaRide = await mk(A.session, clientA, { pickup: "5 C St", dropoff: "6 D St", driverUserId: ana.id });
    await until(async () => (await report(ana.session)).data.trips.find((t) => t.rideId === anaRide.id), "ana own trip");
    const samView = await report(sam.session, `?driver=${ana.id}`);
    assert.equal(samView.status, 200);
    assert.deepEqual(samView.data.trips.map((t) => t.rideId), [multi.id], "driver param ignored; only Sam's trips");
    assert.ok(samView.data.trips.every((t) => !("fareCents" in t)));
    assert.deepEqual(samView.data.people.map((p) => p.userId), [sam.id]);
    assert.deepEqual(samView.data.drivers, [], "driver sees no roster");
    assert.equal(samView.data.chain, undefined);
    assert.equal(JSON.stringify(samView.data).includes("555-0188"), false, "no phone numbers in the report");
    assert.equal(JSON.stringify(rep.data).includes("555-0188"), false);
    const anaView = await report(ana.session);
    assert.ok(anaView.data.trips.every((t) => t.userId === ana.id));
    const filtered = await report(A.session, `?driver=${ana.id}&from=${etDay(0)}&to=${etDay(3)}`);
    assert.ok(filtered.data.trips.length >= 1 && filtered.data.trips.every((t) => t.userId === ana.id));
    assert.equal((await report(A.session, "?driver=nope")).status, 400);
    // Another fleet sees nothing of A's.
    const bView = await report(B.session);
    assert.deepEqual(bView.data.trips, []);
    assert.ok(!JSON.stringify(bView.data).includes("Sam Lee"));
    assert.equal((await report(undefined)).status, 401);
    assert.equal((await report(B.session, `?driver=${sam.id}`)).data.people.some((p) => p.userId === sam.id), false);
    await tap(bob.session, "on_duty");
    assert.equal((await report(A.session)).data.people.some((p) => p.name === "Bob Fox"), false, "hours stay inside their company");

    // ---- 90-day window is a query filter; older rows stay stored ----
    const old = etDay(-120);
    const mid = etDay(-30);
    const ins = (id, date) => `INSERT INTO trip_snapshots (id, company_id, seq, ride_id, kind, user_id, driver_name, passenger, pickup, dropoff, stops, service_date, scheduled_time, stages, server_ts, prev_hash, row_hash)
      SELECT '${id}', company_id, (SELECT MAX(seq) + 1 FROM trip_snapshots WHERE company_id = u.company_id), 'gone-${id}', 'completed', u.id, 'Sam Lee', 'Old Pax', 'p', 'd', '[]', '${date}', '${date} 09:00', '{}', 1, 'x', 'x' FROM users u WHERE u.email = 'owner-a@example.test';`;
    await sql(persistTo, cfg.file, ins("old-1", old) + ins("mid-1", mid));
    rep = await report(A.session, `?from=${etDay(-200)}&to=${etDay(0)}`);
    assert.equal(rep.data.window.clamped, true);
    assert.equal(rep.data.window.from, etDay(-89));
    const dates = rep.data.trips.map((t) => t.serviceDate);
    assert.ok(dates.includes(mid), "30 days ago is inside the window");
    assert.ok(!dates.includes(old), "120 days ago is outside the window");
    const stored = await sql(persistTo, cfg.file, "SELECT COUNT(*) AS n FROM trip_snapshots WHERE service_date = '" + old + "';", true);
    assert.equal(stored[0].n, 1, "nothing purged");
    rep = await report(A.session, `?from=${etDay(-31)}&to=${etDay(-29)}&verify=1`);
    assert.deepEqual(rep.data.trips.map((t) => t.serviceDate), [mid]);
    assert.equal(rep.data.chain.trips.ok, false, "hand-inserted rows break the chain: tamper is detected");
    assert.equal(rep.data.chain.duty.ok, true);
    const bChain = await report(B.session, "?verify=1");
    assert.equal(bChain.data.chain.duty.ok, true, "each company has its own chain");

    // ---- append-only at the database ----
    await assert.rejects(sql(persistTo, cfg.file, "UPDATE duty_events SET status = 'off_duty';"), /append-only/);
    await assert.rejects(sql(persistTo, cfg.file, "DELETE FROM duty_events;"), /append-only/);
    await assert.rejects(sql(persistTo, cfg.file, "UPDATE trip_snapshots SET passenger = 'x';"), /append-only/);
    await assert.rejects(sql(persistTo, cfg.file, "DELETE FROM trip_snapshots;"), /append-only/);

    // ---- corrections: owner only, reason required, same company, shows in the report ----
    const fix = (who, body) => call(worker, "/api/duty/correct", { method: "POST", session: who, body });
    assert.equal((await fix(sam.session, { userId: sam.id, status: "off_duty", reason: "x" })).status, 403);
    assert.equal((await fix(A.session, { userId: sam.id, status: "off_duty", reason: " " })).status, 400);
    assert.equal((await fix(A.session, { userId: sam.id, status: "nope", reason: "x" })).status, 400);
    assert.equal((await fix(A.session, { userId: bob.id, status: "off_duty", reason: "x" })).status, 404, "not another company's driver");
    r = await fix(A.session, { userId: sam.id, status: "off_duty", reason: "Forgot to tap off" });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.event.byOwner, true);
    rep = await report(A.session);
    assert.ok(rep.data.people.find((p) => p.userId === sam.id).days[0].events.some((e) => e.reason === "Forgot to tap off"));

    // ---- export: owner only, CSV and HTML, checksum, audit row ----
    const exp = (who, body) => worker.fetch("http://127.0.0.1/api/trip-report/export", { method: "POST", headers: { "x-nudge-client": "1", "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf }, body: JSON.stringify(body) });
    assert.equal((await exp(sam.session, { format: "csv" })).status, 403, "drivers cannot export");
    assert.equal((await exp(A.session, { format: "pdf" })).status, 400);
    const csv = await exp(A.session, { format: "csv", from: etDay(-5), to: etDay(3) });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(csv.headers.get("content-disposition"), /trip-report-.*\.csv/);
    const csvText = await csv.text();
    assert.equal(csv.headers.get("x-content-sha256").length, 64);
    assert.match(csvText, /^record_type,person/);
    assert.match(csvText, /Sam Lee/);
    assert.match(csvText, /Stop X > Stop Y > Extra stop/);
    assert.match(csvText, /Forgot to tap off/);
    assert.match(csvText, /\nchecksum,[0-9a-f]{64}\n$/);
    assert.ok(!csvText.includes("Bob Fox") && !csvText.includes("555-0188"));
    const html = await exp(A.session, { format: "html", from: etDay(-5), to: etDay(3), driver: sam.id });
    assert.equal(html.status, 200);
    const htmlText = await html.text();
    assert.match(htmlText, /Fleet A/);
    assert.ok(!htmlText.includes("Ana Cruz"), "driver filter applies to the file");
    assert.equal((await exp(A.session, { format: "csv", driver: "bad" })).status, 400);
    const audit = await sql(persistTo, cfg.file, "SELECT format, chain_ok FROM trip_report_exports ORDER BY created_at;", true);
    assert.deepEqual(audit.map((a) => a.format), ["csv", "html"]);
    assert.equal(audit[0].chain_ok, 0, "the hand-inserted rows are flagged in the export record");

    // ---- individual account: the owner is the driver ----
    const soloClient = await mkClient(solo.session);
    const soloRide = await mk(solo.session, soloClient, { pickup: "1 S St", dropoff: "2 T St" });
    await step(solo.session, soloRide, "En route", "");
    await step(solo.session, soloRide, "Arrived", "En route");
    await step(solo.session, soloRide, "Picked up", "Arrived");
    await step(solo.session, soloRide, "Completed", "Picked up");
    rep = await report(solo.session);
    assert.equal(rep.data.trips.find((t) => t.rideId === soloRide.id).kind, "completed");
    assert.equal(rep.data.people[0].name, "Owner");
    assert.ok(rep.data.people[0].days[0].events.some((e) => e.status === "driving"));
    assert.equal((await tap(solo.session, "off_duty")).status, 200);

    // ---- tables missing (migration not applied): rides, steps and the report still work ----
    await sql(persistTo, cfg.file, "DROP TRIGGER duty_events_no_delete; DROP TRIGGER duty_events_no_update; DROP TRIGGER trip_snapshots_no_delete; DROP TRIGGER trip_snapshots_no_update; DROP TABLE duty_events; DROP TABLE trip_snapshots; DROP TABLE trip_report_exports;");
    const pre = await mk(A.session, clientA, { pickup: "3 P St", dropoff: "4 Q St", driverUserId: sam.id, date: etDay(1) });
    await step(sam.session, pre, "En route", "");
    await step(sam.session, pre, "Arrived", "En route");
    await step(sam.session, pre, "Picked up", "Arrived");
    await step(sam.session, pre, "Completed", "Picked up");
    assert.equal((await call(worker, `/api/rides/${pre.id}/cancel`, { method: "POST", session: A.session, body: {} })).status, 409, "completed ride, unchanged behavior");
    rep = await report(A.session, `?from=${etDay(0)}&to=${etDay(3)}`);
    assert.equal(rep.status, 200);
    assert.equal(rep.data.schemaMissing, true);
    assert.ok(rep.data.trips.some((t) => t.rideId === pre.id && !t.kept), "live rides still listed");
    r = await call(worker, "/api/duty", { session: sam.session });
    assert.equal(r.data.schemaMissing, true);
    assert.equal((await tap(sam.session, "on_duty")).status, 409);
    assert.equal((await exp(A.session, { format: "csv" })).status, 409);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
