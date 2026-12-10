import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeQuote, needsDistance, validateRateSheet, sheetForEditor } from "../app/quote-engine.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const start = client.indexOf("const RS_BLANK_VEHICLE");
const end = client.indexOf("function rsField(");
assert.ok(start >= 0 && end > start, "rate sheet editor helpers present in client-app.txt");
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(client.slice(start, end) + "\nthis.rsFromServer = rsFromServer;\nthis.rsToServer = rsToServer;", sandbox);
const { rsFromServer, rsToServer } = sandbox;

const vehicle = (name) => ({ name, seats: "3", base: "", perMile: "", minimum: "", hourlyRate: "", minHours: "", blockMinutes: "", blockPrice: "" });
const fare = (prices, place = "ATL Airport") => ({ place, placeKeywords: "atl", area: "", areaKeywords: "", prices });
const save = (vehicles, flatFares) => validateRateSheet({ vehicles, flatFares });

// What the owner app editor builds after typing: vehicles as typed, fare prices as an array by position.
function editorState(vehicles, farePrices) {
  const rs = rsFromServer(false, null);
  rs.vehicles = vehicles;
  rs.flatFares = [{ place: "ATL Airport", placeKeywords: "atl", area: "", areaKeywords: "", prices: farePrices }];
  return rs;
}

test("vehicle names with stray spaces or over 30 chars keep their flat-fare prices (object keys)", () => {
  for (const name of ["Sedan ", " Sedan", "Black  SUV", "S".repeat(31), "Sedan\u00a0"]) {
    const r = save([vehicle(name)], [fare({ [name]: { oneWay: "95", roundTrip: "180" } })]);
    assert.equal(r.error, undefined, JSON.stringify(name));
    const ids = Object.keys(r.sheet.flatFares[0].prices);
    assert.deepEqual(ids, [r.sheet.vehicles[0].id], JSON.stringify(name));
    assert.deepEqual(r.sheet.flatFares[0].prices[ids[0]], { oneWay: 9500, roundTrip: 18000 });
  }
});

test("owner app sends flat-fare prices by vehicle position, so odd names can't drop them", () => {
  const rs = editorState(
    [vehicle("Sedan "), vehicle("Black  SUV")],
    [{ oneWay: "95", roundTrip: "" }, { oneWay: "120", roundTrip: "220" }],
  );
  const body = rsToServer(rs);
  assert.ok(Array.isArray(body.rateSheet.flatFares[0].prices), "prices sent as an array");
  const r = validateRateSheet(body.rateSheet);
  assert.equal(r.error, undefined);
  const [sedan, suv] = r.sheet.vehicles;
  assert.deepEqual(r.sheet.flatFares[0].prices, {
    [sedan.id]: { oneWay: 9500, roundTrip: null },
    [suv.id]: { oneWay: 12000, roundTrip: 22000 },
  });
});

test("stored sheets reload into the editor and save again unchanged", () => {
  const first = validateRateSheet(rsToServer(editorState([vehicle("Sedan ")], [{ oneWay: "95", roundTrip: "180" }])).rateSheet);
  assert.equal(first.error, undefined);
  const editor = sheetForEditor(first.sheet);
  const again = validateRateSheet(rsToServer(rsFromServer(true, editor)).rateSheet);
  assert.equal(again.error, undefined);
  assert.deepEqual(again.sheet, first.sheet);
});

test("older editors that key prices by vehicle name still save (backward compatible)", () => {
  const r = save([vehicle("Sedan"), vehicle("SUV")], [fare({ Sedan: { oneWay: "95" }, suv: { oneWay: "120" } })]);
  assert.equal(r.error, undefined);
  assert.equal(Object.keys(r.sheet.flatFares[0].prices).length, 2);
  const byId = save([vehicle("Sedan")], [fare({ sedan: { oneWay: "95" } })]);
  assert.equal(byId.error, undefined);
});

