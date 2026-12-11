#!/usr/bin/env node
// Sideways sway guard (Dec 10, 2026): every key Nudge screen (owner, driver, client booking, concierge app, concierge admin)
// at 360, 384, 393 and 412px, Android touch emulation, normal, 130% and 160% text size (Samsung larger text via
// -webkit-text-size-adjust). Fails if documentElement/body scrollWidth > clientWidth, if the mobile layout viewport
// (window.innerWidth) grows past the device width or the visual viewport scale drops below 1, if a horizontal touch drag
// moves scrollX / the visual viewport, if html/body are not overflow-x: clip, or if a More tab or a booking-link input sticks out
// of the screen or a tab label is cut. The owner signs in through the login form. Local Worker with a throwaway D1 only.
// Usage: node scripts/e2e/sway-guard.mjs [outDir]   (env: CHROME_PATH, WIDTHS=360,384,393,412, ZOOMS=1,1.3,1.6, ONLY=<label regex>, DRAG=0 to skip the touch drag)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";
import { chromium } from "playwright-core";
import { createHash } from "node:crypto";

const root = process.env.REPO || new URL("../..", import.meta.url).pathname;
const out = process.argv[2] || process.env.OUT || join(root, "e2e-artifacts", "sway");
mkdirSync(out, { recursive: true });
const ADMIN = "sway-e2e-admin-token";
const PASS = "sway-owner-pass-1";
const CB_PASS = "sway-concierge-pass-1";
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
  return { status: res.status, data, cookie: cookieFrom(res, "nudge_session") || cookieFrom(res, "nudge_concierge") };
}
const persistTo = mkdtempSync(join(tmpdir(), "nudge-sway-"));
let worker, browser;
const results = [];
try {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "-c", "wrangler.toml", "--local", "--persist-to", persistTo], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("migrations exited " + code))));
  });
  worker = await unstable_dev(join(root, "app/index.js"), {
    config: join(root, "wrangler.toml"), local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", PLATFORM_ADMIN_EMAILS: "boss@peachtree.example" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  const base = `http://${worker.address}:${worker.port}`;
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email: "boss@peachtree.example", companyName: "Peachtree Black Car and Executive Transportation Services", accountKind: "fleet" } });
  const acc = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  const owner = { cookie: acc.cookie, csrf: acc.data.csrf };
  assert.ok(owner.cookie, "owner");
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + 2 * 86400000));
  const client = await call(worker, "/api/clients", { method: "POST", session: owner, body: { name: "Avery Cole-Winterbottom", phone: "404-555-0123", email: "avery.cole.winterbottom.longname@verylongdomainname.example" } });
  const drv = await call(worker, "/api/drivers", { method: "POST", session: owner, body: { name: "Sam Lee" } });
  const driverId = drv.data.driver.id;
  await call(worker, `/api/drivers/${driverId}/passcode`, { method: "PUT", session: owner, body: { passcode: "lake48" } });
  const settings = (await call(worker, "/api/settings", { session: owner })).data.settings;
  const slug = settings.bookingSlug;
  const dl = await call(worker, "/api/driver-login", { method: "POST", body: { company: slug, name: "Sam Lee", passcode: "lake48" } });
  const driver = { cookie: dl.cookie };
  const mk = (dropoff) => call(worker, "/api/rides", { method: "POST", session: owner, body: { clientId: client.data.client.id, date: day, time: "09:00", pickup: "10 Peachtree St NE, Atlanta, GA 30303", stops: ["Midtown Hotel"], dropoff, passengers: 2, fare: "100", driverUserId: driverId, force: true } });
  const ride = (await mk("Hartsfield-Jackson Atlanta International Airport (ATL) Domestic Terminal North")).data.ride?.id;
  const hotel = await call(worker, "/api/admin/concierge/hotels", { method: "POST", admin: true, body: { name: "Avalon Hotel", address: "Avalon Hotel, 400 Avalon Blvd, Alpharetta, GA", lat: 34.0705, lng: -84.2766 } });
  const made = await call(worker, "/api/admin/concierge/concierges", { method: "POST", admin: true, body: { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: hotel.data.hotel.id } });
  await call(worker, "/api/concierge/setup", { method: "POST", body: { token: made.data.setupToken, password: CB_PASS, policyConfirmed: true } });

  // Client ride-confirmation page (/c/<token>, PR #83): plant a confirm token in the local throwaway D1.
  let confirmToken = "";
  if (ride) {
    confirmToken = createHash("sha256").update("sway-confirm-token").digest("base64url");
    const th = createHash("sha256").update("rideconfirm:" + confirmToken).digest("hex");
    const sqlFile = join(persistTo, "sway-confirm.sql");
    writeFileSync(sqlFile, `INSERT INTO ride_reminders (id, company_id, ride_id, kind, status, channel, attempts, token_hash, pickup_key, sent_at, response, response_note, responded_at, created_at) VALUES ('rr-sway', (SELECT company_id FROM rides WHERE id = '${ride}'), '${ride}', 'confirm', 'sent', 'sms', 1, '${th}', '${day} 09:00', ${Date.now() - 3600e3}, '', '', NULL, ${Date.now() - 3600e3});`);
    await new Promise((resolve, reject) => {
      const child = spawn("npx", ["wrangler", "d1", "execute", "nudge-app-local", "-c", "wrangler.toml", "--local", "--persist-to", persistTo, "--file", sqlFile], { cwd: root, env: { ...process.env, CI: "1" }, stdio: "ignore" });
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("seed confirm token exited " + code))));
    });
  }

  // Sign in as the test owner through the login form (not a planted cookie), then reuse that browser session.
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome-stable", args: ["--no-sandbox", "--disable-gpu"] });

  const ownerState = join(persistTo, "owner-state.json");
  {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 830 }, serviceWorkers: "block", bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(base + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#email", { timeout: 15000 });
    await page.fill("#email", "boss@peachtree.example");
    await page.fill("#password", PASS);
    await page.click("#f button[type=submit]");
    await page.waitForSelector("nav.tabs:not(.hidden), #moretabs, #view h1", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const cookies = await ctx.cookies();
    assert.ok(cookies.some((c) => c.name === "nudge_session"), "owner signed in through the login form");
    await ctx.storageState({ path: ownerState });
    console.log("sway-guard: owner signed in through the login form");
    await ctx.close();
  }

  const measure = (page) => page.evaluate(() => {
    const de = document.documentElement;
    const cw = de.clientWidth;
    const desc = (el) => {
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
      return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (cls ? "." + cls : "");
    };
    const wide = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.position === "absolute" && r.right < 0) continue; // off-screen left skip links
      if (r.right > cw + 1 || r.left < -1) {
        // skip if an ancestor clips it
        let clipped = false;
        for (let p = el.parentElement; p; p = p.parentElement) {
          const pcs = getComputedStyle(p);
          if (/(hidden|clip|auto|scroll)/.test(pcs.overflowX)) { const pr = p.getBoundingClientRect(); if (r.right > pr.right + 1 && pr.right <= cw + 1) { clipped = true; break; } }
        }
        wide.push({ el: desc(el), left: Math.round(r.left), right: Math.round(r.right), clipped, pos: cs.position, text: (el.textContent || "").trim().slice(0, 60) });
      }
    }
    const scrollers = [...document.querySelectorAll("body *")].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0).map((el) => desc(el) + " sw=" + el.scrollWidth + " cw=" + el.clientWidth);
    // More tab bar: every visible tab must be fully inside the screen and its label must not be cut.
    const tabIssues = [];
    const tabRows = new Set();
    for (const b of document.querySelectorAll('#moretabs [role="tab"]')) {
      if (b.hidden) continue;
      const r = b.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      tabRows.add(Math.round(r.top));
      const label = (b.textContent || "").trim();
      if (r.left < -1 || r.right > cw + 1) tabIssues.push(`tab "${label}" outside screen [${Math.round(r.left)},${Math.round(r.right)}]`);
      if (b.scrollWidth > b.clientWidth + 1) tabIssues.push(`tab "${label}" label cut (sw ${b.scrollWidth} > cw ${b.clientWidth})`);
    }
    // Link inputs (booking link etc.): the box itself must fit the screen (text may scroll inside the input).
    for (const inp of document.querySelectorAll("input.booking-link")) {
      const r = inp.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.left < -1 || r.right > cw + 1) tabIssues.push(`${desc(inp)} outside screen [${Math.round(r.left)},${Math.round(r.right)}]`);
    }
    const cs = (el) => getComputedStyle(el);
    return {
      tabIssues, tabRows: tabRows.size,
      cw, deSW: de.scrollWidth, bodySW: document.body.scrollWidth, innerW: window.innerWidth,
      htmlOX: cs(de).overflowX, bodyOX: cs(document.body).overflowX, htmlTA: cs(de).touchAction, bodyTA: cs(document.body).touchAction,
      htmlOS: cs(de).overscrollBehaviorX, scrollers, visualW: window.visualViewport ? Math.round(window.visualViewport.width) : null, scale: window.visualViewport ? window.visualViewport.scale : null,
      wide: wide.slice(0, 12),
    };
  });

  const screens = [
    ["owner", "/#/rides", "today/rides"],
    ["owner", ride && "/#/rides/" + ride, "ride-detail"],
    ["owner", ride && "/#/rides/" + ride + "/edit", "ride-edit"],
    ["owner", "/#/new", "new-ride"],
    ["owner", "/#/clients", "clients"],
    ["owner", "/#/settings", "more-business"],
    ["owner", "/#/settings/drivers", "more-drivers"],
    ["owner", "/#/settings/billing", "more-billing"],
    ["owner", "/#/settings/concierge", "more-concierge"],
    ["owner", "/#/settings/account", "more-account"],
    ["owner", "/#/settings/admin", "more-admin"],
    ["owner", "/#/settings/rates", "rate-sheet"],
    ["owner", "/#/settings/brand", "brand"],
    ["owner", "/#/settings/texts", "texts"],
    ["owner", "/#/concierge-admin", "concierge-admin"],
    ["owner", "/#/trips", "trip-report"],
    ["owner", "/#/driver-docs", "driver-docs"],
    ["owner", "/#/profile", "profile"],
    ["owner", "/#/settings/messages", "client-messages"],
    ["public", confirmToken && "/c/" + confirmToken, "client-confirm-page"],
    ["driver", "/#/rides", "driver-rides"],
    ["driver", ride && "/#/rides/" + ride, "driver-ride-detail"],
    ["driver", "/#/documents", "driver-documents"],
    ["public", slug && `/book/${slug}/`, "book"],
    ["public", slug && `/book/${slug}/qr/`, "book-qr"],
    ["public", "/signup", "signup"],
    ["public", "/", "owner-login"],
    ["concierge", "/concierge/", "concierge-today"],
    ["concierge", "/concierge/#/new", "concierge-new-ride"],
    ["concierge", "/concierge/#/earnings", "concierge-earnings"],
  ];
  const widths = (process.env.WIDTHS || "360,384,393,412").split(",").map(Number);
  const zooms = (process.env.ZOOMS || "1,1.3,1.6").split(",").map(Number);
  for (const width of widths) for (const zoom of zooms) {
    for (const [who, path, label] of screens) {
      if (!path) continue;
      if (process.env.ONLY && !new RegExp(process.env.ONLY).test(label)) continue;
      const ctx = await browser.newContext({ viewport: { width, height: 830 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: "block", userAgent: UA, bypassCSP: true, ...(who === "owner" ? { storageState: ownerState } : {}) });
      const sess = who === "driver" ? driver : null;
      if (sess && sess.cookie) await ctx.addCookies([{ name: "nudge_session", value: sess.cookie.slice(sess.cookie.indexOf("=") + 1), url: base }]);
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await page.goto(base + path, { waitUntil: "domcontentloaded" });
      if (zoom !== 1) {
        // Samsung-like larger text: blink minimum font size (Android Chrome/Samsung "text size").
        await cdp.send("Page.enable");
        await page.evaluate((z) => { document.documentElement.style.webkitTextSizeAdjust = z; document.documentElement.style.textSizeAdjust = z; }, Math.round(zoom * 100) + "%");
      }
      await page.waitForTimeout(1800);
      if (who === "concierge") {
        if (await page.$("#f #email")) { await page.fill("#email", "maya@avalon.example"); await page.fill("#password", CB_PASS); await page.click("#f button[type=submit]"); await page.waitForTimeout(1500); }
      }
      const m = await measure(page);
      // try a horizontal touch drag to see if the visual viewport or scrollX moves
      const before = await page.evaluate(() => ({ x: scrollX, vx: visualViewport.offsetLeft, vs: visualViewport.scale }));
      try {
        if (process.env.DRAG !== "0") await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(width * 0.8), y: 400, xDistance: -Math.round(width * 0.6), yDistance: 0, gestureSourceType: "touch", speed: 800 });
      } catch (e) { /* ignore */ }
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => ({ x: scrollX, vx: visualViewport.offsetLeft, vs: visualViewport.scale }));
      // innerWidth grows past the device width when the mobile layout viewport expands to fit wide content.
      const over = m.deSW > m.cw + 1 || m.bodySW > m.cw + 1 || m.innerW > width + 1 || (m.scale !== null && m.scale < 0.99);
      const panned = after.x > before.x + 1 || after.vx > before.vx + 1 || after.vs < before.vs - 0.01;
      const guard = m.htmlOX === "clip" && m.bodyOX === "clip";
      const tabBad = m.tabIssues.length > 0;
      results.push({ width, zoom, who, label, ...m, before, after, over, panned, guard, tabBad });
      const tag = `${label}_w${width}_z${zoom}`;
      if (m.tabRows) console.log(`        tab bar rows=${m.tabRows}${tabBad ? " ISSUES: " + m.tabIssues.join("; ") : ""}`);
      if (process.env.SHOTS === "all" || over || panned || tabBad || m.wide.some((w) => !w.clipped)) await page.screenshot({ path: join(out, tag + ".png") });
      console.log(`${over ? "OVER " : panned ? "PAN  " : "ok   "} ${tag.padEnd(40)} cw=${m.cw} deSW=${m.deSW} bodySW=${m.bodySW} innerW=${m.innerW} vvScale=${m.scale} htmlOX=${m.htmlOX} bodyOX=${m.bodyOX} scrollX ${before.x}->${after.x} voff ${before.vx.toFixed(1)}->${after.vx.toFixed(1)} scale ${before.vs}->${after.vs}`);
      if (m.scrollers.length) console.log("        xscrollers: " + m.scrollers.join(" | "));
      for (const w of m.wide) console.log(`        wide ${w.clipped ? "(clipped) " : ""}${w.el} [${w.left},${w.right}] ${w.pos} "${w.text}"`);
      await ctx.close();
    }
  }
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
  const bad = results.filter((r) => r.over || r.panned || !r.guard || r.tabBad);
  assert.equal(bad.length, 0, "sideways overflow/pan on: " + bad.map((r) => `${r.label}@${r.width}px z${r.zoom} (doc ${r.deSW}/${r.cw}, innerWidth ${r.innerW}, scale ${r.scale}${r.tabIssues && r.tabIssues.length ? ", " + r.tabIssues.join("; ") : ""})`).join("; "));
  console.log(`sway-guard: passed ${results.length} screen/width/text-size combinations`);
} finally {
  if (browser) await browser.close();
  if (worker) await worker.stop();
}
