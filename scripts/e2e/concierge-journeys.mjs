#!/usr/bin/env node
// Concierge booking (phase 1, Dec 10, 2026): journeys on a local Worker with a throwaway D1 and fake map points.
// Concierge app at 360, 390 and 412px (phone) and 1024px (iPad / desk): sign in, Switch person.
// Owner app at 360 and 412px: the "Accept concierge bookings" card in More.
// Booking: New ride -> compare companies -> send -> reply countdown at every width; the owner's Rides inbox at 360 and
// 412px with Accept; the concierge then sees "Accepted" with the price locked, and Today lists it.
// Drivers: the per-company driver picker and saving a favorite; Earnings after the ride completes (concierge and owner).
// Fails on any sideways scroll. Never touches a live system.
// Usage: node scripts/e2e/concierge-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "concierge");
mkdirSync(out, { recursive: true });
const ADMIN = "concierge-e2e-admin-token";
const OWNER_PASS = "concierge-owner-pass-1";
const CB_PASS = "concierge-desk-pass-1";

function cookieFrom(res, name) {
  const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return lines.map((l) => l.split(";")[0]).find((p) => p.startsWith(name + "=")) || "";
}
async function call(worker, path, { method = "GET", body, session, admin } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session) { headers.cookie = session.cookie; if (method !== "GET") headers["x-csrf-token"] = session.csrf; }
  if (admin) headers.authorization = "Bearer " + ADMIN;
  const res = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, session: cookieFrom(res, "nudge_session"), cb: cookieFrom(res, "nudge_cb") };
}

