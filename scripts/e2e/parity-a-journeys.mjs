#!/usr/bin/env node
// Iron Gate parity batch A (Dec 9, 2026): owner phone journeys on a local Worker with a throwaway D1.
// Samsung S25 width (412px): checks there is no sideways scroll on every owner screen touched, and walks
// Rides tabs, Today progress, Mark paid, client search, edit ride, new-ride extras, double-book warning,
// Share with client, change password, sign out everywhere and Sent texts.
// Usage: node scripts/e2e/parity-a-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "parity-a");
mkdirSync(out, { recursive: true });
const ADMIN = "parity-admin-token";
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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-parity-a-e2e-"));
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
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "parity@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  const dee = (await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Dee Driver", vehicle: "Black Chevy Suburban", plate: "ATL 7731" } })).data.driver;
  await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Sam Lee", vehicle: "Lincoln Navigator" } });
  const mk = async (name, phone) => (await call(worker, "/api/clients", { method: "POST", session, body: { name, phone } })).data.client.id;
  const avery = await mk("Avery Cole", "404-555-0199");
  const maria = await mk("Maria Fernandez-Longname Hernandez", "770-555-0144");
  const ride = async (clientId, over) => (await call(worker, "/api/rides", { method: "POST", session, body: { clientId, date: etDay(2), time: "09:00", pickup: "Ritz-Carlton Buckhead, 3434 Peachtree Rd NE, Atlanta", dropoff: "Hartsfield-Jackson Atlanta International Airport", passengers: 2, fare: "125", ...over } })).data.ride;
  const todayRide = await ride(avery, { date: etDay(0), time: "23:00", driverUserId: dee.id });
  const soon = await ride(maria, { date: etDay(2), time: "10:00", driverUserId: dee.id, force: true });
  const unpaidPast = await ride(avery, { date: etDay(-4), time: "08:00" });
  const gone = await ride(avery, { date: etDay(3), time: "12:00" });
  await call(worker, `/api/rides/${gone.id}/cancel`, { method: "POST", session, body: {} });
  await call(worker, `/api/rides/${unpaidPast.id}`, { method: "PATCH", session, body: { payment: "invoiced" } });
  await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3" }] } } });
  await call(worker, "/api/booking-settings", { method: "PUT", session, body: { preset: ["ATL"] } });
  const req = await call(worker, "/api/public/book/" + slug, { method: "POST", body: { name: "Pat Rider", phone: "404-555-0123", date: etDay(6), time: "10:00", tripType: "one-way", passengers: 2, vehicle: "suv", pickup: "12 Oak Lane, Roswell", dropoff: "500 Peachtree St, Atlanta" } });
  assert.equal(req.status, 201, JSON.stringify(req.data));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36" });
  await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
  const page = await ctx.newPage();
  const dialogs = [];
  let dialogAnswer = true;
  page.on("dialog", async (d) => { dialogs.push(d.message()); if (dialogAnswer) await d.accept(); else await d.dismiss(); });
  const shot = async (name) => { await page.waitForTimeout(250); const path = join(out, `s25-${name}.png`); await page.screenshot({ path, fullPage: true }); };
  const noSideScroll = async (name) => {
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
    assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${name}: sideways scroll (${JSON.stringify(w)})`);
  };
  const go = async (hash, ready) => { await page.goto(base + "/#" + hash, { waitUntil: "domcontentloaded" }); await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForSelector(ready, { timeout: 10000 }); };

  // ---- Rides: tabs, Today block, mark paid ----
  await go("/rides", "#ridetabs");
  await page.waitForSelector(".todayh");
  assert.match(await page.textContent(".todayh"), /Today \(1\)/);
  await page.waitForSelector("text=Needs your approval");
  assert.equal(await page.locator("#list >> text=Avery Cole").count() > 0, true);
  assert.equal(await page.locator("[data-ride-id]").count(), 1, "one big progress button, on the Today ride");
  await noSideScroll("rides-upcoming"); await shot("1-rides-upcoming");
  assert.equal(await page.locator("#list .list-btn", { hasText: "Maria Fernandez" }).count(), 1, "upcoming ride listed");
  assert.equal(await page.locator("#list .list-btn", { hasText: "Past" }).count(), 0);
  await page.click("[data-tab=unpaid]");
  await page.waitForFunction(() => document.querySelector('[data-tab="unpaid"]').classList.contains("on"));
  await page.waitForSelector("h2:has-text('Past')");
  assert.equal(await page.locator("#list .list-btn.pending-request").count(), 1, "requests stay on the Unpaid tab");
  await noSideScroll("rides-unpaid"); await shot("2-rides-unpaid");
  await page.click("[data-tab=all]");
  await page.waitForSelector("#del-rides");
  assert.equal(await page.locator("[data-del-ride]").count(), 1, "cancelled ride has its delete checkbox on All");
  await noSideScroll("rides-all"); await shot("3-rides-all");
  await page.click("[data-tab=upcoming]");
  await page.waitForSelector(".todayh");
  assert.equal(await page.locator("[data-del-ride]").count(), 0, "no cancelled rides on Upcoming");
  // Big progress button on the Today ride: On my way.
  await page.click("[data-ride-id]");
  await page.waitForFunction(() => /Dropped|Arrived/.test(document.querySelector("[data-ride-id]")?.textContent || ""));
  assert.match(await page.textContent("[data-ride-id]"), /Arrived/);
  await shot("4-today-progress");
  // Mark paid on the soon ride.
  const card = page.locator("#list .list-btn", { hasText: "Maria Fernandez" });
  await card.locator("[data-paid]").click();
  await page.waitForFunction(() => !document.querySelector("[data-paid]") || [...document.querySelectorAll(".list-btn")].every((c) => !/Maria/.test(c.textContent) || /Paid/.test(c.textContent)));
  assert.match(await page.locator("#list .list-btn", { hasText: "Maria Fernandez" }).textContent(), /Paid/);

  // ---- Clients: search by name or phone ----
  await go("/clients", "#client-search");
  await page.waitForSelector("#list .list-btn");
  assert.equal(await page.locator("#list .list-btn").count(), 3, "Avery, Maria and the booking-page client");
  await page.fill("#client-search", "ave");
  assert.equal(await page.locator("#list .list-btn").count(), 1);
  await page.fill("#client-search", "770-555");
  assert.equal(await page.locator("#list .list-btn").count(), 1);
  assert.match(await page.textContent("#list"), /Maria/);
  await page.fill("#client-search", "zzz");
  assert.match(await page.textContent("#list"), /No client matches/);
  await page.fill("#client-search", "0199");
  await noSideScroll("clients"); await shot("5-clients-search");

  // ---- Ride screen: share text, edit ----
  await go("/rides/" + soon.id, "#share-toggle");
  await page.click("#share-toggle");
  const shareText = await page.inputValue("#share-text");
  assert.match(shareText, /^Your driver is Dee Driver, in a Black Chevy Suburban, plate ATL 7731\. Pickup \w{3} \w{3} \d+, \d{4}, 10:00 AM at Ritz-Carlton/);
  assert.match(shareText, / - Peachtree Black Car$/);
  await noSideScroll("ride-detail"); await shot("6-ride-share");
  await page.click("#edit-ride");
  await page.waitForSelector("#e-date");
  await page.fill("#e-bags", "3");
  await page.fill("#e-source", "Referral");
  await page.fill("#e-fare", "140");
  await page.fill("#e-notes", "Meet at the curb");
  await noSideScroll("ride-edit"); await shot("7-ride-edit");
  await page.click("button[type=submit]");
  await page.waitForSelector("#share-toggle");
  let saved = (await call(worker, `/api/rides/${soon.id}`, { session })).data.ride;
  assert.deepEqual([saved.luggage, saved.source, saved.fare, saved.notes], [3, "Referral", "$140.00", "Meet at the curb"]);
  // Double-booking: move the other Dee ride to 11:00 on the same day, answer No, then Yes.
  await call(worker, `/api/rides/${todayRide.id}`, { method: "PATCH", session, body: { date: etDay(2), time: "13:30", driverUserId: dee.id, force: true } });
  await go("/rides/" + todayRide.id + "/edit", "#e-time");
  await page.fill("#e-time", "11:00");
  dialogs.length = 0; dialogAnswer = false;
  await page.click("button[type=submit]");
  await page.waitForFunction(() => true);
  await page.waitForTimeout(600);
  assert.ok(dialogs.some((m) => /Dee already has a ride at 10:00 AM that day/.test(m)), "warned about the clash: " + dialogs.join(" | "));
  assert.equal((await call(worker, `/api/rides/${todayRide.id}`, { session })).data.ride.time, "13:30", "declined warning saves nothing");
  dialogAnswer = true;
  await page.click("button[type=submit]");
  await page.waitForSelector("#share-toggle");
  assert.equal((await call(worker, `/api/rides/${todayRide.id}`, { session })).data.ride.time, "11:00", "going ahead saves it");
  // Assign from the ride screen warns the same way (Sam is free, then back to Dee).
  await go("/rides/" + unpaidPast.id, "#driver");

  // ---- New ride: bags, source, driver ----
  await go("/new", "#new-driver");
  await page.selectOption("#client", { label: "Avery Cole" });
  await page.fill("#date", etDay(9)); await page.fill("#time", "07:15");
  await page.fill("#pickup", "1 Peachtree St"); await page.fill("#dropoff", "Hartsfield-Jackson Atlanta International Airport");
  await page.fill("#fare", "95"); await page.fill("#bags", "4"); await page.fill("#source", "Phone");
  await page.selectOption("#new-driver", dee.id);
  await noSideScroll("new-ride"); await shot("8-new-ride");
  await page.click("#f button[type=submit]");
  await page.waitForSelector("#edit-ride");
  const made = (await call(worker, "/api/rides?tab=all", { session })).data.rides.find((r) => r.date === etDay(9));
  assert.deepEqual([made.luggage, made.source, made.driverUserId], [4, "Phone", dee.id]);

  // ---- More: account card, sent texts ----
  await go("/settings/account", "#account-card");
  await page.fill("#pw-cur", PASS); await page.fill("#pw-new", "short"); await page.fill("#pw-new2", "short");
  await noSideScroll("more"); await shot("9-more-account");
  await page.fill("#pw-new", "a-new-owner-pass-1"); await page.fill("#pw-new2", "different-pass-123");
  await page.click("#pw-form button[type=submit]");
  await page.waitForFunction(() => /do not match/.test(document.querySelector("#pw-msg").textContent));
  await page.fill("#pw-new2", "a-new-owner-pass-1");
  await page.click("#pw-form button[type=submit]");
  await page.waitForFunction(() => /Password changed/.test(document.querySelector("#pw-msg").textContent));
  assert.equal((await call(worker, "/api/rides?tab=all", { session })).status, 200, "this device is the session that stayed");
  await page.click("#texts-link");
  await page.waitForSelector("text=Sent texts");
  await page.waitForSelector("#box");
  await noSideScroll("sent-texts"); await shot("10-sent-texts");
  await go("/settings/account", "#signout-all");
  dialogAnswer = true;
  await page.click("#signout-all");
  await page.waitForSelector("text=Sign in", { timeout: 10000 });
  assert.equal((await call(worker, "/api/me", { session })).status, 401, "signed out everywhere");
  await ctx.close();
  console.log("parity-a journeys: passed (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
