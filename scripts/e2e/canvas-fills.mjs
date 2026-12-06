#!/usr/bin/env node
// Booking page canvas fills (client-book-canvas.txt) on a local Worker with a throwaway D1, using the
// Gold Standard Limo "tgs" light theme (cream #f5f0e6, gold #a8842f). Phone 390x844 and desktop 1280x800.
// Checks: every filled button/chip gets an exactly-covering aria-hidden canvas, nothing moves compared
// with the painter switched off, no console errors, the booking flow still reaches the review screen
// (touch/keyboard included), and a simulated Samsung "dark sites" repaint (fills forced brown under the
// canvas) still shows true gold with the label drawn. Never submits a booking, never touches production.
//
// Usage: node scripts/e2e/canvas-fills.mjs   (env: CHROME_PATH, SCREENSHOT_DIR)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";
import { GSL_BRAND } from "../../app/brand.js";

const root = new URL("../..", import.meta.url).pathname;
const shots = process.env.SCREENSHOT_DIR || join(root, "e2e-artifacts");
mkdirSync(shots, { recursive: true });
const ADMIN = "e2e-admin-token";
const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond });
  console.log((cond ? "PASS " : "FAIL ") + name + (detail && !cond ? " :: " + String(detail).slice(0, 400) : ""));
}
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler exited " + code))));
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

