import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, applyMigrations, localSql, boot, concierge, hotel, networkCompany, futureDate } from "./helpers-concierge.js";

const HOTEL_ADDRESS = "Avalon Hotel, 400 Avalon Blvd, Alpharetta, GA";
const GUEST_PHONE = "4045550123";

function trip(extra = {}) {
  return { guestFirst: "Daniel", guestInitial: "R", guestPhone: GUEST_PHONE, pickup: HOTEL_ADDRESS, dropoff: "ATL Airport Domestic Terminal", date: futureDate(2), time: "14:30", passengers: 2, bags: 2, vehicleClass: "any", flight: "DL 428", ...extra };
}

test("concierge requests: search and compare, send, owner inbox accept/decline, resend, expiry, cancel, stops", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-req-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const h = await hotel(worker);
    const maya = await concierge(worker, { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: h.id });
    const sam = await concierge(worker, { email: "sam@avalon.example", fullName: "Sam Lee", hotelId: h.id });

    // ~0.7 mi, ~4.3 mi, ~6.9 mi (service area 5 mi: left off), not opted in, opted in but can't price.
    const alpha = await networkCompany(worker, { email: "a@alpha.example", name: "Alpha Cars", lat: 34.0805, lng: -84.2766 });
    const bravo = await networkCompany(worker, { email: "b@bravo.example", name: "Bravo Limo", lat: 34.0705, lng: -84.2015, vehicles: [{ name: "SUV", seats: 6, base: "35", perMile: "4" }] });
    await networkCompany(worker, { email: "c@charlie.example", name: "Charlie Rides", lat: 34.1705, lng: -84.2766, serviceMiles: 5 });
    await networkCompany(worker, { email: "d@delta.example", name: "Delta Cars", lat: 34.0715, lng: -84.2766, join: false });
    await networkCompany(worker, { email: "e@echo.example", name: "Echo Cars", lat: 34.0725, lng: -84.2766, rates: false });

    // Validation: guest first name + last initial, sensible party size.
    assert.equal((await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip({ guestInitial: "" }) })).status, 400);
    assert.equal((await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip({ passengers: 30 }) })).status, 400);
    // CSRF is required.
    assert.equal((await call(worker, "/api/concierge/search", { method: "POST", session: { cookie: maya.cookie }, body: trip() })).status, 403);

    const found = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip() });
    assert.equal(found.status, 200, JSON.stringify(found.data));
    assert.deepEqual(found.data.companies.map((c) => c.name), ["Alpha Cars", "Bravo Limo"], "distance order; out-of-area, opted-out and unpriced companies are left off");
    assert.equal(found.data.widened, true, "fewer than five within 5 miles widens to 10");
    assert.equal(found.data.radius, 10);
    const a = found.data.companies[0];
    assert.deepEqual(a.vehicles.map((v) => v.name).sort(), ["SUV", "Sedan"]);
    assert.ok(a.vehicles.every((v) => Number.isInteger(v.estimateCents) && v.estimateCents > 0));
    assert.ok(a.miles > 0.5 && a.miles < 1, String(a.miles));
    assert.equal(a.acceptance, null);
    assert.ok(!JSON.stringify(found.data).includes("base @"), "the base address is never shown to a concierge");

    // Party of 5 rules out the 3-seat sedan; SUV type filter.
    const five = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip({ passengers: 5 }) });
    assert.deepEqual(five.data.companies[0].vehicles.map((v) => v.name), ["SUV"]);
    const suv = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: trip({ vehicleClass: "suv" }) });
    assert.ok(suv.data.companies.every((c) => c.vehicles.every((v) => v.vehicleClass === "suv")));

    // Send to Alpha (SUV). The server prices it again; a browser price is ignored.
    const alphaSuv = a.vehicles.find((v) => v.name === "SUV");
    const sent = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip(), companyId: a.id, vehicleId: alphaSuv.id, estimateCents: 1 } });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const req1 = sent.data.request;
    assert.equal(req1.status, "sent");
    assert.equal(req1.estimateCents, alphaSuv.estimateCents);
    assert.ok(req1.secondsLeft > 890 && req1.secondsLeft <= 900, String(req1.secondsLeft));
    assert.ok(!JSON.stringify(sent.data).includes(GUEST_PHONE), "the phone is not echoed back");

    // Owner inbox: only the company it was sent to. No guest phone, last name or full address of the hotel desk person.
    const inboxA = await call(worker, "/api/concierge-inbox", { session: alpha });
    assert.equal(inboxA.status, 200, JSON.stringify(inboxA.data));
    assert.equal(inboxA.data.waiting, 1);
    const item = inboxA.data.requests[0];
    assert.equal(item.source, "Concierge · Maya T. · Avalon Hotel");
    assert.equal(item.estimateCents, alphaSuv.estimateCents);
    assert.equal(item.guestName, "Daniel R.");
    assert.ok(!JSON.stringify(inboxA.data).includes(GUEST_PHONE));
    assert.ok(!JSON.stringify(inboxA.data).includes("Torres"));
    assert.equal((await call(worker, "/api/concierge-inbox", { session: bravo })).data.requests.length, 0);
    assert.equal((await call(worker, "/api/concierge-inbox", { session: maya })).status, 401, "a concierge session is not a company session");
    assert.equal((await call(worker, `/api/concierge-inbox/${req1.id}/accept`, { method: "POST", session: bravo, body: {} })).status, 404, "another company can't accept it");
    assert.equal((await call(worker, `/api/concierge/requests/${req1.id}`, { session: sam })).status, 404, "another concierge can't see it");

    // While it is open the same trip can't go to a second company.
    assert.equal((await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: { ...trip(), parentId: req1.id } })).status, 409);

    // Decline with a reason -> concierge sees it and can resend; Alpha is left off the next search.
    const dec = await call(worker, `/api/concierge-inbox/${req1.id}/decline`, { method: "POST", session: alpha, body: { reason: "Fully booked at that time" } });
    assert.equal(dec.status, 200, JSON.stringify(dec.data));
    assert.equal((await call(worker, `/api/concierge-inbox/${req1.id}/accept`, { method: "POST", session: alpha, body: {} })).status, 409);
    const seen = await call(worker, `/api/concierge/requests/${req1.id}`, { session: maya });
    assert.equal(seen.data.request.status, "declined");
    assert.equal(seen.data.request.reason, "Fully booked at that time");
    assert.equal(seen.data.request.canResend, true);
    assert.equal(seen.data.hasPhone, true);
    assert.equal(seen.data.trip.guestPhone, undefined);
    const again = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: { ...seen.data.trip, parentId: req1.id } });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.deepEqual(again.data.companies.map((c) => c.name), ["Bravo Limo"]);
    assert.equal(again.data.skipped, 1);
    assert.equal((await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...seen.data.trip, companyId: a.id, vehicleId: alphaSuv.id, parentId: req1.id } })).status, 409);
    const b = again.data.companies[0];
    const sent2 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...seen.data.trip, companyId: b.id, vehicleId: b.vehicles[0].id, parentId: req1.id, keepPhone: true } });
    assert.equal(sent2.status, 201, JSON.stringify(sent2.data));
    const req2 = sent2.data.request;
    assert.equal(req2.root, req1.id);

    // Accept -> a normal ride, price locked at the estimate, tagged with the concierge and hotel.
    const acc = await call(worker, `/api/concierge-inbox/${req2.id}/accept`, { method: "POST", session: bravo, body: { fare: "1" } });
    assert.equal(acc.status, 200, JSON.stringify(acc.data));
    assert.equal(acc.data.fareCents, b.vehicles[0].estimateCents, "a typed fare can't change an estimated price");
    assert.equal((await call(worker, `/api/concierge-inbox/${req2.id}/accept`, { method: "POST", session: bravo, body: {} })).status, 409, "accept is once only");
    const rides = await call(worker, "/api/rides?tab=all", { session: bravo });
    const ride = rides.data.rides.find((r) => r.id === acc.data.rideId);
    assert.ok(ride, "the ride is in the company's rides");
    assert.equal(ride.status, "scheduled");
    assert.equal(ride.fareCents, b.vehicles[0].estimateCents);
    assert.equal(ride.source, "Concierge · Maya T. · Avalon Hotel");
    assert.equal(ride.clientName, "Daniel R.");
    assert.equal(ride.flight, "DL 428");
    assert.ok(ride.clientPhone, "the guest phone carried over to the company's client");
    const mine = await call(worker, "/api/concierge/requests", { session: maya });
    assert.equal(mine.data.requests.length, 1, "one row per trip (the latest request)");
    assert.equal(mine.data.requests[0].status, "accepted");
    assert.equal(mine.data.requests[0].lockedCents, b.vehicles[0].estimateCents);
    assert.equal(mine.data.requests[0].ride.status, "scheduled");

    // Cancel while waiting; the company then can't accept.
    const s3 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip({ time: "09:00" }), companyId: a.id, vehicleId: alphaSuv.id } });
    assert.equal(s3.status, 201);
    assert.equal((await call(worker, `/api/concierge/requests/${s3.data.request.id}/cancel`, { method: "POST", session: maya, body: {} })).status, 200);
    const late = await call(worker, `/api/concierge-inbox/${s3.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal(late.status, 409);
    assert.match(late.data.error, /cancelled/);

    // Stops: no automatic estimate; the owner types the price on accept.
    const withStop = trip({ time: "18:00", stops: ["Ponce City Market, Atlanta"] });
    const ss = await call(worker, "/api/concierge/search", { method: "POST", session: maya, body: withStop });
    assert.equal(ss.data.stops, true);
    assert.ok(ss.data.companies[0].vehicles.every((v) => v.estimateCents === null));
    const s4 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...withStop, companyId: a.id, vehicleId: ss.data.companies[0].vehicles[0].id } });
    assert.equal(s4.status, 201, JSON.stringify(s4.data));
    assert.equal((await call(worker, `/api/concierge-inbox/${s4.data.request.id}/accept`, { method: "POST", session: alpha, body: {} })).status, 400);
    const a4 = await call(worker, `/api/concierge-inbox/${s4.data.request.id}/accept`, { method: "POST", session: alpha, body: { fare: "150" } });
    assert.equal(a4.status, 200, JSON.stringify(a4.data));
    assert.equal(a4.data.fareCents, 15000);

    // A company not in the network can't be sent to directly.
    assert.equal((await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip(), companyId: "00000000-0000-4000-8000-000000000000", vehicleId: "x" } })).status, 409);

    // Expiry: a request past its reply window becomes "No reply in time" and the company can no longer accept.
    const s5 = await call(worker, "/api/concierge/requests", { method: "POST", session: maya, body: { ...trip({ time: "20:00" }), companyId: a.id, vehicleId: alphaSuv.id } });
    assert.equal(s5.status, 201);
    await worker.stop();
    worker = null;
    await localSql(persistTo, `UPDATE cb_requests SET reply_by = ${Date.now() - 60000} WHERE id = '${s5.data.request.id}'`);
    worker = await boot(persistTo);
    const exp = await call(worker, `/api/concierge-inbox/${s5.data.request.id}/accept`, { method: "POST", session: alpha, body: {} });
    assert.equal(exp.status, 409);
    assert.match(exp.data.error, /expired/);
    const expSeen = await call(worker, `/api/concierge/requests/${s5.data.request.id}`, { session: maya });
    assert.equal(expSeen.data.request.status, "expired");
    assert.equal(expSeen.data.request.label, "No reply in time");
    assert.equal(expSeen.data.request.canResend, true);
    const inbox2 = await call(worker, "/api/concierge-inbox", { session: alpha });
    assert.ok(inbox2.data.requests.some((r) => r.id === s5.data.request.id && r.status === "expired"));

    // Acceptance rate now shows on search (Alpha: 1 accepted of 3 decided).
    const later = await call(worker, "/api/concierge/search", { method: "POST", session: sam, body: trip({ time: "21:00" }) });
    const alphaNow = later.data.companies.find((c) => c.name === "Alpha Cars");
    assert.equal(alphaNow.acceptance, 0.33);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
