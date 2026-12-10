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
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "inherit" },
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

test("hours entered on a one-way quote price it by the hour: owner Try a quote, public booking quote, flat-fare save", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ratesheet-hours-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml",
      local: true,
      persist: true,
      persistTo,
      logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const session = await openOwner(worker, "rates@example.test", "Rates Limo");

    // Owner app editor payload: flat-fare prices by vehicle position, vehicle name with a trailing space.
    const saved = await call(worker, "/api/rate-sheet", {
      method: "PUT",
      session,
      body: {
        enabled: true,
        rateSheet: {
          vehicles: [
            { name: "Black Suburban ", seats: 6, hourlyRate: "85", minHours: 3 },
            { name: "Sedan", seats: 3, base: "15", perMile: "2.5" },
          ],
          flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: [{ oneWay: "145" }, { oneWay: "95" }] }],
        },
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const vehicles = saved.data.rateSheet.vehicles;
    const suburban = vehicles.find((v) => v.name === "Black Suburban");
    assert.ok(suburban, JSON.stringify(vehicles));
    assert.equal(saved.data.rateSheet.flatFares[0].prices["Black Suburban"].oneWay, "145");

    // Older editor payload keyed by the raw name still saves.
    const legacy = await call(worker, "/api/rate-sheet", {
      method: "PUT",
      session,
      body: {
        enabled: true,
        rateSheet: {
          vehicles: [{ name: "Black Suburban ", seats: 6, hourlyRate: "85", minHours: 3 }, { name: "Sedan", seats: 3, base: "15", perMile: "2.5" }],
          flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: { "Black Suburban ": { oneWay: "145" }, Sedan: { oneWay: "95" } } }],
        },
      },
    });
    assert.equal(legacy.status, 200, JSON.stringify(legacy.data));

    const quote = (path, body) => call(worker, path, { method: "POST", session, body });
    const base = { tripType: "one-way", vehicle: suburban.id, pickup: "Alpharetta", dropoff: "Atlanta Airport" };

    const noHours = await quote("/api/rate-sheet/preview", base);
    assert.equal(noHours.data.quote.basis, "flat", JSON.stringify(noHours.data));
    const withHours = await quote("/api/rate-sheet/preview", { ...base, hours: 3 });
    assert.equal(withHours.data.quote.basis, "hourly", JSON.stringify(withHours.data));
    assert.equal(withHours.data.quote.totalCents, 25500);
    assert.equal(withHours.data.quote.label, "Hourly, 3 h");

    const settings = await call(worker, "/api/settings", { session });
    const slug = settings.data.settings.bookingSlug;
    assert.ok(slug, JSON.stringify(settings.data));
    const pub = (body) => call(worker, `/api/public/book/${encodeURIComponent(slug)}/quote`, { method: "POST", body });
    const pubNoHours = await pub(base);
    assert.equal(pubNoHours.data.quote.basis, "flat", JSON.stringify(pubNoHours.data));
    const pubHours = await pub({ ...base, hours: 3 });
    assert.equal(pubHours.data.quote.basis, "hourly", JSON.stringify(pubHours.data));
    assert.equal(pubHours.data.quote.totalCents, 25500);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("rate sheet API: saves 15 vehicles with flat-fare prices for each, public booking lists all 15, 16 refused", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ratesheet-cap-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const session = await openOwner(worker, "fleet15@example.test", "Fifteen Car Limo");
    const vehicles = Array.from({ length: 15 }, (_, i) => ({ name: `Vehicle ${i + 1}`, seats: 3 + (i % 8), base: "10", perMile: "3" }));
    const prices = vehicles.map((_, i) => ({ oneWay: String(100 + i) }));
    const saved = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles, flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices }] } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.rateSheet.vehicles.length, 15);
    const farePrices = saved.data.rateSheet.flatFares[0].prices;
    vehicles.forEach((v, i) => assert.equal(Number(farePrices[v.name].oneWay), 100 + i, v.name));

    const reload = await call(worker, "/api/rate-sheet", { session });
    assert.equal(reload.data.rateSheet.vehicles.length, 15);

    const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
    const info = await call(worker, `/api/public/book/${encodeURIComponent(slug)}`);
    const pub = info.data.quoteInfo || info.data.quotes || info.data;
    assert.equal((pub.vehicles || []).length, 15, JSON.stringify(info.data).slice(0, 400));

    const tooMany = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles: [...vehicles, { name: "Vehicle 16", seats: 4, base: "10", perMile: "3" }], flatFares: [] } } });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.data.error, "Use up to 15 vehicles.");
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
