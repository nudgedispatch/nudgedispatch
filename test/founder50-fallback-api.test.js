// Expired FOUNDER50 setup-fee fallback: end to end on a local Worker with a mocked Stripe (test mode).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { readFileSync } from "node:fs";

const ADMIN = "test-admin-token";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PLATFORM_EMAIL = "platform@example.test";

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session, admin = false, csrf = true } = {}) {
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
async function openOwner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  return { cookie: accepted.cookie, csrf: accepted.data.csrf || "" };
}

// Minimal stateful Stripe (test mode). Records every request; never talks to Stripe.
function startStripeMock() {
  const hits = [];
  const st = {
    customerPm: null,
    subPm: null,
    invoice: { id: "in_first", object: "invoice", livemode: false, status: "open", amount_due: 5900, currency: "usd", hosted_invoice_url: "https://invoice.stripe.com/i/acct_x/test_first" },
    betaCoversSms: false,
    payStatus: "paid",
    missing: [],
    subSeq: 0,
  };
  const card = (id, last4) => ({ id, object: "payment_method", livemode: false, type: "card", card: { brand: "visa", display_brand: "visa", last4, exp_month: 4, exp_year: 2030, fingerprint: "fp_x" } });
  const PRODUCTS = { nudge_setup_small: "prod_setup_small", nudge_sms_setup: "prod_sms_setup" };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const body = decodeURIComponent(Buffer.concat(chunks).toString()).replace(/\+/g, " ");
      const query = decodeURIComponent(url.search);
      hits.push({ method: req.method, path: url.pathname, query, body });
      const send = (obj, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      const p = url.pathname;
      if (p === "/v1/prices") {
        const keys = [...url.searchParams.entries()].filter(([k]) => k.startsWith("lookup_keys")).map(([, v]) => v);
        return send({ object: "list", data: keys.map((k) => ({ id: "price_" + k, object: "price", livemode: false, lookup_key: k, product: PRODUCTS[k] || "prod_" + k })) });
      }
      if (p === "/v1/promotion_codes") {
        const code = url.searchParams.get("code");
        if (st.missing && st.missing.includes(code)) return send({ object: "list", data: [] });
        if (code === "FREESETUP") return send({ object: "list", data: [{ id: "promo_free", object: "promotion_code", livemode: false, code, promotion: { type: "coupon", coupon: "cpn_free" } }] });
        if (code === "FOUNDER50") return send({ object: "list", data: [{ id: "promo_founder", object: "promotion_code", livemode: false, code, promotion: { type: "coupon", coupon: "cpn_founder" } }] });
        return send({ object: "list", data: [] });
      }
      if (p === "/v1/coupons/cpn_free") return send({ id: "cpn_free", object: "coupon", livemode: false, percent_off: 100, applies_to: { products: ["prod_setup_small", "prod_sms_setup"] } });
      if (p === "/v1/coupons/cpn_founder") return send({ id: "cpn_founder", object: "coupon", livemode: false, percent_off: 50, applies_to: { products: ["prod_setup_small", ...(st.betaCoversSms ? ["prod_sms_setup"] : [])] } });
      if (p === "/v1/customers" && req.method === "POST") { st.subSeq += 1; return send({ id: "cus_" + st.subSeq, object: "customer", livemode: false }); }
      if (p === "/v1/subscriptions" && req.method === "POST") return send({ id: "sub_" + st.subSeq, object: "subscription", livemode: false, status: "incomplete", latest_invoice: st.invoice });
      if (p === "/v1/subscriptions/sub_pm" && req.method === "GET") {
        return send({ id: "sub_pm", object: "subscription", livemode: false, status: st.invoice.status === "open" ? "incomplete" : "active", customer: "cus_pm", items: { data: [] }, default_payment_method: st.subPm ? card(st.subPm, "4242") : null, latest_invoice: st.invoice });
      }
      if (p === "/v1/subscriptions/sub_pm" && req.method === "POST") { st.subPm = /default_payment_method=(pm_\w+)/.exec(body)?.[1] || st.subPm; return send({ id: "sub_pm", object: "subscription", livemode: false, status: "incomplete" }); }
      if (p === "/v1/customers/cus_pm" && req.method === "GET") return send({ id: "cus_pm", object: "customer", livemode: false, invoice_settings: { default_payment_method: st.customerPm ? card(st.customerPm, "4242") : null } });
      if (p === "/v1/customers/cus_pm" && req.method === "POST") { st.customerPm = /invoice_settings\[default_payment_method\]=(pm_\w+)/.exec(body)?.[1] || st.customerPm; return send({ id: "cus_pm", object: "customer", livemode: false }); }
      if (p === "/v1/checkout/sessions" && req.method === "POST") return send({ id: "cs_test_abcdefghijkl", object: "checkout.session", livemode: false, url: "https://checkout.stripe.com/c/pay/cs_test_abcdefghijkl" });
      const cs = /^\/v1\/checkout\/sessions\/(cs_test_\w+)$/.exec(p);
      if (cs) {
        const other = cs[1].includes("other");
        const pm = cs[1].includes("link") ? { id: "pm_link", object: "payment_method", livemode: false, type: "link", link: { email: "x@example.test" } } : card("pm_new", "4242");
        return send({ id: cs[1], object: "checkout.session", livemode: false, mode: "setup", status: "complete", customer: other ? "cus_someone_else" : "cus_pm", setup_intent: { id: "seti_1", object: "setup_intent", livemode: false, status: "succeeded", payment_method: pm } });
      }
      if (/^\/v1\/payment_methods\/pm_\w+\/detach$/.test(p)) { st.detached = (st.detached || []).concat(p.split("/")[3]); return send({ id: p.split("/")[3], object: "payment_method", livemode: false }); }
      if (p === "/v1/invoices/in_first/pay") { st.invoice = { ...st.invoice, status: st.payStatus, amount_paid: st.payStatus === "paid" ? 5900 : 0 }; return send(st.invoice); }
      if (p === "/v1/subscription_items" && req.method === "POST") return send({ id: "si_" + hits.length, object: "subscription_item", livemode: false });
      if (p === "/v1/invoiceitems" && req.method === "POST") return send({ id: "ii_1", object: "invoiceitem", livemode: false });
      return send({ error: { message: "mock: no route " + req.method + " " + p } }, 404);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ hits, st, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((d) => server.close(() => d())) })));
}


