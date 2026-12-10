#!/usr/bin/env node
// Owner switch "Use distance pricing on the booking page" (More > Rates & instant quotes), on and off,
// at Samsung S25 phone width (360px) plus 390px. Local Worker with a throwaway D1 only; never submits
// a booking and never talks to production.
//
// Usage: node scripts/e2e/distance-pricing-toggle.mjs   (env: CHROME_PATH, SCREENSHOT_DIR)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const shots = process.env.SCREENSHOT_DIR || join(root, "e2e-artifacts");
mkdirSync(shots, { recursive: true });
const ADMIN = "e2e-admin-token";
const OWNER = { email: "distance-e2e@example.test", password: "e2e-owner-pass-1" };
const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 300) });
  console.log((cond ? "PASS " : "FAIL ") + name + (detail && !cond ? " :: " + String(detail).slice(0, 300) : ""));
}
async function migrate(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml"], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("migrations exited " + code))));
  });
}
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
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1);

const persistTo = mkdtempSync(join(tmpdir(), "nudge-e2e-distance-"));
let worker;
let browser;
let submits = 0;
try {
  await migrate(persistTo);
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: OWNER.email, companyName: "Distance Cars", accountKind: "individual" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: OWNER.password, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  // Saved like an existing company: no distancePricing in the payload.
  const saved = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: {
    vehicles: [{ name: "Sedan", seats: 3, base: "15", perMile: "2.5", hourlyRate: "75", minHours: 3 }],
    flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: { Sedan: { oneWay: "95" } } }],
  } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  check("existing company: switch defaults on", saved.data.distancePricing === true, JSON.stringify(saved.data.distancePricing));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  for (const [vw, vh, tag] of [[360, 780, "s25-360"], [390, 844, "mobile-390"]]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    const page = await ctx.newPage();
    await page.route(/\/api\/public\/book\/[^/]+$/, (route) => {
      if (route.request().method() === "POST") { submits++; return route.abort(); }
      return route.continue();
    });
    const shot = (name) => page.screenshot({ path: join(shots, `nudge-distance-${tag}-${name}.png`), fullPage: true });

    // Owner: More > Rates & instant quotes shows the checkbox, checked by default.
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.fill("#email", OWNER.email);
    await page.fill("#password", OWNER.password);
    await page.click("#f button[type=submit]");
    await page.waitForSelector("#email", { state: "detached", timeout: 20000 });
    await page.goto(`${base}/#/settings/rates`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rates", { timeout: 20000 });
    const box = page.locator('#rates input[data-path="distancePricing"]');
    check(`${tag} owner: "Use distance pricing on the booking page" checkbox is shown`, (await box.count()) === 1 && (await box.isVisible()));
    check(`${tag} owner: checkbox label text`, /Use distance pricing on the booking page/.test(await box.locator("xpath=..").innerText()));
    check(`${tag} owner: checked by default`, await box.isChecked());
    check(`${tag} owner: no sideways scroll on rates page`, await noSideScroll(page));
    await box.scrollIntoViewIfNeeded();
    await shot("owner-rates-on");

    const book = async (pickup, dropoff, tripType) => {
      await page.goto(`${base}/book/${slug}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready='1']", { timeout: 20000 });
      if (tripType) await page.selectOption("[name=tripType]", tripType);
      if (tripType === "hourly") await page.selectOption("[name=hours]", { index: 3 });
      await page.fill("#pickup", pickup);
      if (dropoff) await page.fill("#dropoff", dropoff);
      await page.locator("#dropoff").blur().catch(() => {});
      await page.waitForFunction(() => { const q = document.querySelector("#quote"); return q && !q.classList.contains("hidden") && q.dataset.state !== "pending"; }, null, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(900);
      const visible = await page.locator("#quote").isVisible();
      return {
        price: visible ? (await page.locator("#qPrice").textContent()).trim() : "",
        kind: visible ? (await page.locator("#qKind").textContent()).trim() : "",
        label: visible ? (await page.locator("#qLabel").textContent()).trim() : "",
      };
    };

    // Booking page, switch ON: road-distance estimate shows.
    let q = await book("100 Main St, Alpharetta", "500 Peachtree St, Atlanta");
    check(`${tag} booking page ON: distance trip shows a price`, /^About \$/.test(q.price) && /road distance/i.test(q.kind), JSON.stringify(q));
    check(`${tag} booking page ON: no sideways scroll`, await noSideScroll(page));
    await shot("booking-on-distance");

    // Owner turns it off from the checkbox and saves.
    await page.goto(`${base}/#/settings/rates`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rates", { timeout: 20000 });
    await box.uncheck();
    await page.click("#rates button[type=submit]");
    await page.waitForFunction(() => /Saved/.test((document.querySelector("#err") || {}).textContent || ""), null, { timeout: 10000 }).catch(() => {});
    await page.waitForSelector('#rates input[data-path="distancePricing"]', { timeout: 10000 });
    check(`${tag} owner: after save, checkbox stays unchecked`, !(await box.isChecked()));
    check(`${tag} owner: server stored off`, (await call(worker, "/api/rate-sheet", { session })).data.distancePricing === false);
    await box.scrollIntoViewIfNeeded();
    await shot("owner-rates-off");

    // Booking page, switch OFF: distance trip is "Price on request"; flat and hourly still priced.
    q = await book("100 Main St, Alpharetta", "500 Peachtree St, Atlanta");
    check(`${tag} booking page OFF: distance trip shows Price on request`, q.price === "Price on request", JSON.stringify(q));
    check(`${tag} booking page OFF: no sideways scroll`, await noSideScroll(page));
    await shot("booking-off-distance");
    q = await book("100 Main St, Alpharetta", "ATL Airport");
    check(`${tag} booking page OFF: ATL flat fare still shows $95`, q.price === "$95", JSON.stringify(q));
    await shot("booking-off-flat");
    q = await book("100 Main St, Alpharetta", "", "hourly");
    check(`${tag} booking page OFF: hourly still priced`, /^\$\d/.test(q.price), JSON.stringify(q));
    await shot("booking-off-hourly");

    // Owner turns it back on.
    await page.goto(`${base}/#/settings/rates`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rates", { timeout: 20000 });
    await box.check();
    await page.click("#rates button[type=submit]");
    await page.waitForFunction(() => /Saved/.test((document.querySelector("#err") || {}).textContent || ""), null, { timeout: 10000 }).catch(() => {});
    q = await book("100 Main St, Alpharetta", "500 Peachtree St, Atlanta");
    check(`${tag} booking page back ON: distance price returns`, /^About \$/.test(q.price), JSON.stringify(q));
    await ctx.close();
  }
  check("no booking was submitted", submits === 0, String(submits));
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`distance-pricing-toggle: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
