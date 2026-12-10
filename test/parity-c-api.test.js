// Iron Gate parity, batch C (Dec 9, 2026) through a local Worker with a throwaway D1: per-minute rate, airport and terminal
// fees on the booking page quote, and the per-company analytics tag. The second test runs without migration 0027.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, applyMigrations, testConfig } from "./helpers-docs.js";

const TRIP = { tripType: "one-way", passengers: 2, pickup: "10 Peachtree St, Atlanta", dropoff: "500 Main St, Alpharetta" };
const get = (worker, path) => worker.fetch("http://127.0.0.1" + path, { headers: { "x-nudge-client": "1" } });

async function prepare(worker, owner, rateSheet) {
  const driver = await call(worker, "/api/drivers", { method: "POST", session: owner.session, body: { name: "Dee Driver", vehicle: "Black Chevy Suburban" } });
  assert.equal(driver.status, 201, JSON.stringify(driver.data));
  const saved = await call(worker, "/api/rate-sheet", { method: "PUT", session: owner.session, body: { enabled: true, rateSheet } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const set = await call(worker, "/api/booking-settings", { method: "PUT", session: owner.session, body: { preset: ["ATL"] } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
}
const quoteOf = async (worker, slug, body) => {
  const r = await call(worker, `/api/public/book/${slug}/quote`, { method: "POST", body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.quote;
};
const roundUpDollar = (cents) => Math.ceil(cents / 100) * 100;

test("batch C: per-minute rate, airport and terminal fees, analytics tag", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-c-"));
  const cfg = testConfig("parity-c");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");

    // ---------- per-minute rate ----------
    const vehicle = { name: "SUV", seats: 6, base: "20", perMile: "3" };
    await prepare(worker, A, { vehicles: [vehicle], flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices: { SUV: { oneWay: "145" } } }] });
    const page = await call(worker, "/api/public/book/" + A.slug);
    const suvId = page.data.quotes.vehicles[0].id;
    const plain = await quoteOf(worker, A.slug, { ...TRIP, vehicle: suvId });
    assert.equal(plain.available, true, JSON.stringify(plain));
    assert.equal(plain.totalCents, roundUpDollar(2000 + Math.round(300 * plain.miles)), "no per-minute: miles only, as always");
    // Saving the same sheet with the per-minute box blank changes nothing.
    const blank = await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [{ ...vehicle, perMinute: "" }], flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices: { SUV: { oneWay: "145" } } }] } } });
    assert.equal(blank.status, 200);
    assert.deepEqual(await quoteOf(worker, A.slug, { ...TRIP, vehicle: suvId }), plain, "an unset per-minute rate leaves the quote untouched");
    // With a rate the drive time is added.
    const timed = await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [{ ...vehicle, perMinute: "0.50" }], flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices: { SUV: { oneWay: "145" } } }] } } });
    assert.equal(timed.status, 200, JSON.stringify(timed.data));
    assert.equal(timed.data.rateSheet.vehicles[0].perMinute, "0.50");
    const withTime = await quoteOf(worker, A.slug, { ...TRIP, vehicle: suvId });
    assert.equal(withTime.totalCents, roundUpDollar(2000 + Math.round(300 * withTime.miles) + Math.round(50 * withTime.minutes)));
    assert.ok(withTime.totalCents > plain.totalCents);
    assert.match(withTime.lines[0].label, /min at \$0\.50\/min/);
    // Flat fares ignore it.
    const flat = await quoteOf(worker, A.slug, { tripType: "one-way", passengers: 2, pickup: "10 Peachtree St, Atlanta", dropoff: "ATL Airport", vehicle: suvId });
    assert.equal(flat.totalCents, 14500);
    assert.equal((await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [{ ...vehicle, perMinute: "abc" }] } } })).status, 400);

    // ---------- airport and terminal fees ----------
    const fees = [
      { label: "Airport fee", kind: "flat", appliesTo: "airport", amount: "5" },
      { label: "International terminal", kind: "flat", appliesTo: "terminal", terminals: "international", amount: "10" },
    ];
    const noWords = await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [vehicle], fees: [{ label: "Intl", kind: "flat", appliesTo: "terminal", amount: "10" }] } } });
    assert.equal(noWords.status, 400);
    assert.match(noWords.data.error, /terminal words/);
    const feeSave = await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [vehicle], flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices: { SUV: { oneWay: "145" } } }], fees } } });
    assert.equal(feeSave.status, 200, JSON.stringify(feeSave.data));
    assert.equal(feeSave.data.rateSheet.fees[1].terminals, "international");
    const city = await quoteOf(worker, A.slug, { ...TRIP, vehicle: suvId });
    assert.deepEqual(city.lines.map((l) => l.label).slice(1), [], "no airport, no airport fees");
    const domestic = await quoteOf(worker, A.slug, { tripType: "one-way", passengers: 2, pickup: "10 Peachtree St, Atlanta", vehicle: suvId, airport: { code: "ATL", side: "dropoff", spot: "domestic-north" } });
    assert.equal(domestic.totalCents, 14500 + 500);
    assert.deepEqual(domestic.lines.map((l) => l.label).slice(1), ["Airport fee"]);
    const intl = await quoteOf(worker, A.slug, { tripType: "one-way", passengers: 2, pickup: "10 Peachtree St, Atlanta", vehicle: suvId, airport: { code: "ATL", side: "dropoff", spot: "international" } });
    assert.equal(intl.totalCents, 14500 + 500 + 1000);
    assert.deepEqual(intl.lines.map((l) => l.label).slice(1), ["Airport fee", "International terminal"]);
    // The owner's Try a quote sees the same thing from typed text.
    const preview = await call(worker, "/api/rate-sheet/preview", { method: "POST", session: A.session, body: { tripType: "one-way", vehicle: suvId, pickup: "10 Peachtree St, Atlanta", dropoff: "ATL Airport - International Terminal" } });
    assert.equal(preview.data.quote.totalCents, 16000);
    // Another company's quotes are untouched.
    await prepare(worker, B, { vehicles: [vehicle] });
    const bId = (await call(worker, "/api/public/book/" + B.slug)).data.quotes.vehicles[0].id;
    const other = await quoteOf(worker, B.slug, { ...TRIP, vehicle: bId });
    assert.deepEqual(other.lines.map((l) => l.label).slice(1), []);

    // ---------- analytics tag ----------
    const strict = await get(worker, `/book/${A.slug}/`);
    const strictHtml = await strict.text();
    assert.ok(!/googletagmanager|analytics\.js/.test(strictHtml + strict.headers.get("content-security-policy")), "no tag until the owner saves an id");
    assert.match(strict.headers.get("content-security-policy"), /script-src 'self';/);
    assert.equal((await get(worker, `/book/${A.slug}/analytics.js`)).status, 404);
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "<script>alert(1)</script>" } })).status, 400);
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "UA-123-1" } })).status, 400);
    const saved = await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: " gtm-abc1234 " } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.settings.analyticsId, "GTM-ABC1234");
    assert.equal(saved.data.settings.analyticsReady, true);
    assert.equal((await call(worker, "/api/booking-settings", { session: A.session })).data.settings.analyticsId, "GTM-ABC1234");
    assert.ok(saved.data.settings.airports.airports.length, "saving the tag leaves the airport settings alone");
    const tagged = await get(worker, `/book/${A.slug}/`);
    const html = await tagged.text();
    const csp = tagged.headers.get("content-security-policy");
    assert.match(html, /<script src="analytics\.js" defer><\/script>/);
    assert.match(csp, /script-src 'self' https:\/\/www\.googletagmanager\.com/);
    assert.match(html, /http-equiv="Content-Security-Policy"[^>]*script-src 'self' https:\/\/www\.googletagmanager\.com/);
    assert.doesNotMatch(csp + html.match(/http-equiv="Content-Security-Policy"[^>]*>/)[0], /unsafe-inline|unsafe-eval/);
    const loader = await get(worker, `/book/${A.slug}/analytics.js`);
    assert.equal(loader.status, 200);
    assert.match(loader.headers.get("content-type"), /javascript/);
    assert.match(await loader.text(), /googletagmanager\.com\/gtm\.js\?id=GTM-ABC1234/);
    // Only that company's page: another company and the owner app keep the strict policy.
    const other2 = await get(worker, `/book/${B.slug}/`);
    assert.ok(!/googletagmanager/.test((await other2.text()) + other2.headers.get("content-security-policy")));
    assert.equal((await get(worker, `/book/${B.slug}/analytics.js`)).status, 404);
    const app = await get(worker, "/");
    assert.ok(!/googletagmanager/.test(app.headers.get("content-security-policy") || ""));
    // A GA4 id works the same, and clearing turns it off again.
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "g-ab12cd34ef" } })).data.settings.analyticsId, "G-AB12CD34EF");
    assert.match(await (await get(worker, `/book/${A.slug}/analytics.js`)).text(), /gtag\("config","G-AB12CD34EF"\)/);
    const cleared = await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "" } });
    assert.equal(cleared.data.settings.analyticsId, "");
    assert.ok(!/analytics\.js/.test(await (await get(worker, `/book/${A.slug}/`)).text()));
    // Signed-out callers can't set it.
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", body: { analyticsId: "GTM-ABC1234" } })).status, 401);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("batch C: the Worker deployed before migration 0027 keeps the booking page working and says a database update is needed", { timeout: 200000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-c-pre-"));
  const cfg = testConfig("parity-c-pre");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    await sql(persistTo, cfg.file, "ALTER TABLE booking_settings DROP COLUMN analytics_id;");
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { preset: ["ATL"] } });
    const settings = await call(worker, "/api/booking-settings", { session: A.session });
    assert.equal(settings.status, 200);
    assert.equal(settings.data.settings.analyticsReady, false);
    assert.equal(settings.data.settings.analyticsId, "");
    const refused = await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "GTM-ABC1234" } });
    assert.equal(refused.status, 409);
    assert.match(refused.data.error, /database update/);
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", session: A.session, body: { analyticsId: "" } })).status, 200, "clearing is always fine");
    const page = await get(worker, `/book/${A.slug}/`);
    assert.equal(page.status, 200);
    assert.ok(!/googletagmanager|analytics\.js/.test(await page.text()));
    assert.equal((await get(worker, `/book/${A.slug}/analytics.js`)).status, 404);
    // Per-minute and fee changes need no migration: they live in the rate sheet JSON.
    const saved = await call(worker, "/api/rate-sheet", { method: "PUT", session: A.session, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3", perMinute: "0.5" }], fees: [{ label: "Airport fee", kind: "flat", appliesTo: "airport", amount: "5" }] } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
