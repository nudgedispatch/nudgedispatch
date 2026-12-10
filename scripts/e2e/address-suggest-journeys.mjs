// Address suggestions on the Nudge owner new-ride form and the public booking page, at 360px and 412px
// (Galaxy S25 Chrome / Samsung Internet widths). Local dev Worker only; PLACES_AUTOCOMPLETE is left unset,
// so suggestions come through the Worker from the Iron Gate maps proxy (live, read-only lookup).
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const ADMIN = "test-admin-token";
const root = new URL("../..", import.meta.url).pathname;
const out = process.env.SCREENSHOT_DIR || "/home/box/nd-addr-autocomplete-shots";
mkdirSync(out, { recursive: true });
let fails = 0;
const check = (name, cond, extra = "") => { if (cond) console.log("ok", name); else { fails++; console.log("FAIL", name, extra); } };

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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-addr-e2e-"));
let worker, browser;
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
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "addr@example.test", companyName: "Addr Fleet", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const slug = (await call(worker, "/api/settings", { session })).data.settings.bookingSlug;
  await call(worker, "/api/clients", { method: "POST", session, body: { name: "Avery Cole", phone: "404-555-0199" } });

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome-stable", args: ["--no-sandbox", "--disable-gpu"] });
  for (const [label, width] of [["s25-360", 360], ["samsung-internet-412", 412]]) {
    // ---- Owner new-ride form ----
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errs.push(m.text()); });
    await page.goto(base + "/#/new", { waitUntil: "domcontentloaded" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#pickup", { timeout: 15000 });
    await page.tap("#pickup");
    await page.type("#pickup", "avalon alpharetta", { delay: 40 });
    const ownerList = await page.waitForSelector(".addr-sugg button", { timeout: 10000 }).then(() => true).catch(() => false);
    check(`${label} owner new ride: pickup shows suggestions while typing`, ownerList);
    const box = await page.locator(".addr-sugg").boundingBox().catch(() => null);
    check(`${label} owner new ride: list fits the screen`, box && box.x >= 0 && box.x + box.width <= width + 1);
    await page.screenshot({ path: join(out, `owner-new-ride-${label}.png`), fullPage: true });
    if (ownerList) {
      const first = await page.locator(".addr-sugg button").first().textContent();
      await page.locator(".addr-sugg button").first().tap();
      check(`${label} owner new ride: tapping a suggestion fills pickup`, (await page.inputValue("#pickup")) === first);
    }
    await page.tap("#dropoff");
    await page.type("#dropoff", "perimeter mall", { delay: 40 });
    const dropList = await page.waitForSelector(".addr-sugg button", { timeout: 10000 }).then(() => true).catch(() => false);
    check(`${label} owner new ride: drop-off shows suggestions`, dropList);
    check(`${label} owner new ride: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    check(`${label} owner new ride: no page/CSP errors`, errs.length === 0, errs.join(" | "));
    await ctx.close();

    // ---- Public booking page ----
    const bctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" });
    const bp = await bctx.newPage();
    const berrs = [];
    bp.on("pageerror", (e) => berrs.push(String(e)));
    bp.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) berrs.push(m.text()); });
    await bp.goto(`${base}/book/${slug}/`, { waitUntil: "domcontentloaded" });
    await bp.waitForSelector("#pickup", { timeout: 15000 });
    await bp.tap("#pickup");
    await bp.type("#pickup", "avalon alpharetta", { delay: 40 });
    const bookList = await bp.waitForSelector("#pickupSugg button", { timeout: 10000 }).then(() => true).catch(() => false);
    check(`${label} booking page: pickup shows suggestions while typing`, bookList);
    await bp.screenshot({ path: join(out, `booking-${label}.png`), fullPage: true });
    if (bookList) {
      const first = await bp.locator("#pickupSugg button").first().textContent();
      await bp.locator("#pickupSugg button").first().tap();
      check(`${label} booking page: tapping a suggestion fills pickup`, (await bp.inputValue("#pickup")) === first);
    }
    check(`${label} booking page: no page/CSP errors`, berrs.length === 0, berrs.join(" | "));
    await bctx.close();
  }
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
}
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
