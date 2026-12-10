import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeQuote, validateRateSheet, sheetForEditor, publicSheetInfo, LIMITS } from "../app/quote-engine.js";
import { SAAS_NOTICE_TEXT, SAAS_NOTICE_CHECKBOX } from "../app/signup.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const owner = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const signup = fs.readFileSync(join(root, "app/client-signup.txt"), "utf8");

const fleet = (n) => Array.from({ length: n }, (_, i) => ({ name: `Vehicle ${i + 1}`, seats: 3 + (i % 10), base: "10", perMile: "3" }));
const fareFor = (n) => [{ place: "ATL Airport", placeKeywords: "atl", prices: Array.from({ length: n }, (_, i) => ({ oneWay: String(100 + i), roundTrip: String(180 + i) })) }];

test("rate sheet allows 15 vehicles with per-vehicle flat-fare prices; 16 is refused", () => {
  assert.equal(LIMITS.vehicles, 15);
  const ok = validateRateSheet({ vehicles: fleet(15), flatFares: fareFor(15) });
  assert.equal(ok.error, undefined);
  assert.equal(ok.sheet.vehicles.length, 15);
  const prices = ok.sheet.flatFares[0].prices;
  assert.equal(Object.keys(prices).length, 15);
  ok.sheet.vehicles.forEach((v, i) => assert.equal(prices[v.id].oneWay, (100 + i) * 100));

  const editor = sheetForEditor(ok.sheet);
  assert.equal(editor.vehicles.length, 15);
  assert.equal(Object.keys(editor.flatFares[0].prices).length, 15);
  assert.equal(publicSheetInfo(ok.sheet).vehicles.length, 15);

  const last = ok.sheet.vehicles[14];
  const q = computeQuote(ok.sheet, { tripType: "one-way", vehicle: last.id, pickup: "Buckhead", dropoff: "ATL Airport" }, null);
  assert.equal(q.basis, "flat", JSON.stringify(q));
  assert.equal(q.totalCents, 11400);

  const tooMany = validateRateSheet({ vehicles: fleet(16), flatFares: fareFor(16) });
  assert.equal(tooMany.error, "Use up to 15 vehicles.");
});

test("owner app rate sheet editor offers Add a vehicle up to 15 and shows the SaaS notice at the top", () => {
  assert.match(owner, /const RS_MAX_VEHICLES = 15;/);
  assert.match(owner, /rs\.vehicles\.length < RS_MAX_VEHICLES \? `<button type="button" class="btn ghost full" id="add-vehicle">Add a vehicle<\/button>`/);
  assert.doesNotMatch(owner, /rs\.vehicles\.length < 6 \?/);
  const h1 = owner.indexOf("<h1>Rates &amp; instant quotes</h1><p class=\"note saas-notice\" id=\"rates-saas-notice\">");
  assert.ok(h1 > 0, "notice sits right under the rate sheet title");
  assert.ok(owner.includes(`id="rates-saas-notice">${SAAS_NOTICE_TEXT}</p>`));
});

test("signup step 3 shows the SaaS notice and a required checkbox next to the existing ones", () => {
  const step3 = signup.slice(signup.indexOf('data-step="3"'));
  const terms = step3.indexOf('id="termsAccepted"');
  const notice = step3.indexOf('id="saas-notice"');
  const box = step3.indexOf('<input id="saasNoticeAccepted" type="checkbox" required>');
  assert.ok(terms > 0 && notice > terms && box > notice, "order: existing checkboxes, notice, SaaS checkbox");
  assert.ok(step3.includes(SAAS_NOTICE_TEXT) || step3.includes("cfg.saasNoticeText"));
  assert.ok(step3.includes(SAAS_NOTICE_CHECKBOX) || step3.includes("cfg.saasNoticeCheckbox"));
  assert.match(signup, /saasNoticeAccepted: \$\("#saasNoticeAccepted"\)\.checked/);
});
