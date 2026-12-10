#!/usr/bin/env node
// Iron Gate parity batch D (Dec 10, 2026): owner phone journeys at 360px and 412px on a local Worker with a throwaway D1.
// Ride page extra charges, the created invoice with its Cash App QR, PDF download, and the review link setting. Fails on any sideways scroll.
// Usage: node scripts/e2e/parity-d-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "parity-d");
mkdirSync(out, { recursive: true });
const ADMIN = "parity-d-admin-token";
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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-parity-d-e2e-"));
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
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "parity-d@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const saved = await call(worker, "/api/settings", { method: "PUT", session, body: { businessName: "Peachtree Black Car", prefix: "PB-", paymentMethods: { cash: { on: true }, cashapp: { on: true, handle: "$peachtreecar" } } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const client = await call(worker, "/api/clients", { method: "POST", session, body: { name: "Avery Cole", phone: "404-555-0123", email: "avery@example.test" } });
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + 2 * 86400000));
  const rideIds = [];
  for (let i = 0; i < 2; i++) {
    const ride = await call(worker, "/api/rides", { method: "POST", session, body: { clientId: client.data.client.id, date: day, time: i ? "13:00" : "09:00", pickup: "10 Peachtree St, Atlanta", dropoff: "ATL Airport", passengers: 2, fare: "100", tip: "10", force: true } });
    assert.equal(ride.status, 201, JSON.stringify(ride.data));
    let from = "";
    for (const stepName of ["En route", "Arrived", "Picked up", "Completed"]) {
      const moved = await call(worker, `/api/rides/${ride.data.ride.id}/progress`, { method: "POST", session, body: { step: stepName, from } });
      assert.equal(moved.status, 200, JSON.stringify(moved.data));
      from = stepName;
    }
    rideIds.push(ride.data.ride.id);
  }

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  let step = 0;
  for (const width of [360, 412]) {
    const ride = rideIds[step];
    step += 1;
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua, acceptDownloads: true });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true }); };
    const noSideScroll = async (p, name) => {
      const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${width}px ${name}: sideways scroll (${JSON.stringify(w)})`);
    };

    // ---- Ride page: extra charges ----
    await page.goto(base + "/#/rides/" + ride, { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#extras summary", { timeout: 10000 });
    await page.click("#extras summary");
    await page.click('[data-extra-preset="Wait time"]');
    await page.fill("#extra-rows .extra-row:nth-child(1) .extra-qty", "2");
    await page.fill("#extra-rows .extra-row:nth-child(1) .extra-unit", "20");
    await page.click('[data-extra-preset="Late night"]');
    await page.fill("#extra-rows .extra-row:nth-child(2) .extra-unit", "25.50");
    await page.waitForFunction(() => /\$65\.50/.test(document.querySelector("#extra-total")?.textContent || ""), null, { timeout: 5000 });
    await page.locator("#extras").scrollIntoViewIfNeeded();
    await noSideScroll(page, "extras-open"); await shot("1-extras");
    // A bad price is refused before anything is created.
    await page.fill("#extra-rows .extra-row:nth-child(2) .extra-unit", "abc");
    await page.click("#invoice");
    await page.waitForFunction(() => /Enter a price in dollars/.test(document.body.textContent || ""), null, { timeout: 5000 });
    await page.fill("#extra-rows .extra-row:nth-child(2) .extra-unit", "25.50");
    await page.click("#invoice");
    await page.waitForSelector("#sheet", { timeout: 10000 });
    const sheet = await page.textContent("#sheet");
    assert.match(sheet, /\$175\.50/, "total = fare + tip + extras");
    assert.match(sheet, /Wait time/); assert.match(sheet, /2 x \$20\.00/); assert.match(sheet, /Late night/);
    // Cash App QR is drawn and visible.
    await page.waitForSelector("img.pay-qr", { timeout: 5000 });
    assert.ok(await page.$eval("img.pay-qr", (img) => img.complete && img.naturalWidth > 0), "QR image loaded");
    // PDF download
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.click("#pdf")]);
    assert.match(download.suggestedFilename(), /^invoice-PB-\d+\.pdf$/);
    const file = join(out, `w${width}-invoice.pdf`);
    await download.saveAs(file);
    const head = readFileSync(file).subarray(0, 8).toString("latin1");
    assert.ok(head.startsWith("%PDF-1.4"), "downloaded file is a PDF");
    // Texting add-on is off here, so the server-text buttons are not offered.
    assert.equal(await page.$("#sms-invoice"), null);
    await noSideScroll(page, "invoice"); await shot("2-invoice");

    // ---- More: review link ----
    await page.goto(base + "/#/settings/business", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#reviewUrl", { timeout: 10000 });
    await page.fill("#reviewUrl", "http://not-secure.example/x");
    await page.click("#f button[type=submit]");
    await page.waitForFunction(() => /https/i.test(document.querySelector("#err")?.textContent || ""), null, { timeout: 5000 });
    await page.fill("#reviewUrl", "https://g.page/r/CpeachtreeReview/review");
    await page.click("#f button[type=submit]");
    await page.waitForFunction(() => /Saved/.test(document.querySelector("#err")?.textContent || ""), null, { timeout: 5000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#reviewUrl");
    assert.equal(await page.inputValue("#reviewUrl"), "https://g.page/r/CpeachtreeReview/review");
    await noSideScroll(page, "settings"); await shot("3-settings");
    await ctx.close();
  }
  console.log("parity-d journeys: passed at 360px and 412px (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
