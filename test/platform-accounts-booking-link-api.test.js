// Platform admin Accounts: each account carries its booking slug and public booking link
// (admin-signout-booking-link). Local D1 only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { bookingPreviewUrl } from "../app/signup.js";

const ADMIN = "test-admin-token";
const ROOT = new URL("..", import.meta.url).pathname;

function wrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: ROOT, env: { ...process.env, CI: "1" }, stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler exited " + code))));
  });
}

async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not json */ }
  const cookie = (response.headers.getSetCookie?.() || []).map((l) => l.split(";")[0]).find((p) => p.startsWith("nudge_session=")) || session?.cookie || "";
  return { status: response.status, data, text, cookie };
}

async function owner(worker, email, companyName) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind: "fleet" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}

test("platform accounts: booking slug and public booking link per company", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-accounts-link-"));
  let worker;
  const sql = (command) => wrangler(["d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--command", command]);
  try {
    await wrangler(["d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", PLATFORM_ADMIN_EMAILS: "platform-admin@example.test" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const withSlug = await owner(worker, "with-slug@example.test", "Linked Sample Limo");
    await owner(worker, "no-slug@example.test", "Unlinked Sample Cars");
    await owner(worker, "platform-admin@example.test", "Admin Placeholder");
    await sql(`UPDATE companies SET booking_slug = NULL WHERE name = 'Unlinked Sample Cars'`);
    await sql(`UPDATE users SET platform_admin = 1 WHERE email = 'platform-admin@example.test'`);
    const adminLogin = await call(worker, "/api/login", { method: "POST", body: { email: "platform-admin@example.test", password: "sample-owner-pass" } });
    assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.data));
    const adminSession = { cookie: adminLogin.cookie, csrf: adminLogin.data.csrf || "" };

    const listed = await call(worker, "/api/platform/accounts", { session: adminSession });
    assert.equal(listed.status, 200, JSON.stringify(listed.data));
    const linked = listed.data.accounts.find((x) => x.name === "Linked Sample Limo");
    assert.ok(linked, "linked company listed");
    assert.ok(withSlug.slug, "owner settings has a slug");
    assert.equal(linked.bookingSlug, withSlug.slug);
    assert.equal(linked.bookingUrl, "https://app.nudgedispatch.com/book/" + withSlug.slug + "/");
    assert.equal(linked.bookingUrl, bookingPreviewUrl(withSlug.slug));

    const unlinked = listed.data.accounts.find((x) => x.name === "Unlinked Sample Cars");
    assert.ok(unlinked, "unlinked company listed");
    assert.equal(unlinked.bookingSlug, "");
    assert.equal(unlinked.bookingUrl, "");

    // Existing fields are unchanged.
    for (const key of ["id", "name", "plan", "status", "createdAt", "ownerEmail", "driverCount", "lastSignInAt", "billing"]) {
      assert.ok(key in linked, "account keeps " + key);
    }

    // Owners cannot list platform accounts.
    const denied = await call(worker, "/api/platform/accounts", { session: withSlug.session });
    assert.equal(denied.status, 404);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("admin Accounts page: Sign out is the last element and cards show the booking link", async () => {
  const fs = await import("node:fs");
  const client = fs.readFileSync(join(ROOT, "app/client-app.txt"), "utf8");
  const start = client.indexOf("async function renderAdmin(gen) {");
  const end = client.indexOf("// ---- Rate sheet editor", start);
  assert.ok(start >= 0 && end > start);
  const admin = client.slice(start, end);
  const shellStart = admin.indexOf("shell(`");
  const shellEnd = admin.indexOf("`);", shellStart);
  const shellHtml = admin.slice(shellStart, shellEnd);
  const signOutAt = shellHtml.indexOf('id="out"');
  assert.ok(signOutAt > shellHtml.indexOf('id="audit"'), "Sign out comes after the Audit section");
  assert.equal(shellHtml.indexOf('id="out"', signOutAt + 1), -1, "only one Sign out button");
  assert.match(shellHtml.slice(signOutAt), /^id="out" type="button">Sign out<\/button>\s*$/, "Sign out is the final element");
  assert.match(client, /\$\{adminBookingLinkHtml\(account\)\}/, "the booking link is part of each company's card (now on its detail page)");
  assert.match(client, /target="_blank" rel="noopener">Open booking page<\/a>/);
  assert.match(client, /data-copy-booking/);
  assert.match(client, /No booking link yet/);
});
