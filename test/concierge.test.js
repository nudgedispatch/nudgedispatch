import assert from "node:assert/strict";
import test from "node:test";
import { CB_DEFAULTS, validateSettings, commissionCents, describeRule, searchCompanies, rankCompanies, readConciergeTrip, shortName, sourceTag, milesBetween, earnedMonth, acceptanceRate, fakePoint } from "../app/concierge.js";

test("commission default is up to 10% with 10% as the cap", () => {
  assert.equal(commissionCents(14500), 1450);
  assert.equal(commissionCents(5500), 550);
  assert.equal(commissionCents(0), 0);
  assert.equal(describeRule(), "Up to 10% of the fare (10% is the cap)");
});

test("commission modes: flat, tiered, caps", () => {
  assert.equal(commissionCents(8000, { mode: "flat", flatCents: 700 }), 700);
  // Flat is still capped at 10% of the fare: a $50 ride pays at most $5.
  assert.equal(commissionCents(5000, { mode: "flat", flatCents: 700 }), 500);
  assert.equal(commissionCents(9900, { mode: "tiered", flatCents: 700, thresholdCents: 10000, percentBp: 1000 }), 700);
  assert.equal(commissionCents(10000, { mode: "tiered", flatCents: 700, thresholdCents: 10000, percentBp: 1000 }), 1000);
  assert.equal(commissionCents(30000, { mode: "percent", percentBp: 1000, capCents: 2000 }), 2000);
  assert.equal(commissionCents(10000, { mode: "percent", percentBp: 800, capBp: 1000 }), 800);
  // The 10% ceiling holds even if a rule somehow carries a higher cap.
  assert.equal(commissionCents(10000, { mode: "flat", flatCents: 5000, capBp: 5000 }), 1000);
  assert.match(describeRule({ mode: "tiered", flatCents: 700, thresholdCents: 10000, percentBp: 1000 }), /\$7 on rides under \$100, 10% at \$100 and up/);
});

test("settings validation keeps 10% as the hard cap and refuses unknown keys", () => {
  assert.deepEqual(validateSettings(null).settings.commission, CB_DEFAULTS.commission);
  assert.match(validateSettings({ commission: { capBp: 1500 } }).error, /10% is the cap/);
  assert.match(validateSettings({ commission: { percentBp: 1200 } }).error, /above the cap/);
  assert.match(validateSettings({ nope: 1 }).error, /Unknown setting/);
  assert.match(validateSettings({ busyDriver: "maybe" }).error, /return or assign/);
  assert.equal(validateSettings({ busyDriver: "assign" }).settings.busyDriver, "assign");
  assert.match(validateSettings({ searchMiles: 12, maxMiles: 10 }).error, /searchMiles/);
  assert.match(validateSettings({ ranking: ["distance", "distance"] }).error, /ranking/);
  assert.deepEqual(validateSettings({ ranking: ["acceptance", "distance"] }).settings.ranking, ["acceptance", "distance"]);
  assert.equal(validateSettings({ driverSeesCommission: true }).settings.driverSeesCommission, true);
  assert.equal(CB_DEFAULTS.driverSeesCommission, false);
  assert.equal(CB_DEFAULTS.busyDriver, "return");
  assert.equal(CB_DEFAULTS.replyMinutes, 15);
});

test("search: 5 miles first, widen to 10 when fewer than five, never past 10, service area must cover the pickup", () => {
  const c = (id, miles, serviceMiles = 25, acceptance = null) => ({ id, name: id, miles, serviceMiles, acceptance });
  const many = [c("a", 0.8), c("b", 1.4), c("c", 2.1), c("d", 3.2), c("e", 4.6), c("f", 4.9), c("g", 6.3)];
  let r = searchCompanies(many);
  assert.equal(r.radius, 5);
  assert.equal(r.widened, false);
  assert.deepEqual(r.shown.map((x) => x.id), ["a", "b", "c", "d", "e"]);
  assert.equal(r.hidden, 1);
  r = searchCompanies([c("a", 0.8), c("b", 1.4), c("c", 2.1), c("d", 6.3), c("e", 9.4), c("f", 11.2)]);
  assert.equal(r.radius, 10);
  assert.equal(r.widened, true);
  assert.deepEqual(r.shown.map((x) => x.id), ["a", "b", "c", "d", "e"]);
  // A company whose own service area doesn't reach the pickup is left off.
  r = searchCompanies([c("a", 3, 2), c("b", 4, 10)]);
  assert.deepEqual(r.shown.map((x) => x.id), ["b"]);
  assert.equal(searchCompanies([c("far", 12)]).none, true);
  // Companies already tried on this booking are skipped.
  // Skipping two leaves four within 5 miles, so the search widens and picks up g at 6.3 miles.
  assert.deepEqual(searchCompanies(many, CB_DEFAULTS, ["a", "b"]).shown.map((x) => x.id), ["c", "d", "e", "f", "g"]);
});

