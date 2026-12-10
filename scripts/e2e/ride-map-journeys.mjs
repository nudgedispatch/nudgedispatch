#!/usr/bin/env node
// In-app ride map (Dec 10, 2026): owner and driver ride-detail journeys at 360px and 412px on a local Worker with a throwaway D1.
// Ride detail: the map card shows when the (mocked) Google Static Maps image loads, and 'Map unavailable' when Google refuses. Fails on any sideways scroll.
// Usage: node scripts/e2e/ride-map-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";
import { createServer } from "node:http";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "ride-map");
mkdirSync(out, { recursive: true });
const ADMIN = "ride-map-admin-token";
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

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAoAAAAGQCAIAAACxkUZyAAAGL0lEQVR4nO3VMREAIBDAsPevjhUD6MAFHchdBHTr7LMAgMcmLwCADxkwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIGDAABAwYAAIGDAABAwYAAIGDAABAwaAgAEDQMCAASBgwAAQMGAACBgwAAQMGAACBgwAAQMGgIABA0DAgAEgYMAAEDBgAAgYMAAEDBgAAgYMAAEDBoCAAQNAwIABIHABrWYt8srZc6AAAAAASUVORK5CYII=", "base64");
const google = { mode: "ok", hits: [] };
const googleServer = createServer((req, res) => {
  google.hits.push(req.url);
  if (google.mode === "denied") { res.statusCode = 403; res.setHeader("content-type", "text/plain"); return res.end("REQUEST_DENIED"); }
  res.statusCode = 200; res.setHeader("content-type", "image/png"); res.end(PNG);
});
await new Promise((r) => googleServer.listen(0, "127.0.0.1", r));
const GOOGLE_ORIGIN = `http://127.0.0.1:${googleServer.address().port}`;

const persistTo = mkdtempSync(join(tmpdir(), "nudge-ride-map-e2e-"));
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
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", MAPS_STATIC_BASE: GOOGLE_ORIGIN, GOOGLE_MAPS_SERVER_KEY: "e2e-fake-key", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT: "mailto:ops@example.test" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "ride-map@example.test", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + 2 * 86400000));
  const client = await call(worker, "/api/clients", { method: "POST", session, body: { name: "Avery Cole", phone: "404-555-0123" } });
  const drv = await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Sam Lee" } });
  const driverId = drv.data.driver.id;
  await call(worker, `/api/drivers/${driverId}/passcode`, { method: "PUT", session, body: { passcode: "lake48" } });
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  const dl = await call(worker, "/api/driver-login", { method: "POST", body: { company: slug, name: "Sam Lee", passcode: "lake48" } });
  const driverSession = { cookie: dl.cookie };
  const mk = (dropoff) => call(worker, "/api/rides", { method: "POST", session, body: { clientId: client.data.client.id, date: day, time: "09:00", pickup: "10 Peachtree St, Atlanta", stops: ["Midtown Hotel"], dropoff, passengers: 2, fare: "100", driverUserId: driverId, force: true } });
  const rides = [(await mk("ATL Airport")).data.ride.id, (await mk("ATL Airport South")).data.ride.id];

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  let i = 0;
  for (const width of [360, 412]) {
    const ride = rides[i++];
    for (const [who, sess] of [["owner", session], ["driver", driverSession]]) {
      const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: "block", userAgent: ua });
      await ctx.addCookies([{ name: "nudge_session", value: sess.cookie.slice(sess.cookie.indexOf("=") + 1), url: base }]);
      const page = await ctx.newPage();
      const cspErrors = [];
      page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text()); });
      const noSide = async (name) => {
        const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
        assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${width}px ${who} ${name}: sideways scroll (${JSON.stringify(w)})`);
      };
      google.mode = "ok";
      await page.goto(base + "/#/rides/" + ride, { waitUntil: "domcontentloaded" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("#ride-map:not([hidden])", { timeout: 15000 });
      assert.ok(await page.$eval("#ride-map-img", (img) => img.complete && img.naturalWidth > 0), "map image loaded");
      assert.match(await page.$eval("#ride-map-img", (img) => img.getAttribute("src")), new RegExp("^/api/rides/" + ride + "/map$"), "same-origin image");
      assert.match(await page.textContent("#ride-map-note"), /approximate/i);
      assert.equal(await page.$eval("#ride-map-off", (e) => e.hidden), true);
      await page.locator("#ride-map").scrollIntoViewIfNeeded();
      await noSide("map"); await page.screenshot({ path: join(out, `w${width}-${who}-map.png`), fullPage: true });
      assert.deepEqual(cspErrors, [], "no CSP violations");
      await ctx.close();
    }
  }
  // Google refuses: the card is hidden and "Map unavailable" shows quietly, with no broken image.
  google.mode = "denied";
  {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: "block" });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const ride3 = (await mk("Refused Destination Rd")).data.ride.id;
    await page.goto(base + "/#/rides/" + ride3, { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#ride-map-off:not([hidden])", { timeout: 15000 });
    assert.equal((await page.textContent("#ride-map-off")).trim(), "Map unavailable");
    assert.equal(await page.$eval("#ride-map", (e) => e.hidden), true);
    await page.screenshot({ path: join(out, "w360-owner-map-unavailable.png"), fullPage: true });
    await ctx.close();
  }
  console.log("ride-map journeys: passed at 360px and 412px for owner and driver (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  googleServer.close();
  rmSync(persistTo, { recursive: true, force: true });
}
