// Assisted booking add-on, end to end on a local Worker with a mocked Stripe (test mode). Synthetic data only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { signForTest } from "../app/stripe_webhook.js";

const ADMIN = "test-admin-token";
const ROOT = new URL("..", import.meta.url).pathname;
const PLATFORM_EMAIL = "platform@example.test";
const WEBHOOK_SECRET = "whsec_ab_test";
const PRICE = "price_assisted12345";
const CHAT = "https://chat.example.test";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session, csrf = true } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (csrf && session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
function run(args) {
  const out = [];
  return new Promise((resolve, reject) => {
    const child = spawn("npx", args, { cwd: ROOT, env: { ...process.env, CI: "1" } });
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
async function adminInvite(worker, email, companyName) {
  const response = await worker.fetch("http://127.0.0.1/api/admin/invites", { method: "POST", headers: { "x-nudge-client": "1", "content-type": "application/json", authorization: `Bearer ${ADMIN}` }, body: JSON.stringify({ email, companyName, accountKind: "fleet" }) });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  return { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
}

function startStripeMock() {
  const hits = [];
  const st = { items: [] };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const body = decodeURIComponent(Buffer.concat(chunks).toString()).replace(/\+/g, " ");
      hits.push({ method: req.method, path: url.pathname, body, query: decodeURIComponent(url.search) });
      const send = (obj, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      const p = url.pathname;
      if (p === "/v1/subscriptions/sub_ab" && req.method === "GET") return send({ id: "sub_ab", object: "subscription", livemode: false, status: "active", customer: "cus_ab", items: { data: st.items } });
      if (p === "/v1/subscription_items" && req.method === "POST") {
        const item = { id: "si_ab", object: "subscription_item", livemode: false, price: { id: PRICE } };
        st.items = [item];
        return send(item);
      }
      if (p === "/v1/subscription_items/si_ab" && req.method === "DELETE") { st.items = []; return send({ id: "si_ab", deleted: true }); }
      return send({ error: { message: "mock: no route " + req.method + " " + p } }, 404);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ hits, st, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((d) => server.close(() => d())) })));
}
async function postWebhook(worker, id, lines) {
  const event = { id, type: "invoice.paid", livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: "in_" + id, object: "invoice", customer: "cus_ab", subscription: "sub_ab", amount_paid: 1000, lines: { data: lines } } } };
  const body = JSON.stringify(event);
  const header = await signForTest(body, WEBHOOK_SECRET, Math.floor(Date.now() / 1000));
  const response = await worker.fetch("http://127.0.0.1/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body });
  return { status: response.status, data: await response.json() };
}

test("assisted booking: off by default, server-enforced paid gate, grants, lapse, off", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-assisted-"));
  const mock = await startStripeMock();
  let worker;
  const common = { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ...common, NUDGE_CHAT_URL: CHAT, ASSISTED_BOOKING_PRICE_ID: PRICE },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const platform = await adminInvite(worker, PLATFORM_EMAIL, "Platform Holder");
    await sql(persistTo, `UPDATE users SET platform_admin = 1 WHERE email = '${PLATFORM_EMAIL}';`);
    const owner = await adminInvite(worker, "client@example.test", "Client Fleet");
    const co = (await sql(persistTo, "SELECT id, booking_slug FROM companies WHERE name = 'Client Fleet'", true))[0];
    const id = co.id;
    const flags = async () => (await sql(persistTo, `SELECT assisted_booking_enabled AS e, assisted_booking_grant AS g, assisted_booking_paid_through AS t, assisted_booking_item_id AS i FROM companies WHERE id = '${id}'`, true))[0];
    const book = () => call(worker, "/api/public/book/" + co.booking_slug);
    const days = (n) => Math.floor((Date.now() + n * 86400000) / 1000);

    // Ships off: no assistant on the public page, owner sees it unpaid.
    assert.equal((await book()).data.assistedBooking, undefined);
    let view = await call(worker, "/api/assisted-booking", { session: owner });
    assert.equal(view.status, 200, JSON.stringify(view.data));
    assert.equal(view.data.assisted.available, true);
    assert.equal(view.data.assisted.enabled, false);
    assert.equal(view.data.assisted.canEnable, false);
    assert.match(view.data.assisted.priceText, /\$10/);
    assert.equal((await call(worker, "/api/assisted-booking")).status, 401);
    assert.equal((await call(worker, "/api/assisted-booking", { session: platform })).status >= 400, true);

    // Not paying at all: the server refuses, whatever the browser sends.
    let tryOn = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } });
    assert.equal(tryOn.status, 403, JSON.stringify(tryOn.data));
    assert.match(tryOn.data.error, /paid for/);
    assert.equal((await flags()).e, 0);
    const forged = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true, assisted_booking_paid_through: days(30), grant: "comped", paid: true } });
    assert.equal(forged.status, 403, "extra fields grant nothing");
    assert.equal((await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: "yes" } })).status, 400);
    assert.equal((await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: {}, csrf: false })).status, 403);
    // Owners cannot reach the platform route.
    const ownerGrant = await call(worker, `/api/platform/companies/${id}/assisted-booking`, { method: "POST", session: owner, body: { grant: "comped" } });
    assert.equal(ownerGrant.status, 404);
    assert.equal((await flags()).g, "none");

    // Paying Nudge customer: enabling is the moment they are charged. The item is added (always_invoice, the configured
    // price) and the add-on stays pending until that invoice is paid. Nothing was added before this.
    await sql(persistTo, `UPDATE companies SET stripe_customer_id = 'cus_ab', stripe_subscription_id = 'sub_ab', billing_status = 'active' WHERE id = '${id}'`);
    assert.equal(mock.hits.filter((h) => h.path === "/v1/subscription_items").length, 0);
    tryOn = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } });
    assert.equal(tryOn.status, 200, JSON.stringify(tryOn.data));
    assert.equal(tryOn.data.assisted.pending, true);
    assert.equal(tryOn.data.assisted.enabled, false, "not on until paid");
    const post = mock.hits.find((h) => h.method === "POST" && h.path === "/v1/subscription_items");
    assert.match(post.body, new RegExp(`(^|&)price=${PRICE}(&|$)`));
    assert.match(post.body, /proration_behavior=always_invoice/);
    assert.match(post.body, /subscription=sub_ab/);
    assert.equal((await flags()).i, "si_ab");
    assert.equal((await book()).data.assistedBooking, undefined, "pending is not live");
    const again = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } });
    assert.equal(again.status, 200);
    assert.equal(mock.hits.filter((h) => h.method === "POST" && h.path === "/v1/subscription_items").length, 1, "no second charge");

    // An invoice that does not carry the add-on price does not unlock it.
    let hook = await postWebhook(worker, "evt_base", [{ price: { id: "price_base_plan" }, period: { end: days(30) } }]);
    assert.equal(hook.status, 200, JSON.stringify(hook.data));
    assert.equal((await flags()).t, null);
    assert.equal((await book()).data.assistedBooking, undefined);

    // The add-on invoice is paid: now the owner can switch it on, and only then does the public page get it.
    hook = await postWebhook(worker, "evt_addon", [{ price: { id: PRICE }, period: { end: days(30) } }]);
    assert.equal(hook.status, 200, JSON.stringify(hook.data));
    assert.ok((await flags()).t > Date.now());
    view = await call(worker, "/api/assisted-booking", { session: owner });
    assert.equal(view.data.assisted.enabled, true, "the owner asked for it, so it goes live when paid");
    assert.equal(view.data.assisted.pending, false);
    const on = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.equal(on.data.assisted.enabled, true);
    let pub = (await book()).data.assistedBooking;
    assert.deepEqual(pub, { enabled: true, chatUrl: CHAT + "/api/chat", config: { v: 1, serviceArea: "", fareNote: "" } });

    // Wording: saved, sanitized, shown to the page; does not change the switch.
    const bad = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { config: { serviceArea: "x".repeat(300) } } });
    assert.equal(bad.status, 400);
    const saved = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { config: { serviceArea: "Atlanta metro", fareNote: "We confirm your fare after you send the request." } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    pub = (await book()).data.assistedBooking;
    assert.equal(pub.config.serviceArea, "Atlanta metro");
    assert.equal((await flags()).e, 1);
    const settings = await call(worker, "/api/booking-settings", { session: owner });
    assert.equal(settings.status, 200, JSON.stringify(settings.data));

    // Lapse: the paid period ends, the page drops the assistant on its own, and the owner view reads off.
    await sql(persistTo, `UPDATE companies SET assisted_booking_paid_through = ${Date.now() - 1000} WHERE id = '${id}'`);
    assert.equal((await book()).data.assistedBooking, undefined);
    view = await call(worker, "/api/assisted-booking", { session: owner });
    assert.equal(view.data.assisted.enabled, false);
    assert.equal(view.data.assisted.paid, false);
    // Subscription canceled also drops it.
    await sql(persistTo, `UPDATE companies SET assisted_booking_paid_through = ${Date.now() + 86400000}, billing_status = 'canceled' WHERE id = '${id}'`);
    assert.equal((await book()).data.assistedBooking, undefined);
    await sql(persistTo, `UPDATE companies SET billing_status = 'active' WHERE id = '${id}'`);
    assert.ok((await book()).data.assistedBooking, "paid again, still switched on");

    // Owner turns it off: the Stripe item is removed (no proration), nothing refunded, page drops it.
    const off = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.match(off.data.note, /will not renew/);
    assert.ok(mock.hits.some((h) => h.method === "DELETE" && h.path === "/v1/subscription_items/si_ab" && /proration_behavior=none/.test(h.body + h.query)));
    const after = await flags();
    assert.equal(after.e, 0);
    assert.equal(after.i, null);
    assert.equal((await book()).data.assistedBooking, undefined);

    // Platform grants: paid needs a future date, comped does not, and Stripe items are refused for grants.
    const p = (body) => call(worker, `/api/platform/companies/${id}/assisted-booking`, { method: "POST", session: platform, body });
    await sql(persistTo, `UPDATE companies SET assisted_booking_paid_through = NULL WHERE id = '${id}'`);
    assert.equal((await p({})).status, 400);
    assert.equal((await p({ grant: "free" })).status, 400);
    assert.equal((await p({ grant: "paid" })).status, 400, "paid with no date");
    assert.equal((await p({ grant: "paid", paidThrough: "2020-01-01" })).status, 400, "paid with a past date");
    assert.equal((await p({ grant: "paid", paidThrough: "not a date" })).status, 400);
    const grantPaid = await p({ grant: "paid", paidThrough: new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10) });
    assert.equal(grantPaid.status, 200, JSON.stringify(grantPaid.data));
    assert.equal(grantPaid.data.assisted.paid, true);
    assert.equal(grantPaid.data.assisted.grant, "paid");
    assert.equal((await p({ stripeItem: "add" })).status, 409, "grants are billed outside Stripe");
    // Grant works even when the base subscription is not a paying Stripe one.
    await sql(persistTo, `UPDATE companies SET billing_status = 'canceled' WHERE id = '${id}'`);
    assert.equal((await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } })).status, 200);
    assert.ok((await book()).data.assistedBooking);
    // Comped, open-ended.
    const comped = await p({ grant: "comped", paidThrough: null });
    assert.equal(comped.status, 200, JSON.stringify(comped.data));
    assert.equal(comped.data.assisted.paid, true);
    // Taking the grant away switches it off server-side.
    const revoked = await p({ grant: "none", paidThrough: null });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.data));
    assert.equal((await flags()).e, 0);
    assert.equal((await book()).data.assistedBooking, undefined);
    const audits = await sql(persistTo, "SELECT action FROM admin_audit WHERE action LIKE 'assisted.%'", true);
    assert.ok(audits.some((a) => a.action === "assisted.on") && audits.some((a) => a.action === "assisted.billing") && audits.some((a) => a.action === "assisted.off"));
  } finally {
    if (worker) await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("assisted booking cannot be turned on until the chat Worker is configured, and price id is required to add the item", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-assisted2-"));
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const platform = await adminInvite(worker, PLATFORM_EMAIL, "Platform Holder");
    await sql(persistTo, `UPDATE users SET platform_admin = 1 WHERE email = '${PLATFORM_EMAIL}';`);
    const owner = await adminInvite(worker, "client2@example.test", "Second Fleet");
    const id = (await sql(persistTo, "SELECT id FROM companies WHERE name = 'Second Fleet'", true))[0].id;
    const view = await call(worker, "/api/assisted-booking", { session: owner });
    assert.equal(view.data.assisted.available, false);
    const comp = await call(worker, `/api/platform/companies/${id}/assisted-booking`, { method: "POST", session: platform, body: { grant: "comped" } });
    assert.equal(comp.status, 200, JSON.stringify(comp.data));
    const on = await call(worker, "/api/assisted-booking", { method: "PUT", session: owner, body: { enabled: true } });
    assert.equal(on.status, 409, "paid but no chat Worker configured");
    await sql(persistTo, `UPDATE companies SET stripe_customer_id = 'cus_x', stripe_subscription_id = 'sub_x', billing_status = 'active', assisted_booking_grant = 'none' WHERE id = '${id}'`);
    const noPrice = await call(worker, `/api/platform/companies/${id}/assisted-booking`, { method: "POST", session: platform, body: { stripeItem: "add" } });
    assert.equal(noPrice.status, 409);
    assert.match(noPrice.data.error, /ASSISTED_BOOKING_PRICE_ID/);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
