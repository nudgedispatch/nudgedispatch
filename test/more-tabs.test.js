import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const app = fs.readFileSync(root + "app/client-app.txt", "utf8");
const css = fs.readFileSync(root + "app/app.css", "utf8");

test("More page is split into tabs: Business, Drivers, Billing, Concierge, Account, and an Admin slot", () => {
  const m = /const MORE_TABS = \[([\s\S]*?)\];/.exec(app);
  assert.ok(m, "MORE_TABS defined");
  const ids = [...m[1].matchAll(/id: "([a-z]+)"/g)].map((x) => x[1]);
  assert.deepEqual(ids, ["business", "drivers", "billing", "concierge", "account", "admin"]);
  assert.match(app, /id="moretabs" role="tablist"/);
  assert.match(app, /setupMoreTabs\(\);/);
  assert.match(app, /slot.id = "more-admin-slot"/);
  // Every card on the More page is placed in a tab.
  const map = /const MORE_ITEM_TAB = \{([\s\S]*?)\};/.exec(app)[1];
  for (const id of ["drivers-card", "trips-card", "booking-card", "brand-card", "rates-card", "reminders-card", "f", "plan-card", "card-card", "paypal-card", "assisted-card", "cb-card", "cal-card", "export-card", "account-card", "out"]) {
    assert.match(map, new RegExp(`"${id}": "`), id + " mapped to a tab");
  }
});

test("More tabs: last tab remembered, deep links, no re-render on tab click", () => {
  assert.match(app, /localStorage\.getItem\(MORE_TAB_STORE\)/);
  assert.match(app, /history\.replaceState\(history\.state, "", location\.pathname \+ location\.search \+ "#\/settings\/" \+ chosen\)/);
  assert.match(css, /\.moretabs \{[^}]*display: flex/);
});

test("CSP: the owner app markup has no inline style=\"\" attributes (style-src 'self')", () => {
  for (const f of ["client-app.txt", "client-concierge-owner.txt", "client-trip-report.txt", "index.html", "client-confirm.txt", "confirm.html"]) {
    const src = fs.readFileSync(root + "app/" + f, "utf8");
    assert.doesNotMatch(src, /\sstyle="/, f + " has an inline style attribute");
  }
  assert.match(css, /\.settings-logo \{[^}]*width: 72px/);
  assert.match(app, /class="btn ghost full linkbtn-block mt-8" id="booking-qr"/);
});
