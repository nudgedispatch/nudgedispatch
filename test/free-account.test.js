// Free account (no charge): pure rules (trial.js, access.js, billing.js), migration file, and the admin/owner markup.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { trialState, trialBanner, trialJson, applyTrialChange, moveBackToTrial, isBillingExempt, FREE_ACCOUNT_TRIAL_NOTE } from "../app/trial.js";
import { billingAccess } from "../app/access.js";
import { billingJson, smsEnableProblem, SMS_FREE_ACCOUNT_NOTE } from "../app/billing.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const index = fs.readFileSync(join(root, "app/index.js"), "utf8");
const css = fs.readFileSync(join(root, "app/app.css"), "utf8");
const NOW = Date.parse("2026-12-10T12:00:00Z");
const base = { trial_status: "trial", trial_started_at: NOW - 86400000, created_at: NOW - 86400000, trial_ride_limit: 15, trial_billing: "", billing_exempt: 0 };

test("migration 0024 is additive: one flag column with a 0/1 check and a timestamp, nothing else", () => {
  const sqlText = fs.readFileSync(join(root, "migrations/0024_billing_exempt.sql"), "utf8");
  const statements = sqlText.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").split(";").map((x) => x.trim()).filter(Boolean);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /^ALTER TABLE companies ADD COLUMN billing_exempt INTEGER NOT NULL DEFAULT 0 CHECK \(billing_exempt IN \(0, 1\)\)$/);
  assert.match(statements[1], /^ALTER TABLE companies ADD COLUMN billing_exempt_at INTEGER$/);
  assert.doesNotMatch(statements.join(";"), /\b(DROP|DELETE|UPDATE|INSERT|CREATE)\b/i);
});

test("trialState: a free account is always open, never ended, never converting, whatever the stored state", () => {
  const free = { ...base, billing_exempt: 1 };
  assert.equal(isBillingExempt(free), true);
  assert.equal(isBillingExempt({ billing_exempt: 0 }), false);
  assert.equal(isBillingExempt({}), false, "missing column reads as not free");
  for (const company of [
    { ...free, trial_ride_limit: 15 },
    { ...free, trial_status: "ended", trial_end_reason: "rides", trial_ended_at: NOW - 1 },
    { ...free, trial_billing: "auto", trial_canceled_at: NOW - 1000, trial_status: "ended" },
    { ...free, trial_billing: "auto", trial_status: "trial" },
    { ...free, trial_status: "active" },
  ]) {
    for (const completed of [0, 14, 15, 80]) {
      const t = trialState(company, completed, NOW);
      assert.equal(t.state, "free");
      assert.equal(t.open, true);
      assert.equal(t.free, true);
      assert.equal(t.newlyEnded, false);
      assert.equal(t.needsConversion, false);
      assert.equal(t.endedReason, "");
      assert.equal(trialBanner(t), null);
      assert.equal(trialJson(t).free, true);
    }
  }
  // Same rows without the flag keep the old behavior.
  assert.equal(trialState({ ...base }, 15, NOW).state, "ended");
  assert.equal(trialState({ ...base, trial_billing: "auto" }, 15, NOW).needsConversion, true);
  assert.equal(trialState({ ...base, trial_status: "ended", trial_end_reason: "admin" }, 0, NOW).open, false);
  assert.equal(trialState({ ...base }, 3, NOW).free, false);
});

test("turning the switch off resumes from the stored columns (past-limit manual trial ends again)", () => {
  const stored = { ...base, billing_exempt: 1 };
  const offRow = { ...stored, billing_exempt: 0 };
  assert.equal(trialState(stored, 40, NOW).open, true);
  const t = trialState(offRow, 40, NOW);
  assert.equal(t.state, "ended");
  assert.equal(t.endedReason, "rides");
  assert.equal(t.open, false);
  assert.equal(trialState(offRow, 3, NOW).open, true, "a trial with rides left stays open");
});

test("admin trial changes and move-back are refused while free, with a plain message", () => {
  const free = { ...base, billing_exempt: 1 };
  assert.deepEqual(applyTrialChange(free, { addRides: 5 }, NOW), { error: FREE_ACCOUNT_TRIAL_NOTE });
  assert.deepEqual(moveBackToTrial(free, 3, NOW), { error: FREE_ACCOUNT_TRIAL_NOTE });
  assert.ok(applyTrialChange({ ...base }, { addRides: 5 }, NOW).next);
  assert.match(FREE_ACCOUNT_TRIAL_NOTE, /Free account off/);
});

