// Base-address geocoding fallback (Dec 10, 2026). The local Worker runs with a fake Google key and QUOTE_DEV_FAKE_ROUTE
// unset, so it takes the production path: Google Geocoding first. Outbound calls to Google and to the Iron Gate maps
// proxy are sent to a local mock (localhost-only test overrides) that makes Google refuse, like prod does.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { call, applyMigrations, owner, futureDate } from "./helpers-concierge.js";

test("base address and concierge pickup geocoding fall back to the maps proxy when Google refuses", { timeout: 240000 }, async () => {
  const seen = [];
  const mock = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      seen.push(url.pathname);
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/maps/api/geocode/json") return res.end(JSON.stringify({ status: "REQUEST_DENIED", results: [] }));
      if (url.pathname === "/api/places/autocomplete") {
        const input = JSON.parse(body || "{}").input || "";
        const known = /alpharetta/i.test(input) ? [{ id: "city-alpharetta", text: "Alpharetta, GA, USA" }] : [];
        return res.end(JSON.stringify({ ok: true, suggestions: known }));
      }
      if (url.pathname === "/api/places/details") {
        const id = JSON.parse(body || "{}").id;
        return res.end(JSON.stringify(id === "city-alpharetta" ? { ok: true, lat: 34.0746, lng: -84.2923 } : { ok: false }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-geo-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: "test-admin-token", SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", GOOGLE_MAPS_SERVER_KEY: "fake-test-key", CB_MAPS_PROXY_TEST: "http://127.0.0.1:" + mock.address().port, CB_GOOGLE_GEOCODE_TEST: "http://127.0.0.1:" + mock.address().port },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const own = await owner(worker, "geo-owner@example.test", "Geo Fleet");
    // Owner saves a city-only base address with concierge bookings on (terms agreed).
    const save = await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: true, baseAddress: "Alpharetta", serviceMiles: 10, showDrivers: true, acceptTerms: true } });
    assert.equal(save.status, 200, JSON.stringify(save.data));
    assert.equal(save.data.baseAddress, "Alpharetta");
    assert.ok(seen.includes("/maps/api/geocode/json"), "Google was tried first");
    assert.ok(seen.includes("/api/places/details"), "proxy details used");
    const net = await call(worker, "/api/concierge-network", { session: own });
    assert.equal(net.data.acceptBookings, true);

    // An address nothing can find keeps the existing message.
    const bad = await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { baseAddress: "qqqq zzzz nowhere 999" } });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /couldn't find that base address/);

    // Concierge search: pickup is geocoded through the same fallback, so companies near Alpharetta are found.
    const h = await call(worker, "/api/admin/concierge/hotels", { method: "POST", admin: true, body: { name: "Other Hotel", address: "1 Other Rd, Roswell, GA" } });
    const made = await call(worker, "/api/admin/concierge/concierges", { method: "POST", admin: true, body: { email: "c@other.example", fullName: "Cara Poe", hotelId: h.data.hotel.id } });
    const setup = await call(worker, "/api/concierge/setup", { method: "POST", body: { token: made.data.setupToken, password: "concierge-pass-123", policyConfirmed: true } });
    const cb = { cookie: setup.cbCookie, csrf: setup.data.csrf };
    await call(worker, "/api/rate-sheet", { method: "PUT", session: own, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "30", perMile: "4" }] } } });
    const s = await call(worker, "/api/concierge/search", { method: "POST", session: cb, body: { guestFirst: "Al", guestInitial: "B", pickup: "Alpharetta", dropoff: "Alpharetta, GA 30009", date: futureDate(3), time: "10:00", passengers: 1, bags: 0 } });
    assert.equal(s.status, 200, JSON.stringify(s.data));
    // 200 means the pickup was placed (an unplaceable pickup is a 400). The list can still be empty here because this
    // mock also refuses Google Routes, so no company can price the trip.
  } finally {
    if (worker) await worker.stop();
    mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});
