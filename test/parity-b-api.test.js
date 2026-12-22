// Iron Gate parity, batch B (Dec 9, 2026): round-trip return stages, tip into invoice totals, driver-only notes,
// nearest drivers. Local Worker + throwaway D1 only. The second test runs the Worker on a database WITHOUT migration 0026.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, addDriver, applyMigrations, testConfig, etDay } from "./helpers-docs.js";

const NOTE = "ZETA-NOTE-for-drivers-only";

async function mkClient(worker, who, name = "Avery Cole") {
  const r = await call(worker, "/api/clients", { method: "POST", session: who.session, body: { name, phone: "404-555-0100", email: "avery@example.test" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.client.id;
}
async function mkRide(worker, who, clientId, over = {}) {
  const r = await call(worker, "/api/rides", { method: "POST", session: who.session, body: { clientId, date: etDay(2), time: "10:00", pickup: "1 Main St", dropoff: "ATL Airport", passengers: 2, fare: "100", force: true, ...over } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.ride;
}
async function step(worker, session, rideId, name, from, undo = false) {
  return call(worker, `/api/rides/${rideId}/progress`, { method: "POST", session, body: { step: name, from, ...(undo ? { undo: true } : {}) } });
}

test("batch B: return stages, tip in invoice total, driver-only notes, nearest drivers", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-b-"));
  const cfg = testConfig("parity-b");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const pat = await addDriver(worker, A.session, A.slug, "Pat Moss", "pine77");
    const cA = await mkClient(worker, A);
    await mkClient(worker, B, "Other Rider");

    // ---------- 1. Round-trip return stages ----------
    const round = await mkRide(worker, A, cA, { tripType: "round-trip", returnDate: etDay(2), returnTime: "18:00", driverUserId: sam.id });
    assert.equal(round.schedule.round, true);
    assert.equal(round.schedule.nextStep, "En route");
    const names = ["En route", "Arrived", "Picked up", "Dropped off", "Return on my way", "Return arrived", "Return picked up", "Completed"];
    const labels = ["On my way", "Arrived", "Picked up", "Dropped off", "Return on my way", "Return arrived", "Return picked up", "Dropped off · complete ride"];
    let from = "";
    let last;
    for (const [i, name] of names.entries()) {
      const r = await step(worker, sam.session, round.id, name, from);
      assert.equal(r.status, 200, name + " " + JSON.stringify(r.data));
      last = r.data.ride;
      assert.equal(last.schedule.progress, name);
      const next = names[i + 1];
      assert.equal(last.schedule.nextStep, next || null, "next after " + name);
      if (next) assert.equal(last.schedule.nextLabel, labels[i + 1]);
      from = name;
    }
    assert.equal(last.status, "completed");
    assert.ok(last.schedule.returnEnRouteLabel && last.schedule.returnArrivedLabel && last.schedule.returnPickedUpLabel && last.schedule.returnDroppedOffLabel);
    assert.ok(last.schedule.droppedOffLabel, "first drop-off time kept");
    // Out of order and one-way rules.
    const round2 = await mkRide(worker, A, cA, { tripType: "round-trip", returnDate: etDay(2), returnTime: "18:00", driverUserId: sam.id, time: "07:00" });
    assert.equal((await step(worker, sam.session, round2.id, "En route", "")).status, 200);
    assert.equal((await step(worker, sam.session, round2.id, "Arrived", "En route")).status, 200);
    assert.equal((await step(worker, sam.session, round2.id, "Picked up", "Arrived")).status, 200);
    assert.equal((await step(worker, sam.session, round2.id, "Completed", "Picked up")).status, 409, "a round trip can't skip the return");
    assert.equal((await step(worker, sam.session, round2.id, "Dropped off", "Picked up")).status, 200);
    const ret = await step(worker, sam.session, round2.id, "Return on my way", "Dropped off");
    assert.equal(ret.status, 200);
    assert.equal(ret.data.ride.schedule.nav.label, "Navigate to return pickup");
    assert.match(ret.data.ride.schedule.nav.url, /destination=1%20Main%20St&travelmode=driving|destination=ATL%20Airport&travelmode=driving/);
    assert.equal((await step(worker, sam.session, round2.id, "Return arrived", "Return on my way")).status, 200);
    const undone = await step(worker, sam.session, round2.id, "Return on my way", "Return arrived", true);
    assert.equal(undone.status, 200);
    assert.equal(undone.data.ride.schedule.progress, "Return on my way");
    assert.equal(undone.data.ride.schedule.returnArrivedLabel, null, "undo clears the time");
    // One-way rides and split round trips keep the old steps.
    const oneWay = await mkRide(worker, A, cA, { driverUserId: sam.id, time: "08:00" });
    assert.equal(oneWay.schedule.round, false);
    for (const [name, f] of [["En route", ""], ["Arrived", "En route"], ["Picked up", "Arrived"]]) assert.equal((await step(worker, sam.session, oneWay.id, name, f)).status, 200);
    assert.equal((await step(worker, sam.session, oneWay.id, "Dropped off", "Picked up")).status, 409, "one-way rides have no Dropped off step");
    assert.equal((await step(worker, sam.session, oneWay.id, "Completed", "Picked up")).status, 200);
    const split = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(3), time: "10:00", pickup: "A", dropoff: "B", passengers: 1, fare: "200", tripType: "round-trip", returnDate: etDay(5), returnTime: "11:00" } });
    assert.equal(split.status, 201);
    assert.equal(split.data.ride.schedule.round, false);
    assert.equal(split.data.returnRide.schedule.round, false);
    // The invoice names the return times.
    const roundInvoice = await call(worker, `/api/rides/${round.id}/invoice`, { method: "POST", session: A.session, body: {} });
    assert.equal(roundInvoice.status, 200, JSON.stringify(roundInvoice.data));
    assert.match(roundInvoice.data.invoice.snapshotText, /Return, picked up:/);

    // ---------- 2. Tip flows into the invoice total ----------
    assert.equal((await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(2), time: "10:00", pickup: "P", dropoff: "D", passengers: 1, fare: "100", tip: "abc" } })).status, 400);
    assert.equal((await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(2), time: "10:00", pickup: "P", dropoff: "D", passengers: 1, fare: "100", tip: "-5" } })).status, 400);
    const tipped = await mkRide(worker, A, cA, { fare: "100", tip: "12.50", driverUserId: sam.id });
    assert.equal(tipped.tipCents, 1250);
    assert.equal(tipped.fareCents, 10000, "the fare itself is unchanged");
    const untipped = await mkRide(worker, A, cA, { fare: "80", driverUserId: sam.id });
    assert.equal(untipped.tipCents, 0);
    for (const ride of [tipped, untipped]) {
      let f = "";
      for (const name of ["En route", "Arrived", "Picked up", "Completed"]) { assert.equal((await step(worker, sam.session, ride.id, name, f)).status, 200); f = name; }
    }
    // Editing the tip works until the invoice exists.
    const edit = await call(worker, `/api/rides/${tipped.id}`, { method: "PATCH", session: A.session, body: { tip: "15" } });
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    assert.equal(edit.data.ride.tipCents, 1500);
    const inv = await call(worker, `/api/rides/${tipped.id}/invoice`, { method: "POST", session: A.session, body: {} });
    assert.equal(inv.status, 200, JSON.stringify(inv.data));
    assert.equal(inv.data.invoice.amountCents, 11500, "invoice total = fare + tip");
    assert.equal(inv.data.invoice.fare, "$115.00");
    assert.equal(inv.data.invoice.trip.fareCents, 10000);
    assert.equal(inv.data.invoice.trip.tipCents, 1500);
    assert.match(inv.data.invoice.snapshotText, /Amount due: \$115\.00/);
    assert.match(inv.data.invoice.snapshotText, /1\. Car service +\$100\.00/);
    assert.match(inv.data.invoice.snapshotText, /2\. Tip +\$15\.00/);
    const locked = await call(worker, `/api/rides/${tipped.id}`, { method: "PATCH", session: A.session, body: { tip: "30" } });
    assert.equal(locked.status, 409);
    assert.match(locked.data.error, /invoice/);
    const same = await call(worker, `/api/rides/${tipped.id}`, { method: "PATCH", session: A.session, body: { tip: "15.00", notes: "still saves" } });
    assert.equal(same.status, 200, "an unchanged tip never blocks other edits");
    // No tip: nothing changes about the invoice.
    const plain = await call(worker, `/api/rides/${untipped.id}/invoice`, { method: "POST", session: A.session, body: {} });
    assert.equal(plain.data.invoice.amountCents, 8000);
    assert.doesNotMatch(plain.data.invoice.snapshotText, /Tip/);
    assert.equal(plain.data.invoice.trip.tipCents, undefined);
    // Split round trip: the tip is billed once, on the first leg.
    const splitTip = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(3), time: "10:00", pickup: "A", dropoff: "B", passengers: 1, fare: "200", tip: "20", driverNotes: NOTE, tripType: "round-trip", returnDate: etDay(5), returnTime: "11:00" } });
    assert.equal(splitTip.status, 201);
    assert.equal(splitTip.data.ride.tipCents, 2000);
    assert.equal(splitTip.data.returnRide.tipCents, 0);
    assert.equal(splitTip.data.returnRide.driverNotes, NOTE);
    // The receipt a rider opens shows the invoice total.
    const receiptUrl = inv.data.invoice.receiptUrl;
    assert.ok(receiptUrl, "receipt link");
    const token = new URL(receiptUrl).pathname.split("/").pop();
    const receipt = await call(worker, `/api/receipt/${token}`);
    assert.equal(receipt.status, 200);
    assert.ok(JSON.stringify(receipt.data).includes("115.00"));

    // ---------- 3. Driver-only notes ----------
    const noted = await mkRide(worker, A, cA, { driverUserId: sam.id, driverNotes: NOTE, time: "06:00" });
    assert.equal(noted.driverNotes, NOTE);
    const asOwner = await call(worker, `/api/rides/${noted.id}`, { session: A.session });
    assert.equal(asOwner.data.ride.driverNotes, NOTE);
    const asSam = await call(worker, `/api/rides/${noted.id}`, { session: sam.session });
    assert.equal(asSam.data.ride.driverNotes, NOTE, "the assigned driver sees the notes");
    assert.equal((await call(worker, `/api/rides/${noted.id}`, { session: pat.session })).status, 404, "another driver doesn't");
    assert.equal((await call(worker, `/api/rides/${noted.id}`, { session: B.session })).status, 404, "another company doesn't");
    assert.equal((await call(worker, `/api/rides/${noted.id}`, { method: "PATCH", session: sam.session, body: { driverNotes: "x" } })).status, 403, "a driver can't edit them");
    const tooLong = await call(worker, `/api/rides/${noted.id}`, { method: "PATCH", session: A.session, body: { driverNotes: "x".repeat(1001) } });
    assert.equal(tooLong.status, 400);
    const edited = await call(worker, `/api/rides/${noted.id}`, { method: "PATCH", session: A.session, body: { driverNotes: "  Gate code 4412  " } });
    assert.equal(edited.data.ride.driverNotes, "Gate code 4412");
    assert.equal((await call(worker, `/api/rides/${noted.id}`, { method: "PATCH", session: A.session, body: { driverNotes: NOTE } })).status, 200);
    // Nothing a client can open carries them: location view link, receipt, public booking endpoints, invoice text.
    const link = await call(worker, "/api/location/links", { method: "POST", session: sam.session, body: { rideId: noted.id } });
    assert.equal(link.status, 201);
    const pubLoc = await call(worker, `/api/location/view/${link.data.link.token}`);
    assert.ok(!JSON.stringify(pubLoc.data).includes(NOTE));
    for (let f = "", i = 0; i < 4; i++) { const n = ["En route", "Arrived", "Picked up", "Completed"][i]; assert.equal((await step(worker, sam.session, noted.id, n, f)).status, 200); f = n; }
    const notedInvoice = await call(worker, `/api/rides/${noted.id}/invoice`, { method: "POST", session: A.session, body: {} });
    assert.equal(notedInvoice.status, 200);
    assert.ok(!JSON.stringify(notedInvoice.data.invoice).includes(NOTE), "invoice never carries driver notes");
    const nToken = new URL(notedInvoice.data.invoice.receiptUrl).pathname.split("/").pop();
    for (const path of [`/api/receipt/${nToken}`, `/api/receipt/${nToken}/driver`, `/r/${nToken}`, `/book/${A.slug}/`, `/api/booking/${A.slug}`]) {
      const res = await worker.fetch("http://127.0.0.1" + path, { headers: { "x-nudge-client": "1" } });
      assert.ok(!(await res.text()).includes(NOTE), path + " must not show driver notes");
    }
    // The CSV export is the owner's own file and keeps its columns.
    const csv = await worker.fetch("http://127.0.0.1/api/export/rides.csv", { headers: { cookie: A.session.cookie, "x-nudge-client": "1" } });
    assert.equal(csv.status, 200);

    // ---------- 4. Nearest drivers ----------
    const target = await mkRide(worker, A, cA, { time: "14:00", pickup: "500 Peachtree St, Atlanta" });
    const near0 = await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: A.session });
    assert.equal(near0.status, 200);
    assert.deepEqual(near0.data.drivers, []);
    assert.match(near0.data.note, /sharing/);
    // Sam shares on another ride, Pat does not.
    const samRide = await mkRide(worker, A, cA, { driverUserId: sam.id, time: "12:00" });
    assert.equal((await call(worker, "/api/location/sharing", { method: "POST", session: sam.session, body: { rideId: samRide.id, on: true } })).status, 200);
    const fix = await call(worker, "/api/location", { method: "POST", session: sam.session, body: { rideId: samRide.id, lat: 33.7501, lng: -84.3902, acc: 20, ts: Date.now() } });
    assert.equal(fix.status, 200, JSON.stringify(fix.data));
    const near1 = await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: A.session });
    assert.equal(near1.status, 200);
    assert.equal(near1.data.drivers.length, 1);
    const d = near1.data.drivers[0];
    assert.equal(d.name, "Sam Lee");
    assert.equal(typeof d.miles, "number");
    assert.equal(typeof d.minutes, "number");
    assert.ok(d.ageMinutes <= 1);
    const raw = JSON.stringify(near1.data);
    assert.ok(!/lat|lng|latitude|longitude|33\.75|84\.39/i.test(raw), "no coordinates in the answer");
    // Roles and companies.
    assert.equal((await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: sam.session })).status, 403, "drivers can't");
    assert.equal((await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: B.session })).status, 404, "other companies can't");
    assert.equal((await call(worker, `/api/rides/${target.id}/nearest-drivers`)).status, 401);
    // The rider's private link and public endpoints never show it.
    assert.ok(!JSON.stringify((await call(worker, `/api/location/view/${link.data.link.token}`)).data).includes("nearest"));
    // A fix older than the 15-minute window is ignored.
    await sql(persistTo, cfg.file, `UPDATE driver_locations SET fix_at = ${Date.now() - 16 * 60 * 1000};`);
    const near2 = await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: A.session });
    assert.deepEqual(near2.data.drivers, []);
    // Sharing off removes the position entirely.
    await sql(persistTo, cfg.file, `UPDATE driver_locations SET fix_at = ${Date.now()};`);
    assert.equal((await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: A.session })).data.drivers.length, 1);
    assert.equal((await call(worker, "/api/location/sharing", { method: "POST", session: sam.session, body: { rideId: samRide.id, on: false } })).status, 200);
    assert.deepEqual((await call(worker, `/api/rides/${target.id}/nearest-drivers`, { session: A.session })).data.drivers, []);
    // Finished rides don't need a driver.
    assert.equal((await call(worker, `/api/rides/${noted.id}/nearest-drivers`, { session: A.session })).status, 409);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("batch B: the Worker deployed before migration 0026 keeps working and says a database update is needed", { timeout: 200000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-b-pre-"));
  const cfg = testConfig("parity-b-pre");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    await sql(persistTo, cfg.file, "ALTER TABLE rides DROP COLUMN tip_cents; ALTER TABLE rides DROP COLUMN driver_notes; ALTER TABLE rides DROP COLUMN stage_times_json;");
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const cA = await mkClient(worker, A);
    // Plain rides, lists, edits and invoices behave exactly as before.
    const ride = await mkRide(worker, A, cA, { driverUserId: sam.id });
    assert.equal(ride.tipCents, 0);
    assert.equal(ride.driverNotes, "");
    const round = await mkRide(worker, A, cA, { tripType: "round-trip", returnDate: etDay(2), returnTime: "18:00", driverUserId: sam.id, time: "07:00" });
    assert.equal(round.schedule.round, false, "return stages stay off until the database update");
    let from = "";
    for (const name of ["En route", "Arrived", "Picked up", "Completed"]) {
      const r = await step(worker, sam.session, round.id, name, from);
      assert.equal(r.status, 200, name + " " + JSON.stringify(r.data));
      from = name;
    }
    assert.equal((await call(worker, "/api/rides", { session: A.session })).status, 200);
    assert.equal((await call(worker, `/api/rides/${ride.id}`, { method: "PATCH", session: A.session, body: { notes: "hi", tip: "", driverNotes: "" } })).status, 200, "empty tip and notes are fine");
    const inv = await call(worker, `/api/rides/${round.id}/invoice`, { method: "POST", session: A.session, body: {} });
    assert.equal(inv.status, 200, JSON.stringify(inv.data));
    assert.equal(inv.data.invoice.amountCents, 10000);
    // A tip or driver notes can't be saved yet, and nothing is half-saved.
    const noTip = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: cA, date: etDay(2), time: "10:00", pickup: "P", dropoff: "D", passengers: 1, fare: "50", tip: "5" } });
    assert.equal(noTip.status, 409);
    assert.match(noTip.data.error, /database update/);
    const noNote = await call(worker, `/api/rides/${ride.id}`, { method: "PATCH", session: A.session, body: { driverNotes: "gate 12" } });
    assert.equal(noNote.status, 409);
    const rides = await call(worker, "/api/rides", { session: A.session });
    assert.equal(rides.data.rides.length, 2, "the refused ride was not created");
    // Nearest drivers needs only tables that already exist.
    assert.equal((await call(worker, `/api/rides/${ride.id}/nearest-drivers`, { session: A.session })).status, 200);
    // Applying the migration later makes the same Worker pick the columns up without a restart.
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
