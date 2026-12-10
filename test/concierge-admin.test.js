import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-concierge-admin.txt"), "utf8");
const app = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const migration = fs.readFileSync(join(root, "migrations/0031_concierge_hotel_contact.sql"), "utf8");

test("concierge admin client: strict CSP (no inline styles or scripts), links are never stored", () => {
  assert.doesNotMatch(client, /\sstyle=|\.style\.|setAttribute\("style"|javascript:|<script/);
  assert.doesNotMatch(client, /localStorage|sessionStorage|location\.hash\s*=\s*[^;]*setupUrl/, "the setup link stays in memory");
  assert.match(client, /navigator\.share/);
  assert.match(client, /navigator\.clipboard\.writeText/);
});

test("concierge admin entry points only render for admins, and the route re-checks", () => {
  assert.match(app, /state\.me\.conciergeAdmin \? `<section class="card" id="cad-entry">/);
  assert.match(app, /if \(!state\.me\.conciergeAdmin\) \{ location\.hash = "#\/rides"; return; \}/);
});

test("migration 0031 is additive only", () => {
  const sql = migration.split("\n").filter((l) => !l.startsWith("--") && l.trim()).join("\n");
  assert.equal(sql.match(/ALTER TABLE cb_hotels ADD COLUMN \w+ TEXT NOT NULL DEFAULT '';/g).length, 3);
  assert.doesNotMatch(sql, /DROP|DELETE|UPDATE|INSERT/i);
});
