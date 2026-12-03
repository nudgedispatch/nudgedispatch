#!/usr/bin/env node
// Assisted booking on the public booking page, at 390px and 1024px, against a local Worker with a throwaway D1 and a
// mock chat Worker (no AI, no network, synthetic trips only). Checks: the panel is absent unless the company has it
// on; the chat fills the real form; contact details land in step 2; the rider reaches the review screen; nothing is
// submitted and no price is shown by the assistant.
//
// Usage: node scripts/e2e/assisted-journeys.mjs   (env: CHROME_PATH, SCREENSHOT_DIR)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const shots = process.env.SCREENSHOT_DIR || join(root, "e2e-artifacts");
mkdirSync(shots, { recursive: true });
const ADMIN = "e2e-admin-token";
const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond });
  console.log((cond ? "PASS " : "FAIL ") + name + (detail && !cond ? " :: " + String(detail).slice(0, 300) : ""));
}
function wrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler " + args.slice(0, 3).join(" ") + " exited " + code))));
  });
}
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
async function tenant(worker, email, name) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName: name, accountKind: "fleet" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "e2e-owner-pass-1", termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const settings = await call(worker, "/api/settings", { session });
  const r = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles: [{ name: "Sedan", seats: 4, base: "15", perMile: "2.5" }, { name: "SUV", seats: 6, base: "20", perMile: "3" }], flatFares: [] } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Sam Sedan", vehicle: "Lincoln Continental sedan" } });
  assert.equal(d.status, 201, JSON.stringify(d.data));
  return { slug: settings.data.settings.bookingSlug, session };
}
function isoPlus(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

// Mock chat Worker: scripted replies keyed on the rider's (synthetic) words. Records what it was sent.
const chatCalls = [];
const chat = createServer((req, res) => {
  const cors = { "access-control-allow-origin": req.headers.origin || "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", vary: "origin" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    chatCalls.push(body);
    let out;
    if (/gate code|my number/i.test(body.message)) {
      out = { ok: true, reply: "Thanks. Check the form and tap Review request when you are ready.", fields: body.state, missing: [], notes: [], contact: { name: "Test Rider", phone: "404-555-0142" } };
    } else if (/unavailable-test/.test(body.message)) {
      res.writeHead(403, { ...cors, "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "The booking assistant isn’t available. Please use the form.", unavailable: "off" }));
    } else {
      out = { ok: true, reply: "I filled in your trip. What name and mobile number should the driver use? The operator confirms the fare after you send the request.", fields: { tripType: "one-way", pickup: "100 Test Street, Atlanta", dropoff: "200 Sample Avenue, Atlanta", date: isoPlus(10), time: "18:07", passengers: 2, notes: "Gate code 0000 (synthetic)" }, missing: ["name"], notes: [] };
    }
    res.writeHead(200, { ...cors, "content-type": "application/json" });
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => chat.listen(0, "127.0.0.1", r));
const chatOrigin = `http://127.0.0.1:${chat.address().port}`;

const persistTo = mkdtempSync(join(tmpdir(), "nudge-assisted-e2e-"));
let worker;
let browser;
let submits = 0;
try {
  await wrangler(["d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml"]);
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", NUDGE_CHAT_URL: chatOrigin },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");
  const on = await tenant(worker, "assist-on@example.test", "Assisted Cars");
  const off = await tenant(worker, "assist-off@example.test", "Plain Cars");
  // Comped grant + switched on, set straight in the throwaway DB (the paid gate itself is covered by the API tests).
  await wrangler(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml", "--command", `UPDATE companies SET assisted_booking_grant = 'comped', assisted_booking_enabled = 1 WHERE booking_slug = '${on.slug}'`]);

  // The page CSP lets the chat origin through only for the company that has it on.
  const onHtml = await fetch(`${base}/book/${on.slug}/`);
  const offHtml = await fetch(`${base}/book/${off.slug}/`);
  check("CSP header allows the chat origin only on the enabled company's page", (onHtml.headers.get("content-security-policy") || "").includes("connect-src 'self' " + chatOrigin) && !(offHtml.headers.get("content-security-policy") || "").includes(chatOrigin));
  check("page meta CSP matches", (await onHtml.text()).includes("connect-src 'self' " + chatOrigin + ";") && !(await offHtml.text()).includes(chatOrigin));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });
  for (const [vw, vh, tag] of [[390, 844, "mobile-390"], [1024, 900, "desktop-1024"]]) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1, serviceWorkers: "block" });
    const page = await ctx.newPage();
    const csp = [];
    page.on("console", (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text()); });
    await page.route(/\/api\/public\/book\/[^/]+$/, (route) => {
      if (route.request().method() === "POST") { submits++; return route.abort(); }
      return route.continue();
    });
    const open = async (slug) => {
      await page.goto(`${base}/book/${slug}/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready='1']", { timeout: 20000 });
    };
    const val = (sel) => page.locator(sel).inputValue();
    const shot = (name) => page.screenshot({ path: join(shots, `nudge-assisted-${tag}-${name}.png`), fullPage: true });

    // Company without it: no panel, no script, no chat origin contacted.
    const before = chatCalls.length;
    await open(off.slug);
    await page.waitForTimeout(400);
    check(`${tag} add-on off: no assistant panel or script`, (await page.locator("#abChat").count()) === 0 && (await page.locator("script[src='/assisted-book.js']").count()) === 0 && (await page.evaluate(() => window.NudgeAssisted)) === undefined);
    check(`${tag} add-on off: chat Worker never contacted`, chatCalls.length === before);

    // Company with it on.
    await open(on.slug);
    await page.waitForSelector("#abChat", { timeout: 10000 });
    check(`${tag} panel shows above the form, collapsed`, (await page.locator("#abChat").isVisible()) && !(await page.locator("#abBody").isVisible()));
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(`${tag} no horizontal scroll with the panel`, noOverflow);
    await page.locator(".abtoggle").click();
    check(`${tag} panel opens with a greeting and a privacy line`, (await page.locator("#abBody").isVisible()) && /Where are you going/.test(await page.locator(".ablog").textContent()) && /AI service/.test(await page.locator(".abfine").textContent()));
    await shot("panel-open");

    await page.locator("#abInput").fill("Two of us, from 100 Test Street to 200 Sample Avenue in ten days at six pm");
    await page.locator(".abtoggle ~ * button[type=submit], #abBody button[type=submit]").first().click();
    await page.waitForFunction(() => /I filled in your trip/.test(document.querySelector(".ablog").textContent), null, { timeout: 10000 });
    check(`${tag} chat filled the trip fields`, (await val("[name=pickup]")) === "100 Test Street, Atlanta" && (await val("[name=dropoff]")) === "200 Sample Avenue, Atlanta" && (await val("[name=date]")) === isoPlus(10) && (await val("[name=passengers]")) === "2");
    check(`${tag} 6:07 pm lands on the nearest 15-minute time`, (await val("[name=time]")) === "18:00");
    check(`${tag} request body carries slug and message only (no price field, no secrets)`, chatCalls.at(-1).slug === on.slug && typeof chatCalls.at(-1).message === "string" && !("price" in chatCalls.at(-1)));
    check(`${tag} the assistant showed no price`, !/\$\s*\d/.test(await page.locator(".ablog").textContent()));

    // Step 1 -> 2 with the chat-filled trip.
    await page.locator("#toContact").click();
    check(`${tag} Continue accepts the chat-filled trip`, await page.locator("#step2").isVisible(), await page.locator("#err").textContent());
    // Contact comes from the next chat turn (parsed server side), then Review.
    await page.locator("#abInput").fill("my number is synthetic; gate code");
    await page.locator("#abBody button[type=submit]").first().click();
    await page.waitForFunction(() => /Review request/.test(document.querySelector(".ablog").textContent), null, { timeout: 10000 });
    check(`${tag} contact details filled step 2`, (await val("[name=name]")) === "Test Rider" && (await val("[name=phone]")) === "404-555-0142");
    check(`${tag} second turn sent the first turn's fields back as state and asked for the name`, chatCalls.at(-1).state && chatCalls.at(-1).state.pickup === "100 Test Street, Atlanta" && chatCalls.at(-1).expect === "name" && chatCalls.at(-1).turn === 1);
    await page.locator("#toReview").click();
    check(`${tag} reaches the review screen`, await page.locator("#step3").isVisible() && /100 Test Street/.test(await page.locator("#reviewTable").textContent()), await page.locator("#err").textContent());
    await shot("review");
    check(`${tag} nothing was submitted`, submits === 0, String(submits));

    // Assistant unavailable (company switched it off mid-session): panel hides, form keeps working.
    await page.locator("#back2").click();
    await page.locator("#back1").click();
    await page.locator("#abInput").fill("unavailable-test");
    await page.locator("#abBody button[type=submit]").first().click();
    await page.waitForFunction(() => document.querySelector("#abChat").classList.contains("hidden"), null, { timeout: 10000 });
    check(`${tag} unavailable: panel hides and the typed form is untouched`, (await val("[name=pickup]")) === "100 Test Street, Atlanta" && (await page.locator("#bf").isVisible()));
    check(`${tag} no CSP violations`, csp.length === 0, csp.join(" | "));
    await ctx.close();
  }
  check("e2e did not submit a booking", submits === 0, String(submits));
} catch (error) {
  check("assisted journeys ran", false, error && error.stack ? error.stack : String(error));
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  chat.close();
  rmSync(persistTo, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
writeFileSync(join(shots, "nudge-assisted-e2e-results.json"), JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 2));
console.log(`assisted journeys: ${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
