#!/usr/bin/env node
// Client ride messages (Dec 10, 2026): the client confirm page (/c/<token>) and the owner side (ride status badges, the
// Client messages settings page with its message previews) at 360, 412 and 1280px. Local Worker with a throwaway D1 only.
// Nothing is sent anywhere: the confirm tokens are planted in the local database.
// Usage: node scripts/e2e/ride-confirm-journeys.mjs [outDir]   (env: CHROME_PATH)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";

const root = new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || join(root, "e2e-artifacts", "ride-confirm");
mkdirSync(out, { recursive: true });
const ADMIN = "ride-confirm-e2e-admin-token";
const PASS = "ride-confirm-owner-pass-1";
const REVIEW = "https://g.page/r/CsampleReview/review";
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
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args, "-c", join(root, "wrangler.toml")], { cwd: root, env: { ...process.env, CI: "1" }, stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler " + args[0] + " exited " + code))));
  });
}
const tokenFor = (n) => createHash("sha256").update("e2e-token-" + n).digest("base64url");
const hashOf = (token) => createHash("sha256").update("rideconfirm:" + token).digest("hex");
const day = (offset) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 864e5));

const persistTo = mkdtempSync(join(tmpdir(), "nudge-ride-confirm-"));
let worker;
let browser;
const summary = [];
try {
  await run(["d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "test", BLAND_API_KEY: "e2e-key", BLAND_FROM_NUMBER: "+14045550100", SMS_TEST_ALLOWLIST: "+14045550199", FLIGHT_DATA_PROVIDER: "off", RESEND_API_KEY: "e2e-key", RIDE_REMINDER_FROM: "Nudge <rides@mail.example.test>" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");

  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "owner@peachtree.example", companyName: "Peachtree Black Car", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  assert.ok(acc.cookie, "owner created");
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  assert.equal((await call(worker, "/api/settings", { method: "PUT", session, body: { businessName: "Peachtree Black Car", prefix: "PB-", phone: "404-555-0123", reviewUrl: REVIEW } })).status, 200);
  const D1 = day(1);
  const mk = async (name, time) => {
    const c = await call(worker, "/api/clients", { method: "POST", session, body: { name, phone: "404-555-0199", email: "" } });
    assert.equal(c.status, 201, JSON.stringify(c.data));
    const r = await call(worker, "/api/rides", { method: "POST", session, body: { clientId: c.data.client.id, date: D1, time, pickup: "1 Peachtree St NE, Atlanta, GA", dropoff: "ATL Airport", passengers: 2, fare: "95", force: true } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.ride.id;
  };
  const rides = { open: await mk("Avery Cole", "09:30"), yes: await mk("Blake Rivera", "10:30"), changed: await mk("Casey Nguyen", "11:30"), noreply: await mk("Drew Patel", "12:30"), await: await mk("Emery Stone", "13:30") };
  const tokens = Object.fromEntries(Object.keys(rides).map((k, i) => [k, tokenFor(i)]));
  const now = Date.now();
  const sql = [
    "UPDATE companies SET billing_plan = 'fleet', sms_addon_enabled = 1, stripe_subscription_id = 'sub_e2e', billing_status = 'active' WHERE name = 'Peachtree Black Car';",
    ...Object.entries(rides).map(([k, id]) => {
      const company = `(SELECT company_id FROM rides WHERE id = '${id}')`;
      const response = k === "yes" ? "yes" : k === "changed" ? "changed" : "";
      const note = k === "changed" ? "Flight now lands at 3pm. <b>Please</b> push pickup to 4pm." : "";
      const pk = `${D1} ${{ open: "09:30", yes: "10:30", changed: "11:30", noreply: "12:30", await: "13:30" }[k]}`;
      return `INSERT INTO ride_reminders (id, company_id, ride_id, kind, status, channel, attempts, token_hash, pickup_key, sent_at, response, response_note, responded_at, created_at) VALUES ('rr-${k}', ${company}, '${id}', 'confirm', 'sent', 'sms', 1, '${hashOf(tokens[k])}', '${pk}', ${now - 3600e3}, '${response}', '${note}', ${response ? now - 1800e3 : "NULL"}, ${now - 3600e3});`;
    }),
  ].join("\n");
  const sqlFile = join(persistTo, "seed.sql");
  writeFileSync(sqlFile, sql);
  await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", sqlFile]);
  // A ride whose pickup is within 3 hours and unanswered shows "No reply"; the planted rows are all tomorrow, so make that one due.
  const soon = new Date(Date.now() + 2 * 3600e3);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(soon).map((p) => [p.type, p.value]));
  const soonDate = `${parts.year}-${parts.month}-${parts.day}`;
  const soonTime = `${parts.hour}:${parts.minute}`;
  await call(worker, "/api/rides/" + rides.noreply, { method: "PATCH", session, body: { date: soonDate, time: soonTime } });
  writeFileSync(sqlFile, `UPDATE ride_reminders SET pickup_key = '${soonDate} ${soonTime}' WHERE id = 'rr-noreply';`);
  await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", sqlFile]);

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
  const tapTargets = async (page, label, selector) => {
    const small = await page.$$eval(selector, (els) => els.filter((e) => e.getBoundingClientRect().height < 44 && e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim().slice(0, 30)));
    assert.deepEqual(small, [], `${label}: tap targets under 44px`);
  };

  for (const width of [360, 412, 1280]) {
    const mobile = width < 1000;
    const newCtx = async (withSession) => {
      const ctx = await browser.newContext({ viewport: { width, height: mobile ? 915 : 860 }, deviceScaleFactor: 1, serviceWorkers: "block", userAgent: mobile ? UA : undefined });
      if (withSession) await ctx.addCookies([{ name: "nudge_session", value: session.cookie.slice(session.cookie.indexOf("=") + 1), url: base }]);
      return ctx;
    };

    // ---------- the client's page (no sign-in) ----------
    {
      const ctx = await newCtx(false);
      const page = await ctx.newPage();
      const errs = watch(page);
      await page.goto(`${base}/c/${tokens.open}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("text=Yes, all good", { timeout: 15000 });
      assert.match(await page.textContent("h1"), /Confirm your ride/);
      const text = await page.textContent("main");
      assert.match(text, /Peachtree Black Car/);
      assert.match(text, /9:30 AM/);
      assert.match(text, /1 Peachtree St NE/);
      assert.match(text, /ATL Airport/);
      assert.doesNotMatch(text, /5550199/, "no client phone on the page");
      assert.ok(await page.$('a[href^="tel:"]'), "business phone link");
      await noSide(page, `confirm page ${width}px`);
      await tapTargets(page, `confirm page ${width}px`, "main .btn");
      await page.screenshot({ path: join(out, `client-confirm-w${width}-1-open.png`), fullPage: true });
      await page.click("text=Yes, all good");
      await page.waitForSelector("text=You are all set", { timeout: 10000 });
      await page.screenshot({ path: join(out, `client-confirm-w${width}-2-yes.png`), fullPage: true });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("text=You told us this is all good", { timeout: 10000 });
      await page.click("text=Something changed");
      await page.waitForSelector("#note", { timeout: 5000 });
      await page.fill("#note", "We now need an SUV for 4 people.");
      await noSide(page, `confirm form ${width}px`);
      await page.screenshot({ path: join(out, `client-confirm-w${width}-3-changed-form.png`), fullPage: true });
      await page.click("button[type=submit]");
      await page.waitForSelector("text=We got your note", { timeout: 10000 });
      await page.screenshot({ path: join(out, `client-confirm-w${width}-4-changed-done.png`), fullPage: true });
      // owner sees the note
      const mine = await call(worker, "/api/rides/" + rides.open, { session });
      assert.equal(mine.data.ride.confirmation.state, "changed");
      assert.equal(mine.data.ride.confirmation.note, "We now need an SUV for 4 people.");
      // put it back for the next width
      writeFileSync(sqlFile, "UPDATE ride_reminders SET response = '', response_note = '', responded_at = NULL WHERE id = 'rr-open';");
      await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", sqlFile]);
      // bad link
      await page.goto(`${base}/c/${"A".repeat(43)}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("text=Link not found", { timeout: 10000 });
      assert.deepEqual(errs, [], `confirm page ${width}px page/CSP errors`);
      await ctx.close();
    }

    // ---------- the owner's side ----------
    {
      const ctx = await newCtx(true);
      const page = await ctx.newPage();
      const errs = watch(page);
      await page.goto(`${base}/#/rides`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-confirm]", { timeout: 15000 });
      const states = await page.$$eval("[data-confirm]", (els) => els.map((e) => e.dataset.confirm + ":" + e.textContent.trim()));
      for (const want of ["awaiting:Awaiting reply", "confirmed:Confirmed", "changed:Change requested", "noreply:No reply"]) assert.ok(states.includes(want), `${width}px rides list shows ${want}: ${JSON.stringify(states)}`);
      await noSide(page, `rides list ${width}px`);
      await page.screenshot({ path: join(out, `owner-rides-w${width}.png`), fullPage: true });
      await page.goto(`${base}/#/rides/${rides.changed}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#confirm-status-card", { timeout: 15000 });
      assert.match(await page.textContent("#confirm-note"), /Flight now lands at 3pm\. <b>Please<\/b>/, "note shown as plain text");
      assert.equal(await page.$("#confirm-note b"), null, "note is not interpreted as HTML");
      await noSide(page, `ride detail ${width}px`);
      await page.screenshot({ path: join(out, `owner-ride-changed-w${width}.png`), fullPage: true });

      // More > Business has the card; it opens the settings page.
      await page.goto(`${base}/#/settings/business`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#reminders-card:not([hidden])", { timeout: 15000 });
      assert.ok(await page.$eval("#reminders-card", (e) => !!e.offsetParent), "card visible on the Business tab");
      await page.click("#reminders-link");
      await page.waitForSelector("#msg-form", { timeout: 15000 });
      assert.match(await page.textContent("h1"), /Client messages/);
      assert.match(await page.textContent("#msg-channels"), /Texts are ready/);
      // defaults: both off, thank-you carries the review link in the preview
      assert.equal(await page.isChecked("#confirmOn"), false);
      assert.equal(await page.isChecked("#thanksOn"), false);
      assert.equal(await page.isChecked("#thanksReview"), true);
      const thanksPreview = await page.textContent("#preview-thanks");
      assert.match(thanksPreview, /Thank you for riding with Peachtree Black Car! We look forward to driving you on your next trip\. Leave us a review: https:\/\/g\.page\/r\/CsampleReview\/review/);
      assert.match(await page.textContent("#preview-confirm"), /^Peachtree Black Car: Hi Alex, please confirm your pickup/);
      await noSide(page, `messages ${width}px`);
      await tapTargets(page, `messages ${width}px`, "#msg-form .btn, #msg-form select");
      await page.screenshot({ path: join(out, `owner-messages-w${width}-1-default.png`), fullPage: true });
      // edit wording and the preview follows; unchecking review removes the line
      await page.fill("#confirmText", "{company}: {name}, is your {time} pickup still on? {link}");
      await page.uncheck("#thanksReview");
      await page.waitForFunction(() => /still on\?/.test(document.querySelector("#preview-confirm").textContent) && !/review/i.test(document.querySelector("#preview-thanks").textContent), null, { timeout: 8000 });
      await page.check("#thanksReview");
      await page.waitForFunction(() => /Leave us a review/.test(document.querySelector("#preview-thanks").textContent), null, { timeout: 8000 });
      await page.fill("#thanksText", "Thanks {name}! {review}");
      await page.waitForFunction(() => /^Thanks Alex! Leave us a review/.test(document.querySelector("#preview-thanks").textContent), null, { timeout: 8000 });
      // a bad field is refused with a plain message
      await page.fill("#confirmText", "Hi {nope}");
      await page.waitForFunction(() => /not a known field/.test(document.querySelector("#msg-err").textContent), null, { timeout: 8000 });
      await page.fill("#confirmText", "{company}: {name}, is your {time} pickup still on? {link}");
      await page.check("#confirmOn");
      await page.check("#thanksOn");
      await page.selectOption("#confirmHours", "18");
      await page.selectOption("#thanksDelayMin", "30");
      await page.click("#msg-save");
      await page.waitForFunction(() => /Saved/.test(document.querySelector("#msg-err").textContent), null, { timeout: 10000 });
      await page.screenshot({ path: join(out, `owner-messages-w${width}-2-edited-saved.png`), fullPage: true });
      await page.locator("#msg-confirm").screenshot({ path: join(out, `preview-confirm-w${width}.png`) });
      await page.locator("#msg-thanks").screenshot({ path: join(out, `preview-thanks-w${width}.png`) });
      const saved = await call(worker, "/api/reminders/settings", { session });
      assert.equal(saved.data.settings.confirmOn, true);
      assert.equal(saved.data.settings.confirmHours, 18);
      assert.equal(saved.data.settings.thanksDelayMin, 30);
      assert.equal(saved.data.settings.thanksText, "Thanks {name}! {review}");
      // reset for the next width
      await call(worker, "/api/reminders/settings", { method: "PUT", session, body: { confirmOn: false, thanksOn: false, confirmHours: 24, thanksDelayMin: 45, confirmText: "", thanksText: "", thanksReview: true } });
      // Business tab still saves business details
      summary.push(`${width}px: owner and client journeys ok`);
      assert.deepEqual(errs, [], `owner ${width}px page/CSP errors`);
      await ctx.close();
    }
  }
  console.log(summary.join("\n"));
  console.log("ride-confirm journeys: passed (screens in " + out + ")");
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
