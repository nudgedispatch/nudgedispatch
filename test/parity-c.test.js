// Iron Gate parity, batch C (Dec 9, 2026): per-minute rate, airport/terminal fees, booking-page analytics tag. Pure rules, no Worker.
import assert from "node:assert/strict";
import test from "node:test";
import { computeQuote, validateRateSheet, sheetForEditor, touchesAirport, touchesTerminal } from "../app/quote-engine.js";
import { readAnalyticsId, storedAnalyticsId, allowAnalyticsCsp, withAnalyticsHtml, analyticsLoaderJs } from "../app/analytics-tag.js";

const sheetOf = (over = {}, vehicleOver = {}) => {
  const r = validateRateSheet({
    vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3", minimum: "50", ...vehicleOver }],
    flatFares: [{ place: "ATL Airport", placeKeywords: "atl, hartsfield", prices: [{ oneWay: "95", roundTrip: "180" }] }],
    fees: [],
    ...over,
  });
  assert.ok(r.sheet, r.error);
  return r.sheet;
};
const req = (over = {}) => ({ tripType: "one-way", vehicle: "suv", pickup: "10 Peachtree St, Atlanta", dropoff: "500 Main St, Alpharetta", passengers: 2, ...over });
const route = { miles: 20, minutes: 35 };

test("per-minute rate: an unset rate changes no existing quote", () => {
  // The same quote from a sheet saved before per-minute existed (no key at all) and from one with the field blank.
  const legacy = sheetOf();
  delete legacy.vehicles[0].perMinute;
  const blank = sheetOf({}, { perMinute: "" });
  const zero = sheetOf({}, { perMinute: "0" });
  const before = computeQuote(legacy, req(), route);
  assert.equal(before.totalCents, 8000, "20 + 3 x 20 mi = $80");
  assert.deepEqual(computeQuote(blank, req(), route), before);
  assert.deepEqual(computeQuote(legacy, req({ tripType: "round-trip" }), route), computeQuote(blank, req({ tripType: "round-trip" }), route));
  assert.equal(computeQuote(zero, req(), route).totalCents, 8000, "$0 per minute adds nothing");
  assert.equal(blank.vehicles[0].perMinute, null);
  // Without drive minutes an unset rate still quotes by miles alone, exactly as before.
  assert.equal(computeQuote(legacy, req(), { miles: 20 }).totalCents, 8000);
  assert.equal(computeQuote(legacy, req(), { miles: 20, minutes: null }).totalCents, 8000);
  // Flat fares and hourly never look at minutes.
  assert.equal(computeQuote(sheetOf({}, { perMinute: "2" }), req({ dropoff: "ATL Airport" }), route).totalCents, 9500);
});

test("per-minute rate: base + miles + minutes, minimum, round trip, rounding", () => {
  const s = sheetOf({}, { perMinute: "0.75" });
  const q = computeQuote(s, req(), route);
  assert.equal(q.totalCents, 10700, "20 + 60 + 26.25 = 106.25, rounded up to a whole dollar");
  assert.match(q.lines[0].label, /35 min at \$0\.75\/min/);
  const rt = computeQuote(s, req({ tripType: "round-trip" }), route);
  assert.equal(rt.totalCents, 21300, "round trip factor applies to the whole one-way price (106.25 x 2 = 212.50, up to $213)");
  // Minimum still wins for short trips.
  assert.equal(computeQuote(s, req(), { miles: 0.5, minutes: 2 }).totalCents, 5000);
  assert.ok(computeQuote(s, req(), { miles: 0.5, minutes: 2 }).notes.some((n) => /minimum/.test(n)));
  // A vehicle priced only per minute is a distance vehicle.
  const only = sheetOf({}, { base: "", perMile: "", minimum: "", perMinute: "1.5" });
  assert.equal(only.vehicles[0].distance, true);
  assert.equal(computeQuote(only, req(), route).totalCents, 5300);
  // No drive minutes from the lookup: no estimate rather than a short price.
  const none = computeQuote(s, req(), { miles: 20 });
  assert.equal(none.available, false);
  assert.equal(none.reason, "no-distance");
});

