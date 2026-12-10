import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, applyMigrations, boot, concierge, hotel, networkCompany, futureDate } from "./helpers-concierge.js";
import { commissionCents } from "../app/concierge.js";

const HOTEL_ADDRESS = "Avalon Hotel, 400 Avalon Blvd, Alpharetta, GA";
function trip(extra = {}) {
  return { guestFirst: "Daniel", guestInitial: "R", pickup: HOTEL_ADDRESS, dropoff: "ATL Airport Domestic Terminal", date: futureDate(3), time: "14:30", passengers: 2, bags: 1, vehicleClass: "any", ...extra };
}

test("concierge drivers and earnings: picker, favorites, busy driver (return / assign), commission ledger", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-drv-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const h = await hotel(worker);
    const maya = await concierge(worker, { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: h.id });
    const sam = await concierge(worker, { email: "sam@avalon.example", fullName: "Sam Lee", hotelId: h.id });
    const alpha = await networkCompany(worker, { email: "a@alpha.example", name: "Alpha Cars", lat: 34.0805, lng: -84.2766 });
    const bravo = await networkCompany(worker, { email: "b@bravo.example", name: "Bravo Limo", lat: 34.0705, lng: -84.2015 });
    const addDriver = async (session, name, vehicle) => {
      const r = await call(worker, "/api/drivers", { method: "POST", session, body: { name, vehicle } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data.driver.id;
    };
    const ana = await addDriver(alpha, "Ana Cruz", "Black Escalade");
    const ben = await addDriver(alpha, "Ben Ortiz", "Silver Suburban");
    const bravoDriver = await addDriver(bravo, "Cara Diaz", "Black Sprinter");
    // Bravo keeps its drivers private.
    assert.equal((await call(worker, "/api/concierge-network", { method: "PUT", session: bravo, body: { showDrivers: false } })).status, 200);

    const s1 = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip() });
    assert.equal(s1.status, 200, JSON.stringify(s1.data));
    const A = s1.data.companies.find((c) => c.name === "Alpha Cars");
    const B = s1.data.companies.find((c) => c.name === "Bravo Limo");
    assert.deepEqual(A.drivers.map((d) => [d.name, d.vehicle]), [["Ana C.", "Black Escalade"], ["Ben O.", "Silver Suburban"]]);
    assert.equal(B.drivers, null, "a company that opts out shows no drivers");
    assert.ok(!JSON.stringify(s1.data).includes("Cruz"), "first name and last initial only");

    // Favorites are per concierge; only drivers a concierge can be shown can be saved.
    assert.equal((await call(worker, "/api/concierge/favorites", { method: "POST", session: maya, body: { driverId: bravoDriver, companyId: B.id } })).status, 404);
    assert.equal((await call(worker, "/api/concierge/favorites", { method: "POST", session: maya, body: { driverId: ana, companyId: B.id } })).status, 404);
    assert.equal((await call(worker, "/api/concierge/favorites", { method: "POST", session: maya, body: { driverId: ben, companyId: A.id } })).status, 200);
    const favs = await call(worker, "/api/concierge/favorites", { session: maya });
    assert.deepEqual(favs.data.favorites.map((f) => [f.name, f.companyName]), [["Ben O.", "Alpha Cars"]]);
    assert.equal((await call(worker, "/api/concierge/favorites", { session: sam })).data.favorites.length, 0);
    const s2 = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip() });
    const A2 = s2.data.companies.find((c) => c.name === "Alpha Cars");
    assert.equal(A2.drivers[0].name, "Ben O.", "favorites sort first");
    assert.equal(A2.drivers[0].favorite, true);
    assert.equal((await call(worker, `/api/concierge/favorites/${ben}`, { method: "DELETE", session: maya })).status, 200);
    assert.equal((await call(worker, "/api/concierge/favorites", { session: maya })).data.favorites.length, 0);

    // Asking for a driver at a company that keeps drivers private is refused.
    assert.equal((await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip(), companyId: B.id, vehicleId: B.vehicles[0].id, driverId: bravoDriver } })).status, 409);

    // Requested driver free -> assigned on accept.
    const veh = A.vehicles.find((v) => v.name === "SUV");
    const r1 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip(), companyId: A.id, vehicleId: veh.id, driverId: ana } });
    assert.equal(r1.status, 201, JSON.stringify(r1.data));
    const inbox1 = await call(worker, "/api/concierge-inbox", { session: alpha });
    const it1 = inbox1.data.requests.find((q) => q.id === r1.data.request.id);
    assert.equal(it1.requestedDriver.name, "Ana C.");
    assert.equal(it1.busyMode, "return");
    assert.equal(it1.requestedBusy, "");
    const a1 = await call(worker, `/api/concierge-inbox/${r1.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal(a1.status, 200, JSON.stringify(a1.data));
    const seen1 = await call(worker, `/api/concierge/requests/${r1.data.request.id}`, { session: maya });
    assert.equal(seen1.data.request.ride.driver, "Ana C.");
    assert.equal(seen1.data.request.ride.driverVehicle, "Black Escalade");

    // Busy, default "return": Ana is now booked at 14:30, so a second request for her goes back to the concierge.
    const r2 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip({ guestFirst: "Eve" }), companyId: A.id, vehicleId: veh.id, driverId: ana } });
    assert.equal(r2.status, 201);
    const it2 = (await call(worker, "/api/concierge-inbox", { session: alpha })).data.requests.find((q) => q.id === r2.data.request.id);
    assert.match(it2.requestedBusy, /Ana C\. is already booked/);
    const a2 = await call(worker, `/api/concierge-inbox/${r2.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal(a2.status, 200, JSON.stringify(a2.data));
    assert.equal(a2.data.returned, true);
    const seen2 = await call(worker, `/api/concierge/requests/${r2.data.request.id}`, { session: maya });
    assert.equal(seen2.data.request.status, "returned");
    assert.equal(seen2.data.request.canResend, true);
    assert.match(seen2.data.request.reason, /Ana C\./);
    // The same company can be asked again (with any available driver).
    const again = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: { ...seen2.data.trip, parentId: r2.data.request.id } });
    assert.ok(again.data.companies.some((c) => c.name === "Alpha Cars"));

    // Busy, "assign" (platform setting): the owner must pick another driver; the concierge is told.
    assert.equal((await call(worker, "/api/admin/concierge/settings", { method: "PUT", admin: true, body: { settings: { busyDriver: "assign" } } })).status, 200);
    const r3 = await call(worker, "/api/concierge/requests", { method: "POST", session: sam, body: { ...trip({ guestFirst: "Finn" }), companyId: A.id, vehicleId: veh.id, driverId: ana } });
    assert.equal(r3.status, 201);
    const no = await call(worker, `/api/concierge-inbox/${r3.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal(no.status, 409);
    assert.match(no.data.error, /Choose another driver/);
    const a3 = await call(worker, `/api/concierge-inbox/${r3.data.request.id}/accept`, { method: "POST", session: alpha, body: { driverUserId: ben } });
    assert.equal(a3.status, 200, JSON.stringify(a3.data));
    assert.equal(a3.data.driverChanged, true);
    const seen3 = await call(worker, `/api/concierge/requests/${r3.data.request.id}`, { session: sam });
    assert.equal(seen3.data.request.driverChanged, true);
    assert.equal(seen3.data.request.ride.driver, "Ben O.");

    // Ledger: commission only once the ride is completed (default rule: 10%, 10% cap).
    const step = async (rideId, s, from, undo = false) => {
      const r = await call(worker, `/api/rides/${rideId}/progress`, { method: "POST", session: alpha, body: { step: s, from, ...(undo ? { undo: true } : {}) } });
      assert.equal(r.status, 200, s + " " + JSON.stringify(r.data));
    };
    const drive = async (rideId) => { let from = ""; for (const s of ["En route", "Arrived", "Picked up", "Completed"]) { await step(rideId, s, from); from = s; } };
    let earn = await call(worker, "/api/concierge/earnings", { session: maya });
    assert.equal(earn.status, 200, JSON.stringify(earn.data));
    assert.equal(earn.data.totals.rides, 0);
    assert.equal(earn.data.upcoming, 1);
    assert.equal(earn.data.rule, "Up to 10% of the fare (10% is the cap)");
    await drive(a1.data.rideId);
    earn = await call(worker, "/api/concierge/earnings", { session: maya });
    const fare1 = a1.data.fareCents;
    assert.equal(earn.data.totals.rides, 1);
    assert.equal(earn.data.totals.faresCents, fare1);
    assert.equal(earn.data.totals.commissionCents, Math.round(fare1 / 10));
    assert.equal(earn.data.companies[0].name, "Alpha Cars");
    assert.equal(earn.data.companies[0].lines[0].guest, "Daniel R.");
    const owed = await call(worker, "/api/concierge-earnings", { session: alpha });
    assert.equal(owed.data.totals.commissionCents, Math.round(fare1 / 10));
    assert.equal(owed.data.concierges[0].concierge, "Maya T.");
    assert.equal((await call(worker, "/api/concierge-earnings", { session: bravo })).data.totals.rides, 0);
    assert.equal((await call(worker, "/api/concierge/earnings", { session: sam })).data.totals.rides, 0, "credited to the concierge who booked");

    // Undo "Completed" voids the line; completing again restores it.
    await step(a1.data.rideId, "Picked up", "Completed", true);
    earn = await call(worker, "/api/concierge/earnings", { session: maya });
    assert.equal(earn.data.totals.rides, 0);
    assert.equal(earn.data.companies[0].lines[0].status, "void");
    await step(a1.data.rideId, "Completed", "Picked up");
    assert.equal((await call(worker, "/api/concierge/earnings", { session: maya })).data.totals.rides, 1);

    // Commission rule is a platform setting; a completion uses the rule in force then.
    const rule = { mode: "tiered", flatCents: 700, thresholdCents: 10000, percentBp: 1000, capBp: 1000 };
    assert.equal((await call(worker, "/api/admin/concierge/settings", { method: "PUT", admin: true, body: { settings: { commission: rule } } })).status, 200);
    await drive(a3.data.rideId);
    const samEarn = await call(worker, "/api/concierge/earnings", { session: sam });
    assert.equal(samEarn.data.totals.commissionCents, commissionCents(a3.data.fareCents, { ...rule, capCents: null }));

    // A scheduled concierge ride that is cancelled earns nothing.
    const r4 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip({ guestFirst: "Gus", time: "08:00" }), companyId: A.id, vehicleId: veh.id } });
    const a4 = await call(worker, `/api/concierge-inbox/${r4.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal((await call(worker, `/api/rides/${a4.data.rideId}/cancel`, { method: "POST", session: alpha, body: {} })).status, 200);
    const list = await call(worker, "/api/concierge/requests", { session: maya });
    assert.equal(list.data.requests.find((q) => q.id === r4.data.request.id).label, "Ride cancelled");
    assert.equal((await call(worker, "/api/concierge/earnings", { session: maya })).data.totals.rides, 1);

    // Drivers never see commission (default setting: hidden).
    assert.equal((await call(worker, "/api/admin/concierge/settings", { admin: true })).data.settings.driverSeesCommission, false);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
