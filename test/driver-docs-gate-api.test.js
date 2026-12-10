// Assignment gate: with the per-company switch off nobody is blocked (existing drivers keep working);
// with it on, every assignment path refuses a driver without four approved documents, including
// preferred-driver auto-assign and its fallback. Local wrangler + local D1/R2 only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, addDriver, photo, applyMigrations, testConfig, etDay } from "./helpers-docs.js";

test("assignment gate on every path, switch off and on; owners exempt; cleared drivers pass", { timeout: 400000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-docs-gate-"));
  const cfg = testConfig("gate");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const S = A.session;
    // Names chosen so the alphabetical fallback order is Ana (uncleared) before Zed (cleared).
    const ana = await addDriver(worker, S, A.slug, "Ana Cruz", "river77");
    const zed = await addDriver(worker, S, A.slug, "Zed Park", "lake48");
    const ownerId = (await call(worker, "/api/drivers", { session: S })).data.drivers.find((d) => d.role === "owner").id;

    // Zed gets all four documents approved; Ana has none.
    for (const [type, marker] of [["license_front", "2031-01-01"], ["license_back", ""], ["insurance", "2031-01-01"], ["registration", "2031-01-01"]]) {
      const u = await call(worker, "/api/driver-docs/me/" + type, { method: "PUT", session: zed.session, raw: photo(marker) });
      assert.equal(u.status, 201, JSON.stringify(u.data));
      assert.equal((await call(worker, `/api/driver-docs/${u.data.document.id}/approve`, { method: "POST", session: S, body: {} })).status, 200);
    }
    assert.equal((await call(worker, "/api/driver-docs/me", { session: zed.session })).data.cleared, true);

    const client = await call(worker, "/api/clients", { method: "POST", session: S, body: { name: "Rita Rider", phone: "404-555-0101" } });
    const clientId = client.data.client.id;
    const plain = (await call(worker, "/api/clients", { method: "POST", session: S, body: { name: "Pat Plain", phone: "404-555-0102" } })).data.client.id;
    const setPreferred = async (id) => assert.equal((await call(worker, "/api/clients/" + clientId, { method: "PATCH", session: S, body: { preferredDriverUserId: id } })).status, 200);
    const mkRide = (body) => call(worker, "/api/rides", { method: "POST", session: S, body: { clientId: plain, time: "10:00", pickup: "Hotel", dropoff: "Airport", passengers: 1, fare: "50", ...body } });
    let phoneN = 300;
    const request = async () => {
      const phone = "404-555-0" + phoneN++;
      assert.equal((await call(worker, "/api/public/book/" + A.slug, { method: "POST", body: { name: "Rider " + phone.slice(-4), phone, date: etDay(20 + phoneN), time: "09:00", passengers: 1, pickup: "100 Main St", dropoff: "ATL Airport" } })).status, 201);
      const rides = (await call(worker, "/api/rides", { session: S })).data.rides;
      const ride = rides.find((x) => x.clientPhone === phone);
      return ride;
    };
    const approveReq = (id, body = {}) => call(worker, "/api/rides/" + id + "/approve", { method: "POST", session: S, body: { fare: "80", ...body } });
    const sched = await call(worker, "/api/schedules", { method: "POST", session: S, body: { clientId: plain, time: "05:30", pickup: "100 Main St", dropoff: "ATL Airport", startDate: etDay(40), weekDays: [0, 1, 2, 3, 4, 5, 6], fare: "60" } });
    assert.equal(sched.status, 201, JSON.stringify(sched.data));
    const sid = sched.data.schedule.id;
    let occ = 40;
    const confirm = (body = {}) => call(worker, `/api/schedules/${sid}/occurrences/${etDay(occ++)}/confirm`, { method: "POST", session: S, body });
    // Schedule template with a default driver (saving a template is not an assignment, so it is never gated).
    const schedAna = await call(worker, "/api/schedules", { method: "POST", session: S, body: { clientId: plain, time: "06:30", pickup: "1 A St", dropoff: "2 B St", startDate: etDay(50), weekDays: [0, 1, 2, 3, 4, 5, 6], fare: "60", driverUserId: ana.id } });
    assert.equal(schedAna.status, 201, JSON.stringify(schedAna.data));
    let occAna = 50;
    const confirmAna = () => call(worker, `/api/schedules/${schedAna.data.schedule.id}/occurrences/${etDay(occAna++)}/confirm`, { method: "POST", session: S, body: {} });

    async function everyPath(expectBlocked) {
      const tag = expectBlocked ? "switch on" : "switch off";
      const want = expectBlocked ? 409 : null;
      const check = (res, okStatus, label) => {
        if (expectBlocked) {
          assert.equal(res.status, want, `${tag}: ${label} ${JSON.stringify(res.data)}`);
          assert.match(res.data.error, /Ana can't take rides yet: .*missing/, label);
        } else assert.equal(res.status, okStatus, `${tag}: ${label} ${JSON.stringify(res.data)}`);
      };
      // 1. createRide with an explicit driver
      const day = etDay(expectBlocked ? 5 : 4);
      let res = await mkRide({ date: day, driverUserId: ana.id });
      check(res, 201, "createRide explicit");
      // 2. updateRide driver change (and nothing else on the ride changes when refused)
      const base = await mkRide({ date: day, driverUserId: "" });
      res = await call(worker, "/api/rides/" + base.data.ride.id, { method: "PATCH", session: S, body: { driverUserId: ana.id, fare: "99", force: true } });
      check(res, 200, "updateRide");
      if (expectBlocked) {
        const after = (await call(worker, "/api/rides/" + base.data.ride.id, { session: S })).data.ride;
        assert.equal(after.driverUserId, null);
        assert.equal(after.fare, "$50.00", "refused PATCH wrote nothing");
      }
      // 3. approve a booking request with an explicit driver
      res = await approveReq((await request()).id, { driverUserId: ana.id });
      check(res, 200, "approve explicit");
      // 4. approve a request that already carries a driver
      const pre = await request();
      await sql(persistTo, cfg.file, `UPDATE rides SET driver_user_id = '${ana.id}' WHERE id = '${pre.id}';`);
      res = await approveReq(pre.id);
      check(res, 200, "approve with existing driver");
      // 5. schedule confirm with an explicit driver
      res = await confirm({ driverUserId: ana.id });
      check(res, 201, "schedule confirm explicit");
      // 6. schedule confirm using the schedule's default driver
      res = await confirmAna();
      check(res, 201, "schedule confirm default driver");
      // 7. preferred-driver auto-assign: approve (no fallback) and createRide/confirm (fallback)
      await setPreferred(ana.id);
      const req = await request();
      assert.equal((await call(worker, "/api/clients/" + req.clientId, { method: "PATCH", session: S, body: { preferredDriverUserId: ana.id } })).status, 200);
      const pick = await approveReq(req.id);
      assert.equal(pick.status, 200, JSON.stringify(pick.data));
      if (expectBlocked) {
        assert.equal(pick.data.ride.driverUserId, null, "approve: uncleared preferred driver left unassigned");
        assert.match(pick.data.driverWarning, /Ana does not have approved documents yet/);
      } else assert.equal(pick.data.ride.driverUserId, ana.id, "switch off: preferred driver assigned as before");
      const auto = await call(worker, "/api/rides", { method: "POST", session: S, body: { clientId, date: etDay(expectBlocked ? 9 : 8), time: "10:00", pickup: "Hotel", dropoff: "Airport", passengers: 1, fare: "50" } });
      assert.equal(auto.status, 201);
      if (expectBlocked) {
        assert.equal(auto.data.ride.driverUserId, zed.id, "createRide: fell back past uncleared Ana to cleared Zed");
        assert.equal(auto.data.driverFellBack, true);
      } else assert.equal(auto.data.ride.driverUserId, ana.id);
      // Fallback skips uncleared drivers: preferred = owner busy? use Zed preferred + booked so fallback is tried.
      await setPreferred(zed.id);
      const busyDay = etDay(expectBlocked ? 11 : 10);
      assert.equal((await mkRide({ date: busyDay, driverUserId: zed.id })).status, 201);
      const fb = await call(worker, "/api/rides", { method: "POST", session: S, body: { clientId, date: busyDay, time: "12:00", pickup: "Hotel", dropoff: "Airport", passengers: 1, fare: "50" } });
      assert.equal(fb.status, 201);
      if (expectBlocked) assert.notEqual(fb.data.ride.driverUserId, ana.id, "fallback never lands on uncleared Ana");
      else assert.equal(fb.data.ride.driverUserId, ana.id, "switch off: fallback picks Ana as before");
      await setPreferred(null);
    }

    // Switch OFF (default): existing, undocumented drivers are not blocked anywhere.
    await everyPath(false);

    // Switch ON.
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: S, body: { required: true } })).status, 200);
    await everyPath(true);

    // Cleared driver passes every explicit path with the switch on.
    assert.equal((await mkRide({ date: etDay(30), driverUserId: zed.id })).status, 201);
    const zb = await mkRide({ date: etDay(31), driverUserId: "" });
    assert.equal((await call(worker, "/api/rides/" + zb.data.ride.id, { method: "PATCH", session: S, body: { driverUserId: zed.id } })).status, 200);
    assert.equal((await approveReq((await request()).id, { driverUserId: zed.id })).status, 200);
    assert.equal((await confirm({ driverUserId: zed.id })).status, 201);
    // The owner is exempt (owners drive their own rides).
    assert.equal((await mkRide({ date: etDay(32), driverUserId: ownerId })).status, 201);
    // Unassigning is always allowed.
    assert.equal((await call(worker, "/api/rides/" + zb.data.ride.id, { method: "PATCH", session: S, body: { driverUserId: null } })).status, 200);

    // An approved document that expires blocks again at once (read-time check, no cron).
    await sql(persistTo, cfg.file, `UPDATE driver_documents SET expires_on = '2026-01-01' WHERE driver_user_id = '${zed.id}' AND doc_type = 'insurance' AND status = 'approved';`);
    const exp = await mkRide({ date: etDay(33), driverUserId: zed.id });
    assert.equal(exp.status, 409);
    assert.match(exp.data.error, /Insurance card expired/);

    // Switch back OFF: nobody blocked.
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: S, body: { required: false } })).status, 200);
    assert.equal((await mkRide({ date: etDay(34), driverUserId: ana.id })).status, 201);
    assert.equal((await mkRide({ date: etDay(35), driverUserId: zed.id })).status, 201);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