test("per-minute rate: validation and the editor round trip", () => {
  assert.match(validateRateSheet({ vehicles: [{ name: "SUV", base: "20", perMinute: "abc" }] }).error, /dollars/);
  assert.match(validateRateSheet({ vehicles: [{ name: "SUV", base: "20", perMinute: "60" }] }).error, /per-minute rate looks too high/);
  const ok = validateRateSheet({ vehicles: [{ name: "SUV", base: "20", perMinute: "$0.80" }] });
  assert.equal(ok.sheet.vehicles[0].perMinute, 80);
  assert.equal(sheetForEditor(ok.sheet).vehicles[0].perMinute, "0.80");
  assert.equal(sheetForEditor(sheetOf()).vehicles[0].perMinute, "");
});

test("airport and terminal fees fire only on their trips; flat and percent fees are unchanged", () => {
  const fees = [
    { label: "Airport fee", kind: "flat", appliesTo: "airport", amount: "5" },
    { label: "International terminal", kind: "flat", appliesTo: "terminal", terminals: "international, terminal f", amount: "10" },
    { label: "Airport surcharge", kind: "percent", appliesTo: "airport", amount: "10" },
    { label: "Service fee", kind: "flat", appliesTo: "all", amount: "2" },
    { label: "Flat-fare fee", kind: "flat", appliesTo: "flat", amount: "3" },
  ];
  const s = sheetOf({ fees });
  const labels = (q) => q.lines.slice(1).map((l) => l.label);
  const city = computeQuote(s, req(), route);
  assert.deepEqual(labels(city), ["Service fee"], "no airport, no airport fees");
  assert.equal(city.totalCents, 8000 + 200);
  // Typed airport address: airport fee and percent airport fee, not the terminal fee (even though the airport's name says "International").
  const air = computeQuote(s, req({ dropoff: "Lanier International Airport, Cumming" }), route);
  assert.deepEqual(labels(air), ["Airport fee", "Airport surcharge (10%)", "Service fee"]);
  assert.equal(air.totalCents, 8000 + 500 + 800 + 200);
  // The booking page's airport choice: International Terminal triggers the terminal fee on top.
  const intl = computeQuote(s, req({ dropoff: "ATL Airport - International Terminal", airport: { code: "ATL", side: "dropoff", spot: "international", spotLabel: "International Terminal" } }), route);
  assert.ok(labels(intl).includes("International terminal"));
  assert.equal(intl.totalCents, computeQuote(s, req({ dropoff: "ATL Airport - Domestic Terminal North", airport: { code: "ATL", side: "dropoff", spot: "domestic-north", spotLabel: "Domestic Terminal North" } }), route).totalCents + 1000);
  // A flat-fare airport trip also gets the "flat" fee and the airport fees.
  const flat = computeQuote(s, req({ dropoff: "ATL Airport" }), route);
  assert.deepEqual(labels(flat), ["Airport fee", "Airport surcharge (10%)", "Service fee", "Flat-fare fee"]);
  // Typed with the terminal after the airport name, the terminal fee fires too.
  assert.ok(labels(computeQuote(s, req({ dropoff: "ATL Airport - International Terminal" }), route)).includes("International terminal"));
  assert.ok(!labels(computeQuote(s, req({ dropoff: "Hartsfield-Jackson Atlanta International Airport" }), route)).includes("International terminal"));
  // The word "international" in a street name does not trigger a terminal fee without an airport.
  assert.deepEqual(labels(computeQuote(s, req({ dropoff: "1 International Blvd, Atlanta" }), route)), ["Service fee"]);
  assert.equal(touchesAirport(req()), false);
  assert.equal(touchesAirport({ airport: { side: "pickup" } }), true);
  assert.equal(touchesTerminal(req({ dropoff: "ATL Airport" }), ["international"]), false);
  assert.equal(touchesTerminal({ airport: { side: "pickup", spotLabel: "Terminal F" } }, ["terminal f"]), true);
});