// Expired/missing FOUNDER50 falls through to the standard setup fee with a notice; active FOUNDER50 and FREESETUP are unchanged.
test("expired FOUNDER50 falls through to the standard setup fee with a notice (mocked Stripe test mode)", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-founder50-fallback-"));
  const mock = await startStripeMock();
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const platform = await openOwner(worker, PLATFORM_EMAIL, "Platform Holder");
    await sql(persistTo, "UPDATE users SET platform_admin = 1 WHERE email = '" + PLATFORM_EMAIL + "';");
    const ids = {};
    for (const name of ["Expired Founder", "Active Founder", "Missing Free"]) {
      await openOwner(worker, name.toLowerCase().replace(/ /g, ".") + "@example.test", name);
      ids[name] = (await sql(persistTo, "SELECT id FROM companies WHERE name = '" + name + "'", true))[0].id;
    }
    const lastSubPost = () => mock.hits.filter((h) => h.path === "/v1/subscriptions" && h.method === "POST").pop();
    const subPosts = () => mock.hits.filter((h) => h.path === "/v1/subscriptions" && h.method === "POST").length;
    const start = (name, setupFee) => call(worker, "/api/platform/companies/" + ids[name] + "/subscription", { method: "POST", session: platform, body: { setupFee } });
    const subId = async (name) => (await sql(persistTo, "SELECT stripe_subscription_id FROM companies WHERE id = '" + ids[name] + "'", true))[0].stripe_subscription_id || "";

    // 1. FOUNDER50 expired/inactive in Stripe: no 409, subscription starts at the standard setup fee, notice returned.
    mock.st.missing = ["FOUNDER50"];
    const expired = await start("Expired Founder", "beta");
    assert.equal(expired.status, 201, JSON.stringify(expired.data));
    assert.equal(expired.data.ok, true);
    assert.equal(expired.data.setupFee, "beta");
    assert.equal(expired.data.notice, "FOUNDER50 is expired or no longer active in Stripe, so the standard setup fee was applied.");
    const expiredSub = lastSubPost();
    assert.match(expiredSub.body, /add_invoice_items\[0\]\[price\]=price_nudge_setup_/);
    assert.doesNotMatch(expiredSub.body, /discounts|promotion_code/, "no promotion code is sent to Stripe");
    assert.ok(await subId("Expired Founder"), "subscription was stored");

    // 2. Active FOUNDER50 still applies the promotion code and returns no notice.
    mock.st.missing = [];
    const active = await start("Active Founder", "beta");
    assert.equal(active.status, 201, JSON.stringify(active.data));
    assert.equal("notice" in active.data, false);
    assert.match(lastSubPost().body, /add_invoice_items\[0\]\[discounts\]\[0\]\[promotion_code\]=promo_founder/);

    // 3. Missing FREESETUP still returns 409 and creates no subscription.
    mock.st.missing = ["FREESETUP"];
    const before = subPosts();
    const free = await start("Missing Free", "free");
    assert.equal(free.status, 409, JSON.stringify(free.data));
    assert.match(free.data.error, /Promotion code FREESETUP was not found in Stripe test mode\./);
    assert.equal(subPosts(), before);
    assert.equal(await subId("Missing Free"), "");
  } finally {
    if (worker) await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});

// Platform-admin UI shows the notice under the "subscription started" message.
test("admin UI renders the subscription notice from the start-subscription response", () => {
  const client = readFileSync(new URL("../app/client-app.txt", import.meta.url), "utf8");
  const i = client.indexOf('if (button.dataset.act === "billing-start")');
  assert.ok(i > 0);
  const block = client.slice(i, client.indexOf("return;", client.indexOf("msg.innerHTML = word", i)));
  assert.match(block, /if \(result\.data\.notice\) msg\.innerHTML \+= .*billing-notice.*esc\(result\.data\.notice\)/);
});
