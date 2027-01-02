// Free account (no charge) switch: platform route, server-side enforcement, turning it off, live subscriptions,
// and a database without migration 0024. Local only: throwaway D1, Stripe is a mock on 127.0.0.1.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { startTrialStripeMock } from "./fixtures/stripe-trial-mock.js";
import { legacyTrialSql } from "./fixtures/legacy-trial.js";

const ADMIN = "free-admin-token";
const PLATFORM_EMAIL = "platform-free@example.test";
const PASS = "sample-owner-pass";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session, csrf = true, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (csrf && session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
function run(args) {
  const out = [];
  return new Promise((resolve, reject) => {
    const child = spawn("npx", args, { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, CI: "1" } });
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => out.push(c));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out).toString()) : reject(new Error(args.join(" ") + " exited " + code + ": " + Buffer.concat(out).toString()))));
  });
}
async function sql(persistTo, text, json = false) {
  const file = join(persistTo, "q-" + Date.now() + "-" + Math.random().toString(16).slice(2) + ".sql");
  await writeFile(file, text);
  const out = await run(["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", file, ...(json ? ["--json"] : [])]);
  if (!json) return out;
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
}
async function boot(t, { skipMigration0024 = false } = {}) {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-free-"));
  const mock = await startTrialStripeMock();
  await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
  if (skipMigration0024) await sql(persistTo, "ALTER TABLE companies DROP COLUMN billing_exempt_at; ALTER TABLE companies DROP COLUMN billing_exempt;");
  const worker = await unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, SMS_MODE: "off", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url, STRIPE_WEBHOOK_SECRET: "whsec_free_test", STRIPE_CARD_PAYMENT_CONFIGURATION: "pmc_cardonlytest1" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
  t.after(async () => {
    await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  });
  return { worker, mock, persistTo };
}
async function owner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: PASS, termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug, email };
}
async function platformAdmin(worker, persistTo) {
  await owner(worker, PLATFORM_EMAIL, "Admin Placeholder Co");
  await sql(persistTo, `UPDATE users SET platform_admin = 1 WHERE email = '${PLATFORM_EMAIL}'`);
  const login = await call(worker, "/api/login", { method: "POST", body: { email: PLATFORM_EMAIL, password: PASS } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  return { cookie: login.cookie, csrf: login.data.csrf || "" };
}
async function companyId(admin, worker, name) {
  const listed = await call(worker, "/api/platform/accounts", { session: admin });
  return listed.data.accounts.find((x) => x.name === name);
}
async function addCompletedRides(persistTo, cid, n) {
  const now = Date.now();
  const clientId = "c1e00000-0000-4000-8000-" + cid.slice(-12);
  const rows = [];
  for (let i = 0; i < n; i++) rows.push(`('${crypto.randomUUID()}', '${cid}', '${clientId}', '2026-11-10', '08:00', 'Hotel', 'Airport', 1, '', 4000, '', 'completed', 'unpaid', ${now}, ${now}, 'Completed', 'none')`);
  await sql(persistTo, `INSERT OR IGNORE INTO clients (id, company_id, name, phone, email, notes, created_at, updated_at) VALUES ('${clientId}', '${cid}', 'Sample Rider', '', '', '', ${now}, ${now});
    INSERT INTO rides (id, company_id, client_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, progress, approval) VALUES ${rows.join(",")};`);
  return clientId;
}
const newRide = (clientId) => ({ clientId, date: "2026-12-20", time: "10:00", pickup: "A Street", dropoff: "B Street", passengers: 1, fare: "90" });

test("free account: switch on keeps a past-limit manual trial open and nothing ends; off resumes normal rules", { timeout: 300000 }, async (t) => {
  const { worker, persistTo } = await boot(t);
  const admin = await platformAdmin(worker, persistTo);
  const o = await owner(worker, "free-owner@example.test", "Free Sample Limo");
  const co = await companyId(admin, worker, "Free Sample Limo");
  assert.equal(co.billingExempt, false);
  assert.equal(co.billing.exempt, false);
  const clientId = await addCompletedRides(persistTo, co.id, 16);   // already past the 15-ride limit, not yet evaluated

  // Guards: owners and signed-out callers cannot use the route; admin needs CSRF and a boolean.
  const url = `/api/platform/companies/${co.id}/billing-exempt`;
  assert.equal((await call(worker, url, { method: "POST", session: o.session, body: { exempt: true } })).status, 404);
  assert.equal((await call(worker, url, { method: "POST", body: { exempt: true } })).status, 404, "signed-out callers get the same 404 as any non-admin");
  assert.equal((await call(worker, url, { method: "POST", session: admin, csrf: false, body: { exempt: true } })).status, 403);
  assert.equal((await call(worker, url, { method: "POST", session: admin, body: { exempt: "yes" } })).status, 400);
  assert.equal((await call(worker, `/api/platform/companies/${crypto.randomUUID()}/billing-exempt`, { method: "POST", session: admin, body: { exempt: true } })).status, 404);

  // ON.
  const on = await call(worker, url, { method: "POST", session: admin, body: { exempt: true } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal(on.data.exempt, true);
  assert.equal(on.data.changed, true);
  assert.equal(on.data.billing.exempt, true);
  assert.equal(on.data.trial.state, "free");
  assert.equal(on.data.trial.open, true);
  assert.equal(on.data.trial.free, true);
  const again = await call(worker, url, { method: "POST", session: admin, body: { exempt: true } });
  assert.equal(again.data.changed, false, "turning on twice is a no-op");
  const listed = await companyId(admin, worker, "Free Sample Limo");
  assert.equal(listed.billingExempt, true);
  assert.equal(listed.billing.exempt, true);
  assert.ok(listed.billing.exemptAt > 0);

  // Public booking page and owner booking stay open; the stored trial never gets marked ended.
  const pub = await call(worker, `/api/public/book/${o.slug}`);
  assert.equal(pub.data.open, true);
  const ownerTrial = await call(worker, "/api/trial", { session: o.session });
  assert.equal(ownerTrial.data.trial.state, "free");
  assert.equal(ownerTrial.data.banner, null, "no trial banner for a free account");
  assert.equal((await call(worker, "/api/rides", { method: "POST", session: o.session, body: newRide(clientId) })).status, 201);
  const mid = (await sql(persistTo, `SELECT trial_status, trial_end_reason, trial_ended_at, trial_ride_limit, billing_exempt FROM companies WHERE id = '${co.id}'`, true))[0];
  assert.equal(mid.trial_status, "trial");
  assert.equal(mid.trial_ride_limit, 15, "trial columns untouched while free");
  assert.equal(mid.trial_ended_at, null);
  assert.equal(mid.billing_exempt, 1);

  // Admin trial controls and move-back are refused while free; subscription, setup fee and texting are refused.
  const add = await call(worker, `/api/platform/companies/${co.id}/trial`, { method: "POST", session: admin, body: { addRides: 5 } });
  assert.equal(add.status, 400);
  assert.match(add.data.error, /free account/i);
  const endIt = await call(worker, `/api/platform/companies/${co.id}/trial`, { method: "POST", session: admin, body: { status: "ended" } });
  assert.equal(endIt.status, 400);
  assert.equal((await call(worker, `/api/platform/companies/${co.id}/trial`, { method: "POST", session: admin, body: { moveBack: true } })).status, 409);
  const sub = await call(worker, `/api/platform/companies/${co.id}/subscription`, { method: "POST", session: admin, body: { setupFee: "charge" } });
  assert.equal(sub.status, 409);
  assert.match(sub.data.error, /free account/i);
  const fee = await call(worker, `/api/platform/companies/${co.id}/setup-fee`, { method: "POST", session: admin, body: { setupFee: "charge" } });
  assert.equal(fee.status, 409);
  const sms = await call(worker, `/api/platform/companies/${co.id}/sms`, { method: "POST", session: admin, body: { enabled: true } });
  assert.equal(sms.status, 409);
  const ob = await call(worker, "/api/billing", { session: o.session });
  assert.equal(ob.data.billing.free, true);
  const trials = await call(worker, "/api/platform/trials", { session: admin });
  const view = trials.data.companies.find((c) => c.id === co.id);
  assert.equal(view.billingExempt, true);
  assert.equal(view.trial.free, true);
  assert.equal(trials.data.trials.onTrial, 1, "only the placeholder admin company is on a trial; the free account is not counted");

  // Audit: one entry per real change.
  const audit = await call(worker, "/api/platform/audit", { session: admin });
  assert.equal(audit.data.audit.filter((a) => a.action === "billing.free_on").length, 1);

  // OFF: normal rules resume from the stored state. The past-limit manual trial ends and booking pauses.
  const off = await call(worker, url, { method: "POST", session: admin, body: { exempt: false } });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.changed, true);
  assert.equal(off.data.trial.state, "ended");
  assert.equal(off.data.trial.open, false);
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, false);
  assert.equal((await call(worker, "/api/rides", { method: "POST", session: o.session, body: newRide(clientId) })).status, 403);
  const after = (await sql(persistTo, `SELECT trial_status, trial_end_reason, billing_exempt FROM companies WHERE id = '${co.id}'`, true))[0];
  assert.equal(after.trial_status, "ended");
  assert.equal(after.trial_end_reason, "rides");
  assert.equal(after.billing_exempt, 0);
  const audit2 = await call(worker, "/api/platform/audit", { session: admin });
  assert.equal(audit2.data.audit.filter((a) => a.action === "billing.free_off").length, 1);
  // The admin can then add rides as usual.
  const addBack = await call(worker, `/api/platform/companies/${co.id}/trial`, { method: "POST", session: admin, body: { addRides: 10 } });
  assert.equal(addBack.status, 200, JSON.stringify(addBack.data));
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, true);
});

test("free account: billing lock never applies; a canceled, locked company is rescued by the switch", { timeout: 300000 }, async (t) => {
  const { worker, persistTo } = await boot(t);
  const admin = await platformAdmin(worker, persistTo);
  const o = await owner(worker, "locked-owner@example.test", "Locked Sample Cars");
  const co = await companyId(admin, worker, "Locked Sample Cars");
  const longAgo = Date.now() - 40 * 24 * 3600 * 1000;
  // Canceled subscription whose paid period ended: normal rules lock it.
  await sql(persistTo, `UPDATE companies SET stripe_subscription_id = 'sub_old_canceled', stripe_customer_id = 'cus_old', billing_status = 'canceled', billing_paid_through = ${longAgo}, billing_last_paid_at = ${longAgo - 86400000}, trial_status = 'active' WHERE id = '${co.id}'`);
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, false, "locked before the switch");
  assert.equal((await companyId(admin, worker, "Locked Sample Cars")).billing.access.state, "locked");
  const lockedRides = await call(worker, "/api/rides", { session: o.session });

  // A canceled subscription does not block the switch; enabling it unlocks, and nothing calls Stripe.
  const on = await call(worker, `/api/platform/companies/${co.id}/billing-exempt`, { method: "POST", session: admin, body: { exempt: true } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, true);
  const acct = await companyId(admin, worker, "Locked Sample Cars");
  assert.equal(acct.billing.access.state, "none");
  assert.equal(acct.billing.access.locked, false);
  const freeRides = await call(worker, "/api/rides", { session: o.session });
  assert.equal(freeRides.status, 200, "owner works again");
  assert.notEqual(lockedRides.status, 200, "owner was locked out before the switch");
  const me = await call(worker, "/api/me", { session: o.session });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.notEqual(me.data.access && me.data.access.locked, true);

  // Off again: back to the lock (normal rules, from the stored subscription state).
  await call(worker, `/api/platform/companies/${co.id}/billing-exempt`, { method: "POST", session: admin, body: { exempt: false } });
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, false);
});

