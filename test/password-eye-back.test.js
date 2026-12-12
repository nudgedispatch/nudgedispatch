// Password show/hide eye toggle and booking page "Back to app" arrow (Dec 12, 2026).
// Local Worker on a throwaway D1, headless Chrome. Nothing here talks to production.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";
import { call, applyMigrations, owner } from "./helpers-concierge.js";

const ROOT = new URL("..", import.meta.url).pathname;
const PASSWORD = "sample-owner-pass";

test("password eye toggle and booking back arrow", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-eye-"));
  let worker, browser;
  try {
    await applyMigrations(persistTo);
    worker = await unstable_dev("app/index.js", {
      config: join(ROOT, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: "test-admin-token", SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", PAYPAL_MODE: "mock" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const base = "http://" + worker.address + ":" + worker.port;
    const o = await owner(worker, "eye-owner@example.test", "Eye Test Cars");
    const settings = await call(worker, "/api/settings", { session: o });
    const slug = settings.data.settings.bookingSlug;
    assert.ok(slug, "booking slug");

    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-gpu"] });
    const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, serviceWorkers: "block" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    // ---- login screen ----
    await page.goto(base + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#password", { timeout: 30000 });
    await page.waitForSelector("#password + .pw-eye", { timeout: 10000 });
    const eye = page.locator("#password + .pw-eye");
    assert.equal(await page.getAttribute("#password", "type"), "password");
    assert.equal(await eye.getAttribute("type"), "button");
    assert.equal(await eye.getAttribute("aria-label"), "Show password");
    assert.equal(await eye.getAttribute("aria-pressed"), "false");
    assert.equal(await eye.getAttribute("tabindex"), "-1");
    await page.fill("#password", "secret-typed");
    await eye.click();
    assert.equal(await page.getAttribute("#password", "type"), "text");
    assert.equal(await eye.getAttribute("aria-label"), "Hide password");
    assert.equal(await eye.getAttribute("aria-pressed"), "true");
    assert.equal(await page.inputValue("#password"), "secret-typed");
    await eye.click();
    assert.equal(await page.getAttribute("#password", "type"), "password");
    assert.equal(await eye.getAttribute("aria-label"), "Show password");

    // Tab order: from the password field, Tab goes to Sign in, not the eye.
    await page.focus("#password");
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => { const a = document.activeElement; return a.tagName + ":" + (a.getAttribute("type") || "") + ":" + a.textContent.trim(); });
    assert.match(focused, /^BUTTON:submit:Sign in$/, focused);

    // The eye sits inside the field, on the right.
    const box = await page.evaluate(() => {
      const i = document.querySelector("#password").getBoundingClientRect();
      const b = document.querySelector("#password + .pw-eye").getBoundingClientRect();
      return { inside: b.right <= i.right + 1 && b.left > i.left + i.width / 2 && b.top >= i.top - 1 && b.bottom <= i.bottom + 1, w: b.width };
    });
    assert.ok(box.inside, "eye inside the field on the right");
    assert.ok(box.w >= 40, "tap target");

    // Driver passcode also gets one.
    await page.click("#login-switch");
    await page.waitForSelector("#passcode + .pw-eye", { timeout: 10000 });

    // ---- signed in: change password fields get eyes, PayPal Secret does not ----
    await page.click("#login-switch");
    await page.fill("#email", "eye-owner@example.test");
    await page.fill("#password", PASSWORD);
    await page.click("#f button[type=submit]");
    await page.waitForSelector("#tabs:not(.hidden)", { timeout: 30000 });
    await page.goto(base + "/#/settings/account", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#pw-cur", { timeout: 30000 }).catch(() => {});
    if (!(await page.$("#pw-cur"))) {
      await page.goto(base + "/#/settings", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#pw-cur", { state: "attached", timeout: 30000 });
    }
    for (const id of ["pw-cur", "pw-new", "pw-new2"]) {
      await page.waitForSelector("#" + id + " + .pw-eye", { state: "attached", timeout: 10000 });
    }
    await page.goto(base + "/#/settings/paypal", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#pp-secret", { state: "attached", timeout: 30000 });
    await page.waitForTimeout(500);
    assert.equal(await page.$("#pp-secret + .pw-eye"), null, "PayPal Secret has no eye");
    assert.equal(await page.evaluate(() => document.querySelector("#pp-secret").parentElement.classList.contains("pw-field")), false);
    assert.equal(await page.getAttribute("#pp-secret", "type"), "password");

    // ---- booking page: arrow only with from=app ----
    const arrowVisible = () => page.locator("#backToApp").isVisible();
    await page.goto(base + "/book/" + slug + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#bf", { timeout: 30000 });
    assert.equal(await arrowVisible(), false, "direct visit: no arrow");
    await page.goto(base + "/book/" + slug + "/?airport=pickup&code=ATL&spot=domestic-south&dropoff=" + encodeURIComponent("100 Main St, Alpharetta"), { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready='1']", { timeout: 30000 });
    assert.equal(await arrowVisible(), false, "quote deep link: no arrow");
    await page.goto(base + "/book/" + slug + "/?from=app", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#bf", { timeout: 30000 });
    assert.equal(await arrowVisible(), true, "from=app: arrow shown");
    assert.match(await page.locator("#backToApp").innerText(), /Back to app/);
    const left = await page.evaluate(() => document.querySelector("#backToApp").getBoundingClientRect().left);
    assert.ok(left < 40, "arrow top-left: " + left);

    // Opened from the app in the same tab: arrow goes back to the app screen.
    await page.goto(base + "/#/settings/business", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#open-booking", { timeout: 30000 });
    const href = await page.getAttribute("#open-booking", "href");
    assert.match(href, /\/book\/[^/]+\/\?from=app$/);
    await page.locator("#open-booking").scrollIntoViewIfNeeded().catch(() => {});
    await page.click("#open-booking", { force: true });
    await page.waitForURL(/\/book\/.*from=app/, { timeout: 30000 });
    await page.waitForSelector("#bf", { timeout: 30000 });
    assert.equal(await arrowVisible(), true);
    await page.click("#backToApp");
    await page.waitForURL((u) => !u.pathname.startsWith("/book/"), { timeout: 30000 });
    await page.waitForTimeout(500);
    assert.match(page.url(), /#\/settings/, "back returns to the app screen: " + page.url());

    // New tab (no app history marker): arrow opens the app home.
    const ctx2 = await browser.newContext({ viewport: { width: 1024, height: 900 }, serviceWorkers: "block" });
    const p2 = await ctx2.newPage();
    await p2.goto(base + "/book/" + slug + "/?from=app&newtab=1", { waitUntil: "domcontentloaded" });
    await p2.waitForSelector("#bf", { timeout: 30000 });
    assert.equal(await p2.locator("#backToApp").isVisible(), true);
    await p2.click("#backToApp");
    await p2.waitForURL((u) => !u.pathname.startsWith("/book/"), { timeout: 30000 });
    assert.equal(new URL(p2.url()).pathname, "/");
    await ctx2.close();

    // ---- signup and concierge login get the toggle too ----
    const ctx3 = await browser.newContext({ viewport: { width: 412, height: 900 }, serviceWorkers: "block" });
    const p3 = await ctx3.newPage();
    await p3.goto(base + "/signup", { waitUntil: "domcontentloaded" });
    await p3.waitForSelector("#password + .pw-eye", { state: "attached", timeout: 30000 });
    await p3.goto(base + "/concierge/", { waitUntil: "domcontentloaded" });
    await p3.waitForSelector("#password + .pw-eye", { state: "attached", timeout: 30000 });
    await ctx3.close();

    assert.deepEqual(errors, [], "no page errors");
  } finally {
    if (browser) await browser.close();
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
