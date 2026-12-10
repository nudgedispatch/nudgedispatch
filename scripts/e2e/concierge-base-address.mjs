#!/usr/bin/env node
// Owner "Accept concierge bookings" base address (Dec 10, 2026): suggestions on the base address field and saving a
// city-only "Alpharetta" when Google Geocoding refuses (prod: REQUEST_DENIED). Google and the Iron Gate maps proxy are
// replaced by a local mock through localhost-only test overrides. Local Worker, throwaway D1. 360px and 412px.
// Fails on sideways scroll or CSP errors. Usage: node scripts/e2e/concierge-base-address.mjs [outDir]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "concierge-base-address");
mkdirSync(out, { recursive: true });
const ADMIN = "base-address-e2e-admin";
const PASS = "base-address-owner-pass";

const hits = [];
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const path = new URL(req.url, "http://x").pathname;
    hits.push(path);
    res.setHeader("content-type", "application/json");
    if (path === "/maps/api/geocode/json") return res.end(JSON.stringify({ status: "REQUEST_DENIED", results: [] }));
    if (path === "/api/places/autocomplete") {
      const input = JSON.parse(body || "{}").input || "";
      return res.end(JSON.stringify({ ok: true, suggestions: /alpharetta/i.test(input) ? [{ id: "city-alpharetta", text: "Alpharetta, GA, USA" }, { id: "hs", text: "Alpharetta High School, Webb Bridge Road, Alpharetta, GA, USA" }] : [] }));
    }
    if (path === "/api/places/details") {
      const id = JSON.parse(body || "{}").id;
      return res.end(JSON.stringify(id === "city-alpharetta" || id === "hs" ? { ok: true, lat: 34.0746, lng: -84.2923 } : { ok: false }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockUrl = "http://127.0.0.1:" + mock.address().port;
const persistTo = mkdtempSync(join(tmpdir(), "nudge-base-address-"));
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
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", GOOGLE_MAPS_SERVER_KEY: "fake-test-key", CB_MAPS_PROXY_TEST: mockUrl, CB_GOOGLE_GEOCODE_TEST: mockUrl },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  const api = async (path, { method = "GET", body, session, admin } = {}) => {
    const headers = { "x-nudge-client": "1" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (session) { headers.cookie = session.cookie; if (method !== "GET") headers["x-csrf-token"] = session.csrf; }
    if (admin) headers.authorization = "Bearer " + ADMIN;
    const res = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const cookie = lines.map((l) => l.split(";")[0]).find((p) => p.startsWith("nudge_session=")) || "";
    return { status: res.status, data: await res.json().catch(() => ({})), cookie };
  };
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });

  for (const [i, width] of [360, 412].entries()) {
    const invite = await api("/api/admin/invites", { method: "POST", admin: true, body: { email: `owner${i}@base.example`, companyName: `Base Fleet ${i}`, accountKind: "fleet" } });
    const acc = await api("/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
    const ua = "Mozilla/5.0 (Linux; Android 16; SM-S931U) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: ua });
    await ctx.addCookies([{ name: "nudge_session", value: acc.cookie.slice(acc.cookie.indexOf("=") + 1), url: base }]);
    const page = await ctx.newPage();
    const errors = [];
    const csp = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy|Refused/.test(m.text())) csp.push({ text: m.text().slice(0, 40), loc: m.location() }); });
    const noSide = async (label) => {
      const w = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
      assert.ok(w.doc <= w.win + 1, `${label}: sideways scroll ${JSON.stringify(w)}`);
    };
    await page.goto(base + "/#/settings/concierge", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#cb-card:not([hidden]) #cb-base", { timeout: 15000 });
    await page.locator("#cb-base").scrollIntoViewIfNeeded();
    // Type "Alpharetta": suggestions appear from the owner places route; pick "Alpharetta, GA, USA".
    await page.click("#cb-base");
    await page.type("#cb-base", "Alpharetta", { delay: 30 });
    await page.waitForSelector(".addr-sugg button", { timeout: 10000 });
    const sugg = await page.$$eval(".addr-sugg button", (bs) => bs.map((b) => b.textContent));
    assert.ok(sugg.includes("Alpharetta, GA, USA"), "suggestion list: " + JSON.stringify(sugg));
    await noSide(`${width}px suggestions`);
    await page.screenshot({ path: join(out, `w${width}-1-suggestions.png`), fullPage: true });
    await page.click('.addr-sugg button:has-text("Alpharetta, GA, USA")');
    assert.equal(await page.inputValue("#cb-base"), "Alpharetta, GA, USA");
    await page.check("#cb-accept");
    if (await page.$("#cb-terms")) await page.check("#cb-terms");
    await page.click("#cb-save");
    await page.waitForFunction(() => /Hotels nearby can send you rides|couldn't find/.test(document.querySelector("#cb-msg")?.textContent || ""), null, { timeout: 15000 });
    assert.match(await page.textContent("#cb-msg"), /Hotels nearby can send you rides/, `${width}px save`);
    assert.equal(await page.isChecked("#cb-accept"), true);
    await page.locator("#cb-card").scrollIntoViewIfNeeded();
    await noSide(`${width}px saved`);
    await page.screenshot({ path: join(out, `w${width}-2-saved.png`), fullPage: true });

    // A city nothing knows keeps the existing message.
    await page.fill("#cb-base", "qqqq zzzz nowhere 999");
    await page.keyboard.press("Escape");
    await page.click("#cb-save");
    await page.waitForFunction(() => /couldn't find that base address/.test(document.querySelector("#cb-msg")?.textContent || ""), null, { timeout: 15000 });

    // Typed, not picked, city only: still resolves.
    await page.fill("#cb-base", "Alpharetta");
    await page.keyboard.press("Escape");
    await page.evaluate(() => { document.querySelector("#cb-msg").textContent = ""; });
    await page.click("#cb-save");
    await page.waitForFunction(() => /Hotels nearby can send you rides|couldn't find/.test(document.querySelector("#cb-msg")?.textContent || ""), null, { timeout: 15000 });
    assert.match(await page.textContent("#cb-msg"), /Hotels nearby can send you rides/, `${width}px typed city save`);

    assert.deepEqual(errors, [], `${width}px page errors`);
    // No inline style="" attributes left on the More page, so the CSP (style-src 'self') blocks nothing.
    assert.deepEqual(csp, [], `${width}px CSP violations on More`);
    await ctx.close();
  }
  assert.ok(hits.includes("/maps/api/geocode/json") && hits.includes("/api/places/details"), "Google tried, proxy details used");
  console.log("concierge-base-address: passed at 360px and 412px; screenshots in " + out);
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  mock.close();
  rmSync(persistTo, { recursive: true, force: true });
}
