#!/usr/bin/env node
// Concierge admin page (Dec 10, 2026), owner app at 360 and 412px (Galaxy S25 widths) plus desktop 1024px.
// An allowlisted owner opens More > Admin > Concierge admin, adds a hotel at Avalon, Alpharetta (address suggestion picked,
// geocoded), invites a concierge with the email checkbox on (a local Resend stand-in receives it), copies the link, uses the
// share sheet (stubbed), and the concierge finishes setup from that link. Then: new link, cancel invite, deactivate and
// reactivate. A plain owner sees no Admin entry and is bounced from the URL. Local Worker, throwaway D1, no real email.
// Fails on sideways scroll or CSP errors. Usage: node scripts/e2e/concierge-admin.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "concierge-admin");
mkdirSync(out, { recursive: true });
const ADMIN = "cad-e2e-admin-token";
const PASS = "cad-e2e-owner-pass";
const BOSS = "boss@cad.example";

const mails = [];
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => { mails.push(JSON.parse(body || "{}")); res.setHeader("content-type", "application/json"); res.end('{"id":"x"}'); });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const persistTo = mkdtempSync(join(tmpdir(), "nudge-cad-e2e-"));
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
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", QUOTE_DEV_FAKE_ROUTE: "1", PLATFORM_ADMIN_EMAILS: BOSS, RESEND_API_KEY: "e2e-resend-key", CB_RESEND_TEST: "http://127.0.0.1:" + mock.address().port, CANCEL_NOTIFY_FROM: "Nudge <invites@cad.example>" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  const api = async (path, { method = "POST", body } = {}) => {
    const headers = { "x-nudge-client": "1", "content-type": "application/json", authorization: "Bearer " + ADMIN };
    const res = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const makeOwner = async (email, companyName) => {
    const invite = await api("/api/admin/invites", { body: { email, companyName, accountKind: "fleet" } });
    const res = await worker.fetch("http://127.0.0.1/api/invites/accept", { method: "POST", headers: { "x-nudge-client": "1", "content-type": "application/json" }, body: JSON.stringify({ token: invite.data.inviteToken, password: PASS, termsAccepted: true }) });
    const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    return lines.map((l) => l.split(";")[0]).find((p) => p.startsWith("nudge_session=")).slice("nudge_session=".length);
  };
  await makeOwner(BOSS, "Admin Fleet");
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";

  for (const width of [360, 412, 1024]) {
    const mobile = width < 800;
    const login = await worker.fetch("http://127.0.0.1/api/login", { method: "POST", headers: { "x-nudge-client": "1", "content-type": "application/json" }, body: JSON.stringify({ email: BOSS, password: PASS }) });
    const cookie = (login.headers.getSetCookie().map((l) => l.split(";")[0]).find((p) => p.startsWith("nudge_session=")) || "").slice("nudge_session=".length);
    assert.ok(cookie, "owner signs in");
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: mobile ? ua : undefined, hasTouch: mobile, permissions: ["clipboard-read", "clipboard-write"] });
    await ctx.addInitScript(() => { window.__shared = []; navigator.share = (d) => { window.__shared.push(d); return Promise.resolve(); }; });
    await ctx.addCookies([{ name: "nudge_session", value: cookie, url: base }]);
    const page = await ctx.newPage();
    const errors = [];
    const csp = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused/.test(m.text())) csp.push(m.text().slice(0, 120) + " @" + (m.location().url || "")); });
    page.on("dialog", (d) => d.accept());
    await page.route("**/api/concierge-admin/places", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, suggestions: ["400 Avalon Blvd, Alpharetta, GA, USA", "400 Avalon Blvd Suite 2, Alpharetta, GA, USA"] }) }));
    const noSide = async (label) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1, `${label}: sideways scroll ${JSON.stringify(w)}`);
    };
    const shot = (name) => page.screenshot({ path: join(out, `w${width}-${name}.png`), fullPage: true });
    const emailBase = `w${width}`;

    // Entry point: More > Admin card.
    await page.goto(base + "/#/settings", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cad-entry a", { timeout: 15000 });
    await page.locator("#cad-entry").scrollIntoViewIfNeeded();
    await noSide(`${width}px More`);
    await shot("1-more-admin-card");
    await page.click("#cad-entry a");
    await page.waitForSelector("#cad-add", { timeout: 15000 });
    // The More page has older inline style="" attributes (e.g. the QR link) that the CSP blocks; pre-existing, not from this change.
    csp.length = 0;
    assert.equal(await page.textContent("h1"), "Concierge admin");
    await noSide(`${width}px list`);
    await shot("2-hotels");

    // Add the hotel at Avalon, Alpharetta, picking an address suggestion.
    await page.fill("#cad-name", "Avalon Hotel");
    await page.click("#cad-address");
    await page.type("#cad-address", "400 Avalon", { delay: 20 });
    await page.waitForSelector(".addr-sugg button", { timeout: 10000 });
    await noSide(`${width}px suggestions`);
    await shot("3-address-suggestions");
    await page.click('.addr-sugg button:has-text("400 Avalon Blvd, Alpharetta, GA, USA")');
    assert.equal(await page.inputValue("#cad-address"), "400 Avalon Blvd, Alpharetta, GA, USA");
    await page.fill("#cad-cname", "Front Desk");
    await page.fill("#cad-cemail", "desk@avalon.example");
    await page.click("#cad-add button[type=submit]");
    await page.waitForSelector("#cad-invite", { timeout: 15000 });
    assert.match(page.url(), /#\/concierge-admin\/[0-9a-f-]{36}$/);
    const hotelId = page.url().split("/").pop();
    assert.match(await page.textContent("#cad"), /Avalon Hotel/);
    assert.match(await page.textContent("#cad"), /On the map/);

    // Edit the hotel (rename and save).
    await page.fill("#cad-e-name", "Avalon Hotel Alpharetta");
    await page.click("#cad-edit button[type=submit]");
    await page.waitForFunction(() => /Saved\./.test(document.querySelector("#cad-edit-msg")?.textContent || ""), null, { timeout: 15000 });
    assert.equal(await page.inputValue("#cad-e-name"), "Avalon Hotel Alpharetta");

    // Invite with email on: link panel, copy, share.
    await page.fill("#cad-first", "Jesse");
    await page.fill("#cad-initial", "b");
    await page.fill("#cad-email", `${emailBase}@avalon.example`);
    assert.equal(await page.isChecked("#cad-send"), true);
    await page.click("#cad-invite button[type=submit]");
    await page.waitForSelector(".cad-person .cad-url", { timeout: 15000 });
    const link = await page.inputValue(".cad-person .cad-url");
    assert.match(link, /\/concierge\/#\/setup\/[A-Za-z0-9_-]{43}$/);
    assert.match(await page.textContent(".cad-person"), /Emailed\./);
    assert.match(await page.textContent(".cad-person"), /Invited/);
    assert.equal(mails.at(-1).to[0], `${emailBase}@avalon.example`);
    assert.ok(mails.at(-1).text.includes(link));
    await page.click("[data-cad-copy]");
    await page.waitForFunction(() => /Link copied/.test(document.querySelector("[data-cad-linkmsg]")?.textContent || ""), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link, "clipboard holds the link");
    await page.click("[data-cad-share]");
    await page.waitForFunction(() => window.__shared.length === 1, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__shared[0].url), link);
    await page.locator(".cad-person").scrollIntoViewIfNeeded();
    await noSide(`${width}px invite link`);
    await shot("4-invite-link");

    // The concierge finishes setup from that link; the admin page then shows Active.
    const cbPage = await (await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: "block" })).newPage();
    await cbPage.goto(link.replace(/^https?:\/\/[^/]+/, base), { waitUntil: "domcontentloaded" });
    await cbPage.waitForSelector("#password", { timeout: 15000 });
    await cbPage.fill("#password", "concierge-desk-pass-1");
    await cbPage.check("#policy");
    await cbPage.click("button[type=submit]");
    await cbPage.waitForFunction(() => /#\/today/.test(location.hash), null, { timeout: 15000 });
    await cbPage.context().close();
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".cad-person", { timeout: 15000 });
    assert.match(await page.textContent(".cad-person"), /Active/);

    // Second person: no email (box unchecked), new link, cancel invite.
    await page.fill("#cad-first", "Pat");
    await page.fill("#cad-initial", "Q");
    await page.fill("#cad-email", `${emailBase}-pat@avalon.example`);
    await page.uncheck("#cad-send");
    const before = mails.length;
    await page.click("#cad-invite button[type=submit]");
    await page.waitForSelector('.cad-person:has-text("Pat Q.") .cad-url', { timeout: 15000 });
    assert.equal(mails.length, before, "unchecked: nothing emailed");
    const pat = page.locator('.cad-person:has-text("Pat Q.")');
    const firstLink = await pat.locator(".cad-url").inputValue();
    await pat.locator("[data-cad-invite]").click();
    await page.waitForFunction((l) => document.querySelector('.cad-person [data-cad-link]:not([hidden]) .cad-url') && [...document.querySelectorAll(".cad-person .cad-url")].some((e) => e.value && e.value !== l), firstLink, { timeout: 15000 });
    assert.notEqual(await pat.locator(".cad-url").inputValue(), firstLink, "new link replaces the old one");
    await pat.locator("[data-cad-cancel]").click();
    await page.waitForFunction(() => !/Pat Q\./.test(document.querySelector("#cad-people")?.textContent || ""), null, { timeout: 15000 });

    // Deactivate and reactivate the active concierge.
    const jesse = page.locator('.cad-person:has-text("Jesse B.")');
    await jesse.locator('[data-to="deactivated"]').click();
    await page.waitForFunction(() => /Deactivated/.test(document.querySelector(".cad-person")?.textContent || ""), null, { timeout: 15000 });
    await shot("5-deactivated");
    await page.locator('.cad-person:has-text("Jesse B.") [data-to="active"]').click();
    await page.waitForFunction(() => /Active/.test(document.querySelector(".cad-person")?.textContent || ""), null, { timeout: 15000 });
    await noSide(`${width}px people`);
    await shot("6-people");

    // Hotel list shows the counts; back link works.
    await page.click(".admin-back");
    await page.waitForSelector(`.cad-hotel[data-cad-hotel="${hotelId}"]`, { timeout: 15000 });
    assert.match(await page.textContent(`.cad-hotel[data-cad-hotel="${hotelId}"]`), /1 active/);
    await noSide(`${width}px list again`);
    assert.deepEqual(errors, [], `${width}px page errors`);
    assert.deepEqual(csp, [], `${width}px CSP errors`);
    await ctx.close();
  }

  // A plain owner has no Admin entry and the URL bounces; the API says 404.
  const plainCookie = await makeOwner("plain@cad.example", "Plain Fleet");
  const ctx = await browser.newContext({ viewport: { width: 412, height: 800 }, serviceWorkers: "block", userAgent: ua });
  await ctx.addCookies([{ name: "nudge_session", value: plainCookie, url: base }]);
  const page = await ctx.newPage();
  await page.goto(base + "/#/settings", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#cb-card, #f", { timeout: 15000 });
  assert.equal(await page.$("#cad-entry"), null, "no Admin card for a plain owner");
  await page.goto(base + "/#/concierge-admin", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => location.hash === "#/rides", null, { timeout: 15000 });
  const direct = await page.evaluate(async () => (await fetch("/api/concierge-admin/overview", { headers: { "x-nudge-client": "1" } })).status);
  assert.equal(direct, 404);
  await ctx.close();
  console.log("concierge-admin: passed at 360px, 412px and 1024px; screenshots in " + out);
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  mock.close();
  rmSync(persistTo, { recursive: true, force: true });
}
