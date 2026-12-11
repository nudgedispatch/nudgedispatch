// Bare city names in road-distance quotes (Dec 11, 2026). Live bug: "Roswell" -> "Alpharetta, GA" on the Iron Gate booking
// page said "longer than we estimate online", because Google Routes read bare "Roswell" as Roswell, NM.
// The local Worker runs with a fake Google key and QUOTE_DEV_FAKE_ROUTE unset, so it takes the production routing path.
// Google Routes and the Iron Gate maps proxy go to a local mock (localhost-only test overrides). The mock Routes behaves
// like Google: a bare "Roswell" is Roswell, NM.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, applyMigrations, owner, localSql } from "./helpers-concierge.js";
import { unstable_dev } from "wrangler";
import { isBarePlaceName, sameNameSuggestions, nearestSameNamePlace } from "../app/geocode.js";

const PLACES = {
  "roswell-ga": { text: "Roswell, GA, USA", lat: 34.0232, lng: -84.3616 },
  "roswell-nm": { text: "Roswell, NM, USA", outside: true },
  "marietta-ga": { text: "Marietta, GA, USA", lat: 33.9526, lng: -84.5499 },
  "alpharetta-ga": { text: "Alpharetta, GA, USA", lat: 34.0754, lng: -84.2941 },
  "base": { text: "Alpharetta", lat: 34.0746, lng: -84.2923 },
};
const SUGGEST = {
  // Roswell, NM listed first on purpose, to show the base-aware ordering.
  roswell: [{ id: "roswell-nm", text: "Roswell, NM, USA" }, { id: "park", text: "Roswell Area Park, Woodstock Road, Roswell, GA, USA" }, { id: "roswell-ga", text: "Roswell, GA, USA" }],
  marietta: [{ id: "marietta-ga", text: "Marietta, GA, USA" }],
  alpharetta: [{ id: "alpharetta-ga", text: "Alpharetta, GA, USA" }],
};

// Where each address text lands, as Google Routes reads it.
function locate(addr) {
  const a = String(addr || "").toLowerCase().trim();
  if (a === "roswell") return { lat: 33.3943, lng: -104.523 };           // Roswell, NM
  if (a.startsWith("roswell, ga")) return { lat: 34.0232, lng: -84.3616 };
  if (a.startsWith("roswell, nm")) return { lat: 33.3943, lng: -104.523 };
  if (a.startsWith("alpharetta")) return { lat: 34.0754, lng: -84.2941 };
  if (a.startsWith("marietta")) return { lat: 33.9526, lng: -84.5499 };
  if (a.includes("domestic south") || a.includes("domestic terminal south")) return { lat: 33.64, lng: -84.428 };
  return null;
}
function miles(a, b) {
  const R = 3958.8, rad = (d) => d * Math.PI / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) * 1.2; // rough road factor
}

test("bare place names", () => {
  for (const t of ["Roswell", "Sandy Springs", "St. Simons Island", "Marietta"]) assert.equal(isBarePlaceName(t), true, t);
  for (const t of ["Roswell, GA", "100 Main St", "GA-400", ""]) assert.equal(isBarePlaceName(t), false, t);
  assert.deepEqual(sameNameSuggestions("roswell", SUGGEST.roswell).map((s) => s.id).sort(), ["roswell-ga", "roswell-nm"]);
});

