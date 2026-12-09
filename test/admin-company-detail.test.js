import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const css = fs.readFileSync(join(root, "app/app.css"), "utf8");

// Pure markup helpers (trial text through the end of the admin company block), run with the page's own esc/when/cardLine.
const from = client.indexOf("function adminTrialText(t) {");
const to = client.indexOf("/* admin-company-end */");
assert.ok(from >= 0 && to > from, "admin company helpers should be present");
const escSrc = client.match(/^const esc = .*$/m)[0];
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(`${escSrc}
const when = (ms) => (ms ? "WHEN" + ms : "None yet");
const cardLine = () => "Visa";
${client.slice(from, to)}
this.api = { esc, adminRowSummary, adminCompanyRowHtml, adminCompanyCardHtml, adminAuditHtml };`, sandbox);
const { adminRowSummary, adminCompanyRowHtml, adminCompanyCardHtml, adminAuditHtml } = sandbox.api;

const ID = "11111111-2222-3333-4444-555555555555";
const account = (over = {}) => ({
  id: ID, name: "Sample Limo", plan: "Solo", status: "active", createdAt: 1, ownerEmail: "o@example.com", driverCount: 1, lastSignInAt: 2,
  bookingSlug: "sample", bookingUrl: "https://app.nudgedispatch.com/book/sample/",
  billing: { plan: "solo", planLabel: "Solo", subscribed: false, billingStatus: "none", access: { state: "none" }, monthlyEstimate: "$39", smsAllowed: false, smsPriceText: "", textsThisMonth: 0 },
  ...over,
});
// Shape of one /api/platform/trials company entry.
const trial = (over = {}) => ({ id: ID, name: "Sample Limo", accountStatus: "active", waitingRequests: 0, trial: { state: "normal", plan: "trial", open: true, auto: true, ridesUsed: 4, rideLimit: 15, timeLimited: false, ...over } });