test("free account: a company with a live Stripe subscription cannot be switched on and is never touched", { timeout: 300000 }, async (t) => {
  const { worker, mock, persistTo } = await boot(t);
  const admin = await platformAdmin(worker, persistTo);
  await owner(worker, "paying-owner@example.test", "Paying Sample Limo");
  const co = await companyId(admin, worker, "Paying Sample Limo");
  await sql(persistTo, `UPDATE companies SET stripe_subscription_id = 'sub_live_1', stripe_customer_id = 'cus_live_1', billing_status = 'active', billing_paid_through = ${Date.now() + 20 * 86400000}, billing_last_paid_at = ${Date.now()}, trial_status = 'active' WHERE id = '${co.id}'`);
  const before = mock.hits.length;
  const res = await call(worker, `/api/platform/companies/${co.id}/billing-exempt`, { method: "POST", session: admin, body: { exempt: true } });
  assert.equal(res.status, 409, JSON.stringify(res.data));
  assert.match(res.data.error, /live Stripe subscription/);
  assert.match(res.data.error, /does not cancel/);
  const row = (await sql(persistTo, `SELECT billing_exempt, stripe_subscription_id, billing_status FROM companies WHERE id = '${co.id}'`, true))[0];
  assert.equal(row.billing_exempt, 0);
  assert.equal(row.stripe_subscription_id, "sub_live_1");
  assert.equal(row.billing_status, "active");
  const stripeCalls = mock.hits.slice(before).filter((h) => h.method !== "GET");
  assert.deepEqual(stripeCalls, [], "no Stripe write calls");
  const audit = await call(worker, "/api/platform/audit", { session: admin });
  assert.equal(audit.data.audit.filter((a) => a.action.startsWith("billing.free")).length, 0, "refused changes are not logged as changes");
});

