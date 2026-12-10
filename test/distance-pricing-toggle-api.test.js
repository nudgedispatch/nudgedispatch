import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}

async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { ok: false, error: text };
  }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}

async function applyMigrations(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "ignore" },
    );
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local migration exited " + code))));
  });
}

async function openOwner(worker, email, companyName) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind: "individual" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  return { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
}

function futureDate(days) {
  return new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

const SHEET = {
  vehicles: [{ name: "Sedan", seats: 3, base: "15", perMile: "2.5", hourlyRate: "75", minHours: 3 }],
  flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: { Sedan: { oneWay: "95" } } }],
};

test("owner switch 'Use distance pricing on the booking page': off hides only road-distance prices on the booking page", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-distance-toggle-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml",
      local: true,
      persist: true,
      persistTo,
      logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const session = await openOwner(worker, "distance@example.test", "Distance Limo");
    const settings = await call(worker, "/api/settings", { session });
    const slug = settings.data.settings.bookingSlug;
    assert.ok(slug, JSON.stringify(settings.data));
    const save = (extra = {}) => call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: SHEET, ...extra } });
    const pub = (body) => call(worker, `/api/public/book/${encodeURIComponent(slug)}/quote`, { method: "POST", body });
    const preview = (body) => call(worker, "/api/rate-sheet/preview", { method: "POST", session, body });

    // Existing company: saved before this switch existed (no distancePricing sent). Default = on.
    const first = await save();
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.distancePricing, true);
    const sedan = first.data.rateSheet.vehicles[0].id;
    const distanceTrip = { tripType: "one-way", vehicle: sedan, pickup: "100 Main St, Alpharetta", dropoff: "500 Peachtree St, Atlanta" };
    const roundTrip = { ...distanceTrip, tripType: "round-trip" };
    const flatTrip = { tripType: "one-way", vehicle: sedan, pickup: "100 Main St, Alpharetta", dropoff: "ATL Airport" };
    const hourlyTrip = { tripType: "hourly", vehicle: sedan, hours: 3 };

    const got = await call(worker, "/api/rate-sheet", { session });
    assert.equal(got.data.distancePricing, true, "default on");
    const onDistance = await pub(distanceTrip);
    assert.equal(onDistance.data.quote.available, true, JSON.stringify(onDistance.data));
    assert.equal(onDistance.data.quote.basis, "distance");
    const onRound = await pub(roundTrip);
    assert.equal(onRound.data.quote.basis, "distance", JSON.stringify(onRound.data));

    // Turn distance pricing off.
    const off = await save({ distancePricing: false });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.equal(off.data.distancePricing, false);
    assert.equal((await call(worker, "/api/rate-sheet", { session })).data.distancePricing, false, "stored");

    const offDistance = await pub(distanceTrip);
    assert.equal(offDistance.status, 200);
    assert.equal(offDistance.data.quote.available, false, JSON.stringify(offDistance.data));
    assert.match(offDistance.data.quote.message, /operator will confirm the price/);
    const offRound = await pub(roundTrip);
    assert.equal(offRound.data.quote.available, false, JSON.stringify(offRound.data));

    // Flat fares and hourly keep working while distance pricing is off.
    const offFlat = await pub(flatTrip);
    assert.equal(offFlat.data.quote.available, true, JSON.stringify(offFlat.data));
    assert.equal(offFlat.data.quote.basis, "flat");
    assert.equal(offFlat.data.quote.total, "$95");
    const offHourly = await pub(hourlyTrip);
    assert.equal(offHourly.data.quote.available, true, JSON.stringify(offHourly.data));
    assert.equal(offHourly.data.quote.basis, "hourly");
    assert.equal(offHourly.data.quote.totalCents, 22500);

    // The owner's own Try a quote still prices by road distance.
    const ownerTry = await preview(distanceTrip);
    assert.equal(ownerTry.data.quote.available, true, JSON.stringify(ownerTry.data));
    assert.equal(ownerTry.data.quote.basis, "distance");
    assert.equal(ownerTry.data.quote.totalCents, onDistance.data.quote.totalCents);

    // Booking submit while off: no distance estimate stored on the ride; flat fare still stored.
    const book = (body) => call(worker, "/api/public/book/" + encodeURIComponent(slug), { method: "POST", body });
    const base = { name: "Pat Rider", date: futureDate(7), time: "15:30", passengers: 1 };
    const b1 = await book({ ...base, ...distanceTrip, phone: "404-555-0131" });
    assert.equal(b1.status, 201, JSON.stringify(b1.data));
    assert.equal(b1.data.estimate, null);
    const b2 = await book({ ...base, ...flatTrip, phone: "404-555-0132" });
    assert.equal(b2.status, 201, JSON.stringify(b2.data));
    assert.equal(b2.data.estimate.total, "$95");
    const rides = await call(worker, "/api/rides", { session });
    const r1 = rides.data.rides.find((r) => r.clientPhone === "404-555-0131");
    const r2 = rides.data.rides.find((r) => r.clientPhone === "404-555-0132");
    assert.equal(r1.quote, null, "distance trip booked while off has no stored quote");
    assert.equal(r2.quote && r2.quote.totalCents, 9500);

    // A later rate-sheet save that doesn't send the switch keeps it off.
    const again = await save();
    assert.equal(again.data.distancePricing, false, "older editor payload keeps the switch");
    assert.equal((await pub(distanceTrip)).data.quote.available, false);

    // Turn it back on: distance price returns, same as before.
    const backOn = await save({ distancePricing: true });
    assert.equal(backOn.data.distancePricing, true);
    const reDistance = await pub(distanceTrip);
    assert.equal(reDistance.data.quote.basis, "distance");
    assert.equal(reDistance.data.quote.totalCents, onDistance.data.quote.totalCents);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