test("a price that can't be matched to a vehicle is an error, not dropped", () => {
  const unknown = save([vehicle("Sedan")], [fare({ Sedan: { oneWay: "95" }, Sprinter: { oneWay: "200" } })]);
  assert.match(unknown.error, /ATL Airport: couldn't match the price for "Sprinter" to a vehicle/);
  const extraSlot = save([vehicle("Sedan")], [fare([{ oneWay: "95" }, { oneWay: "200" }])]);
  assert.match(extraSlot.error, /couldn't match the price for "Vehicle 2"/);
  const bare = save([vehicle("Sedan")], [fare({ Sedan: "95" })]);
  assert.match(bare.error, /ATL Airport: enter the Sedan price in dollars/);
});

test("empty price slots are still skipped, and a fare with no price still asks for one", () => {
  const r = save([vehicle("Sedan"), vehicle("SUV")], [fare([{ oneWay: "95" }, { oneWay: "", roundTrip: "" }, null])]);
  assert.equal(r.error, undefined);
  assert.equal(Object.keys(r.sheet.flatFares[0].prices).length, 1);
  const none = save([vehicle("Sedan")], [fare([{ oneWay: "", roundTrip: "" }])]);
  assert.equal(none.error, "ATL Airport: set a one-way price for at least one vehicle.");
  const blankName = save([vehicle("")], [fare([{ oneWay: "95" }])]);
  assert.equal(blankName.error, "Vehicle 1: enter a name, such as Sedan or SUV.");
});

// ---- Hours entered on a one-way/round-trip quote mean hourly pricing ----

const hourlySheet = () => {
  const r = validateRateSheet({
    vehicles: [
      { name: "Black Suburban", seats: 6, hourlyRate: "85", minHours: 3 },
      { name: "Sedan", seats: 3, base: "15", perMile: "2.5" },
    ],
    flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: { "Black Suburban": { oneWay: "145" }, Sedan: { oneWay: "95" } } }],
  });
  assert.equal(r.error, undefined);
  return r.sheet;
};
const trip = (sheet, name, over = {}) => ({
  tripType: "one-way", vehicle: sheet.vehicles.find((v) => v.name === name).id,
  pickup: "Alpharetta", dropoff: "Atlanta Airport", hours: null, passengers: 1, ...over,
});

test("quick quote: hours entered with trip type one way uses the hourly price, not the flat fare", async () => {
  const sheet = hourlySheet();
  const before = computeQuote(sheet, trip(sheet, "Black Suburban"), null);
  assert.equal(before.basis, "flat");
  assert.equal(before.totalCents, 14500);
  const q = computeQuote(sheet, trip(sheet, "Black Suburban", { hours: 3 }), null);
  assert.equal(q.available, true);
  assert.equal(q.basis, "hourly");
  assert.equal(q.totalCents, 25500);
  assert.equal(q.label, "Hourly, 3 h");
  assert.equal(q.hours, 3);
});

test("hours entered on a round trip also use hourly pricing; no hours keeps the flat fare", async () => {
  const sheet = hourlySheet();
  assert.equal(computeQuote(sheet, trip(sheet, "Black Suburban", { tripType: "round-trip", hours: 4 }), null).basis, "hourly");
  assert.equal(computeQuote(sheet, trip(sheet, "Black Suburban", { tripType: "round-trip" }), null).basis, "flat");
});

test("hours entered but the vehicle has no hourly rate: fall back to flat fare or distance", async () => {
  const sheet = hourlySheet();
  const flat = computeQuote(sheet, trip(sheet, "Sedan", { hours: 3 }), null);
  assert.equal(flat.basis, "flat");
  assert.equal(flat.totalCents, 9500);
  const dist = computeQuote(sheet, trip(sheet, "Sedan", { hours: 3, dropoff: "Downtown Atlanta" }), { miles: 20, minutes: 30 });
  assert.equal(dist.basis, "distance");
});

test("trip type hourly still requires an hourly rate and hours", async () => {
  const sheet = hourlySheet();
  assert.equal(computeQuote(sheet, trip(sheet, "Sedan", { tripType: "hourly", hours: 3 }), null).reason, "no-hourly");
  assert.equal(computeQuote(sheet, trip(sheet, "Black Suburban", { tripType: "hourly" }), null).reason, "hours");
  assert.equal(computeQuote(sheet, trip(sheet, "Black Suburban", { tripType: "hourly", hours: 3 }), null).basis, "hourly");
});

test("no road-distance lookup when hours will price the trip by the hour", () => {
  const r = validateRateSheet({ vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3", hourlyRate: "80" }] });
  const sheet = r.sheet;
  const req = { tripType: "one-way", vehicle: sheet.vehicles[0].id, pickup: "Alpharetta", dropoff: "Downtown Atlanta" };
  assert.equal(needsDistance(sheet, req), true);
  assert.equal(needsDistance(sheet, { ...req, hours: 3 }), false);
});
