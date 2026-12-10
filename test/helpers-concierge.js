// Shared setup for the concierge API tests: a local Worker on a throwaway D1 with every migration applied.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { unstable_dev } from "wrangler";

export const ADMIN = "test-admin-token";
export const ROOT = new URL("..", import.meta.url).pathname;

function cookieOf(response, name, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith(name + "="));
  return next === undefined ? previous : next;
}

// session: { cookie, csrf } for a company user (nudge_session) or a concierge (nudge_cb).
export async function call(worker, path, { method = "GET", body, session, admin = false, raw = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return response;
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  const name = session?.cookie ? session.cookie.split("=")[0] : "";
  return {
    status: response.status,
    data,
    cookie: name ? cookieOf(response, name, session.cookie) : cookieOf(response, "nudge_session") || cookieOf(response, "nudge_cb"),
    cbCookie: cookieOf(response, "nudge_cb"),
  };
}

export async function applyMigrations(persistTo) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo],
      { cwd: ROOT, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local migration exited " + code))));
  });
}

export async function localSql(persistTo, command) {
  await new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command", command],
      { cwd: ROOT, env: { ...process.env, CI: "1" }, stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("local sql exited " + code))));
  });
}

export async function boot(persistTo, vars = {}) {
  return unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", FLIGHT_DATA_PROVIDER: "off", QUOTE_DEV_FAKE_ROUTE: "1", ...vars },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

export async function owner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.ok(accepted.status === 200 || accepted.status === 201, JSON.stringify(accepted.data));
  return { cookie: accepted.cookie, csrf: accepted.data.csrf };
}

// Admin creates a hotel and a concierge; the concierge sets a password with the one-time link.
export async function concierge(worker, { email, fullName, hotelId }) {
  const made = await call(worker, "/api/admin/concierge/concierges", { method: "POST", admin: true, body: { email, fullName, hotelId } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const setup = await call(worker, "/api/concierge/setup", { method: "POST", body: { token: made.data.setupToken, password: "concierge-pass-123", policyConfirmed: true } });
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  return { cookie: setup.cbCookie, csrf: setup.data.csrf, id: made.data.concierge.id };
}

export async function hotel(worker, name = "Avalon Hotel", lat = 34.0705, lng = -84.2766) {
  const r = await call(worker, "/api/admin/concierge/hotels", { method: "POST", admin: true, body: { name, address: name + ", 400 Avalon Blvd, Alpharetta, GA", lat, lng } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.hotel;
}

// A company with a rate sheet that joins the concierge network. base: "@lat,lng" pins its point in local tests.
export async function networkCompany(worker, { email, name, lat, lng, vehicles, serviceMiles = 10, join = true, rates = true }) {
  const session = await owner(worker, email, name);
  if (rates) {
    const r = await call(worker, "/api/rate-sheet", { method: "PUT", session, body: { enabled: true, rateSheet: { vehicles: vehicles || [{ name: "Sedan", seats: 3, base: "20", perMile: "3" }, { name: "SUV", seats: 6, base: "30", perMile: "4" }] } } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  if (join) {
    const n = await call(worker, "/api/concierge-network", { method: "PUT", session, body: { acceptBookings: true, baseAddress: `${name} base @${lat},${lng}`, serviceMiles, showDrivers: true, acceptTerms: true } });
    assert.equal(n.status, 200, JSON.stringify(n.data));
  }
  return session;
}

export function futureDate(days) {
  return new Date(Date.now() + days * 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
