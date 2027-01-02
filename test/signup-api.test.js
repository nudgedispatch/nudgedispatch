import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { signForTest } from "../app/stripe_webhook.js";
import { LOOKUP } from "../app/billing.js";
import { startTrialStripeMock } from "./fixtures/stripe-trial-mock.js";

const ROOT = new URL("..", import.meta.url).pathname;
const WEBHOOK_SECRET = "whsec_signup_test";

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
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || ""), location: response.headers.get("location") || "" };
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

const startStripeMock = startTrialStripeMock;

async function postWebhook(worker, event) {
  const body = JSON.stringify(event);
  const header = await signForTest(body, WEBHOOK_SECRET, Math.floor(Date.now() / 1000));
  const response = await worker.fetch("http://127.0.0.1/api/stripe/webhook", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": header }, body });
  const data = JSON.parse(await response.text());
  return { status: response.status, data };
}

const signupBody = {
  companyName: "Peach State Cars",
  ownerName: "Ada Owner",
  email: "ada@example.test",
  password: "sample-owner-pass",
  bookingSlug: "peach-state-cars",
  ownerPhone: "404-555-0100",
  termsAccepted: true,
  slugPermanentConfirmed: true, saasNoticeAccepted: true,
  themeColor: "#0f1c2e",
  logoDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
};

test("self-serve signup: card saved, paid Solo from day one (no trial), no setup fee, no SMS, permanent slug, fulfillment", async (t) => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-signup-"));
  const mock = await startStripeMock();
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { SMS_MODE: "off", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_CARD_PAYMENT_CONFIGURATION: "pmc_cardonlytest1" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });

    const page = await worker.fetch("http://127.0.0.1/signup");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Create your account/);
    assert.match(html, /\/signup\.js/);

    const cfg = await call(worker, "/api/signup/config");
    assert.equal(cfg.status, 200, JSON.stringify(cfg.data));
    assert.equal(cfg.data.plan, "solo");
    assert.equal(cfg.data.smsAllowed, false);
    assert.equal(cfg.data.setupWaived, true);
    assert.match(cfg.data.selfSetupLabel, /no setup fee/);
    assert.equal(cfg.data.trial, false);
    assert.equal(cfg.data.trialRides, undefined);
    assert.equal(cfg.data.dueToday, "$39");
    assert.match(cfg.data.assistedSetupText, /\$299 one-time assisted setup/);
    assert.match(cfg.data.assistedSetupMailto, /^mailto:nudgedispatch@gmail\.com\?subject=/);
    assert.match(cfg.data.textingUpgradeNote, /Small fleet and up/);
    assert.equal(cfg.data.bookingHost, "app.nudgedispatch.com");

    const reserved = await call(worker, "/api/signup/slug?slug=login");
    assert.equal(reserved.data.available, false);
    assert.match(reserved.data.error, /reserved/);
    const free = await call(worker, "/api/signup/slug?slug=peach-state-cars");
    assert.equal(free.data.available, true);
    const named = await call(worker, "/api/signup/slug?name=Peach%20State%20Cars");
    assert.equal(named.data.suggestion, "peach-state-cars");

    const noPhone = await call(worker, "/api/signup", { method: "POST", body: { ...signupBody, ownerPhone: "" } });
    assert.equal(noPhone.status, 400);
    assert.match(noPhone.data.error || "", /phone/i);

    const missing = await call(worker, "/api/signup", { method: "POST", body: { ...signupBody, slugPermanentConfirmed: false } });
    assert.equal(missing.status, 400);
    assert.match(missing.data.error, /can't be changed/);
    for (const termsAccepted of [false]) {
      const noTerms = await call(worker, "/api/signup", { method: "POST", body: { ...signupBody, termsAccepted } });
      assert.equal(noTerms.status, 400);
      assert.equal(noTerms.data.error, "Please agree to the Terms of Service and Privacy Policy.");
    }
    const sms = await call(worker, "/api/signup", { method: "POST", body: { ...signupBody, smsAddon: true } });
    assert.equal(sms.status, 400);
    assert.match(sms.data.error, /Small fleet and up/);
    const fleet = await call(worker, "/api/signup", { method: "POST", body: { ...signupBody, plan: "fleet" } });
    assert.equal(fleet.status, 400);

    const started = await call(worker, "/api/signup", { method: "POST", body: signupBody });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    assert.match(started.data.url, /checkout\.stripe\.com/);
    const checkout = mock.hits.find((h) => h.method === "POST" && h.path === "/v1/checkout/sessions");
    assert.ok(checkout);
    assert.match(checkout.body, /mode=setup/);
    assert.match(checkout.body, /customer=cus_signup/);
    assert.match(checkout.body, /payment_method_configuration=pmc_cardonlytest1/);
    assert.match(checkout.body, /custom_text\[submit\]\[message\]=Your card is charged \$39 today for your first month of Solo, then \$39 every month\. No setup fee\. Cancel anytime in Account settings\./);
    assert.doesNotMatch(checkout.body, /metadata\[trial\]/);
    assert.doesNotMatch(checkout.body, /allow_promotion_codes/);
    assert.doesNotMatch(checkout.body, /line_items/);
    assert.doesNotMatch(checkout.body, /nudge_setup_solo/);
    assert.doesNotMatch(checkout.body, /nudge_sms_/);
    assert.match(checkout.body, /metadata\[sms\]=off/);

    const pending = (await sql(persistTo, "SELECT email, booking_slug, status, sms_addon, plan, theme_color, logo_data_url, owner_phone, business_phone FROM signups", true))[0];
    assert.equal(pending.status, "pending");
    assert.equal(pending.sms_addon, 0);
    assert.equal(pending.plan, "solo");
    assert.equal(pending.booking_slug, "peach-state-cars");
    assert.equal(pending.theme_color, "#0f1c2e");
    assert.match(pending.logo_data_url, /^data:image\/png;base64,/);
    assert.equal(pending.owner_phone, "+14045550100");
    assert.equal(pending.business_phone, "+14045550100");

    const taken = await call(worker, "/api/signup/slug?slug=peach-state-cars");
    assert.equal(taken.data.available, false);

    const done = await call(worker, "/api/signup/complete", { method: "POST", body: { sessionId: "cs_test_signupsession1" } });
    assert.equal(done.status, 201, JSON.stringify(done.data));
    assert.equal(done.data.bookingSlug, "peach-state-cars");
    assert.equal(done.data.role, "owner");
    assert.ok(done.cookie.includes("nudge_session="));

    // Paid Solo subscription from day one: Solo price only, no trial, the saved card as default. Stripe charges the
    // first month ($39) on the create call; error_if_incomplete means a declined card fails it. No setup line.
    const subs = mock.hits.filter((h) => h.method === "POST" && h.path === "/v1/subscriptions");
    assert.equal(subs.length, 1);
    assert.match(subs[0].body, new RegExp("items\\[0\\]\\[price\\]=price_" + LOOKUP.solo.base));
    assert.doesNotMatch(subs[0].body, /trial_end|trial_period_days|trial_settings|metadata\[trial\]/);
    assert.match(subs[0].body, /payment_behavior=error_if_incomplete/);
    assert.match(subs[0].body, /metadata\[billing\]=paid-from-signup/);
    assert.match(subs[0].body, /default_payment_method=pm_signup/);
    assert.doesNotMatch(subs[0].body, /nudge_setup_solo|nudge_sms_/);

    const company = (await sql(persistTo, "SELECT name, billing_plan, trial_status, trial_billing, trial_ride_limit, trial_days, setup_fee, booking_slug, sms_addon_enabled, stripe_subscription_id, pm_last4, billing_status, billing_last_paid_at, billing_paid_through, trial_converted_at FROM companies WHERE name = 'Peach State Cars'", true))[0];
    assert.equal(company.billing_plan, "solo");
    assert.equal(company.trial_status, "active");
    assert.equal(company.trial_billing, "paid");
    assert.equal(company.trial_ride_limit, 0);
    assert.equal(company.trial_converted_at, null);
    assert.equal(company.billing_status, "active");
    assert.ok(company.billing_last_paid_at > 0, "first month recorded as paid");
    assert.ok(company.billing_paid_through > Date.now() + 27 * 86400000, "paid through the end of the first month");
    assert.equal(company.trial_days, 0);
    assert.equal(company.pm_last4, "4242");
    assert.equal(company.setup_fee, "charge");
    assert.equal(company.booking_slug, "peach-state-cars");
    assert.equal(company.sms_addon_enabled, 0);
    assert.equal(company.stripe_subscription_id, "sub_signup");

    const invoice = (await sql(persistTo, "SELECT theme_color, logo_data_url, phone FROM invoice_settings", true))[0];
    assert.equal(invoice.theme_color, "#0f1c2e");
    assert.match(invoice.logo_data_url, /^data:image\/png;base64,/);
    assert.equal(invoice.phone, "+14045550100");
    const owner = (await sql(persistTo, "SELECT phone FROM users", true))[0];
    assert.equal(owner.phone, "+14045550100");

    const session = { cookie: done.cookie, csrf: done.data.csrf };
    const me = await call(worker, "/api/me", { session });
    assert.equal(me.status, 200);
    assert.equal(me.data.email, "ada@example.test");

    // No trial anywhere for the new owner: no ride count, no banner, plan is paid Solo, cancel is the paid cancel.
    const tr = await call(worker, "/api/trial", { session });
    assert.equal(tr.status, 200, JSON.stringify(tr.data));
    assert.equal(tr.data.banner, null);
    assert.equal(tr.data.trial.state, "active");
    assert.equal(tr.data.trial.plan, "active");
    assert.equal(tr.data.trial.open, true);
    assert.equal(tr.data.trial.paidSignup, true);
    assert.equal(tr.data.trial.auto, false);
    assert.equal(tr.data.trial.canCancel, false);
    assert.equal(tr.data.trial.canCancelAccount, true);
    assert.equal(tr.data.trial.cancelKind, "paid");

    const again = await call(worker, "/api/signup", { method: "POST", body: signupBody });
    assert.equal(again.status, 409);

    const hook = await postWebhook(worker, {
      id: "evt_signup_1",
      object: "event",
      type: "checkout.session.completed",
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "cs_test_signupsession1", object: "checkout.session", mode: "setup", customer: "cus_signup", metadata: { purpose: "signup", signup_id: "from-session" } } },
    });
    // metadata signup_id is resolved from the retrieved session in the handler; this should be idempotent.
    assert.equal(hook.status, 200, JSON.stringify(hook.data));

    const count = (await sql(persistTo, "SELECT COUNT(*) AS n FROM companies", true))[0].n;
    assert.equal(count, 1);
  } finally {
    if (worker) await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("self-serve signup: a declined first payment creates no account, and the owner can start again", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-signup-decline-"));
  const mock = await startStripeMock();
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { SMS_MODE: "off", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_CARD_PAYMENT_CONFIGURATION: "pmc_cardonlytest1" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const started = await call(worker, "/api/signup", { method: "POST", body: signupBody });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    mock.st.subCreate = "decline";
    const declined = await call(worker, "/api/signup/complete", { method: "POST", body: { sessionId: "cs_test_signupsession1" } });
    assert.equal(declined.status, 409, JSON.stringify(declined.data));
    assert.match(declined.data.error, /Your card was declined/);
    assert.match(declined.data.error, /Nothing was charged and your account was not created/);
    assert.ok(!declined.cookie.includes("nudge_session="));
    assert.equal((await sql(persistTo, "SELECT COUNT(*) AS n FROM companies", true))[0].n, 0);
    assert.equal((await sql(persistTo, "SELECT status FROM signups", true))[0].status, "abandoned");
    // The company code is free again, so the same owner can start over with another card.
    const slug = await call(worker, "/api/signup/slug?slug=peach-state-cars");
    assert.equal(slug.data.available, true);
    mock.st.subCreate = "active";
    const again = await call(worker, "/api/signup", { method: "POST", body: signupBody });
    assert.equal(again.status, 201, JSON.stringify(again.data));
    const done = await call(worker, "/api/signup/complete", { method: "POST", body: { sessionId: "cs_test_signupsession2" } });
    assert.equal(done.status, 201, JSON.stringify(done.data));
    const company = (await sql(persistTo, "SELECT trial_status, trial_billing FROM companies", true));
    assert.equal(company.length, 1);
    assert.equal(company[0].trial_billing, "paid");
    assert.equal(company[0].trial_status, "active");
  } finally {
    if (worker) await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});