test("billingAccess: a free account never locks, even with a canceled or past-due subscription on file", () => {
  const longAgo = NOW - 90 * 86400000;
  const canceled = { stripe_subscription_id: "sub_x", billing_status: "canceled", billing_paid_through: longAgo, billing_last_paid_at: longAgo };
  const pastDue = { stripe_subscription_id: "sub_x", billing_status: "past_due", billing_past_due_at: longAgo };
  assert.equal(billingAccess(canceled, NOW).locked, true);
  assert.equal(billingAccess(pastDue, NOW).locked, true);
  for (const row of [canceled, pastDue]) {
    assert.deepEqual(billingAccess({ ...row, billing_exempt: 1 }, NOW), { state: "none", locked: false, until: null, reason: "" });
    assert.equal(billingAccess({ ...row, billing_exempt: 0 }, NOW).locked, true);
  }
});

test("billingJson flags free accounts and texting is not offered on them", () => {
  const row = { id: "x", name: "N", kind: "fleet", billing_plan: "small", billing_exempt: 1, billing_exempt_at: 123, stripe_subscription_id: null };
  const b = billingJson(row, 2);
  assert.equal(b.exempt, true);
  assert.equal(b.exemptAt, 123);
  assert.equal(b.smsCanEnable, false);
  assert.equal(b.smsEnableNote, SMS_FREE_ACCOUNT_NOTE);
  assert.equal(smsEnableProblem(row), SMS_FREE_ACCOUNT_NOTE);
  assert.equal(billingJson({ ...row, billing_exempt: 0 }, 2).exempt, false);
  assert.equal(billingJson({ ...row, billing_exempt: undefined }, 2).exempt, false);
});

test("server wiring: route, guards, refusals, audit, and tolerance for a missing column", () => {
  assert.ok(index.includes("\\/api\\/platform\\/companies\\/([0-9a-f-]{36})\\/billing-exempt$"), "route is registered");
  const fn = index.slice(index.indexOf("async function platformBillingExempt("), index.indexOf("__name(platformBillingExempt"));
  assert.match(fn, /platformUser\(request, env, true\)/, "platform admin + CSRF");
  assert.match(fn, /typeof body\.exempt !== "boolean"/);
  assert.match(fn, /billing\.free_on/);
  assert.match(fn, /billing\.free_off/);
  assert.match(fn, /migration 0024_billing_exempt/);
  assert.match(fn, /live Stripe subscription/);
  assert.doesNotMatch(fn, /stripe\(env/, "the switch never calls Stripe");
  assert.doesNotMatch(fn, /trial_status|trial_ride_limit|stripe_subscription_id =/, "never edits trial or subscription columns");
  for (const name of ["platformStartSubscription", "platformSetupFeeChange"]) {
    const body = index.slice(index.indexOf(`async function ${name}(`), index.indexOf(`__name(${name}`));
    assert.match(body, /billing_exempt\) === 1\) return fail\(409, FREE_ACCOUNT_BILLING_NOTE\)/, name + " refuses free accounts");
  }
  assert.match(index, /enabled && Number\(row\.billing_exempt\) === 1\) return fail\(409, SMS_FREE_ACCOUNT_NOTE\)/);
  // The column reaches every query that feeds trialState / billingAccess.
  assert.match(index, /async function trialCols\(env\)/);
  assert.match(index, /billing_updated_at\$\{exemptSel\}\n\s+FROM sessions s/);
  assert.match(index, /billing_updated_at\$\{await exemptCols\(env\)\} FROM companies c/);
  assert.match(index, /exemptExtra \+ " c\.assisted_booking_enabled/);
  assert.match(index, /booking_slug,\$\{exemptList\}/);
});

// ---- admin markup (the page's own helpers run in a vm with its esc / when) ----
const from = client.indexOf("function adminTrialText(t) {");
const to = client.indexOf("/* admin-company-end */");
assert.ok(from >= 0 && to > from);
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(`${client.match(/^const esc = .*$/m)[0]}
const when = (ms) => (ms ? "WHEN" + ms : "None yet");
const cardLine = () => "Visa";
${client.slice(from, to)}
this.api = { adminRowSummary, adminCompanyRowHtml, adminCompanyCardHtml, adminFreeHtml, adminTrialText };`, sandbox);
const { adminRowSummary, adminCompanyRowHtml, adminCompanyCardHtml, adminFreeHtml } = sandbox.api;
const ID = "11111111-2222-3333-4444-555555555555";
const billing = (over = {}) => ({ plan: "solo", planLabel: "Solo", subscribed: false, subscriptionId: "", billingStatus: "", exempt: false, exemptAt: null, access: { state: "none" }, monthlyEstimate: "$39", smsAllowed: false, smsCanEnable: false, smsEnableNote: "", smsPriceText: "", textsThisMonth: 0, setupFee: "free", ...over });
const account = (over = {}, billingOver = {}) => ({ id: ID, name: "Sample Limo", plan: "Solo", status: "active", createdAt: 1, ownerEmail: "o@example.test", driverCount: 1, lastSignInAt: 2, bookingSlug: "sample", bookingUrl: "https://app.nudgedispatch.com/book/sample/", billingExempt: false, billing: billing(billingOver), ...over });
const trialView = (over = {}) => ({ id: ID, waitingRequests: 0, trial: { state: "normal", plan: "trial", open: true, auto: false, ridesUsed: 4, rideLimit: 15, timeLimited: false, free: false, ...over } });