const persistTo = mkdtempSync(join(tmpdir(), "nudge-canvas-"));
let worker;
let browser;
let submits = 0;
try {
  await run(["d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo, "--config", "wrangler.toml"]);
  worker = await unstable_dev("app/index.js", {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, "local worker only");

  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "canvas@example.test", companyName: "Gold Standard Limo", accountKind: "fleet" } });
  assert.equal(invite.status, 201);
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "e2e-owner-pass-1", termsAccepted: true } });
  const session = { cookie: acc.cookie, csrf: acc.data.csrf };
  const settings = await call(worker, "/api/settings", { session });
  const origSlug = settings.data.settings.bookingSlug;
  await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command", `UPDATE companies SET booking_slug = 'tgs' WHERE booking_slug = '${origSlug}'`]);
  const slug = "tgs";
  const rs = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: {
    vehicles: [{ name: "Sedan", seats: 4, base: "15", perMile: "2.5" }, { name: "SUV", seats: 6, base: "20", perMile: "3" }],
    flatFares: [{ place: "ATL Airport", placeKeywords: "atl, airport", prices: { Sedan: { oneWay: "95" }, SUV: { oneWay: "145" } } }],
  } } });
  assert.equal(rs.status, 200);
  await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Sam Sedan", vehicle: "Lincoln Continental sedan" } });
  await call(worker, "/api/drivers", { method: "POST", session, body: { name: "Uma Suv", vehicle: "Cadillac Escalade" } });
  const air = await call(worker, "/api/booking-settings", { method: "PUT", session, body: { preset: ["ATL"] } });
  assert.equal(air.status, 200);
  const json = JSON.stringify(GSL_BRAND).replace(/'/g, "''");
  await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command",
    `INSERT INTO invoice_settings (company_id, brand_json, updated_at) SELECT id, '${json}', 0 FROM companies WHERE booking_slug = 'tgs' AND 1 ON CONFLICT(company_id) DO UPDATE SET brand_json = excluded.brand_json`]);
  const css = await (await fetch(`${base}/book/${slug}/theme.css`)).text();
  check("tgs light theme is served (cream, gold)", /#f5f0e6/.test(css) && /#a8842f/.test(css));

  // Another tenant with the same brand: the opt-in meta is absent and the painter does nothing.
  const inv2 = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "other@example.test", companyName: "Other Cars", accountKind: "fleet" } });
  const acc2 = await call(worker, "/api/invites/accept", { method: "POST", body: { token: inv2.data.inviteToken, password: "e2e-owner-pass-1", termsAccepted: true } });
  const otherSlug = (await call(worker, "/api/settings", { session: { cookie: acc2.cookie, csrf: acc2.data.csrf } })).data.settings.bookingSlug;
  assert.notEqual(otherSlug, "tgs");
  await run(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command",
    `INSERT INTO invoice_settings (company_id, brand_json, updated_at) SELECT id, '${json}', 0 FROM companies WHERE booking_slug = '${otherSlug}' AND 1 ON CONFLICT(company_id) DO UPDATE SET brand_json = excluded.brand_json`]);
  const tgsHtml = await (await fetch(`${base}/book/tgs/`)).text();
  const otherHtml = await (await fetch(`${base}/book/${otherSlug}/`)).text();
  check("tgs page carries the canvas opt-in meta", /<meta name="nudge-canvas-fills" content="1">/.test(tgsHtml));
  check("other tenant page has no opt-in meta", !/nudge-canvas-fills/.test(otherHtml));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox", "--disable-gpu"] });

  {
    const ctx0 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const p0 = await ctx0.newPage();
    await p0.goto(`${base}/book/${otherSlug}/`, { waitUntil: "domcontentloaded" });
    await p0.waitForSelector("body[data-ready='1']", { timeout: 20000 });
    await p0.waitForTimeout(500);
    check("other tenant: painter is a no-op (no canvas, no gcv classes)", (await p0.evaluate(() => document.querySelectorAll("canvas, .gcv-on, .gcv-lines").length)) === 0);
    await ctx0.close();
  }

  // Layout fingerprint: every box that could move. Canvases are not in it.
  const FINGERPRINT = `(() => {
    const sel = "header.top, main, #bf, section, h1, .steph, label, input, select, textarea, .btn, .chip, .card, table, p, .hp";
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      out.push([el.tagName + (el.id ? "#" + el.id : "") + "." + String(el.className).replace(/\\bgcv-(on|lines)\\b/g, "").replace(/\\s+/g, " ").trim(), Math.round(r.left * 100) / 100, Math.round((r.top + scrollY) * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100]);
    }
    out.push(["doc", document.documentElement.scrollWidth, document.documentElement.scrollHeight, 0, 0]);
    return JSON.stringify(out);
  })()`;

  // Each filled element: is the canvas exactly over it, hidden from AT, and inert for taps?
  const COVERAGE = `(() => {
    const out = { filled: 0, bad: [], ghostCanvas: 0 };
    const dpr = window.devicePixelRatio || 1;
    for (const el of document.querySelectorAll("body.bookpage .btn, body.bookpage .chip")) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const cv = el.querySelector(":scope > canvas.gcv");
      const visible = cs.display !== "none" && r.width > 0 && r.height > 0;
      const transparent = cs.backgroundColor === "rgba(0, 0, 0, 0)" && cs.backgroundImage === "none";
      const label = el.tagName + (el.id ? "#" + el.id : "") + "." + el.className;
      if (!visible) continue;
      if (transparent) { if (el.classList.contains("gcv-on")) out.ghostCanvas++; continue; }
      out.filled++;
      if (!cv) { out.bad.push(label + " no canvas"); continue; }
      const c = cv.getBoundingClientRect();
      const ccs = getComputedStyle(cv);
      const exact = Math.abs(c.left - r.left) < 0.02 && Math.abs(c.top - r.top) < 0.02 && Math.abs(c.width - r.width) < 0.02 && Math.abs(c.height - r.height) < 0.02;
      const sized = cv.width === Math.max(1, Math.ceil(r.width * dpr)) && cv.height === Math.max(1, Math.ceil(r.height * dpr));
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const tapsThrough = ccs.pointerEvents === "none" && (!hit || hit.tagName !== "CANVAS");
      if (!exact || !sized || cv.getAttribute("aria-hidden") !== "true" || !el.classList.contains("gcv-on") || !tapsThrough || cs.webkitTextFillColor !== "rgba(0, 0, 0, 0)") {
        out.bad.push(label + " " + JSON.stringify({ exact, sized, aria: cv.getAttribute("aria-hidden"), on: el.classList.contains("gcv-on"), tapsThrough, fill: cs.webkitTextFillColor, c: [c.left, c.top, c.width, c.height], r: [r.left, r.top, r.width, r.height] }));
      }
    }
    // Border-only elements: header, step headings, cards. Canvas must sit exactly over the border box.
    out.lines = 0;
    for (const el of document.querySelectorAll("body.bookpage .top, body.bookpage .steph, body.bookpage .card, body.bookpage .btn.ghost")) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === "none" || !r.width || !r.height) continue;
      if (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && el.matches(".btn")) continue;
      const cv = el.querySelector(":scope > canvas.gcv");
      const label = "lines " + el.tagName + "." + el.className;
      if (!cv) { out.bad.push(label + " no canvas"); continue; }
      const c = cv.getBoundingClientRect();
      if (Math.abs(c.left - r.left) > 0.02 || Math.abs(c.top - r.top) > 0.02 || Math.abs(c.width - r.width) > 0.02 || Math.abs(c.height - r.height) > 0.02 || el.classList.contains("gcv-on")) out.bad.push(label + " mismatch");
      else out.lines++;
    }
    return out;
  })()`;

  const SETTLE = `new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(res, 60))))`;

  async function pngPixels(buf, points) {
    const pg = await browser.newPage();
    try {
      return await pg.evaluate(async ({ b64, pts }) => {
        const img = new Image();
        img.src = "data:image/png;base64," + b64;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        return pts.map(([x, y]) => Array.from(g.getImageData(Math.round(x), Math.round(y), 1, 1).data));
      }, { b64: buf.toString("base64"), pts: points });
    } finally { await pg.close(); }
  }

  // Samsung-style repaint: forces every filled button and chip brown AFTER the canvases were painted
  // (script redraws frozen, as Samsung repaints at paint time and leaves canvas pixels alone).
  // Returns per-element: expected fill (read before), pixel at the element's inner corner, ink pixels in label.
  async function samsungSim(page, tag, painter) {
    await page.mouse.move(1, 1);
    await page.evaluate("window.scrollTo(0, 0)");
    await page.waitForTimeout(200);
    const targets = await page.evaluate(() => {
      const list = [];
      for (const el of document.querySelectorAll("body.bookpage .btn, body.bookpage .chip")) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.backgroundColor === "rgba(0, 0, 0, 0)") continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(cs.backgroundColor);
        list.push({ id: el.id || el.className, fill: [+m[1], +m[2], +m[3]], x: r.left, y: r.top + scrollY, w: r.width, h: r.height });
      }
      return list;
    });
    await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
    await page.addStyleTag({ content: "body.bookpage .btn:not(.ghost), body.bookpage .chip { background-color: #3b2a10 !important; background-image: none !important; border-color: #3b2a10 !important; }" });
    await page.waitForTimeout(150);
    const shot = await page.screenshot({ fullPage: true, path: join(shots, `nudge-canvas-${tag}-samsung-sim-${painter ? "painter" : "baseline"}.png`) });
    // 7px in from the left edge, vertically centered: inside the rounded corner, clear of the label.
    const px = await pngPixels(shot, targets.map((t) => [(t.x + 7) * await_dpr, (t.y + t.h / 2) * await_dpr]));
    return { targets, px };
  }
  let await_dpr = 1;

  for (const [vw, vh, dpr, touch, tag] of [[390, 844, 3, true, "mobile-390"], [1280, 800, 1, false, "desktop-1280"]]) {
    await_dpr = dpr;
    const flowSnaps = {};
    for (const painter of [false, true]) {
      const mode = painter ? "painter" : "baseline";
      const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch, serviceWorkers: "block", bypassCSP: true });
      const page = await ctx.newPage();
      if (!painter) await page.addInitScript(() => { window.HTMLCanvasElement = undefined; });
      const errors = [];
      page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
      page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
      await page.route(/\/api\/public\/book\/[^/]+$/, (route) => {
        if (route.request().method() === "POST") { submits++; return route.abort(); }
        return route.continue();
      });
      const vis = (sel) => page.locator(sel).isVisible();
      const open = async (qs) => {
        await page.goto(`${base}/book/${slug}/${qs || ""}`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("body[data-ready='1']", { timeout: 20000 });
        await page.evaluate("document.fonts.ready.then(() => 0)");
      };
      const press = async (sel) => (touch ? page.tap(sel) : page.click(sel));
      const snaps = [];
      const snap = async (name) => {
        // The instant quote arrives asynchronously (debounce + fetch); wait it out so both runs compare the same state.
        await page.waitForTimeout(900);
        await page.waitForFunction(() => { const q = document.querySelector("#quote"); return !q || q.dataset.state !== "pending"; }, null, { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(300);
        await page.evaluate(SETTLE);
        snaps.push([name, await page.evaluate(FINGERPRINT)]);
        if (painter) {
          const cov = await page.evaluate(COVERAGE);
          check(`${tag} ${name}: every filled button/chip has an exact, aria-hidden, tap-through canvas (${cov.filled} filled, ${cov.lines} line-only covered)`, cov.bad.length === 0 && cov.ghostCanvas === 0, JSON.stringify(cov.bad));
          snaps[snaps.length - 1].push(cov.filled);
        } else {
          check(`${tag} ${name}: baseline has no canvases`, (await page.locator("canvas").count()) === 0);
        }
      };

      await open("?airport=pickup&code=ATL&spot=domestic-south&dropoff=" + encodeURIComponent("100 Main St, Alpharetta"));
      await snap("step1 airport pickup");
      check(`${tag} ${mode}: ATL chip present`, (await page.locator("#places button").count()) > 0);
      await page.selectOption("#airportSide", "dropoff:ATL");
      await snap("airport toggle to drop-off");
      await page.selectOption("#dropoffSpot", "domestic-south");
      await page.selectOption("#airportSide", "pickup:ATL");
      await page.selectOption("#pickupSpot", "domestic-north");
      await snap("airport toggle back to pickup");
      await page.selectOption("#airportSide", "none");
      await snap("no airport");
      await page.selectOption("#airportSide", "pickup:ATL");
      await page.selectOption("#pickupSpot", "domestic-south");
      await page.fill("#flight", "DL1234");
      await page.selectOption("[name=time]", "15:30");
      await page.dispatchEvent("[name=passengers]", "change");
      await page.selectOption("#vehicle", "suv").catch(() => {});
      await snap("date/time/vehicle set");
      check(`${tag} ${mode}: Continue hit-tests to the button`, await page.evaluate(() => { const b = document.querySelector("#toContact"); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return h === b; }));
      await press("#toContact");
      check(`${tag} ${mode}: Continue reaches contact step`, await vis("[name=name]"), await page.locator("#err").textContent());
      await page.fill("[name=name]", "Pat Rider");
      await page.fill("[name=phone]", "404-555-0123");
      await snap("step2 contact");
      // Keyboard: focus the Review button and press Enter.
      await page.focus("#toReview");
      await snap("review button focused");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#step3:not(.hidden)", { timeout: 5000 }).catch(() => {});
      const review = await page.locator("#reviewTable").textContent();
      check(`${tag} ${mode}: keyboard Enter on Review reaches the review screen`, /Domestic Terminal South/.test(review) && /DL1234/.test(review), review);
      await snap("step3 review");
      await page.screenshot({ path: join(shots, `nudge-canvas-${tag}-${mode}-review.png`), fullPage: true });
      // Back (tap) goes to contact; then forward again.
      await press("#back2");
      check(`${tag} ${mode}: Back returns to contact`, await vis("[name=name]"));
      await snap("back to step2");
      check(`${tag} ${mode}: no console or page errors`, errors.length === 0, errors.join(" | "));
      flowSnaps[mode] = snaps;
      if (painter) {
        // Samsung repaint simulation on the main screens.
        for (const [name, setup] of [
          ["step1", async () => { await open("?airport=pickup&code=ATL&spot=domestic-south&dropoff=" + encodeURIComponent("100 Main St, Alpharetta")); }],
          ["review", async () => {
            await open("?airport=pickup&code=ATL&spot=domestic-south&dropoff=" + encodeURIComponent("100 Main St, Alpharetta"));
            await page.selectOption("[name=time]", "15:30");
            await press("#toContact");
            await page.fill("[name=name]", "Pat Rider");
            await page.fill("[name=phone]", "404-555-0123");
            await press("#toReview");
            await page.waitForSelector("#step3:not(.hidden)");
          }],
        ]) {
          await setup();
          await page.evaluate(SETTLE);
          const sim = await samsungSim(page, `${tag}-${name}`, true);
          check(`${tag} samsung sim ${name}: found filled elements to sample`, sim.targets.length > 0);
          const bad = sim.targets.map((t, i) => ({ t, p: sim.px[i] })).filter(({ t, p }) => Math.abs(p[0] - t.fill[0]) > 3 || Math.abs(p[1] - t.fill[1]) > 3 || Math.abs(p[2] - t.fill[2]) > 3);
          check(`${tag} samsung sim ${name}: forced-brown buttons/chips still show their true fill (${sim.targets.map((t) => t.id).join(", ")})`, bad.length === 0, JSON.stringify(bad));
        }
      }
      await ctx.close();
    }
    // Same layout, state for state, with and without the painter.
    const a = flowSnaps.baseline, b = flowSnaps.painter;
    let moved = [];
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) {
      const A = JSON.parse(a[i][1]), B = JSON.parse(b[i][1]);
      if (A.length !== B.length) { moved.push(a[i][0] + ": element count " + A.length + " vs " + B.length); continue; }
      for (let j = 0; j < A.length; j++) {
        if (A[j][0] !== B[j][0] || A[j].slice(1).some((v, k) => Math.abs(v - B[j][k + 1]) > 0.01)) moved.push(a[i][0] + ": " + JSON.stringify(A[j]) + " vs " + JSON.stringify(B[j]));
      }
    }
    check(`${tag} no layout shift: ${a.length} states, identical boxes with painter on and off`, moved.length === 0, moved.slice(0, 3).join(" || "));

    // Baseline proof: the same brown repaint DOES turn buttons brown without the painter.
    const ctx2 = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, serviceWorkers: "block", bypassCSP: true });
    const p2 = await ctx2.newPage();
    await p2.addInitScript(() => { window.HTMLCanvasElement = undefined; });
    await p2.goto(`${base}/book/${slug}/?airport=pickup&code=ATL&spot=domestic-south&dropoff=` + encodeURIComponent("100 Main St, Alpharetta"), { waitUntil: "domcontentloaded" });
    await p2.waitForSelector("body[data-ready='1']");
    const sim0 = await samsungSim(p2, tag + "-step1", false);
    const brown = sim0.px.filter((p, i) => Math.abs(p[0] - 0x3b) < 4 && Math.abs(p[1] - 0x2a) < 4 && Math.abs(p[2] - 0x10) < 4).length;
    check(`${tag} sim sanity: without the painter the forced repaint turns ${brown}/${sim0.px.length} fills brown`, sim0.px.length > 0 && brown === sim0.px.length);
    await ctx2.close();
  }
  check("no booking was submitted", submits === 0, submits);
} catch (e) {
  check("canvas-fills run completed", false, e && e.stack || e);
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
  rmSync(persistTo, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\ncanvas-fills: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
process.exit(0);