test("free account: an auto-converting trial never converts while free, and converts normally after the switch is off", { timeout: 300000 }, async (t) => {
  const { worker, mock, persistTo } = await boot(t);
  const signup = await call(worker, "/api/signup", { method: "POST", body: {
    companyName: "Auto Sample Cars", ownerName: "Ada Owner", email: "ada-free@example.test", password: PASS,
    bookingSlug: "auto-sample-cars", ownerPhone: "404-555-0100", termsAccepted: true, slugPermanentConfirmed: true, saasNoticeAccepted: true,
  } });
  assert.equal(signup.status, 201, JSON.stringify(signup.data));
  const done = await call(worker, "/api/signup/complete", { method: "POST", body: { sessionId: "cs_test_signupsession1" } });
  assert.equal(done.status, 201, JSON.stringify(done.data));
  const session = { cookie: done.cookie, csrf: done.data.csrf };
  const row = (await sql(persistTo, "SELECT id FROM companies WHERE name = 'Auto Sample Cars'", true))[0];
  // New signups start paid; make this one a trial that already existed before that change.
  await sql(persistTo, legacyTrialSql(`id = '${row.id}'`));
  await addCompletedRides(persistTo, row.id, 16);
  // Defense in depth: even if the flag is set directly in D1 on a company that still has a subscription, no conversion.
  await sql(persistTo, `UPDATE companies SET billing_exempt = 1, billing_exempt_at = ${Date.now()} WHERE id = '${row.id}'`);
  const hits = () => mock.hits.filter((h) => h.method === "POST" && h.path === "/v1/subscriptions/sub_signup" && /trial_end=now/.test(h.body)).length;
  for (let i = 0; i < 3; i++) {
    const tr = await call(worker, "/api/trial", { session });
    assert.equal(tr.data.trial.state, "free");
    assert.equal(tr.data.trial.open, true);
  }
  assert.equal(hits(), 0, "no conversion while free");
  assert.equal((await sql(persistTo, `SELECT trial_converted_at FROM companies WHERE id = '${row.id}'`, true))[0].trial_converted_at, null);
  // Switch off: the stored state converts on the next check, exactly as it would have.
  await sql(persistTo, `UPDATE companies SET billing_exempt = 0 WHERE id = '${row.id}'`);
  const tr = await call(worker, "/api/trial", { session });
  assert.equal(tr.data.trial.state, "converted");
  assert.equal(hits(), 1);
});

test("without migration 0024 nothing breaks: everyone reads as not free and the switch says a database update is needed", { timeout: 300000 }, async (t) => {
  const { worker, persistTo } = await boot(t, { skipMigration0024: true });
  const admin = await platformAdmin(worker, persistTo);
  const o = await owner(worker, "nomig-owner@example.test", "No Migration Cars");
  const listed = await call(worker, "/api/platform/accounts", { session: admin });
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  const co = listed.data.accounts.find((x) => x.name === "No Migration Cars");
  assert.equal(co.billingExempt, false);
  assert.equal(co.billing.exempt, false);
  assert.equal((await call(worker, `/api/public/book/${o.slug}`)).data.open, true);
  assert.equal((await call(worker, "/api/trial", { session: o.session })).status, 200);
  assert.equal((await call(worker, "/api/platform/trials", { session: admin })).status, 200);
  const res = await call(worker, `/api/platform/companies/${co.id}/billing-exempt`, { method: "POST", session: admin, body: { exempt: true } });
  assert.equal(res.status, 503);
  assert.match(res.data.error, /0024_billing_exempt/);
});
