#!/usr/bin/env node
// More page tabs (Dec 10, 2026): the owner More page (#/settings) grouped into tabs.
// Fleet owner and solo owner at 360, 412px (Galaxy S25) and 1280px (desktop): tab bar fits without sideways scroll, each
// tab shows only its own cards, the last tab is remembered, deep links (#/settings/<tab>, #/settings/<section>) open the
// right tab, keyboard arrows move between tabs, an Admin item (DEV-86 style) shows the Admin tab, and the CSP
// (style-src 'self') reports no violations. Local Worker with a throwaway D1 only.
// Usage: node scripts/e2e/more-tabs-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "more-tabs");
mkdirSync(out, { recursive: true });
const ADMIN = "more-tabs-e2e-admin-token";
const PASS = "more-tabs-owner-pass-1";
const UA = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";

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
  return { status: res.status, data, cookie: cookieFrom(res, "nudge_session") };
}

const persistTo = mkdtempSync(join(tmpdir(), "nudge-more-tabs-"));
let worker;
let browser;
const summary = [];
try {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("migrations exited " + code))));
  });
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", PLATFORM_ADMIN_EMAILS: "boss@peachtree.example" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");

  const accounts = {};
  for (const [kind, email, name] of [["fleet", "fleet@peachtree.example", "Peachtree Black Car"], ["solo", "solo@peachtree.example", "Solo Chauffeur"]]) {
    const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName: name, accountKind: kind === "fleet" ? "fleet" : "individual" } });
    const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
    assert.ok(acc.cookie, kind + " account created");
    accounts[kind] = acc.cookie;
  }
  {
    // A company owner whose email is on PLATFORM_ADMIN_EMAILS: sees the DEV-86 "Admin" card (conciergeAdmin) in More.
    const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "boss@peachtree.example", companyName: "Admin Fleet", accountKind: "fleet" } });
    const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
    assert.ok(acc.cookie, "admin-owner account created");
    accounts.adminowner = acc.cookie;
  }
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });

  const watch = (page) => {
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e)));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused to apply inline style/i.test(m.text())) errs.push("csp: " + m.text().slice(0, 160)); });
    return errs;
  };
  const noSide = async (page, label) => {
    const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth }));
    assert.ok(w.doc <= w.win + 1 && w.body <= w.win + 1, `${label}: sideways scroll ${JSON.stringify(w)}`);
  };
  const tabsShown = (page) => page.$$eval('#moretabs [role="tab"]:not([hidden])', (bs) => bs.map((b) => b.textContent.trim()));
  const activeTab = (page) => page.$eval('#moretabs [role="tab"][aria-selected="true"]', (b) => b.dataset.moreTab);
  const visibleIds = (page) => page.$$eval(".morepanel:not([hidden]) > *", (els) => els.filter((e) => !e.hidden).map((e) => e.id || e.tagName.toLowerCase()));
  const open = async (page, hash) => {
    await page.goto(base + "/" + hash, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#moretabs:not([hidden]) [role=tab]", { timeout: 15000 });
    await page.waitForTimeout(700); // let the async cards (plan, PayPal, alerts, calendar, concierge) fill in
  };

  for (const kind of ["fleet", "solo", "adminowner"]) {
    for (const width of [360, 412, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: width >= 1000 ? 860 : 915 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: width >= 1000 ? undefined : UA });
      await ctx.addCookies([{ name: "nudge_session", value: accounts[kind].slice(accounts[kind].indexOf("=") + 1), url: base }]);
      const page = await ctx.newPage();
      const errs = watch(page);
      await open(page, "#/settings");
      const tabs = await tabsShown(page);
      assert.deepEqual(tabs, ["Business", kind === "solo" ? "Trips" : "Drivers", "Billing", "Concierge", "Account", ...(kind === "adminowner" ? ["Admin"] : [])], `${kind} ${width}px tabs`);
      assert.equal(await activeTab(page), "business", "default tab is Business");
      // Tab bar on one row, every label fully visible.
      const bar = await page.evaluate(() => {
        const bs = [...document.querySelectorAll('#moretabs [role="tab"]:not([hidden])')];
        const tops = new Set(bs.map((b) => Math.round(b.getBoundingClientRect().top)));
        const barEl = document.querySelector("#moretabs");
        const bar = { client: barEl.clientWidth, scroll: barEl.scrollWidth };
        return { bar, rows: tops.size, clipped: bs.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent), minH: Math.min(...bs.map((b) => b.getBoundingClientRect().height)) };
      });
      const wantRows = kind === "adminowner" && width < 600 ? 2 : 1;
      assert.equal(bar.rows, wantRows, `${kind} ${width}px tab bar rows`);
      assert.ok(bar.bar.scroll <= bar.bar.client + 1, `${kind} ${width}px tab bar scrolls sideways`);
      if (bar.clipped.length) await page.screenshot({ path: join(out, `${kind}-w${width}-tabbar-clipped.png`) });
      assert.deepEqual(bar.clipped, [], `${kind} ${width}px tab labels clipped`);
      assert.ok(bar.minH >= 44, `${width}px tap targets >= 44px`);

      const expect = {
        business: ["booking-card", "brand-card", "rates-card", "f"],
        drivers: kind === "fleet" ? ["drivers-card", "trips-card"] : ["trips-card"],
        billing: ["plan-card", "card-card"],
        concierge: ["cb-card"],
        account: ["export-card", "account-card", "out"],
      };
      for (const tab of ["business", "drivers", "billing", "concierge", "account"]) {
        await page.click(`#moretabs [data-more-tab="${tab}"]`);
        await page.waitForTimeout(150);
        assert.equal(await activeTab(page), tab);
        const ids = await visibleIds(page);
        for (const want of expect[tab]) assert.ok(ids.includes(want), `${kind} ${width}px ${tab} has ${want}: ${JSON.stringify(ids)}`);
        for (const [other, list] of Object.entries(expect)) if (other !== tab) for (const id of list) assert.ok(!ids.includes(id), `${kind} ${width}px ${tab} must not show ${id}`);
        assert.equal(await page.evaluate(() => document.querySelectorAll(".morepanel:not([hidden])").length), 1, "one panel visible");
        assert.match(page.url(), new RegExp("#/settings/" + tab + "$"), "address bar follows the tab");
        await noSide(page, `${kind} ${width}px ${tab}`);
        const h = await page.evaluate(() => document.documentElement.scrollHeight);
        summary.push(`${kind} ${width}px ${tab}: page height ${h}px`);
        await page.screenshot({ path: join(out, `${kind}-w${width}-${tab}.png`), fullPage: true });
      }

      // Last tab remembered on a plain #/settings visit; bottom-nav More too.
      await page.click('#moretabs [data-more-tab="billing"]');
      await page.goto(base + "/#/rides", { waitUntil: "domcontentloaded" });
      await page.click('#tabs [data-go="#/settings"]');
      await page.waitForSelector("#moretabs:not([hidden]) [role=tab]", { timeout: 15000 });
      assert.equal(await activeTab(page), "billing", "remembers the last tab");

      // Deep links.
      await open(page, "#/settings/concierge");
      assert.equal(await activeTab(page), "concierge", "deep link to a tab");
      await open(page, "#/settings/export");
      assert.equal(await activeTab(page), "account", "deep link to the Export section");
      const exportTop = await page.evaluate(() => document.querySelector("#export-card").getBoundingClientRect().top);
      assert.ok(exportTop >= 0 && exportTop < 400, `Export section scrolled into view (top ${exportTop})`);
      await open(page, "#/settings/paypal");
      assert.equal(await activeTab(page), "billing", "deep link to the PayPal section");
      await open(page, "#/settings/trips-card");
      assert.equal(await activeTab(page), "drivers", "deep link by section id");
      // Old links to the sub-pages still work.
      await page.goto(base + "/#/settings/rates", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("h1", { timeout: 10000 });
      assert.match(await page.textContent("h1"), /Rates/);

      // Keyboard: arrows move between tabs.
      await open(page, "#/settings/business");
      await page.focus('#moretabs [data-more-tab="business"]');
      await page.keyboard.press("ArrowRight");
      assert.equal(await activeTab(page), "drivers", "ArrowRight");
      await page.keyboard.press("End");
      assert.equal(await activeTab(page), kind === "adminowner" ? "admin" : "account", "End goes to the last tab");

      // DEV-86 (PR #80): the concierge "Admin" card sits in the Admin tab, which only shows for a concierge admin.
      if (kind === "adminowner") {
        await open(page, "#/settings/business");
        assert.ok((await tabsShown(page)).includes("Admin"), "Admin tab for a concierge admin");
        assert.equal(await page.evaluate(() => document.querySelector("#cad-entry")?.closest(".morepanel")?.dataset.morePanel), "admin", "Admin card is in the Admin tab");
        await open(page, "#/settings/admin");
        assert.equal(await activeTab(page), "admin", "deep link to Admin");
        await page.waitForSelector("#cad-entry a", { timeout: 10000 });
        await noSide(page, `${kind} ${width}px admin`);
        await page.screenshot({ path: join(out, `${kind}-w${width}-admin.png`), fullPage: true });
        await page.click("#cad-entry a");
        await page.waitForSelector("#cad-add", { timeout: 15000 });
        assert.equal(await page.textContent("h1"), "Concierge admin");
      } else {
        await open(page, "#/settings/business");
        assert.ok(!(await tabsShown(page)).includes("Admin"), "no Admin tab for a plain owner");
        assert.equal(await page.$("#cad-entry"), null, "no Admin card for a plain owner");
        // A card added later with the admin marker still lands in the Admin tab and shows it.
        await page.evaluate(() => {
          const slot = document.querySelector("#more-admin-slot");
          slot.innerHTML = `<section class="card" id="more-admin-extra"><h2>Admin</h2></section>`;
        });
        await page.waitForSelector('#moretabs [data-more-tab="admin"]:not([hidden])', { timeout: 5000 });
        await page.evaluate(() => { document.querySelector("#more-admin-slot").innerHTML = ""; });
        await page.waitForSelector('#moretabs [data-more-tab="admin"][hidden]', { state: "attached", timeout: 5000 });
      }

      // Business details still save from the Business tab.
      await open(page, "#/settings/business");
      await page.fill("#businessName", kind === "fleet" ? "Peachtree Black Car" : "Solo Chauffeur");
      await page.click("#f button[type=submit]");
      await page.waitForFunction(() => /Saved/.test(document.querySelector("#err")?.textContent || ""), null, { timeout: 10000 });

      assert.deepEqual(errs, [], `${kind} ${width}px page/CSP errors`);
      await ctx.close();
    }
  }
  console.log(summary.join("\n"));
  console.log("more-tabs journeys: passed (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
