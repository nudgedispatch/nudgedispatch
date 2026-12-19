#!/usr/bin/env node
// Iron Gate parity batch B (Dec 9, 2026): owner phone journeys at 360px and 412px on a local Worker with a throwaway D1.
// New ride with a tip and driver notes, a same-day round trip as a two-leg booking (leg 1 through its steps), nearest drivers on the
// assign card, the edit screen, and an invoice that carries the tip. Fails on any sideways scroll.
// Usage: node scripts/e2e/parity-b-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "parity-b");
mkdirSync(out, { recursive: true });
const ADMIN = "parity-b-admin-token";
const PASS = "parity-owner-pass-1";

async function call(worker, path, { method = "GET", body, session, admin } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session) { headers.cookie = session.cookie; if (method !== "GET") headers["x-csrf-token"] = session.csrf; }
  if (admin) headers.authorization = "Bearer " + ADMIN;
  const res = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const cookie = cookies.map((l) => l.split(";")[0]).find((p) => p.startsWith("nudge_session=")) || (session && session.cookie) || "";
  return { status: res.status, data, cookie };
}
const etDay = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

const persistTo = mkdtempSync(join(tmpdir(), "nudge-parity-b-e2e-"));
let worker;
let browser;
try {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("migrations exited " + code))));
  });
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "parity-b@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  const dee = (await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Dee Driver", vehicle: "Black Chevy Suburban", plate: "ATL 7731" } })).data.driver;
  await call(worker, `/api/drivers/${dee.id}/passcode`, { method: "PUT", session, body: { passcode: "lake4821" } });
  const dlogin = await call(worker, "/api/driver-login", { method: "POST", body: { company: slug, name: "Dee Driver", passcode: "lake4821" } });
  assert.equal(dlogin.status, 200, JSON.stringify(dlogin.data));
  const driverSession = { cookie: dlogin.cookie, csrf: dlogin.data.csrf };
  const avery = (await call(worker, "/api/clients", { method: "POST", session, body: { name: "Avery Cole", phone: "404-555-0199", email: "avery@example.test" } })).data.client.id;
  const mkRide = async (over) => {
    const r = await call(worker, "/api/rides", { method: "POST", session, body: { clientId: avery, date: etDay(1), time: "10:00", pickup: "Ritz-Carlton Buckhead, 3434 Peachtree Rd NE, Atlanta", dropoff: "Hartsfield-Jackson Atlanta International Airport", passengers: 2, fare: "125", force: true, ...over } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.ride;
  };
  // Dee is on a ride and sharing a fresh position, so she shows in "nearest drivers" for the open ride.
  const deeRide = await mkRide({ driverUserId: dee.id, time: "08:00" });
  assert.equal((await call(worker, "/api/location/sharing", { method: "POST", session: driverSession, body: { rideId: deeRide.id, on: true } })).status, 200);
  assert.equal((await call(worker, "/api/location", { method: "POST", session: driverSession, body: { rideId: deeRide.id, lat: 33.8, lng: -84.4, acc: 15, ts: Date.now() } })).status, 200);

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  for (const width of [360, 412]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36" });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true }); };
    const noSideScroll = async (name) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${width}px ${name}: sideways scroll (${JSON.stringify(w)})`);
    };
    const go = async (hash, ready) => { await page.goto(base + "/#" + hash, { waitUntil: "domcontentloaded" }); await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForSelector(ready, { timeout: 10000 }); };

    // ---- New ride: tip and driver notes ----
    await go("/new", "#f");
    await page.selectOption("#client", { label: "Avery Cole" });
    await page.fill("#date", etDay(3));
    await page.fill("#time", String(width === 360 ? "11:00" : "13:00"));
    await page.fill("#pickup", "1 Peachtree St");
    await page.fill("#dropoff", "Hartsfield-Jackson Atlanta International Airport");
    await page.fill("#fare", "100");
    await page.fill("#tip", "12.50");
    await page.fill("#driver-notes", "Gate code 4412. Call on arrival.");
    await noSideScroll("new-ride"); await shot("1-new-ride");
    await page.click("#f button[type=submit]");
    await page.waitForSelector("#driver-note", { timeout: 10000 });
    assert.match(await page.textContent("#ride-tip"), /Tip: \$12\.50/);
    assert.match(await page.textContent("#driver-note"), /Gate code 4412/);
    assert.match(await page.textContent("#driver-note"), /Clients never do/);
    await noSideScroll("ride-with-notes"); await shot("2-ride-notes");
    const rideId = page.url().split("/rides/")[1];

    // ---- Nearest drivers on the assign card ----
    await page.click("#nearest");
    await page.waitForSelector("#nearest-out [data-pick]", { timeout: 10000 });
    const nearText = await page.textContent("#nearest-out");
    assert.match(nearText, /Dee Driver/);
    assert.match(nearText, /\d+(\.\d)? mi · \d+ min away/);
    assert.doesNotMatch(nearText, /33\.8|84\.4/, "no coordinates on screen");
    await noSideScroll("nearest"); await shot("3-nearest");
    await page.click("#nearest-out [data-pick]");
    await page.waitForFunction(() => /Driver: Dee Driver/.test(document.body.textContent));

    // ---- Edit screen has the tip and driver notes ----
    await go(`/rides/${rideId}/edit`, "#e-tip");
    assert.equal(await page.inputValue("#e-tip"), "12.50");
    assert.match(await page.inputValue("#e-driver-notes"), /Gate code 4412/);
    await page.fill("#e-tip", "15");
    await noSideScroll("edit"); await shot("4-edit");
    await page.click("#f button[type=submit]");
    await page.waitForSelector("#ride-tip");
    assert.match(await page.textContent("#ride-tip"), /\$15\.00/);

    // ---- Same-day round trip: since migration 0033 it is a two-leg booking; leg 1 runs the one-way steps ----
    // (was: one ride tapped through the return stages; the API side was updated the same way in test/parity-b-api.test.js)
    const round = await mkRide({ tripType: "round-trip", returnDate: etDay(1), returnTime: "18:00", date: etDay(1), time: width === 360 ? "05:00" : "05:30", fare: "200", driverUserId: dee.id });
    assert.equal(round.leg, 1, "same-day round trip creates leg 1 of a two-leg booking");
    assert.ok(round.bookingId && round.bookingId.startsWith("BK-"));
    await go(`/rides/${round.id}`, "#step");
    const labels = [];
    for (let i = 0; i < 3; i++) {
      labels.push((await page.textContent("#step")).trim());
      await page.click("#step");
      const before = labels[labels.length - 1];
      await page.waitForFunction((b) => { const s = document.querySelector("#step"); return !s || s.textContent.trim() !== b; }, before, { timeout: 10000 });
    }
    assert.deepEqual(labels, ["On my way", "Arrived", "Picked up"]);
    assert.match(await page.textContent("#step"), /complete ride/);
    assert.doesNotMatch(await page.textContent("#step"), /Return/);
    await noSideScroll("round-trip-stages"); await shot("5-return-stages");
    await page.click("#step");
    await page.waitForSelector("#invoice");
    await page.waitForSelector("#rtb-panel");
    assert.match(await page.textContent("#rtb-status"), /In progress — return pending/);
    assert.equal(await page.locator("#rtb-panel [data-rtb-leg]").count(), 2, "booking panel lists both legs");
    await noSideScroll("booking-panel");
    await page.click("#invoice");
    await page.waitForSelector(".sheet");
    await noSideScroll("invoice"); await shot("6-invoice");

    // ---- Tipped ride invoice shows fare, tip and the total ----
    const tipped = await mkRide({ fare: "90", tip: "10", driverUserId: dee.id, time: width === 360 ? "05:10" : "05:40" });
    for (const [n, f] of [["En route", ""], ["Arrived", "En route"], ["Picked up", "Arrived"], ["Completed", "Picked up"]]) {
      assert.equal((await call(worker, `/api/rides/${tipped.id}/progress`, { method: "POST", session, body: { step: n, from: f } })).status, 200);
    }
    await go(`/rides/${tipped.id}`, "#invoice");
    await page.click("#invoice");
    await page.waitForSelector(".sheet .tip-row");
    assert.match(await page.textContent(".sheet .total"), /\$100\.00/);
    assert.match(await page.textContent(".sheet"), /Tip/);
    await noSideScroll("invoice-with-tip"); await shot("7-invoice-tip");
    await ctx.close();
  }
  console.log("parity-b journeys: passed at 360px and 412px (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
