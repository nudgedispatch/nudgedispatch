// Trip report API: ordering, server timestamps, same-address pickup/drop-off, the Add stop ride-type
// rule enforced server-side, append-only corrections and undo, permissions, platform read-only + audit,
// and that progress responses are unchanged. Local wrangler + local D1 only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, openPlatform, addDriver, applyMigrations, testConfig, etDay } from "./helpers-docs.js";

test("trip report: ordered append-only log per ride, Add stop rule, permissions, platform read-only", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-trip-"));
  const cfg = testConfig("trip");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const platform = await openPlatform(worker, persistTo, cfg.file);
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const ana = await addDriver(worker, A.session, A.slug, "Ana Cruz", "river77");
    const clientId = (await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Rita Rider", phone: "404-555-0101" } })).data.client.id;
    const mk = async (body) => {
      const r = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId, date: etDay(1), time: "10:00", passengers: 1, fare: "50", driverUserId: sam.id, ...body } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.ride;
    };
    const step = async (who, ride, s, from, undo = false) => {
      const r = await call(worker, `/api/rides/${ride.id}/progress`, { method: "POST", session: who, body: { step: s, from, ...(undo ? { undo: true } : {}) } });
      assert.equal(r.status, 200, s + " " + JSON.stringify(r.data));
      return r;
    };
    const drive = async (who, ride, through = "Completed") => {
      const steps = ["En route", "Arrived", "Picked up", "Completed"];
      let from = "";
      for (const s of steps) { await step(who, ride, s, from); from = s; if (s === through) break; }
    };
    const log = (who, ride) => call(worker, `/api/rides/${ride.id}/trip-log`, { session: who });
    const add = (who, ride, body) => call(worker, `/api/rides/${ride.id}/trip-log`, { method: "POST", session: who, body });

    // ---- one-way, no stops: pickup + drop-off logged by taps; Add stop refused server-side ----
    const oneWay = await mk({ pickup: "100 Main St", dropoff: "ATL Airport", tripType: "one-way" });
    const t0 = Date.now();
    await drive(sam.session, oneWay, "Picked up");
    let r = await add(sam.session, oneWay, { kind: "stop", address: "5 Elm St" });
    assert.equal(r.status, 409, "one-way ride with no stops: Add stop refused");
    assert.match(r.data.error, /hourly rides and rides with stops/);
    await step(sam.session, oneWay, "Completed", "Picked up");
    r = await log(sam.session, oneWay);
    assert.equal(r.status, 200);
    assert.equal(r.data.trip.canAddStop, false);
    assert.equal(r.data.trip.canWrite, true);
    assert.deepEqual(r.data.trip.entries.map((e) => [e.seq, e.kind, e.address]), [[1, "pickup", "100 Main St"], [2, "dropoff", "ATL Airport"]]);
    assert.ok(r.data.trip.entries.every((e) => e.at >= t0 && e.at <= Date.now()), "server timestamps");
    assert.ok(r.data.trip.entries[0].at <= r.data.trip.entries[1].at);

    // Round trip with no stops: same refusal.
    const rt = await mk({ pickup: "1 A St", dropoff: "2 B St", tripType: "round-trip", date: etDay(2) });
    await drive(sam.session, rt, "Picked up");
    assert.equal((await add(sam.session, rt, { kind: "stop", address: "5 Elm St" })).status, 409);

    // ---- hourly, same pickup and drop-off, no itinerary: stops stack in order, arrived/departed, navigate ----
    const hourly = await mk({ pickup: "1 Peachtree St", dropoff: "1 Peachtree St", tripType: "hourly", date: etDay(3) });
    assert.equal((await add(sam.session, hourly, { kind: "stop", address: "Too early" })).status, 201, "allowed before pickup too (status scheduled)");
    const hourly2 = await mk({ pickup: "1 Peachtree St", dropoff: "1 Peachtree St", tripType: "hourly", date: etDay(4) });
    await drive(sam.session, hourly2, "Picked up");
    const s1 = await add(sam.session, hourly2, { kind: "stop", address: "Lenox Square", lat: 33.8463, lng: -84.3621 });
    assert.equal(s1.status, 201, JSON.stringify(s1.data));
    assert.equal(s1.data.entry.seq, 2);
    assert.equal(s1.data.trip.navigate[0].url, "https://www.google.com/maps/dir/?api=1&destination=Lenox%20Square&travelmode=driving&dir_action=navigate");
    assert.equal((await add(sam.session, hourly2, { kind: "arrived", refSeq: 2 })).status, 201);
    assert.equal((await add(sam.session, hourly2, { kind: "departed", refSeq: 2 })).status, 201);
    assert.equal((await add(sam.session, hourly2, { kind: "stop", address: "Ponce City Market" })).data.entry.seq, 5);
    assert.equal((await add(sam.session, hourly2, { kind: "arrived", refSeq: 1 })).status, 400, "arrived only on a stop");
    assert.equal((await add(sam.session, hourly2, { kind: "stop", address: "" })).status, 400);
    assert.equal((await add(sam.session, hourly2, { kind: "pickup", address: "x" })).status, 400, "pickup comes only from the Picked up tap");
    // Correction appends; the original stays.
    assert.equal((await add(sam.session, hourly2, { kind: "correction", refSeq: 5, address: "Ponce City Market, 675 Ponce de Leon Ave" })).data.entry.seq, 6);
    await step(sam.session, hourly2, "Completed", "Picked up");
    r = await log(A.session, hourly2);
    assert.equal(r.status, 200, "owner reads it");
    const entries = r.data.trip.entries;
    assert.deepEqual(entries.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7], "contiguous order");
    assert.deepEqual(entries.map((e) => e.kind), ["pickup", "stop", "arrived", "departed", "stop", "correction", "dropoff"]);
    assert.equal(entries[0].address, "1 Peachtree St");
    assert.equal(entries[6].address, "1 Peachtree St", "same-address pickup and drop-off both recorded");
    assert.equal(entries[4].address, "Ponce City Market", "corrected entry unchanged");
    assert.equal(entries[1].lat, 33.8463);
    for (let i = 1; i < entries.length; i++) assert.ok(entries[i].at >= entries[i - 1].at, "timestamps never go backwards");
    assert.equal(r.data.trip.canWrite, false, "owner of a fleet ride is read-only");
    assert.equal((await add(A.session, hourly2, { kind: "stop", address: "x" })).status, 403, "owner cannot write the driver's log");

    // Append-only at the database too.
    await assert.rejects(sql(persistTo, cfg.file, `UPDATE ride_trip_log SET address = 'x' WHERE ride_id = '${hourly2.id}';`), /append-only/);
    await assert.rejects(sql(persistTo, cfg.file, `DELETE FROM ride_trip_log WHERE ride_id = '${hourly2.id}';`), /append-only/);

    // ---- multi-stop ride: planned stops logged at pickup; Add stop allowed as fallback ----
    const multi = await mk({ pickup: "100 Main St", dropoff: "ATL Airport", tripType: "one-way", stops: ["Stop X", "Stop Y"], date: etDay(5) });
    await drive(sam.session, multi, "Picked up");
    assert.equal((await add(sam.session, multi, { kind: "stop", address: "Extra stop" })).status, 201);
    assert.equal((await add(sam.session, multi, { kind: "arrived", refSeq: 2 })).status, 201, "arrived at a planned stop");
    await step(sam.session, multi, "Completed", "Picked up");
    r = await log(sam.session, multi);
    assert.equal(r.data.trip.canAddStop, true);
    assert.deepEqual(r.data.trip.entries.map((e) => [e.kind, e.source, e.address]), [
      ["pickup", "progress", "100 Main St"], ["stop", "planned", "Stop X"], ["stop", "planned", "Stop Y"],
      ["stop", "driver", "Extra stop"], ["arrived", "driver", "Stop X"], ["dropoff", "progress", "ATL Airport"],
    ]);

    // ---- undo is logged, redo logs again, nothing is rewritten ----
    await step(sam.session, multi, "Picked up", "Completed", true);
    await step(sam.session, multi, "Completed", "Picked up");
    r = await log(sam.session, multi);
    assert.deepEqual(r.data.trip.entries.slice(6).map((e) => [e.seq, e.kind, e.note, e.refSeq]), [[7, "correction", "undo", 6], [8, "dropoff", "", null]]);

    // ---- report closes 24 h after drop-off ----
    await sql(persistTo, cfg.file, `UPDATE rides SET completed_at = ${Date.now() - 25 * 3600 * 1000} WHERE id = '${hourly2.id}';`);
    assert.equal((await add(sam.session, hourly2, { kind: "stop", address: "Late" })).status, 409);

    // ---- permissions ----
    assert.equal((await log(ana.session, hourly2)).status, 404, "another driver in the same fleet");
    assert.equal((await add(ana.session, multi, { kind: "stop", address: "x" })).status, 404);
    assert.equal((await log(B.session, hourly2)).status, 404, "another fleet's owner");
    assert.equal((await log(undefined, hourly2)).status, 401);
    assert.equal((await log(platform, hourly2)).status, 404, "platform uses its read-only route");
    assert.equal((await add(platform, hourly2, { kind: "stop", address: "x" })).status, 404);
    assert.equal((await add(sam.session, multi, { kind: "stop", address: "x" }).then(() => call(worker, `/api/rides/${multi.id}/trip-log`, { method: "POST", session: { cookie: sam.session.cookie }, body: { kind: "stop", address: "x" } }))).status, 403, "CSRF required");
    const pv = await call(worker, `/api/platform/rides/${hourly2.id}/trip-log`, { session: platform });
    assert.equal(pv.status, 200);
    assert.equal(pv.data.readOnly, true);
    assert.equal(pv.data.trip.entries.length, 7);
    assert.equal(pv.data.trip.canWrite, false);
    assert.equal((await call(worker, `/api/platform/rides/${hourly2.id}/trip-log`, { session: A.session })).status, 404);
    const audit = await call(worker, "/api/platform/audit", { session: platform });
    assert.ok(audit.data.audit.some((a) => a.action === "trip_log.view" && a.targetId === hourly2.id), "platform view audited");

    // ---- individual (solo) owner drives their own ride and writes its log ----
    const soloClient = (await call(worker, "/api/clients", { method: "POST", session: solo.session, body: { name: "Solo Rider", phone: "404-555-0109" } })).data.client.id;
    const soloRide = (await call(worker, "/api/rides", { method: "POST", session: solo.session, body: { clientId: soloClient, date: etDay(6), time: "09:00", pickup: "H", dropoff: "H", passengers: 1, fare: "40", tripType: "hourly" } })).data.ride;
    await drive(solo.session, soloRide, "Picked up");
    assert.equal((await add(solo.session, soloRide, { kind: "stop", address: "Somewhere" })).status, 201);

    // ---- existing progress flow unchanged: same response shape, ride fields as before ----
    const plainRide = await mk({ pickup: "P", dropoff: "D", date: etDay(7) });
    const res = await step(sam.session, plainRide, "En route", "");
    assert.deepEqual(Object.keys(res.data).sort(), ["ok", "ride"]);
    assert.equal(res.data.ride.schedule.progress, "En route");
    assert.equal((await log(sam.session, plainRide)).data.trip.entries.length, 0, "En route logs nothing");
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
