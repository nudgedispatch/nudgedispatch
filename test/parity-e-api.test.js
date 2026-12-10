import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { b64urlEncode, decryptPayload } from "../app/push.js";

const ADMIN = "test-admin-token";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
const sessionOf = (r) => ({ cookie: r.cookie, csrf: r.data.csrf || "" });
async function applyMigrations(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local migration exited " + code))));
  });
}
async function localSql(persistTo, command) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command", command],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local sql exited " + code))));
  });
}
async function owner(worker, email, companyName) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind: "fleet" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}
// A browser-side subscription: P-256 key pair + 16-byte auth secret.
async function deviceKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const priv = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
  return { p256dh: pub, priv, auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) };
}
async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { pub: b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), priv: (await crypto.subtle.exportKey("jwk", pair.privateKey)).d, key: pair.publicKey };
}
// Mock push service: records each delivery; status per path can be forced (e.g. 410 Gone).
function mockPushService() {
  const received = [];
  const forced = new Map();
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({ path: req.url, headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) });
      res.statusCode = forced.get(req.url) || 201;
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, received, forced, origin: `http://127.0.0.1:${server.address().port}` })));
}
async function waitFor(fn, ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}
function etDay(offset = 0) {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
async function boot(persistTo, push, vapid) {
  return unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", VAPID_PUBLIC_KEY: vapid.pub, VAPID_PRIVATE_KEY: vapid.priv, VAPID_SUBJECT: "mailto:ops@example.test", PUSH_TEST_ENDPOINT_ORIGIN: push.origin },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}
const feedGet = (worker, token, method = "GET") => worker.fetch(`http://127.0.0.1/cal/${token}.ics`, { method, headers: { "x-forwarded-for": "198.51.100.7" } });

test("owner booking alerts + private calendar feed", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-paritye-"));
  const push = await mockPushService();
  const vapid = await vapidKeys();
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo, push, vapid);
    const fleet = await owner(worker, "e-owner@example.test", "Gate Fleet");
    const s = fleet.session;
    const other = await owner(worker, "e-other@example.test", "Other Fleet");

    // ---- Owner push alerts ----
    const cfg = await call(worker, "/api/push/config", { session: s });
    assert.equal(cfg.data.enabled, true);
    assert.equal(cfg.data.role, "owner");
    assert.equal(cfg.data.devices, 0);
    const dev = await deviceKeys();
    const sub = { endpoint: push.origin + "/p/owner", keys: { p256dh: dev.p256dh, auth: dev.auth }, platform: "android" };
    const subscribed = await call(worker, "/api/push/subscribe", { method: "POST", session: s, body: sub });
    assert.equal(subscribed.status, 201, JSON.stringify(subscribed.data));
    const decode = async (hit) => JSON.parse(await decryptPayload(hit.body, dev.p256dh, dev.priv, dev.auth));
    let mark = push.received.length;
    const test1 = await call(worker, "/api/push/test", { method: "POST", session: s, body: {} });
    assert.equal(test1.status, 200, JSON.stringify(test1.data));
    assert.equal((await decode(push.received[mark])).kind, "test");

    // A customer's booking request pings the owner, with no name, phone, or street address in the push.
    mark = push.received.length;
    const book = await call(worker, "/api/public/book/" + fleet.slug, { method: "POST", body: { name: "Pat Rider", phone: "404-555-0123", date: etDay(9), time: "15:30", tripType: "one-way", passengers: 2, pickup: "100 Main St, Alpharetta, GA 30009", dropoff: "ATL Airport" } });
    assert.ok(book.status === 201 || book.status === 200, JSON.stringify(book.data));
    const alertHit = await waitFor(() => push.received.slice(mark).find((r) => r.path === "/p/owner"));
    assert.ok(alertHit, "request alert delivered");
    const payload = await decode(alertHit);
    assert.equal(payload.kind, "request");
    assert.equal(payload.title, "New booking request");
    assert.match(payload.body, /^Pickup .* 3:30 PM · Alpharetta, GA$/);
    // Random ride ids can contain "555", so look for the phone number and name, not the bare digits.
    const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
    assert.doesNotMatch(JSON.stringify(payload).replace(UUID, ""), /Pat|555|Main St/);

    // ---- Calendar feed ----
    assert.equal((await call(worker, "/api/calendar-feed")).status, 401);
    const status0 = await call(worker, "/api/calendar-feed", { session: s });
    assert.deepEqual([status0.data.ready, status0.data.active], [true, false]);

    const client = await call(worker, "/api/clients", { method: "POST", session: s, body: { name: "Avery Cole", phone: "404-555-0199", email: "avery.secret@example.test" } });
    const mk = (over) => call(worker, "/api/rides", { method: "POST", session: s, body: { clientId: client.data.client.id, date: etDay(2), time: "09:30", pickup: "123 Main St, Atlanta, GA 30303", dropoff: "ATL Airport", passengers: 2, fare: "40", notes: "Gate code 9999", ...over } });
    const r1 = await mk({});
    assert.equal(r1.status, 201, JSON.stringify(r1.data));
    const cancelled = await mk({ time: "11:00", pickup: "Cancelled Place" });
    await call(worker, `/api/rides/${cancelled.data.ride.id}/cancel`, { method: "POST", session: s, body: {} });
    const old = await mk({ date: etDay(-30), pickup: "Way Old Street" });
    assert.equal(old.status, 201);

    // No feed until the owner turns it on.
    assert.equal((await feedGet(worker, "A".repeat(43))).status, 404);

    // Drivers cannot create one.
    const d = await call(worker, "/api/drivers", { method: "POST", session: s, body: { name: "Sam Lee" } });
    await call(worker, `/api/drivers/${d.data.driver.id}/passcode`, { method: "PUT", session: s, body: { passcode: "lake48" } });
    const dl = await call(worker, "/api/driver-login", { method: "POST", body: { company: fleet.slug, name: "Sam Lee", passcode: "lake48" } });
    assert.equal((await call(worker, "/api/calendar-feed", { method: "POST", session: sessionOf(dl), body: {} })).status, 403);

    const made = await call(worker, "/api/calendar-feed", { method: "POST", session: s, body: {} });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const m = /^http:\/\/127\.0\.0\.1\/cal\/([A-Za-z0-9_-]{43})\.ics$/.exec(made.data.url);
    assert.ok(m, "long unguessable token url");
    const token = m[1];
    const status1 = await call(worker, "/api/calendar-feed", { session: s });
    assert.equal(status1.data.active, true);
    assert.ok(!JSON.stringify(status1.data).includes(token), "the link is never shown again");

    const res = await feedGet(worker, token);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/calendar/);
    assert.match(res.headers.get("cache-control"), /no-store|private/);
    assert.match(res.headers.get("x-robots-tag") || "", /noindex/);
    const ics = (await res.text()).replace(/\r\n /g, "");
    const icsNoIds = ics.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "");
    assert.match(ics, /Avery C\./);
    assert.match(ics, /123 Main St/);
    assert.ok(!ics.includes("Cancelled Place"), "cancelled rides are left out");
    assert.ok(!ics.includes("Way Old Street"), "old rides are left out");
    for (const secret of ["555", "avery.secret", "9999", "Cole", "$40", "4000"]) assert.ok(!icsNoIds.includes(secret), secret + " must not be in the feed");
    assert.ok(!ics.includes("Pat Rider") && !ics.includes("Alpharetta"), "unapproved requests are left out");
    assert.equal((await feedGet(worker, token, "HEAD")).status, 200);
    assert.equal((await worker.fetch(`http://127.0.0.1/cal/${token}.ics`, { method: "POST" })).status, 405);
    assert.equal((await feedGet(worker, "B".repeat(43))).status, 404, "unknown token");
    assert.equal((await feedGet(worker, "short")).status, 404);

    // Another company cannot reach it, and its own feed is separate.
    const otherMade = await call(worker, "/api/calendar-feed", { method: "POST", session: other.session, body: {} });
    const otherIcs = await (await feedGet(worker, /cal\/([^.]+)\.ics/.exec(otherMade.data.url)[1])).text();
    assert.ok(!otherIcs.includes("Main St"));

    // Making a new link kills the old one.
    const again = await call(worker, "/api/calendar-feed", { method: "POST", session: s, body: {} });
    const token2 = /cal\/([^.]+)\.ics/.exec(again.data.url)[1];
    assert.notEqual(token2, token);
    assert.equal((await feedGet(worker, token)).status, 404);
    assert.equal((await feedGet(worker, token2)).status, 200);

    // Turning it off kills it, and the owner can start again.
    assert.equal((await call(worker, "/api/calendar-feed", { method: "DELETE", session: s, body: {} })).status, 200);
    assert.equal((await feedGet(worker, token2)).status, 404);
    assert.equal((await call(worker, "/api/calendar-feed", { session: s })).data.active, false);

  } finally {
    if (worker) await worker.stop();
    push.server.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("calendar feed before migration 0029: safe 404 and a clear 409", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-paritye-pre-"));
  const push = await mockPushService();
  const vapid = await vapidKeys();
  let worker;
  try {
    await applyMigrations(persistTo);
    await localSql(persistTo, "DROP TABLE calendar_feed_tokens");
    worker = await boot(persistTo, push, vapid);
    const fleet = await owner(worker, "e-pre@example.test", "Pre Fleet");
    const s = fleet.session;
    const status = await call(worker, "/api/calendar-feed", { session: s });
    assert.equal(status.status, 200);
    assert.equal(status.data.ready, false);
    const made = await call(worker, "/api/calendar-feed", { method: "POST", session: s, body: {} });
    assert.equal(made.status, 409, JSON.stringify(made.data));
    assert.equal((await feedGet(worker, "A".repeat(43))).status, 404);
    // Everything else keeps working.
    assert.equal((await call(worker, "/api/rides", { session: s })).status, 200);
    assert.equal((await call(worker, "/api/push/config", { session: s })).data.enabled, true);
  } finally {
    if (worker) await worker.stop();
    push.server.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});