test("fee validation and the editor round trip", () => {
  assert.match(validateRateSheet({ vehicles: [{ name: "SUV", base: "20" }], fees: [{ label: "Intl", kind: "flat", appliesTo: "terminal", amount: "5" }] }).error, /terminal words/);
  const ok = validateRateSheet({ vehicles: [{ name: "SUV", base: "20" }], fees: [{ label: "Intl", kind: "flat", appliesTo: "terminal", terminals: "International, Terminal F", amount: "5" }, { label: "Airport", kind: "percent", appliesTo: "airport", amount: "8" }, { label: "Odd", kind: "flat", appliesTo: "nonsense", amount: "1" }] });
  assert.deepEqual(ok.sheet.fees[0].terminals, ["international", "terminal f"]);
  assert.equal(ok.sheet.fees[1].appliesTo, "airport");
  assert.equal(ok.sheet.fees[1].terminals, undefined);
  assert.equal(ok.sheet.fees[2].appliesTo, "all", "an unknown scope falls back to every trip, as before");
  const back = sheetForEditor(ok.sheet).fees;
  assert.equal(back[0].terminals, "international, terminal f");
  assert.equal(back[1].appliesTo, "airport");
  // A sheet saved before this change reads as it always did.
  const old = { vehicles: [{ id: "suv", name: "SUV", base: 2000, perMile: 300, distance: true }], flatFares: [], fees: [{ label: "Fee", kind: "flat", appliesTo: "flat", cents: 500 }], roundTripFactor: 2, roundTo: 1, maxMiles: 100 };
  assert.equal(computeQuote(old, req(), route).totalCents, 8000);
  assert.equal(sheetForEditor(old).fees[0].terminals, "");
});

test("analytics id: only GTM and GA4 ids, normalised; the page policy gains Google hosts only when set", () => {
  assert.deepEqual(readAnalyticsId(""), { id: "" });
  assert.deepEqual(readAnalyticsId(null), { id: "" });
  assert.deepEqual(readAnalyticsId(" gtm-abc1234 "), { id: "GTM-ABC1234" });
  assert.deepEqual(readAnalyticsId("g-ab12cd34ef"), { id: "G-AB12CD34EF" });
  for (const bad of ["UA-12345-1", "GTM-", "GTM-AB", "G-AB", "GTM-ABC1234\"><script>", "https://x.test/x.js", "GTM-ABC 1234", 12345, {}, "AW-123456789"]) {
    assert.ok(readAnalyticsId(bad).error, String(bad));
  }
  assert.equal(storedAnalyticsId("GTM-ABC1234"), "GTM-ABC1234");
  assert.equal(storedAnalyticsId("<script>"), "");
  const csp = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'";
  const wide = allowAnalyticsCsp(csp);
  assert.match(wide, /script-src 'self' https:\/\/www\.googletagmanager\.com;/);
  assert.match(wide, /connect-src 'self' https:\/\/www\.googletagmanager\.com https:\/\/www\.google-analytics\.com/);
  assert.doesNotMatch(wide, /unsafe-inline|unsafe-eval|\*;|\* /);
  assert.equal(withAnalyticsHtml("<head><meta content=\"" + csp + "\"></head>", ""), "<head><meta content=\"" + csp + "\"></head>");
  const html = withAnalyticsHtml("<head><meta content=\"" + csp + "\"></head>", "GTM-ABC1234");
  assert.match(html, /<script src="analytics\.js" defer><\/script>\n<\/head>/);
  assert.match(html, /script-src 'self' https:\/\/www\.googletagmanager\.com/);
  const gtm = analyticsLoaderJs("GTM-ABC1234");
  assert.match(gtm, /gtm\.js\?id=GTM-ABC1234/);
  assert.match(gtm, /"gtm\.start"/);
  const ga = analyticsLoaderJs("G-AB12CD34EF");
  assert.match(ga, /gtag\/js\?id=G-AB12CD34EF/);
  assert.match(ga, /gtag\("config","G-AB12CD34EF"\)/);
  assert.equal(analyticsLoaderJs("evil\"; alert(1)//"), "", "an id that fails the check never reaches the script");
});
