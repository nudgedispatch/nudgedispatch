import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { startTrialStripeMock } from "./fixtures/stripe-trial-mock.js";
import { SAAS_NOTICE_VERSION, SAAS_NOTICE_AUDIT_ACTION, SAAS_NOTICE_ERROR, SAAS_NOTICE_TEXT, SAAS_NOTICE_CHECKBOX } from "../app/signup.js";

const ROOT = new URL("..", import.meta.url).pathname;

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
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
    child.on("exit", (code) => (code === 0 ? resolve(Buffer.concat(out).toString()) : reject(new Error(args.join(" ") + " exited " + code))));
  });
}
async function sql(persistTo, text) {
  const file = join(persistTo, "q-" + Date.now() + "-" + Math.random().toString(16).slice(2) + ".sql");
  await writeFile(file, text);
  const out = await run(["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", file, "--json"]);
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
}

const signupBody = {
  companyName: "Peach State Cars",
  ownerName: "Ada Owner",
  email: "ada@example.test",
  password: "sample-owner-pass",
  bookingSlug: "peach-state-cars",
  ownerPhone: "404-555-0100",
  termsAccepted: true,
  slugPermanentConfirmed: true,
  saasNoticeAccepted: true,
};

test("signup SaaS notice: server requires the box, stores time + wording version, carries it to the company", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-saas-notice-"));
  const mock = await startTrialStripeMock();
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { SMS_MODE: "off", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_API_BASE: mock.url, STRIPE_WEBHOOK_SECRET: "whsec_saas_notice" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });

    const cfg = await call(worker, "/api/signup/config");
    assert.equal(cfg.data.saasNoticeText, SAAS_NOTICE_TEXT);
    assert.equal(cfg.data.saasNoticeCheckbox, SAAS_NOTICE_CHECKBOX);
    assert.equal(cfg.data.saasNoticeVersion, "v1");

    for (const value of [undefined, false, "true", 1]) {
      const body = { ...signupBody, saasNoticeAccepted: value };
      if (value === undefined) delete body.saasNoticeAccepted;
      const refused = await call(worker, "/api/signup", { method: "POST", body });
      assert.equal(refused.status, 400, JSON.stringify(refused.data));
      assert.equal(refused.data.error, SAAS_NOTICE_ERROR);
    }
    assert.equal((await sql(persistTo, "SELECT COUNT(*) AS n FROM signups"))[0].n, 0);
    assert.equal((await sql(persistTo, `SELECT COUNT(*) AS n FROM admin_audit WHERE action = '${SAAS_NOTICE_AUDIT_ACTION}'`))[0].n, 0);

    const before = Date.now();
    const started = await call(worker, "/api/signup", { method: "POST", body: signupBody });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    const signup = (await sql(persistTo, "SELECT id, terms_accepted_at FROM signups"))[0];
    const onSignup = await sql(persistTo, `SELECT target_type, target_id, detail, created_at FROM admin_audit WHERE action = '${SAAS_NOTICE_AUDIT_ACTION}'`);
    assert.equal(onSignup.length, 1);
    assert.equal(onSignup[0].target_type, "signup");
    assert.equal(onSignup[0].target_id, signup.id);
    assert.equal(JSON.parse(onSignup[0].detail).version, SAAS_NOTICE_VERSION);
    assert.ok(onSignup[0].created_at >= before && onSignup[0].created_at <= Date.now());
    assert.equal(onSignup[0].created_at, signup.terms_accepted_at);

    const done = await call(worker, "/api/signup/complete", { method: "POST", body: { sessionId: "cs_test_signupsession1" } });
    assert.equal(done.status, 201, JSON.stringify(done.data));
    const company = (await sql(persistTo, "SELECT id FROM companies WHERE booking_slug = 'peach-state-cars'"))[0];
    const onCompany = await sql(persistTo, `SELECT a.target_id, a.detail, a.created_at, a.actor_user_id, u.company_id FROM admin_audit a JOIN users u ON u.id = a.actor_user_id WHERE a.action = '${SAAS_NOTICE_AUDIT_ACTION}' AND a.target_type = 'company'`);
    assert.equal(onCompany.length, 1);
    assert.equal(onCompany[0].target_id, company.id);
    assert.equal(onCompany[0].company_id, company.id);
    assert.equal(onCompany[0].created_at, onSignup[0].created_at);
    assert.equal(JSON.parse(onCompany[0].detail).version, "v1");

    // Existing companies (owner setup link, no SaaS notice box) sign in and use the app as before.
    const session = { cookie: done.cookie, csrf: done.data.csrf };
    const me = await call(worker, "/api/me", { session });
    assert.equal(me.status, 200, JSON.stringify(me.data));
  } finally {
    if (worker) await worker.stop();
    await mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});
