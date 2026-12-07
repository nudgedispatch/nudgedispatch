// Shared helpers for the driver-documents and trip-report API tests. Local wrangler + local D1/R2 only.
// The tests boot from a copy of wrangler.toml without the [ai] block, so no request can reach the
// real Workers AI service; OCR_MOCK=1 makes the Worker read a marker baked into each test image.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { unstable_dev } from "wrangler";

export const ADMIN = "test-admin-token";
export const PLATFORM_EMAIL = "platform@example.test";
export const ROOT = new URL("..", import.meta.url).pathname;

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}

export async function call(worker, path, { method = "GET", body, session, admin = false, raw, contentType, csrf = true } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (raw !== undefined) headers["content-type"] = contentType || "image/jpeg";
  if (session?.cookie) headers.cookie = session.cookie;
  if (csrf && session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  const type = response.headers.get("content-type") || "";
  if (type.startsWith("image/")) {
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()), headers: response.headers, data: {} };
  }
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, headers: response.headers, cookie: sessionCookie(response, session?.cookie || "") };
}
export const sessionOf = (r) => ({ cookie: r.cookie, csrf: r.data.csrf || "" });

function run(args) {
  const out = [];
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: ROOT, env: { ...process.env, CI: "1" } });
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => out.push(c));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out).toString()) : reject(new Error("wrangler " + args.join(" ") + " exited " + code + ": " + Buffer.concat(out).toString()))));
  });
}

export function testConfig(tag) {
  const src = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  const stripped = src.replace(/^\[ai\]\nbinding = "AI"\n/m, "");
  assert.ok(!/^\[ai\]/m.test(stripped), "test config must not bind Workers AI");
  const file = join(ROOT, `.wrangler-test-${tag}.toml`);
  writeFileSync(file, stripped);
  return { file, cleanup: () => rmSync(file, { force: true }) };
}

export const applyMigrations = (persistTo, config) => run(["d1", "migrations", "apply", "nudge-app-local", "--local", "-c", config, "--persist-to", persistTo]);

export async function sql(persistTo, config, text, json = false) {
  const file = join(persistTo, "q-" + Date.now() + "-" + Math.random().toString(16).slice(2) + ".sql");
  await writeFile(file, text);
  const out = await run(["d1", "execute", "nudge-app-local", "--local", "-c", config, "--persist-to", persistTo, "--file", file, ...(json ? ["--json"] : [])]);
  if (!json) return out;
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
}

export async function boot(persistTo, config) {
  return unstable_dev("app/index.js", {
    config, local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", OCR_MOCK: "1", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

export async function openOwner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}

export async function openPlatform(worker, persistTo, config) {
  const p = await openOwner(worker, PLATFORM_EMAIL, "Platform Holder");
  await sql(persistTo, config, `UPDATE users SET platform_admin = 1 WHERE email = '${PLATFORM_EMAIL}';`);
  return p.session;
}

export async function addDriver(worker, owner, slug, name, passcode) {
  const r = await call(worker, "/api/drivers", { method: "POST", session: owner, body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.driver.id;
  if (!passcode) return { id };
  assert.equal((await call(worker, `/api/drivers/${id}/passcode`, { method: "PUT", session: owner, body: { passcode } })).status, 200);
  const login = await call(worker, "/api/driver-login", { method: "POST", body: { company: slug, name, passcode } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  return { id, session: sessionOf(login) };
}

// A fake image: JPEG magic bytes, an OCR marker for the local mock, padding.
export function photo(marker = "", size = 4096) {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  if (marker) b.set(Buffer.from("OCRMOCK:" + marker + " "), 8);
  for (let i = 64; i < size; i++) b[i] = (i * 31) & 0xff;
  return b;
}

export function etDay(offset) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86400000));
}
