// Preferred driver (Dec 3, 2026): client field, auto-assign, receipt picker.
// Local wrangler dev + local D1 only. Synthetic data.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";
const ROOT = new URL("..", import.meta.url).pathname;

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
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: ROOT, env: { ...process.env, CI: "1" }, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler " + args[0] + " exited " + code))));
  });
}
const applyMigrations = (persistTo) => run(["d1", "migrations", "apply", "nudge-app-local", "--local", "-c", "wrangler.toml", "--persist-to", persistTo]);
async function openOwner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}
async function boot(persistTo) {
  return unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

const newClient = async (worker, session, name, phone = "404-555-0100", extra = {}) => {
  const r = await call(worker, "/api/clients", { method: "POST", session, body: { name, phone, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.client;
};
const addDriver = async (worker, session, name) => {
  const r = await call(worker, "/api/drivers", { method: "POST", session, body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.driver.id;
};

test("preferred driver on the client record: set, clear, validate, isolate, cleared when the driver is removed", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-pref-driver-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const sam = await addDriver(worker, A.session, "Sam Lee");
    const ana = await addDriver(worker, A.session, "Ana Cruz");
    const bDriver = await addDriver(worker, B.session, "Bea Other");

    // Create with a preferred driver; the list and the single read both carry it.
    const rita = await newClient(worker, A.session, "Rita Regular", "404-555-0101", { preferredDriverUserId: sam });
    assert.equal(rita.preferredDriverUserId, sam);
    let got = await call(worker, "/api/clients/" + rita.id, { session: A.session });
    assert.equal(got.data.client.preferredDriverUserId, sam);
    let list = await call(worker, "/api/clients", { session: A.session });
    assert.equal(list.data.clients.find((c) => c.id === rita.id).preferredDriverUserId, sam);

    // A client with none reads null; an edit that omits the field leaves it alone.
    const plain = await newClient(worker, A.session, "Pat Plain", "404-555-0102");
    assert.equal(plain.preferredDriverUserId, null);
    let patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { notes: "Likes quiet rides" } });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    assert.equal(patched.data.client.preferredDriverUserId, sam, "omitted field is untouched");

    // Change, then clear (null and "").
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: ana } });
    assert.equal(patched.data.client.preferredDriverUserId, ana);
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, ana);
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: null } });
    assert.equal(patched.data.client.preferredDriverUserId, null);
    await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: sam } });
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: "" } });
    assert.equal(patched.data.client.preferredDriverUserId, null);

    // A driver from another company, or an unknown id, is refused and nothing changes.
    for (const bad of [bDriver, "00000000-0000-4000-8000-000000000000"]) {
      const r = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: bad } });
      assert.equal(r.status, 404, JSON.stringify(r.data));
    }
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, null);

    // Company B cannot read or set A's client.
    assert.equal((await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: B.session, body: { preferredDriverUserId: bDriver } })).status, 404);

    // Solo accounts have no roster: the field is ignored.
    const soloClient = await newClient(worker, solo.session, "Solo Rider", "404-555-0103", { preferredDriverUserId: sam });
    assert.equal(soloClient.preferredDriverUserId, null);

    // Removing a driver clears them as anyone's preferred driver, in this company only.
    await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: sam } });
    await call(worker, "/api/clients/" + plain.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: ana } });
    const bClient = await newClient(worker, B.session, "Bea Rider", "404-555-0104", { preferredDriverUserId: bDriver });
    const del = await call(worker, "/api/drivers/" + sam, { method: "DELETE", session: A.session });
    assert.equal(del.status, 200, JSON.stringify(del.data));
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, null);
    assert.equal((await call(worker, "/api/clients/" + plain.id, { session: A.session })).data.client.preferredDriverUserId, ana, "other drivers' clients unchanged");
    assert.equal((await call(worker, "/api/clients/" + bClient.id, { session: B.session })).data.client.preferredDriverUserId, bDriver, "other company unchanged");
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
