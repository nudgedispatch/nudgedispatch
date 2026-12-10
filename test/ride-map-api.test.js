// In-app ride map API: mocked Google Static Maps (local http server), auth rules, owner-only driver pin, cache, failures.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { ADMIN, applyMigrations, call, openOwner, addDriver, sql, testConfig } from "./helpers-docs.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452" + "00".repeat(40), "hex");
const FAKE_KEY = "test-maps-key-not-real";

function mockGoogle() {
  const hits = [];
  const state = { mode: "ok" };
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (state.mode === "denied") {
      res.statusCode = 403;
      res.setHeader("content-type", "text/plain");
      res.end("The Google Maps Platform server rejected your request. REQUEST_DENIED");
      return;
    }
    if (state.mode === "html") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/html");
      res.end("<html>not an image</html>");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", "image/png");
    res.end(PNG);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, hits, state, origin: `http://127.0.0.1:${server.address().port}` })));
}

async function boot(persistTo, config, google, key = FAKE_KEY) {
  return unstable_dev("app/index.js", {
    config, local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", MAPS_STATIC_BASE: google.origin, GOOGLE_MAPS_SERVER_KEY: key },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}
const etDay = (offset) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + offset * 86400000));

test("ride map: success, cache, owner-only driver pin, 403 REQUEST_DENIED, non-image, auth", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ridemap-"));
  const cfg = testConfig("ridemap");
  const google = await mockGoogle();
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file, google);
    const fleet = await openOwner(worker, "map-owner@example.test", "Map Fleet");
    const s = fleet.session;
    const sam = await addDriver(worker, s, fleet.slug, "Sam Lee", "lake48");
    const kim = await addDriver(worker, s, fleet.slug, "Kim Ortiz", "pine73");
    const client = await call(worker, "/api/clients", { method: "POST", session: s, body: { name: "Avery Cole", phone: "404-555-0199" } });
    const ride = await call(worker, "/api/rides", { method: "POST", session: s, body: { clientId: client.data.client.id, date: etDay(2), time: "09:30", pickup: "10 Peachtree St, Atlanta", stops: ["Midtown Hotel"], dropoff: "ATL Airport", passengers: 2, fare: "40", driverUserId: sam.id } });
    assert.equal(ride.status, 201, JSON.stringify(ride.data));
    const id = ride.data.ride.id;
    const mapPath = `/api/rides/${id}/map`;

    // Auth: signed out, and a driver who is not assigned.
    assert.equal((await call(worker, mapPath)).status, 401);
    assert.equal((await call(worker, mapPath, { session: kim.session })).status, 404);
    assert.equal((await call(worker, "/api/rides/00000000-0000-4000-8000-000000000000/map", { session: s })).status, 404);

    // Success for the owner.
    const ok = await call(worker, mapPath, { session: s });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type"), /^image\/png/);
    assert.match(ok.headers.get("cache-control"), /private/);
    assert.equal(ok.bytes.length, PNG.length);
    assert.equal(google.hits.length, 1);
    const sent = decodeURIComponent(google.hits[0]);
    assert.match(sent, /^\/maps\/api\/staticmap\?/);
    assert.match(sent, /label:P\|10 Peachtree St, Atlanta/);
    assert.match(sent, /label:1\|Midtown Hotel/);
    assert.match(sent, /label:D\|ATL Airport/);
    assert.match(sent, /path=/);
    assert.ok(google.hits[0].includes("key=" + FAKE_KEY), "server adds the key upstream");
    assert.doesNotMatch(sent, /label:C/, "no driver pin before the driver shares");

    // Cache: same request does not call Google again.
    const again = await call(worker, mapPath, { session: s });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get("x-map-cache"), "hit");
    assert.equal(google.hits.length, 1);

    // Assigned driver gets the map, without a driver pin.
    const drv = await call(worker, mapPath, { session: sam.session });
    assert.equal(drv.status, 200);

    // Driver shares a fresh fix for this ride: only the owner sees the pin.
    const now = Date.now();
    await sql(persistTo, cfg.file, `INSERT INTO driver_locations (company_id, ride_id, user_id, sharing, lat, lng, acc, fix_at, saved_at, updated_at)
      SELECT company_id, '${id}', '${sam.id}', 1, 33.75, -84.39, 10, ${now}, ${now}, ${now} FROM rides WHERE id = '${id}';`);
    let mark = google.hits.length;
    assert.equal((await call(worker, mapPath, { session: s })).status, 200);
    assert.match(decodeURIComponent(google.hits[mark]), /label:C\|33.75,-84.39/, "owner sees the live driver pin");
    mark = google.hits.length;
    assert.equal((await call(worker, mapPath, { session: sam.session })).status, 200);
    for (const h of google.hits.slice(mark)) assert.doesNotMatch(decodeURIComponent(h), /label:C/, "driver never gets the driver pin");

    // Stale fix (20 minutes old): no pin for the owner either.
    await sql(persistTo, cfg.file, `UPDATE driver_locations SET fix_at = ${now - 20 * 60_000} WHERE ride_id = '${id}';`);
    // Change an address so the cache cannot answer for the old map.
    await sql(persistTo, cfg.file, `UPDATE rides SET dropoff = 'ATL Airport North' WHERE id = '${id}';`);
    mark = google.hits.length;
    assert.equal((await call(worker, mapPath, { session: s })).status, 200);
    assert.ok(google.hits.length > mark);
    assert.doesNotMatch(decodeURIComponent(google.hits[mark]), /label:C/);

    // Google says 403 REQUEST_DENIED: JSON error with the upstream status only, no key, no image.
    google.state.mode = "denied";
    await sql(persistTo, cfg.file, `UPDATE rides SET dropoff = 'Denied Destination Ave' WHERE id = '${id}';`);
    const denied = await call(worker, mapPath, { session: s });
    assert.equal(denied.status, 502);
    assert.equal(denied.data.code, "maps_static_unavailable");
    assert.equal(denied.data.upstreamStatus, 403);
    assert.doesNotMatch(JSON.stringify(denied.data), new RegExp(FAKE_KEY));

    // 200 but not an image.
    google.state.mode = "html";
    await sql(persistTo, cfg.file, `UPDATE rides SET dropoff = 'Html Destination Ave' WHERE id = '${id}';`);
    const html = await call(worker, mapPath, { session: s });
    assert.equal(html.status, 502);
    assert.equal(html.data.code, "maps_static_unavailable");
    assert.equal(html.data.upstreamStatus, 200);
  } finally {
    if (worker) await worker.stop();
    google.server.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("ride map: no server key configured fails gracefully", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ridemap-nokey-"));
  const cfg = testConfig("ridemap-nokey");
  const google = await mockGoogle();
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file, google, "");
    const fleet = await openOwner(worker, "map-nokey@example.test", "No Key Fleet");
    const s = fleet.session;
    const client = await call(worker, "/api/clients", { method: "POST", session: s, body: { name: "Avery Cole" } });
    const ride = await call(worker, "/api/rides", { method: "POST", session: s, body: { clientId: client.data.client.id, date: etDay(2), time: "09:30", pickup: "10 Peachtree St, Atlanta", dropoff: "ATL Airport", passengers: 1, fare: "40" } });
    const r = await call(worker, `/api/rides/${ride.data.ride.id}/map`, { session: s });
    assert.equal(r.status, 502);
    assert.equal(r.data.code, "maps_static_unavailable");
    assert.equal(r.data.upstreamStatus, 0);
    assert.equal(google.hits.length, 0);
  } finally {
    if (worker) await worker.stop();
    google.server.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
