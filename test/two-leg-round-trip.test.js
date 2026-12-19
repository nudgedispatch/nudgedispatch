import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingIdFor, readOnCallFlag, readMirrorStopsFlag, wantsTwoLegBooking, buildLeg2Defaults,
  legLifecycleStatus, deriveBookingStatus, shouldSurfaceLegInDriverView, nyPickupEpochMs, readMoneyCents,
} from "../app/round-trip-bookings.js";
import { readFileSync } from "node:fs";

test("booking ids match BK- + 16 hex", () => {
  assert.match(bookingIdFor("11111111-2222-4333-8444-555555555555"), /^BK-[0-9a-f]{16}$/);
  assert.equal(bookingIdFor("11111111-2222-4333-8444-555555555555"), "BK-1111111122224333");
});

test("on-call and mirror flags read camelCase and snake_case", () => {
  assert.equal(readOnCallFlag({ returnOnCall: true }), true);
  assert.equal(readOnCallFlag({ return_on_call: "true" }), true);
  assert.equal(readOnCallFlag({ return_mode: "on_call" }), true);
  assert.equal(readOnCallFlag({ returnOnCall: false }), false);
  assert.equal(readOnCallFlag({}), null);
  assert.equal(readMirrorStopsFlag({}), true);
  assert.equal(readMirrorStopsFlag({ returnMirrorStops: false }), false);
  assert.equal(readMirrorStopsFlag({ return_mirror_stops: false }), false);
  assert.equal(readMirrorStopsFlag({ mirror_stops: true }), true);
});

test("two-leg booking when round trip has a return time or is on call; same-day included", () => {
  assert.equal(wantsTwoLegBooking("round-trip", "2026-12-20", "17:00", null), true);
  assert.equal(wantsTwoLegBooking("round-trip", "2026-12-22", "17:00", null), true);
  assert.equal(wantsTwoLegBooking("round-trip", "2026-12-20", "", true), true);
  assert.equal(wantsTwoLegBooking("round-trip", "", "", null), false);
  assert.equal(wantsTwoLegBooking("one-way", "2026-12-20", "17:00", true), false);
});

test("leg 2 defaults: pickup = leg 1 destination, reversed mirrored stops, drop-off editable", () => {
  const leg1 = { date: "2026-12-20", pickup: "Home", dropoff: "Venue", stops: ["A", "B", "C"] };
  assert.deepEqual(buildLeg2Defaults(leg1, { date: "2026-12-21", time: "16:00", mirrorStops: true }),
    { date: "2026-12-21", time: "16:00", returnMode: "scheduled", pickup: "Venue", dropoff: "Home", stops: ["C", "B", "A"], mirrorStops: true });
  assert.deepEqual(buildLeg2Defaults(leg1, { time: "16:00", mirrorStops: false }).stops, []);
  const edited = buildLeg2Defaults(leg1, { time: "16:00", dropoff: "Office", stops: ["B"] });
  assert.equal(edited.dropoff, "Office", "final drop-off is not forced back to leg 1 pickup");
  assert.deepEqual(edited.stops, ["B"]);
  const oc = buildLeg2Defaults(leg1, { onCall: true, time: "16:00" });
  assert.equal(oc.returnMode, "on_call");
  assert.equal(oc.time, "");
});

test("leg lifecycle uses Nudge ride values", () => {
  assert.equal(legLifecycleStatus({ approval: "requested", status: "scheduled" }).key, "pending_approval");
  assert.equal(legLifecycleStatus({ approval: "declined", status: "cancelled" }).key, "declined");
  assert.equal(legLifecycleStatus({ status: "scheduled", progress: "" }).key, "scheduled");
  assert.equal(legLifecycleStatus({ status: "scheduled", progress: "En route" }).key, "en_route");
  assert.equal(legLifecycleStatus({ status: "scheduled", progress: "Arrived" }).key, "en_route");
  assert.equal(legLifecycleStatus({ status: "scheduled", progress: "Picked up" }).key, "in_progress");
  assert.equal(legLifecycleStatus({ status: "completed", progress: "Completed" }).key, "completed");
  assert.equal(legLifecycleStatus({ status: "cancelled", leg_outcome: "cancelled" }).key, "cancelled");
  assert.equal(legLifecycleStatus({ status: "cancelled", leg_outcome: "no_show" }).key, "no_show");
});

