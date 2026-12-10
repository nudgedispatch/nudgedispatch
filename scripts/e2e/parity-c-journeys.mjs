#!/usr/bin/env node
// Iron Gate parity batch C (Dec 9, 2026): owner phone journeys at 360px and 412px on a local Worker with a throwaway D1.
// Rate sheet editor (per-minute rate, an airport-terminal fee), Try a quote, the booking page tracking ID card, and the
// booking page itself loading the owner's Google tag under its own content security policy. Google is never contacted:
// its host is answered by a stub in the browser. Fails on any sideways scroll.
// Usage: node scripts/e2e/parity-c-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "parity-c");
mkdirSync(out, { recursive: true });
const ADMIN = "parity-c-admin-token";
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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-parity-c-e2e-"));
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
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "parity-c@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Dee Driver", vehicle: "Black Chevy Suburban", plate: "ATL 7731" } });
  await call(worker, "/api/booking-settings", { method: "PUT", session, body: { preset: ["ATL"] } });
  const seed = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles: [{ name: "SUV", seats: 6, base: "20", perMile: "3" }], flatFares: [{ place: "ATL Airport", placeKeywords: "atl", prices: { SUV: { oneWay: "145" } } }] } } });
  assert.equal(seed.status, 200, JSON.stringify(seed.data));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  let step = 0;
  for (const width of [360, 412]) {
    step += 1;
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true }); };
    const noSideScroll = async (p, name) => {
      const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${width}px ${name}: sideways scroll (${JSON.stringify(w)})`);
    };

    // ---- Rate sheet editor: per-minute rate and a terminal fee ----
    await page.goto(base + "/#/settings/rates", { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-path="vehicles.0.perMinute"]', { timeout: 10000 });
    await page.fill('[data-path="vehicles.0.perMinute"]', step === 1 ? "0.50" : "0.75");
    if (step === 1) {
      await page.click("#add-fee");
      await page.fill('[data-path="fees.0.label"]', "International terminal");
      await page.fill('[data-path="fees.0.amount"]', "10");
      await page.selectOption('[data-path="fees.0.appliesTo"]', "terminal");
      await page.waitForSelector('[data-path="fees.0.terminals"]');
      await page.fill('[data-path="fees.0.terminals"]', "international");
    }
    await noSideScroll(page, "rate-editor"); await shot("1-rate-editor");
    await page.click("#rates button[type=submit]");
    await page.waitForFunction(() => /Saved/.test(document.querySelector("#err")?.textContent || ""), null, { timeout: 10000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-path="vehicles.0.perMinute"]');
    assert.equal(await page.inputValue('[data-path="vehicles.0.perMinute"]'), step === 1 ? "0.50" : "0.75");
    assert.equal(await page.inputValue('[data-path="fees.0.appliesTo"]'), "terminal");
    assert.equal(await page.inputValue('[data-path="fees.0.terminals"]'), "international");
    // Try a quote: the typed terminal triggers the fee.
    await page.fill("#tq-pickup", "10 Peachtree St, Atlanta");
    await page.fill("#tq-dropoff", "ATL Airport - International Terminal");
    await page.click("#tryq button[type=submit]");
    await page.waitForFunction(() => /International terminal/.test(document.querySelector("#tq-out")?.textContent || ""), null, { timeout: 10000 });
    assert.match(await page.textContent("#tq-out"), /\$155/);
    await page.fill("#tq-dropoff", "500 Main St, Alpharetta");
    await page.click("#tryq button[type=submit]");
    await page.waitForFunction(() => /min at/.test(document.querySelector("#tq-out")?.textContent || ""), null, { timeout: 10000 });
    assert.doesNotMatch(await page.textContent("#tq-out"), /International terminal/);
    await noSideScroll(page, "try-a-quote"); await shot("2-try-quote");

    // ---- Tracking ID card ----
    await page.waitForSelector("#analytics-id");
    await page.fill("#analytics-id", "bad id!");
    await page.click("#analytics-save");
    await page.waitForFunction(() => /Enter a Google Tag Manager ID/.test(document.querySelector("#analytics-msg")?.textContent || ""), null, { timeout: 10000 });
    await page.fill("#analytics-id", "gtm-test123");
    await page.click("#analytics-save");
    await page.waitForFunction(() => /GTM-TEST123/.test(document.querySelector("#analytics-msg")?.textContent || ""), null, { timeout: 10000 });
    assert.equal(await page.inputValue("#analytics-id"), "GTM-TEST123");
    await page.locator("#tracking-settings").scrollIntoViewIfNeeded();
    await noSideScroll(page, "tracking-card"); await shot("3-tracking-card");

    // ---- The booking page loads that tag, and only because the policy now allows Google's host ----
    const visitor = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    const book = await visitor.newPage();
    const problems = [];
    book.on("console", (m) => { if (/Content Security Policy|violat/i.test(m.text())) problems.push(m.text()); });
    let googleRequests = 0;
    await visitor.route("https://www.googletagmanager.com/**", (route) => { googleRequests += 1; route.fulfill({ status: 200, contentType: "text/javascript", body: "window.__gtmLoaded = 1;" }); });
    await book.goto(`${base}/book/${slug}/`, { waitUntil: "domcontentloaded" });
    await book.waitForSelector("#coName", { timeout: 10000 });
    await book.waitForFunction(() => window.__gtmLoaded === 1, null, { timeout: 10000 });
    assert.ok(googleRequests >= 1, "the tag script was requested");
    assert.deepEqual(problems, [], "no content security policy violations on the booking page");
    await book.waitForTimeout(250);
    await book.screenshot({ path: join(out, `w${width}-4-booking-page.png`), fullPage: true });
    // Turn it off again for the next width: the page then has no tag at all.
    assert.equal((await call(worker, "/api/booking-settings", { method: "PUT", session, body: { analyticsId: "" } })).status, 200);
    const plain = await visitor.newPage();
    let leaked = 0;
    await plain.route("https://www.googletagmanager.com/**", (route) => { leaked += 1; route.abort(); });
    await plain.goto(`${base}/book/${slug}/`, { waitUntil: "domcontentloaded" });
    await plain.waitForSelector("#coName", { timeout: 10000 });
    await plain.waitForTimeout(500);
    assert.equal(leaked, 0, "no Google request once the id is cleared");
    await visitor.close();
    await ctx.close();
  }
  console.log("parity-c journeys: passed at 360px and 412px (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