const persistTo = mkdtempSync(join(tmpdir(), "nudge-concierge-e2e-"));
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

  // ---- Seed (fake data): a hotel with two concierges, and a fleet that accepts concierge bookings. ----
  const hotel = await call(worker, "/api/admin/concierge/hotels", { method: "POST", admin: true, body: { name: "Avalon Hotel", address: "Avalon Hotel, 400 Avalon Blvd, Alpharetta, GA", lat: 34.0705, lng: -84.2766 } });
  assert.equal(hotel.status, 201);
  const people = [["maya@avalon.example", "Maya Torres"], ["priya@avalon.example", "Priya Shah"]];
  for (const [email, fullName] of people) {
    const made = await call(worker, "/api/admin/concierge/concierges", { method: "POST", admin: true, body: { email, fullName, hotelId: hotel.data.hotel.id } });
    assert.equal(made.status, 201);
    const setup = await call(worker, "/api/concierge/setup", { method: "POST", body: { token: made.data.setupToken, password: CB_PASS, policyConfirmed: true } });
    assert.equal(setup.status, 200);
  }
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "owner@peachtree.example", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: OWNER_PASS, termsAccepted: true } });
  const ownerSession = { cookie: acc.session, csrf: acc.data.csrf };

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  const noSideScroll = async (page, label) => {
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
    assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${label}: sideways scroll (${JSON.stringify(w)})`);
  };
  const shooter = (page, width) => async (name) => { await page.waitForTimeout(200); await page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true }); };

  // ---- Concierge app: sign in and Switch person ----
  for (const width of [360, 390, 412, 1024]) {
    const ctx = await browser.newContext({ viewport: { width, height: width >= 1000 ? 768 : 800 }, deviceScaleFactor: 1, serviceWorkers: "block" });
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused/.test(m.text())) errors.push(m.text()); });
    const shot = shooter(page, width);
    await page.goto(base + "/concierge/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#f #email", { timeout: 10000 });
    await noSideScroll(page, `${width}px sign-in`); await shot("cb-1-signin");
    await page.fill("#email", "maya@avalon.example");
    await page.fill("#password", CB_PASS);
    await page.click("#f button[type=submit]");
    await page.waitForFunction(() => /Maya T\. · Avalon Hotel/.test(document.querySelector("#cb-who")?.textContent || ""), null, { timeout: 10000 });
    await page.waitForSelector("#list", { timeout: 10000 });
    await noSideScroll(page, `${width}px today`); await shot("cb-2-today");
    // Switch person: back to sign-in with Maya on the recent list; Priya signs in as herself.
    await page.click("#cb-switch");
    await page.waitForSelector("#people [data-email]", { timeout: 10000 });
    assert.match(await page.textContent("#people"), /Maya T\./);
    await noSideScroll(page, `${width}px switch`); await shot("cb-3-switch");
    await page.fill("#email", "priya@avalon.example");
    await page.fill("#password", CB_PASS);
    await page.click("#f button[type=submit]");
    await page.waitForFunction(() => /Priya S\./.test(document.querySelector("#cb-who")?.textContent || ""), null, { timeout: 10000 });
    assert.deepEqual(errors, [], `${width}px page errors`);
    await ctx.close();
  }

  // ---- Owner app: More → Concierge bookings card ----
  for (const width of [360, 412]) {
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: ownerSession.cookie.slice(ownerSession.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const shot = shooter(page, width);
    await page.goto(base + "/#/settings/concierge", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cb-card:not([hidden]) #cb-accept", { timeout: 10000 });
    await page.locator("#cb-card").scrollIntoViewIfNeeded();
    await noSideScroll(page, `${width}px owner card`); await shot("owner-1-card");
    if (width === 360) {
      // Turning it on without terms is refused, then it saves with them.
      await page.check("#cb-accept");
      await page.fill("#cb-base", "100 Main St, Alpharetta, GA @34.0760,-84.2940");
      await page.click("#cb-save");
      await page.waitForFunction(() => /terms/i.test(document.querySelector("#cb-msg")?.textContent || ""), null, { timeout: 10000 });
      await page.check("#cb-terms");
      await page.click("#cb-save");
      await page.waitForFunction(() => /Hotels nearby can send you rides/.test(document.querySelector("#cb-msg")?.textContent || ""), null, { timeout: 10000 });
      assert.equal(await page.isChecked("#cb-accept"), true);
      assert.equal(await page.$("#cb-terms"), null, "terms shown only until joined");
      await noSideScroll(page, `${width}px owner card on`); await shot("owner-2-card-on");
    }
    await ctx.close();
  }
  // ---- Booking: the fleet prices from its own rate sheet ----
  const rates = await call(worker, "/api/rate-sheet", { method: "PUT", session: ownerSession, body: { enabled: true, rateSheet: { vehicles: [{ name: "Sedan", seats: 3, base: "20", perMile: "3" }, { name: "SUV", seats: 6, base: "30", perMile: "4" }] } } });
  assert.equal(rates.status, 200);
  for (const [name, vehicle] of [["Ana Cruz", "Black Escalade"], ["Ben Ortiz", "Silver Suburban"]]) {
    assert.equal((await call(worker, "/api/drivers", { method: "POST", session: ownerSession, body: { name, vehicle } })).status, 201);
  }
  const login = await call(worker, "/api/concierge/login", { method: "POST", body: { email: "maya@avalon.example", password: CB_PASS } });
  assert.equal(login.status, 200);
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const sentIds = [];
  for (const width of [360, 390, 412, 1024]) {
    const ctx = await browser.newContext({ viewport: { width, height: width >= 1000 ? 768 : 800 }, deviceScaleFactor: 1, serviceWorkers: "block" });
    await ctx.addCookies([{ name: "nudge_cb", value: login.cb.slice(login.cb.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused/.test(m.text())) errors.push(m.text()); });
    const shot = shooter(page, width);
    await page.goto(base + "/concierge/#/new", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#f #guestFirst", { timeout: 10000 });
    assert.match(await page.inputValue("#pickup"), /Avalon Hotel/, "pickup starts as the hotel address");
    await page.fill("#guestFirst", "Daniel");
    await page.fill("#guestInitial", "R");
    await page.fill("#dropoff", "ATL Airport Domestic Terminal");
    await page.fill("#date", tomorrow);
    await page.fill("#time", "14:30");
    await page.selectOption("#bags", "2");
    await page.click('#vtype [data-v="suv"]');
    await page.click("#add-stop");
    await page.click("[data-rm='0']");
    await noSideScroll(page, `${width}px new ride`); await shot("cb-4-new-ride");
    await page.click("#f button[type=submit]");
    await page.waitForSelector("[data-send]", { timeout: 15000 });
    assert.match(await page.textContent(".cb-co"), /Peachtree Black Car/);
    assert.match(await page.textContent(".cb-co"), /\$\d/);
    await page.waitForSelector("[data-driver-select]", { timeout: 10000 });
    if (width === 390) {
      // Pick Ana, save her as a favorite; the star turns on and she sorts first next time.
      const ana = await page.$eval("[data-driver-select]", (sel) => [...sel.options].find((o) => /Ana C\./.test(o.textContent)).value);
      await page.selectOption("[data-driver-select]", ana);
      await page.click("[data-star]");
      await page.waitForSelector("[data-star].on", { timeout: 10000 });
      await page.selectOption("[data-driver-select]", "");
    }
    await noSideScroll(page, `${width}px companies`); await shot("cb-5-companies");
    await page.click("[data-send]");
    await page.waitForSelector("#left", { timeout: 10000 });
    assert.match(await page.textContent("#left"), /^1[45]:\d\d$/);
    sentIds.push(new URL(page.url()).hash.split("/").pop());
    await noSideScroll(page, `${width}px sent`); await shot("cb-6-sent");
    assert.deepEqual(errors, [], `${width}px booking page errors`);
    await ctx.close();
  }

  // ---- Owner: Rides -> Concierge requests -> Accept ----
  for (const width of [360, 412]) {
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: ownerSession.cookie.slice(ownerSession.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const shot = shooter(page, width);
    await page.goto(base + "/#/rides", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cb-inbox [data-cb-accept]", { timeout: 10000 });
    assert.match(await page.textContent("#cb-inbox"), /Concierge · Maya T\. · Avalon Hotel/);
    await noSideScroll(page, `${width}px owner inbox`); await shot("owner-3-inbox");
    if (width === 360) {
      await page.click(`[data-cb-accept="${sentIds[0]}"]`);
      await page.waitForSelector("#rides-notice", { timeout: 10000 });
      assert.match(await page.textContent("#list"), /Concierge · Maya T\./, "the accepted ride shows its concierge tag");
      await noSideScroll(page, `${width}px owner accepted`); await shot("owner-4-accepted");
    }
    assert.deepEqual(errors, [], `${width}px owner page errors`);
    await ctx.close();
  }

  // Complete the accepted ride (owner steps) so it earns a commission.
  const rides = await call(worker, "/api/rides?tab=all", { session: ownerSession });
  const done = rides.data.rides.find((r) => String(r.source || "").startsWith("Concierge"));
  let from = "";
  for (const step of ["En route", "Arrived", "Picked up", "Completed"]) {
    assert.equal((await call(worker, `/api/rides/${done.id}/progress`, { method: "POST", session: ownerSession, body: { step, from } })).status, 200);
    from = step;
  }

  // ---- Concierge: completed ride, price locked; Today groups; earnings ----
  for (const width of [360, 1024]) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block" });
    await ctx.addCookies([{ name: "nudge_cb", value: login.cb.slice(login.cb.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const shot = shooter(page, width);
    await page.goto(base + "/concierge/#/request/" + sentIds[0], { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => /Ride completed/.test(document.querySelector("h1")?.textContent || ""), null, { timeout: 10000 });
    assert.match(await page.textContent("#view"), /Price locked/);
    await noSideScroll(page, `${width}px accepted`); await shot("cb-7-accepted");
    await page.goto(base + "/concierge/#/today", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".cb-item", { timeout: 10000 });
    assert.match(await page.textContent("#list"), /Done \(1\)/);
    assert.match(await page.textContent("#list"), /Waiting for a reply \(3\)/);
    await noSideScroll(page, `${width}px today list`); await shot("cb-8-today");
    await page.goto(base + "/concierge/#/earnings", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".cb-table", { timeout: 10000 });
    assert.match(await page.textContent("#view"), /Peachtree Black Car/);
    await noSideScroll(page, `${width}px earnings`); await shot("cb-9-earnings");
    // New ride shows the saved favorite as a chip.
    await page.goto(base + "/concierge/#/new", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#favs [data-fav]", { timeout: 10000 });
    assert.match(await page.textContent("#favs"), /Ana C\./);
    await ctx.close();
  }
  // ---- Owner: More shows what is owed to concierges this month ----
  {
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: ownerSession.cookie.slice(ownerSession.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    await page.goto(base + "/#/settings/concierge", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cb-owed h3", { timeout: 10000 });
    assert.match(await page.textContent("#cb-owed"), /Maya T\./);
    await page.locator("#cb-owed").scrollIntoViewIfNeeded();
    await noSideScroll(page, "360px owner owed"); await shooter(page, 360)("owner-5-owed");
    await ctx.close();
  }
  console.log("concierge-journeys: passed; screenshots in " + out);
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
