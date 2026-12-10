// Address suggestions (Dec 10, 2026): public booking page + signed-in owner app, local dev Worker only.
// Regression: prod never had PLACES_AUTOCOMPLETE=on, so the booking page reported places:false and the
// owner app had no suggestions. With the flag off, the Worker now falls back to the Iron Gate maps proxy.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";
function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
async function applyMigrations(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo],
      { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local migration exited " + code))));
  });
}

test("address suggestions: booking page and owner app get suggestions with PLACES_AUTOCOMPLETE unset", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-addr-"));
  await applyMigrations(persistTo);
  const worker = await unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  try {
    const invite = await worker.fetch("http://127.0.0.1/api/admin/invites", { method: "POST", headers: { "content-type": "application/json", "x-nudge-client": "1", authorization: `Bearer ${ADMIN}` }, body: JSON.stringify({ email: "owner-addr@example.test", companyName: "Addr Fleet", accountKind: "fleet" }) });
    const inv = await invite.json();
    assert.equal(invite.status, 201, JSON.stringify(inv));
    const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: inv.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
    const session = { cookie: accepted.cookie };
    const settings = await call(worker, "/api/settings", { session });
    const slug = settings.data.settings.bookingSlug;

    const cfg = await call(worker, `/api/public/book/${slug}`);
    assert.equal(cfg.data.places, true, "booking page is told suggestions are available");

    const pub = await call(worker, `/api/public/book/${slug}/places`, { method: "POST", body: { q: "avalon alpharetta", session: "testsess1234" } });
    assert.equal(pub.status, 200);
    assert.ok(pub.data.suggestions.length >= 1, "booking suggestions via maps proxy fallback: " + JSON.stringify(pub.data));

    const unauth = await call(worker, "/api/places/autocomplete", { method: "POST", body: { q: "avalon alpharetta" } });
    assert.equal(unauth.status, 401, "owner endpoint needs sign-in");

    const own = await call(worker, "/api/places/autocomplete", { method: "POST", body: { q: "avalon alpharetta", session: "testsess1234" }, session });
    assert.equal(own.status, 200, JSON.stringify(own.data));
    assert.ok(own.data.suggestions.length >= 1, "owner suggestions: " + JSON.stringify(own.data));

    const short = await call(worker, "/api/places/autocomplete", { method: "POST", body: { q: "av" }, session });
    assert.deepEqual(short.data, { ok: true, suggestions: [] });
  } finally {
    await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