test("list row: Free account badge and summary", () => {
  const free = account({ billingExempt: true }, { exempt: true });
  const row = adminCompanyRowHtml(free, trialView({ state: "free", plan: "active", free: true }));
  assert.match(row, /<span class="badge free">Free account<\/span>/);
  assert.match(row, /Free account · no charge/);
  assert.match(row, /badge completed">active</);
  assert.equal(adminRowSummary(free, null), "Free account · no charge");
  const normal = adminCompanyRowHtml(account(), trialView());
  assert.doesNotMatch(normal, /badge free|Free account/);
});

test("company page: free card hides subscription and setup fee, shows the badge and the off switch", () => {
  const free = account({ billingExempt: true }, { exempt: true, exemptAt: Date.parse("2026-12-09T20:00:00Z") });
  const html = adminCompanyCardHtml(free, trialView({ state: "free", plan: "active", free: true }), true);
  assert.match(html, /<div class="row"><span class="title">Sample Limo<\/span><span class="badges"><span class="badge free">Free account<\/span>/);
  assert.match(html, /data-free="on"/);
  assert.match(html, /data-act="free-off">Turn off Free account</);
  assert.match(html, /On since Dec 9, 2026/);
  assert.match(html, /Free account · no charge, no trial limits/);
  assert.doesNotMatch(html, /data-act="billing-start"|data-setup-fee|data-act="trial-extend"|data-act="trial-end"|data-act="trial-back"|name="addRides"/);
  assert.match(html, /free-billing-note/);
  // Everything else on the card is still there.
  for (const needle of ['data-act="edit"', 'data-act="suspend"', 'data-act="reset"', "data-copy-booking", "data-sms-toggle"]) assert.ok(html.includes(needle), needle);
});

test("company page: normal card shows the switch off, with every old control intact", () => {
  const html = adminCompanyCardHtml(account(), trialView(), true);
  assert.match(html, /data-free="off"/);
  assert.match(html, /data-act="free-on">Make this a free account</);
  assert.doesNotMatch(html, /badge free/);
  for (const needle of ['data-act="billing-start"', "data-setup-fee", 'data-act="trial-extend"', 'data-act="trial-end"']) assert.ok(html.includes(needle), needle);
});

test("company page: a live Stripe subscription disables the switch with a warning; a canceled one does not", () => {
  const live = adminFreeHtml(account({}, { subscribed: true, subscriptionId: "sub_1", billingStatus: "active" }));
  assert.match(live, /data-act="free-on" disabled>/);
  assert.match(live, /live Stripe subscription \(active\)/);
  assert.match(live, /does not cancel it, so cancel it in Stripe first/);
  const canceled = adminFreeHtml(account({}, { subscribed: true, subscriptionId: "sub_1", billingStatus: "canceled" }));
  assert.doesNotMatch(canceled, / disabled>/);
  assert.doesNotMatch(canceled, /free-warn/);
});

test("switch handler confirms first, posts, then re-renders in place; errors are shown", () => {
  const act = client.slice(client.indexOf("async function adminCardAction("), client.indexOf("function bindAdminCompanyHandlers("));
  const block = act.slice(act.indexOf('if (button.dataset.act === "free-on"'), act.indexOf('if (button.dataset.act.startsWith("trial-")'));
  assert.match(block, /if \(!confirm\(ask\)\) return;/);
  assert.match(block, /\/billing-exempt", \{ method: "POST", body: \{ exempt: on \} \}/);
  assert.match(block, /route\(\);/);
  assert.match(block, /setMsg\(msg, result\.data\.error/);
  assert.match(block, /A live Stripe subscription is not touched/);
  assert.match(block, /past its limit will end/);
});

test("owner screens say Free account; badge CSS exists", () => {
  assert.match(client, /data-trial="free">Free account · no charge\./);
  assert.match(client, /t\.free \? "Free account · no charge"/);
  assert.match(css, /\.badge\.free \{/);
});
