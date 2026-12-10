// Iron Gate parity, batch B (Dec 9, 2026): pure rules, no Worker. Client helpers run in a bare VM from the real client file.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { shouldAutoOpenMaps } from "../app/progress-nav.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const a = client.indexOf("/* parity-b-pure-start */");
const b = client.indexOf("/* parity-b-pure-end */");
assert.ok(a >= 0 && b > a, "parity-b markers present in client-app.txt");
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sandbox = { esc };
vm.createContext(sandbox);
vm.runInContext(client.slice(a, b) + "\nthis.nearestDriversHtml = nearestDriversHtml;", sandbox);
const { nearestDriversHtml } = sandbox;

test("Maps opens on the return legs too, never on undo", () => {
  assert.equal(shouldAutoOpenMaps("Return on my way"), true);
  assert.equal(shouldAutoOpenMaps("Return picked up"), true);
  assert.equal(shouldAutoOpenMaps("Return arrived"), false);
  assert.equal(shouldAutoOpenMaps("Dropped off"), false);
  assert.equal(shouldAutoOpenMaps("Return on my way", true), false);
  assert.equal(shouldAutoOpenMaps("En route"), true);
  assert.equal(shouldAutoOpenMaps("Picked up"), true);
  // The phone copy must agree with the Worker copy.
  assert.match(client, /step === "Return on my way" \|\| step === "Return picked up"/);
});

test("nearest drivers list: names, miles, minutes and age, never a position; text is escaped", () => {
  const html = nearestDriversHtml({ drivers: [
    { id: "d1", name: "Sam <b>Lee</b>", vehicle: "SUV", miles: 3.2, minutes: 9, ageMinutes: 0, assigned: false },
    { id: "d2", name: "Pat", vehicle: "", miles: null, minutes: null, ageMinutes: 4, assigned: true },
  ], note: "" });
  assert.match(html, /Sam &lt;b&gt;Lee&lt;\/b&gt; · SUV/);
  assert.match(html, /3\.2 mi · 9 min away · seen just now/);
  assert.match(html, /data-pick="d1"/);
  assert.match(html, /distance unavailable · seen 4 min ago/);
  assert.match(html, /Assigned/);
  assert.doesNotMatch(html, /data-pick="d2"/, "the driver already on the ride has no Assign button");
  assert.doesNotMatch(html, /lat|lng/i);
  assert.equal(nearestDriversHtml({ drivers: [], note: "No drivers are sharing a fresh location." }), "No drivers are sharing a fresh location.");
});