test("bare city quotes use the same-name place nearest the company base", { timeout: 240000 }, async () => {
  const routesSeen = [];
  const mock = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const path = new URL(req.url, "http://x").pathname;
      res.setHeader("content-type", "application/json");
      const j = JSON.parse(body || "{}");
      if (path === "/directions/v2:computeRoutes") {
        const o = j.origin && j.origin.address, d = j.destination && j.destination.address;
        routesSeen.push([o, d]);
        const a = locate(o), b = locate(d);
        if (!a || !b) return res.end(JSON.stringify({}));
        const m = Math.max(miles(a, b), 0.1);
        return res.end(JSON.stringify({ routes: [{ distanceMeters: Math.round(m * 1609.344), duration: Math.round(m * 120) + "s" }] }));
      }
      if (path === "/maps/api/geocode/json") return res.end(JSON.stringify({ status: "REQUEST_DENIED", results: [] }));
      if (path === "/api/places/autocomplete") {
        const q = String(j.input || "").toLowerCase().trim();
        if (SUGGEST[q]) return res.end(JSON.stringify({ ok: true, suggestions: SUGGEST[q] }));
        if (/alpharetta/.test(q)) return res.end(JSON.stringify({ ok: true, suggestions: [{ id: "base", text: "Alpharetta, GA, USA" }] }));
        return res.end(JSON.stringify({ ok: true, suggestions: [] }));
      }
      if (path === "/api/places/details") {
        const p = PLACES[j.id];
        if (!p || p.outside) return res.end(JSON.stringify({ ok: false, error: "outside-area" }));
        return res.end(JSON.stringify({ ok: true, text: p.text, lat: p.lat, lng: p.lng }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const mockUrl = "http://127.0.0.1:" + mock.address().port;
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-bare-city-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: {
        ADMIN_TOKEN: "test-admin-token", SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", GOOGLE_MAPS_SERVER_KEY: "fake-test-key",
        CB_MAPS_PROXY_TEST: mockUrl, CB_GOOGLE_GEOCODE_TEST: mockUrl, ROUTES_TEST_BASE: mockUrl,
      },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });

    // Company A: base in Alpharetta (concierge base point), like Iron Gate.
    const a = await owner(worker, "bare-a@example.test", "Base Alpharetta Fleet");
    const save = await call(worker, "/api/rate-sheet", { method: "PUT", session: a, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "16.45", perMile: "5.86" }], flatFares: [], roundTo: 1, maxMiles: 100 } } });
    assert.equal(save.status, 200, JSON.stringify(save.data));
    const suv = save.data.rateSheet.vehicles[0].id;
    const baseSave = await call(worker, "/api/concierge-network", { method: "PUT", session: a, body: { acceptBookings: false, baseAddress: "Alpharetta", serviceMiles: 10, showDrivers: true } });
    assert.equal(baseSave.status, 200, JSON.stringify(baseSave.data));
    const slugA = (await call(worker, "/api/settings", { session: a })).data.settings.bookingSlug;
    const quoteA = (pickup, dropoff) => call(worker, `/api/public/book/${slugA}/quote`, { method: "POST", body: { tripType: "one-way", vehicle: suv, pickup, dropoff, passengers: 1 } });

    const full = await quoteA("Roswell, GA", "Alpharetta, GA");
    assert.equal(full.data.quote.available, true, JSON.stringify(full.data));
    assert.ok(full.data.quote.miles < 10, "Roswell, GA to Alpharetta is short: " + full.data.quote.miles);

    const bare = await quoteA("Roswell", "Alpharetta, GA");
    assert.equal(bare.data.quote.available, true, "bare Roswell gets a price: " + JSON.stringify(bare.data));
    assert.equal(bare.data.quote.miles, full.data.quote.miles, "same miles as Roswell, GA");
    assert.ok(routesSeen.some(([o]) => o === "Roswell, GA, USA"), "Routes got the resolved Roswell, GA: " + JSON.stringify(routesSeen));

    const bareDrop = await quoteA("Alpharetta, GA", "Roswell");
    assert.equal(bareDrop.data.quote.miles, full.data.quote.miles, "bare Roswell as drop-off");

    const explicitNM = await quoteA("Roswell, NM", "Alpharetta, GA");
    assert.equal(explicitNM.data.quote.available, false, "an explicit Roswell, NM is still too far");
    assert.match(explicitNM.data.quote.message, /longer than we estimate online/);

    const marietta = await quoteA("Marietta", "Alpharetta, GA");
    assert.equal(marietta.data.quote.available, true, JSON.stringify(marietta.data));

    // Owner's Try a quote uses the same lookup.
    const preview = await call(worker, "/api/rate-sheet/preview", { method: "POST", session: a, body: { tripType: "one-way", vehicle: suv, pickup: "Roswell", dropoff: "Alpharetta, GA" } });
    assert.equal(preview.data.quote.available, true, JSON.stringify(preview.data));

    // Booking-page suggestions for a bare "Roswell": the nearby Roswell stays first, and the list is unchanged otherwise.
    const sugg = await call(worker, `/api/public/book/${slugA}/places`, { method: "POST", body: { q: "Roswell", session: "testsess1234" } });
    assert.equal(sugg.data.suggestions[0], "Roswell, GA, USA", JSON.stringify(sugg.data));
    assert.deepEqual(sugg.data.suggestions, ["Roswell, GA, USA", "Roswell, NM, USA", "Roswell Area Park, Woodstock Road, Roswell, GA, USA"]);
    const ownSugg = await call(worker, "/api/places/autocomplete", { method: "POST", session: a, body: { q: "Roswell", session: "testsess1234" } });
    assert.equal(ownSugg.data.suggestions[0], "Roswell, GA, USA", "owner app suggestions: " + JSON.stringify(ownSugg.data));
    const street = await call(worker, `/api/public/book/${slugA}/places`, { method: "POST", body: { q: "Marietta", session: "testsess1234" } });
    assert.deepEqual(street.data.suggestions, ["Marietta, GA, USA"]);

    // Company B: no concierge base; its business address (Business details) is in Alpharetta.
    const b = await owner(worker, "bare-b@example.test", "Business Address Fleet");
    assert.equal((await call(worker, "/api/rate-sheet", { method: "PUT", session: b, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "16.45", perMile: "5.86" }], flatFares: [], roundTo: 1, maxMiles: 100 } } })).status, 200);
    const slugB = (await call(worker, "/api/settings", { session: b })).data.settings.bookingSlug;
    const quoteB = (pickup, dropoff) => call(worker, `/api/public/book/${slugB}/quote`, { method: "POST", body: { tripType: "one-way", vehicle: suv, pickup, dropoff, passengers: 1 } });
    const noBase = await quoteB("Roswell", "Alpharetta, GA");
    assert.equal(noBase.data.quote.available, false, "no base anywhere: unchanged behavior");
    const cid = (await call(worker, "/api/settings", { session: b })).data.settings;
    await localSql(persistTo, "INSERT INTO invoice_settings (company_id, business_name, address, updated_at) SELECT id, 'B', '1 Main St, Alpharetta, GA 30009', 0 FROM companies WHERE booking_slug = '" + slugB.replace(/'/g, "") + "' ON CONFLICT(company_id) DO UPDATE SET address = excluded.address");
    assert.ok(cid);
    const withAddr = await quoteB("Roswell", "Alpharetta, GA");
    assert.equal(withAddr.data.quote.available, true, "business address gives the base: " + JSON.stringify(withAddr.data));
    assert.equal(withAddr.data.quote.miles, full.data.quote.miles);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
    mock.close();
  }
});

test("nearestSameNamePlace keeps the typed text when no same-name place is near the base", async () => {
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("/autocomplete")) return new Response(JSON.stringify({ ok: true, suggestions: [{ id: "roswell-nm", text: "Roswell, NM, USA" }] }));
    if (url.endsWith("/details")) return new Response(JSON.stringify(body.id === "roswell-nm" ? { ok: true, lat: 33.3943, lng: -104.523 } : { ok: false }));
    return new Response("{}", { status: 404 });
  };
  assert.equal(await nearestSameNamePlace({}, "Roswell", { lat: 34.07, lng: -84.29 }, f), null);
  assert.equal(await nearestSameNamePlace({}, "Roswell, GA", { lat: 34.07, lng: -84.29 }, f), null);
});