test("list rows: one tappable link per company to #/admin/company/<id>, with name, status, plan and trial summary", () => {
  const html = adminCompanyRowHtml(account(), trial());
  assert.match(html, /^<a class="card company-row" href="#\/admin\/company\/11111111-2222-3333-4444-555555555555"/);
  assert.match(html, /data-company-row="11111111-/);
  assert.match(html, />Sample Limo</);
  assert.match(html, /badge completed">active</);
  assert.match(html, /Solo · 1 driver</);
  assert.match(html, /Free trial · 4 of 15 rides/);
  assert.doesNotMatch(html, /data-act=|<button|<input/, "rows hold no controls");
  assert.doesNotMatch(html, /data-company="/, "the card wrapper (and its handlers) live on the detail page only");
});

test("list rows: suspended badge, billing trouble and paying summaries", () => {
  assert.match(adminCompanyRowHtml(account({ status: "suspended" }), trial()), /badge cancelled">suspended</);
  const paid = account({ billing: { ...account().billing, subscribed: true, billingStatus: "active" } });
  assert.equal(adminRowSummary(paid, trial({ state: "active" })), "Paying customer");
  const due = account({ billing: { ...account().billing, subscribed: true, billingStatus: "past_due" } });
  assert.equal(adminRowSummary(due, trial({ state: "active" })), "Payment failed (past due)");
  const locked = account({ billing: { ...account().billing, subscribed: true, billingStatus: "past_due", access: { state: "locked", reason: "payment" } } });
  assert.equal(adminRowSummary(locked, null), "Locked: payment failed");
  assert.equal(adminRowSummary(account(), trial({ state: "ended", ridesUsed: 15 })), "Trial ended · 15 of 15 rides");
  assert.equal(adminRowSummary(account(), trial({ timeLimited: true, daysLeft: 1 })), "Free trial · 4 of 15 rides, last day");
  assert.equal(adminRowSummary(account(), trial({ state: "converting" })), "Converting to Solo");
  assert.equal(adminRowSummary(account(), null), "");
});

test("list rows escape company names and ids", () => {
  const html = adminCompanyRowHtml(account({ name: `<img src=x onerror="a">`, id: `a"><b>` }), trial());
  assert.doesNotMatch(html, /<img|<b>/);
  assert.match(html, /&lt;img src=x onerror=&quot;a&quot;&gt;/);
  const card = adminCompanyCardHtml(account({ name: `<script>x</script>` }), trial(), true);
  assert.doesNotMatch(card, /<script>/);
});

test("detail card keeps every control the long list had", () => {
  const html = adminCompanyCardHtml(account(), trial(), true);
  assert.match(html, /^<article class="card" data-company="11111111-[^"]*" data-owner="o@example.com" data-plan="solo">/);
  for (const needle of [
    "data-booking-link", "data-copy-booking", "Open booking page",
    'data-act="edit"', 'data-act="suspend"', 'data-act="reset"', 'href="#/admin/brand/' + ID + '"',
    'data-act="trial-extend"', 'data-act="trial-end"', 'name="addRides"', 'class="trial-admin"',
    "data-sms-toggle", "data-setup-fee", 'data-act="billing-start"', "billing-msg",
  ]) assert.ok(html.includes(needle), "missing " + needle);
  const sus = adminCompanyCardHtml(account({ status: "suspended" }), trial(), true);
  assert.match(sus, /data-act="reactivate"/);
  assert.doesNotMatch(sus, /data-act="suspend"/);
});

test("router, detail page and back links", () => {
  assert.match(client, /if \(id === "company"\) return renderAdminCompany\(gen, adminParts\[2\] \|\| ""\);/);
  assert.match(client, /if \(id === "brand" && \/\^\[0-9a-f-\]\{36\}\$\/\.test\(adminParts\[2\] \|\| ""\)\) return renderBrandSettings/);
  const fn = client.slice(client.indexOf("async function renderAdminCompany(gen, companyId) {"), client.indexOf("// ---- Rate sheet editor"));
  assert.match(fn, /href="#\/admin">\\u2190 Accounts<\/a>/);
  assert.match(fn, /Company not found/);
  assert.match(fn, /find\(\(x\) => x\.id === companyId\)/);
  assert.match(fn, /bindAdminCompanyHandlers\(box\)/);
  assert.match(fn, /\/api\/platform\/accounts/);
  assert.match(fn, /\/api\/platform\/trials/);
  // Brand screen goes back to the company page, not the list.
  assert.match(client, /admin \? "#\/admin\/company\/" \+ esc\(companyId\) : "#\/settings"/);
  // Actions re-render in place through route() (same hash => same detail page).
  const act = client.slice(client.indexOf("async function adminCardAction("), client.indexOf("function bindAdminCompanyHandlers("));
  assert.ok((act.match(/\broute\(\)/g) || []).length >= 3);
  assert.doesNotMatch(act, /location\.hash/);
});

test("Accounts list page: rows replace cards, other sections stay, Sign out stays last", () => {
  const start = client.indexOf("async function renderAdmin(gen) {");
  const end = client.indexOf("async function adminCardAction(", start);
  const admin = client.slice(start, end);
  assert.match(admin, /adminCompanyRowHtml\(account, trialById\[account\.id\]\)/);
  assert.doesNotMatch(admin, /adminCompanyCardHtml|adminTrialHtml|adminBillingHtml/);
  assert.doesNotMatch(admin, /accounts\.onclick|accounts\.onchange/);
  for (const id of ['id="invite"', 'id="billing-status"', 'id="platform-docs"', 'id="cancel-feedback"', 'id="audit"']) assert.ok(admin.includes(id), id);
  const shellHtml = admin.slice(admin.indexOf("shell(`"), admin.indexOf("`);", admin.indexOf("shell(`")));
  assert.match(shellHtml.slice(shellHtml.indexOf('id="out"')), /^id="out" type="button">Sign out<\/button>\s*$/);
});

test("rows have a phone-sized tap target", () => {
  const rule = css.match(/\.company-row \{[^}]*\}/)[0];
  const min = Number(/min-height: (\d+)px/.exec(rule)[1]);
  assert.ok(min >= 56);
  assert.match(rule, /text-decoration: none/);
});

test("Audit shows the 5 newest lines by default with a Show all / Show less toggle", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ createdAt: 100 - i, action: "act" + i, detail: JSON.stringify({ n: i }) }));
  const collapsed = adminAuditHtml(rows, false);
  assert.equal((collapsed.match(/<p class="sub">/g) || []).length, 5);
  assert.ok(collapsed.includes("act0") && collapsed.includes("act4") && !collapsed.includes("act5"));
  assert.match(collapsed, /data-audit-toggle aria-expanded="false">Show all<\/button>/);
  const expanded = adminAuditHtml(rows, true);
  assert.equal((expanded.match(/<p class="sub">/g) || []).length, 12);
  assert.match(expanded, /aria-expanded="true">Show less<\/button>/);
  // Five or fewer: no toggle. None: the empty line.
  assert.doesNotMatch(adminAuditHtml(rows.slice(0, 5), false), /data-audit-toggle/);
  assert.match(adminAuditHtml(rows.slice(0, 5), false), /act4/);
  assert.equal(adminAuditHtml([], false), `<p class="sub">No admin actions yet.</p>`);
  assert.match(adminAuditHtml([{ createdAt: 1, action: "<b>x</b>", detail: "{bad" }], false), /&lt;b&gt;x&lt;\/b&gt;/);
});
