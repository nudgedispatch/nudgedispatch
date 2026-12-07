// Code deployed before migration 0023 is applied: rides, assignment and progress keep working,
// the new routes answer "database update needed". Local wrangler + local D1 only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, addDriver, photo, applyMigrations, testConfig, etDay } from "./helpers-docs.js";

test("without migration 0023 the app still works and the new routes say a database update is needed", { timeout: 200000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-docs-pre-"));
  const cfg = testConfig("pre");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    await sql(persistTo, cfg.file, "DROP TABLE ride_trip_log; DROP TABLE driver_document_audit; DROP TABLE driver_documents; ALTER TABLE companies DROP COLUMN require_driver_docs;");
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const clientId = (await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Rita", phone: "404-555-0101" } })).data.client.id;
    const ride = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId, date: etDay(1), time: "10:00", pickup: "P", dropoff: "D", passengers: 1, fare: "50", driverUserId: sam.id, tripType: "hourly" } });
    assert.equal(ride.status, 201, JSON.stringify(ride.data));
    let from = "";
    for (const s of ["En route", "Arrived", "Picked up", "Completed"]) {
      const r = await call(worker, `/api/rides/${ride.data.ride.id}/progress`, { method: "POST", session: sam.session, body: { step: s, from } });
      assert.equal(r.status, 200, s + " " + JSON.stringify(r.data));
      from = s;
    }
    const tl = await call(worker, `/api/rides/${ride.data.ride.id}/trip-log`, { session: A.session });
    assert.equal(tl.status, 200);
    assert.equal(tl.data.schemaMissing, true);
    assert.equal((await call(worker, `/api/rides/${ride.data.ride.id}/trip-log`, { method: "POST", session: sam.session, body: { kind: "stop", address: "x" } })).status, 409);
    assert.equal((await call(worker, "/api/driver-docs/me", { session: sam.session })).status, 409);
    assert.equal((await call(worker, "/api/driver-docs/me/insurance", { method: "PUT", session: sam.session, raw: photo("2030-01-01") })).status, 409);
    assert.equal((await call(worker, "/api/driver-docs/badge", { session: A.session })).data.needsReview, 0);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