test("booking status: in progress — return pending and per-leg outcomes", () => {
  const s = (a, b) => deriveBookingStatus(a, b).label;
  assert.equal(s({ status: "completed" }, { status: "scheduled" }), "In progress — return pending");
  assert.equal(s({ status: "cancelled", leg_outcome: "no_show" }, { status: "scheduled" }), "In progress — return pending");
  assert.equal(s({ status: "scheduled", progress: "Picked up" }, { status: "scheduled" }), "In progress");
  assert.equal(s({ status: "completed" }, { status: "completed" }), "Completed");
  assert.equal(s({ status: "completed" }, { status: "cancelled", leg_outcome: "cancelled" }), "Completed — return cancelled");
  assert.equal(s({ status: "completed" }, { status: "cancelled", leg_outcome: "no_show" }), "Completed — return no-show");
  assert.equal(s({ status: "cancelled" }, { status: "completed" }), "Completed — outbound cancelled");
  assert.equal(s({ status: "cancelled" }, { status: "cancelled" }), "Cancelled");
  assert.equal(s({ status: "cancelled", leg_outcome: "no_show" }, { status: "cancelled", leg_outcome: "no_show" }), "No-show");
  assert.equal(s({ status: "scheduled" }, { status: "scheduled" }), "Scheduled");
  assert.equal(s({ status: "scheduled" }, { status: "cancelled" }), "Scheduled");
  assert.equal(s({ approval: "requested", status: "scheduled" }, { approval: "requested", status: "scheduled" }), "Pending approval");
  assert.equal(s({ approval: "declined", status: "cancelled" }, { approval: "declined", status: "cancelled" }), "Declined");
});

test("driver view gating for leg 2", () => {
  const pickup = nyPickupEpochMs("2026-12-20", "17:00");
  assert.equal(new Date(pickup).toISOString(), "2026-12-20T22:00:00.000Z");
  const base = { booking_id: "BK-0123456789abcdef", leg: 2, pickup_date: "2026-12-20", pickup_time: "17:00", return_mode: "scheduled", status: "scheduled" };
  assert.equal(shouldSurfaceLegInDriverView({ ...base, leg: 1 }, pickup - 864e5), true);
  assert.equal(shouldSurfaceLegInDriverView({ ...base, booking_id: "", group_id: "RT-legacy" }, pickup - 864e5), true, "legacy 0020 leg 2 always shows");
  assert.equal(shouldSurfaceLegInDriverView(base, pickup - 3 * 3600e3), false);
  assert.equal(shouldSurfaceLegInDriverView(base, pickup - 60 * 60e3), true);
  assert.equal(shouldSurfaceLegInDriverView({ ...base, customer_ready_at: "1797000000000" }, pickup - 864e5), true);
  assert.equal(shouldSurfaceLegInDriverView({ ...base, return_mode: "on_call", pickup_time: "" }, pickup), false);
  assert.equal(shouldSurfaceLegInDriverView({ ...base, return_mode: "on_call", pickup_time: "", customer_ready_at: "1" }, pickup), true);
  assert.equal(shouldSurfaceLegInDriverView({ ...base, progress: "En route" }, pickup - 864e5), true);
});

test("money parsing and migration 0033 is additive", () => {
  assert.equal(readMoneyCents("125.50"), 12550);
  assert.equal(readMoneyCents("$1,200"), 120000);
  assert.equal(readMoneyCents(""), null);
  assert.equal(readMoneyCents("abc"), undefined);
  const sql = readFileSync(new URL("../migrations/0033_round_trip_bookings.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS bookings/);
  for (const col of ["booking_id", "return_mode", "customer_ready_at", "leg_outcome", "fare_split"]) assert.match(sql, new RegExp("ALTER TABLE rides ADD COLUMN " + col));
  assert.match(sql, /rides_company_booking ON rides \(company_id, booking_id\)/);
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\b/i);
});
