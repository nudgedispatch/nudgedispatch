#!/usr/bin/env node
// Phone check for the trip report: Samsung Galaxy S25 widths (360 and 412 CSS px) plus 1024 desktop, owner and driver.
// Local Worker, throwaway D1, no outbound calls. Fails on sideways scroll, a clipped button, or a missing section.
// Usage: node scripts/e2e/trip-report-mobile.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "trip-report");
mkdirSync(out, { recursive: true });
const ADMIN = "shots-admin-token";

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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-trip-shots-"));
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
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "preview@example.test", companyName: "The Gold Standard Limo", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "preview-owner-pass-1", termsAccepted: true } });
  const owner = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session: owner })).data.settings.bookingSlug;
  const dr = await call(worker, "/api/drivers", { method: "POST", session: owner, body: { name: "Dee Driver", vehicle: "Black Chevy Suburban", plate: "ABC1234" } });
  const driverId = dr.data.driver.id;
  await call(worker, `/api/drivers/${driverId}/passcode`, { method: "PUT", session: owner, body: { passcode: "lake4808" } });
  const login = await call(worker, "/api/driver-login", { method: "POST", body: { company: slug, name: "Dee Driver", passcode: "lake4808" } });
  const driver = { cookie: login.cookie, csrf: login.data.csrf };
  const client = await call(worker, "/api/clients", { method: "POST", session: owner, body: { name: "Avery Cole", phone: "404-555-0199" } });
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const ride = await call(worker, "/api/rides", { method: "POST", session: owner, body: { clientId: client.data.client.id, date, time: "09:30", pickup: "The Ritz-Carlton Buckhead, 3434 Peachtree Rd NE, Atlanta", dropoff: "Hartsfield-Jackson Atlanta International Airport", passengers: 1, fare: "185", driverUserId: driverId, stops: ["Office, 1100 Peachtree St NE, Atlanta", "Gym, 3330 Piedmont Rd NE, Atlanta"] } });
  const rideId = ride.data.ride.id;
  await call(worker, "/api/duty", { method: "POST", session: driver, body: { status: "on_duty", clientAt: new Date().toISOString() } });
  let from = "";
  for (const step of ["En route", "Arrived", "Picked up"]) { await call(worker, `/api/rides/${rideId}/progress`, { method: "POST", session: driver, body: { step, from } }); from = step; }
  await call(worker, `/api/rides/${rideId}/trip-log`, { method: "POST", session: driver, body: { kind: "arrived", refSeq: 2 } });
  await call(worker, `/api/rides/${rideId}/trip-log`, { method: "POST", session: driver, body: { kind: "departed", refSeq: 2 } });
  await call(worker, `/api/rides/${rideId}/progress`, { method: "POST", session: driver, body: { step: "Completed", from } });
  await new Promise((r) => setTimeout(r, 800));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  const sizes = [[360, 780, "s25-360"], [412, 915, "s25-412"], [1024, 800, "desktop"]];
  for (const [who, session, hash] of [["owner", owner, "#/trips"], ["driver", driver, "#/trips"]]) {
    for (const [w, h, tag] of sizes) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, serviceWorkers: "block", hasTouch: w < 800, isMobile: w < 800 });
      await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
      const page = await ctx.newPage();
      await page.goto(`${base}/${hash}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".tr-trip", { timeout: 15000 });
      await page.waitForSelector(".tr-person");
      await page.waitForSelector("#duty-box [data-duty]");
      const over = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      const wide = over.sw > over.cw + 1 ? await page.evaluate(() => [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 6).map((el) => el.tagName + "#" + el.id + "." + el.className + "@" + Math.round(el.getBoundingClientRect().right))) : [];
      assert.ok(over.sw <= over.cw + 1, `${who} ${tag}: sideways scroll ${over.sw} > ${over.cw}: ${wide.join(" | ")}`);
      const clipped = await page.evaluate(() => [...document.querySelectorAll("#view .btn, #view .badge")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).length);
      assert.equal(clipped, 0, `${who} ${tag}: ${clipped} buttons/badges outside the screen`);
      const small = await page.evaluate(() => [...document.querySelectorAll("#view .btn")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).length);
      assert.equal(small, 0, `${who} ${tag}: touch targets under 44px`);
      assert.equal(await page.locator("#tr-export").count(), who === "owner" ? 1 : 0, `${who}: export is owner-only`);
      assert.equal(await page.locator("#tr-fix").count(), who === "owner" ? 1 : 0, `${who}: corrections are owner-only`);
      const text = await page.locator("#view").innerText();
      assert.ok(/stop/i.test(text) && /wait|trip/i.test(text) && /hours/i.test(text));
      assert.ok(!/555-0199/.test(text), "no phone numbers on screen");
      if (who === "driver") assert.ok(!/Fare \$/.test(text), "driver sees no fare");
      await page.click('[data-duty="on_break"]');
      await page.waitForFunction(() => /On break/.test(document.querySelector(".tr-now")?.textContent || ""));
      await page.screenshot({ path: join(out, `trips-${who}-${tag}.png`), fullPage: true });
      console.log(join(out, `trips-${who}-${tag}.png`));
      if (who === "driver" && w < 800) {
        await page.goto(`${base}/#/rides`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("#duty-box [data-duty]");
        await page.screenshot({ path: join(out, `driver-home-${tag}.png`), fullPage: true });
      }
      await ctx.close();
    }
  }
  console.log("trip-report-mobile: passed");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
