import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// Mobile type scale (Dec 19, 2026): Jesse's Samsung S25 screenshot showed oversized text, the Rides tabs
// "Upcoming" / "Unpaid" broken mid-word, and "+ New" in the bottom bar split onto two lines.
const root = new URL("..", import.meta.url).pathname;
const css = fs.readFileSync(root + "app/app.css", "utf8");
const rule = (selector) => {
  const re = new RegExp("(^|\\n)" + selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}");
  const m = re.exec(css);
  assert.ok(m, selector + " rule exists");
  return m[2];
};

test("mobile font scale: text-size-adjust pinned and base type tightened", () => {
  assert.match(rule("html"), /-webkit-text-size-adjust: 100%/);
  assert.match(rule("html"), /[^-]text-size-adjust: 100%/);
  assert.match(rule("html, body"), /font: 15px\/1\.4 /);
  assert.match(rule("h1"), /font-size: 20px/);
  assert.match(rule(".brand"), /font-size: 17px/);
  assert.match(rule(".card h2"), /font-size: 16px/);
  assert.match(rule(".title"), /font-size: 16px/);
  assert.match(rule(".sub"), /font-size: 14px/);
  assert.match(rule(".when"), /font-size: 14px/);
  assert.match(rule(".times th, .times td"), /font-size: 14px/);
  assert.match(rule(".btn, button.btn"), /font-size: 15px/);
  assert.match(rule(".btn, button.btn"), /min-height: 52px/);
});

test("mobile font scale: inputs stay at least 16px so phones do not zoom in on focus", () => {
  for (const sel of ["input, select, textarea", ".trip-add input"]) {
    const px = Number(/font-size: ([\d.]+)px/.exec(rule(sel))[1]);
    assert.ok(px >= 16, sel + " font-size " + px + "px");
  }
});

test("ride-list tabs and bottom tabs never break mid-word", () => {
  for (const sel of [".ridetab", ".tabs button"]) {
    const body = rule(sel);
    assert.match(body, /white-space: nowrap/, sel + " nowrap");
    assert.match(body, /overflow-wrap: normal/, sel + " overflow-wrap normal");
    assert.match(body, /word-break: normal/, sel + " word-break normal");
    assert.match(body, /min-height: (4[4-9]|[5-9]\d)px/, sel + " touch target >= 44px");
  }
  assert.match(css, /@media \(max-width: 380px\) \{\s*\.ridetab \{ font-size: clamp\(/);
});
