#!/usr/bin/env node
// Iron Gate parity batch E (Dec 10, 2026): owner phone journeys at 360px and 412px on a local Worker with a throwaway D1.
// More page: owner booking alerts card and the private calendar link card (turn on, link shown once, copy, new link, turn off). Fails on any sideways scroll.
// Usage: node scripts/e2e/parity-e-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "parity-e");
mkdirSync(out, { recursive: true });
const ADMIN = "parity-e-admin-token";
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

// Alerts only show on a Worker with push keys. These throwaway keys never leave this test.
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const VAPID_PUBLIC_KEY = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
const VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;

const persistTo = mkdtempSync(join(tmpdir(), "nudge-parity-e-e2e-"));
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
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT: "mailto:ops@example.test" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "parity-e@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const settingsPage = await call(worker, "/api/settings", { session });
  assert.equal(settingsPage.status, 200);

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  for (const width of [360, 412]) {
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    await ctx.grantPermissions([], { origin: base });
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true }); };
    const noSideScroll = async (name) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${width}px ${name}: sideways scroll (${JSON.stringify(w)})`);
    };

    await page.goto(base + "/#/settings/account", { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    // Owner booking alerts card (wording for owners, not drivers).
    await page.waitForFunction(() => /booking alerts|booking request/i.test(document.querySelector("#alerts-top")?.textContent || "") || /booking alerts|booking request/i.test(document.querySelector("#alerts")?.textContent || ""), null, { timeout: 10000 });
    const alertsText = await page.evaluate(() => (document.querySelector("#alerts-top")?.textContent || "") + (document.querySelector("#alerts")?.textContent || ""));
    assert.doesNotMatch(alertsText, /ride is assigned/i, "owners never see the driver wording");

    // Calendar link card: off -> on (link shown once) -> new link -> off.
    await page.waitForSelector("#cal-card:not([hidden]) #cal-on", { timeout: 10000 });
    await page.locator("#cal-card").scrollIntoViewIfNeeded();
    await noSideScroll("cal-off"); await shot("1-cal-off");
    await page.click("#cal-on");
    await page.waitForSelector("#cal-url", { timeout: 10000 });
    const url1 = await page.inputValue("#cal-url");
    assert.match(url1, /\/cal\/[A-Za-z0-9_-]{43}\.ics$/);
    // Android phone: Google Calendar link (new tab), no webcal: Apple button (Android can't open webcal:).
    assert.equal(await page.$("#cal-webcal"), null, "no Apple button on Android");
    const g = await page.getAttribute("#cal-google", "href");
    assert.equal(g, "https://calendar.google.com/calendar/r?cid=" + encodeURIComponent(url1.replace(/^https?:/, "webcal:")));
    assert.equal(await page.getAttribute("#cal-google", "target"), "_blank");
    assert.match(await page.getAttribute("#cal-google", "rel"), /noopener/);
    assert.equal(await page.evaluate(() => document.querySelector("#cal-card .actions").lastElementChild.id), "cal-google");
    assert.match(await page.textContent("#cal-card"), /On Android you can also open calendar\.google\.com, then Other calendars, \+, From URL/);
    const feed1 = await (await fetch(url1.replace(/^https?:\/\/[^/]+/, base))).text();
    assert.ok(feed1.startsWith("BEGIN:VCALENDAR"));
    await noSideScroll("cal-on"); await shot("2-cal-on");
    // Reloading the page never shows the link again.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cal-card #cal-new", { timeout: 10000 });
    assert.equal(await page.$("#cal-url"), null, "link is shown once");
    await page.click("#cal-new");
    await page.waitForSelector("#cal-url", { timeout: 10000 });
    const url2 = await page.inputValue("#cal-url");
    assert.notEqual(url2, url1);
    assert.equal((await fetch(url1.replace(/^https?:\/\/[^/]+/, base))).status, 404, "old link stops working");
    assert.equal((await fetch(url2.replace(/^https?:\/\/[^/]+/, base))).status, 200);
    await page.click("#cal-off");
    await page.waitForSelector("#cal-on", { timeout: 10000 });
    assert.equal((await fetch(url2.replace(/^https?:\/\/[^/]+/, base))).status, 404, "turned off");
    await noSideScroll("cal-turned-off"); await shot("3-cal-off-again");
    await ctx.close();
  }
  // iPhone and Mac: the Apple button is offered first, then Google.
  for (const [label, ua] of [["iphone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"], ["mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15"]]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.accept());
    await page.goto(base + "/#/settings/account", { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cal-card:not([hidden])", { timeout: 10000 });
    await page.click((await page.$("#cal-new")) ? "#cal-new" : "#cal-on");
    await page.waitForSelector("#cal-url", { timeout: 10000 });
    const ids = await page.evaluate(() => [...document.querySelectorAll("#cal-card .actions a")].map((a) => a.id));
    assert.deepEqual(ids, ["cal-webcal", "cal-google"], label + ": Apple first, then Google");
    assert.match(await page.getAttribute("#cal-webcal", "href"), /^webcal:\/\//);
    assert.doesNotMatch(await page.textContent("#cal-card"), /On Android/);
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
    assert.ok(w.doc <= w.win + 1, label + ": sideways scroll");
    await page.screenshot({ path: join(out, `${label}-cal-on.png`), fullPage: true });
    await ctx.close();
  }
  console.log("parity-e journeys: passed at 360px and 412px, plus iPhone and Mac calendar buttons (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
