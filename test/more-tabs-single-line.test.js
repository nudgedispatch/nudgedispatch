import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// More tabs on one line (Dec 22, 2026): Jesse's Samsung S25 screenshot showed the five More tabs
// (Business, Drivers, Billing, Concierge, Account) wrapped onto two rows with Android larger text.
const root = new URL("..", import.meta.url).pathname;
const css = fs.readFileSync(root + "app/app.css", "utf8");

test("More tabs: phone font size is clamped in px so the five tabs fit on one line", () => {
  const m = /@media \(max-width: 480px\) \{ \.moretabs \{ gap: (\d+)px; \} \.moretab \{ font-size: clamp\(([\d.]+)px, ([\d.]+)vw, ([\d.]+)px\); padding-left: 1px; padding-right: 1px; \} \}/.exec(css);
  assert.ok(m, "phone rule for .moretabs/.moretab exists");
  assert.ok(Number(m[1]) <= 4, "tight gap on phones");
  assert.ok(Number(m[2]) >= 10.5, "minimum font stays readable");
  assert.ok(Number(m[4]) <= 13, "largest phone font leaves room for larger system text");
  // px and vw only: no rem/em, so the root font size does not enlarge the tab labels.
  assert.doesNotMatch(m[0], /\d(rem|em)\b/);
});

test("More tabs: labels never break mid-word and tap targets stay >= 44px", () => {
  const rule = /\n\.moretab \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /white-space: nowrap/);
  assert.match(rule, /min-height: 44px/);
  assert.match(rule, /min-width: max-content/, "tabs size to their labels so no label is cut");
});

test("More tabs: six tabs (Admin shown) keep the wrapping layout", () => {
  assert.match(css, /\.moretabs\.moretabs-6 \{ display: flex; flex-wrap: wrap; \}/);
  assert.match(css, /\.moretabs\.moretabs-6 \.moretab \{ flex-basis: calc\(33\.333% - 6px\); \}/);
});