test("ranking: distance, then acceptance; configurable", () => {
  const list = [
    { id: "x", miles: 2.0, acceptance: 0.5 },
    { id: "y", miles: 2.0, acceptance: 0.9 },
    { id: "z", miles: 1.0, acceptance: null },
  ];
  assert.deepEqual(rankCompanies(list).map((x) => x.id), ["z", "y", "x"]);
  assert.deepEqual(rankCompanies(list, ["acceptance", "distance"]).map((x) => x.id), ["y", "x", "z"]);
  assert.deepEqual(rankCompanies([{ id: "p", miles: 1, estimateCents: 9000 }, { id: "q", miles: 3, estimateCents: 8000 }], ["price"]).map((x) => x.id), ["q", "p"]);
  assert.equal(acceptanceRate(3, 4), 0.75);
  assert.equal(acceptanceRate(0, 0), null);
});

test("trip form: guest first name and last initial, optional phone, stops, bags, vehicle type, flight", () => {
  const ok = readConciergeTrip({ guestFirst: "Daniel", guestInitial: "reyes", pickup: "Avalon Hotel, Alpharetta, GA", dropoff: "ATL airport", stops: ["Starbucks Avalon"], date: "2026-12-11", time: "14:30", passengers: 2, bags: 3, vehicleClass: "suv", flight: "dl 428" }, "2026-12-10");
  assert.equal(ok.trip.guestName, "Daniel R.");
  assert.equal(ok.trip.flight, "DL 428");
  assert.deepEqual(ok.trip.stops, ["Starbucks Avalon"]);
  assert.equal(ok.trip.guestPhone, "");
  assert.match(readConciergeTrip({ guestFirst: "A", guestInitial: "B", pickup: "Avalon", dropoff: "ATL airport", date: "2026-12-09", time: "10:00" }, "2026-12-10").error, /today or later/);
  assert.match(readConciergeTrip({ guestFirst: "A", guestInitial: "B", pickup: "Avalon", dropoff: "ATL airport", date: "2026-12-11", time: "10:00", guestPhone: "12" }, "2026-12-10").error, /valid phone/);
  assert.match(readConciergeTrip({ guestFirst: "A", guestInitial: "B", pickup: "Avalon", dropoff: "ATL airport", date: "2026-12-11", time: "10:00", vehicleClass: "boat" }, "2026-12-10").error, /vehicle type/);
  assert.match(readConciergeTrip({ guestInitial: "B" }).error, /first name/);
});

test("names and the ride source tag", () => {
  assert.equal(shortName("Jordan Blake"), "Jordan B.");
  assert.equal(shortName("Cher"), "Cher");
  assert.equal(sourceTag("Maya Torres", "Avalon Hotel"), "Concierge · Maya T. · Avalon Hotel");
  const long = sourceTag("Maya Torres", "The Grand Avalon Resort and Conference Center, Alpharetta");
  assert.ok(long.length <= 40, long);
  assert.ok(long.startsWith("Concierge · Maya T. · The Grand"));
});

test("distance, month and test map points", () => {
  const d = milesBetween({ lat: 34.0754, lng: -84.2941 }, { lat: 33.6407, lng: -84.4277 });
  assert.ok(d > 29 && d < 32, String(d));
  assert.equal(milesBetween(null, { lat: 1, lng: 1 }), null);
  assert.equal(earnedMonth(Date.UTC(2026, 11, 1, 3)), "2026-11");
  assert.deepEqual(fakePoint("Somewhere @34.1,-84.2", "ab"), { lat: 34.1, lng: -84.2 });
});

test("concierge owner alert shows pickup day, time and city only", async () => {
  const { conciergeAlertPayload } = await import("../app/concierge-booking-api.js");
  const p = conciergeAlertPayload({ id: "r1", pickup_date: "2026-12-12", pickup_time: "14:30", trip_json: JSON.stringify({ pickup: "400 Avalon Blvd, Alpharetta, GA 30009", guestFirst: "Daniel", guestPhone: "4045550123" }) });
  assert.equal(p.title, "Concierge request");
  assert.equal(p.body, "Pickup Sat Dec 12, 2:30 PM · Alpharetta, GA");
  assert.ok(!JSON.stringify(p).includes("Daniel"));
  assert.ok(!JSON.stringify(p).includes("Avalon Blvd"));
});
