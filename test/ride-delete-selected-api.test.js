// Owner "Delete selected" for declined and cancelled rides (Dec 9, 2026).
// Owner only, company-scoped, declined/cancelled only, financial records kept, linked rows handled, trial untouched.
// Local wrangler dev + local D1 only. Synthetic data.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";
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
  if (session?.admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
const sessionOf = (r) => ({ cookie: r.cookie, csrf: r.data.csrf || "" });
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
async function sql(persistTo, text) {
  const file = join(persistTo, "q-" + Date.now() + "-" + Math.random().toString(16).slice(2) + ".sql");
  await writeFile(file, text);
  const out = await run(["wrangler", "d1", "execute", "nudge-app-local", "--local", "--persist-to", persistTo, "--file", file, "--json"]);
  const all = JSON.parse(out.slice(out.indexOf("[")));
  return all.length > 1 ? all.map((r) => r.results) : all[0].results;
}
async function openOwner(worker, email, companyName) {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", session: { admin: true }, body: { email, companyName, accountKind: "fleet" } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}
function etDay(offset) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86400000));
}
async function newClient(worker, session, name) {
  const r = await call(worker, "/api/clients", { method: "POST", session, body: { name, phone: "404-555-0100" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.client.id;
}
async function newRide(worker, session, clientId, day = 3) {
  const r = await call(worker, "/api/rides", { method: "POST", session, body: { clientId, date: etDay(day), time: "09:30", pickup: "Midtown", dropoff: "ATL Airport", passengers: 1, fare: "145" } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.ride.id;
}
async function cancelRide(worker, session, id) {
  const r = await call(worker, "/api/rides/" + id + "/cancel", { method: "POST", session, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
async function declinedRequest(worker, owner, phone, day = 5) {
  const book = await call(worker, "/api/public/book/" + owner.slug, { method: "POST", body: { name: "Test Rider", phone, date: etDay(day), time: "15:30", tripType: "one-way", passengers: 1, pickup: "100 Main St, Alpharetta", dropoff: "ATL Airport" } });
  assert.equal(book.status, 201, JSON.stringify(book.data));
  const rides = (await call(worker, "/api/rides", { session: owner.session })).data.rides;
  const req = rides.find((r) => r.status === "requested" && r.clientPhone === phone);
  assert.ok(req, "request listed");
  const d = await call(worker, "/api/rides/" + req.id + "/decline", { method: "POST", session: owner.session, body: {} });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.ride.status, "declined");
  return req.id;
}
const del = (worker, session, rideIds, confirm = true) => call(worker, "/api/rides/delete-selected", { method: "POST", session, body: { rideIds, confirm } });
const listIds = async (worker, session) => (await call(worker, "/api/rides", { session })).data.rides.map((r) => r.id);

test("delete selected rides: declined + cancelled, owner only, company scoped, financial kept, links, trial", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ride-delete-"));
  let worker;
  try {
    await run(["wrangler", "d1", "migrations", "apply", "nudge-app-local", "--local", "-c", "wrangler.toml", "--persist-to", persistTo]);
    worker = await unstable_dev("app/index.js", {
      config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
      vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
      experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
    });
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const clientA = await newClient(worker, A.session, "Sample Rider");

    const declined = await declinedRequest(worker, A, "404-555-0201");
    const cancelled = await newRide(worker, A.session, clientA);
    await cancelRide(worker, A.session, cancelled);
    const scheduled = await newRide(worker, A.session, clientA, 4);
    const completed = await newRide(worker, A.session, clientA, -2);
    await sql(persistTo, `UPDATE rides SET status = 'completed', progress = 'Completed' WHERE id = '${completed}'`);
    const openBook = await call(worker, "/api/public/book/" + A.slug, { method: "POST", body: { name: "Open Request", phone: "404-555-0202", date: etDay(6), time: "11:00", tripType: "one-way", passengers: 1, pickup: "100 Main St, Alpharetta", dropoff: "ATL Airport" } });
    assert.equal(openBook.status, 201, JSON.stringify(openBook.data));
    const requested = (await call(worker, "/api/rides", { session: A.session })).data.rides.find((r) => r.status === "requested").id;
    const clientB = await newClient(worker, B.session, "Other Rider");
    const bCancelled = await newRide(worker, B.session, clientB);
    await cancelRide(worker, B.session, bCancelled);

    // Linked rows on the cancelled ride (flight alert, location, text log) and on the declined ride (trip log).
    const companyA = (await sql(persistTo, `SELECT company_id FROM rides WHERE id = '${declined}'`))[0].company_id;
    const ownerA = (await sql(persistTo, `SELECT id FROM users WHERE company_id = '${companyA}' LIMIT 1`))[0].id;
    const paidCancelled = await newRide(worker, A.session, clientA, 7);
    await cancelRide(worker, A.session, paidCancelled);
    const now = Date.now();
    await sql(persistTo, `
      INSERT INTO flight_alerts (id, company_id, ride_id, kind, alert_key, message, created_at) VALUES ('${crypto.randomUUID()}', '${companyA}', '${cancelled}', 'delay', 'k1', 'Delayed', ${now});
      INSERT INTO driver_locations (company_id, ride_id, user_id, sharing, updated_at) VALUES ('${companyA}', '${cancelled}', '${ownerA}', 0, ${now});
      INSERT INTO location_links (id, company_id, ride_id, user_id, token_hash, expires_at, created_at) VALUES ('${crypto.randomUUID()}', '${companyA}', '${cancelled}', '${ownerA}', 'hash-${cancelled}', ${now + 1000}, ${now});
      INSERT INTO sms_messages (id, company_id, ride_id, kind, status, created_at) VALUES ('${crypto.randomUUID()}', '${companyA}', '${cancelled}', 'on_my_way', 'sent', ${now});
      INSERT INTO ride_trip_log (id, ride_id, company_id, seq, kind, source, address, actor_user_id, actor_role, created_at) VALUES ('${crypto.randomUUID()}', '${declined}', '${companyA}', 1, 'pickup', 'planned', 'Midtown', '${ownerA}', 'owner', ${now});
      INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, trip_json, created_at) VALUES ('${crypto.randomUUID()}', '${companyA}', '${paidCancelled}', 'INV-T1', 14500, '2026-12-01', 'x', 'Sample Rider', '{}', ${now});
    `);

    const trialBefore = (await call(worker, "/api/trial", { session: A.session })).data;

    // ---- validation ----
    assert.equal((await del(worker, A.session, [declined], false)).status, 400, "confirm required");
    assert.equal((await del(worker, A.session, [])).status, 400);
    assert.equal((await del(worker, A.session, ["nope"])).status, 400);
    assert.equal((await call(worker, "/api/rides/delete-selected", { method: "POST", body: { rideIds: [declined], confirm: true } })).status, 401, "signed out");

    // ---- driver refused ----
    const drv = await call(worker, "/api/drivers", { method: "POST", session: A.session, body: { name: "Dana Driver" } });
    assert.equal(drv.status, 201, JSON.stringify(drv.data));
    assert.equal((await call(worker, "/api/drivers/" + drv.data.driver.id + "/passcode", { method: "PUT", session: A.session, body: { passcode: "lake48" } })).status, 200);
    const driverLogin = await call(worker, "/api/driver-login", { method: "POST", body: { company: A.slug, name: "Dana Driver", passcode: "lake48" } });
    assert.equal(driverLogin.status, 200, JSON.stringify(driverLogin.data));
    const driverTry = await del(worker, sessionOf(driverLogin), [declined]);
    assert.equal(driverTry.status, 403, JSON.stringify(driverTry.data));

    // ---- mixed batch: declined + cancelled deleted; scheduled, requested, completed, invoiced, other company kept ----
    const res = await del(worker, A.session, [declined, cancelled, scheduled, requested, completed, paidCancelled, bCancelled, declined]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.deleted, 1, JSON.stringify(res.data));
    assert.deepEqual(res.data.ids, [cancelled]);
    assert.deepEqual(res.data.skippedIds, [{ id: declined, reason: "trip_log" }, { id: paidCancelled, reason: "invoice_or_payment" }]);
    assert.deepEqual(res.data.rejected.map((r) => r.id).sort(), [scheduled, requested, completed, bCancelled].sort());

    const aIds = await listIds(worker, A.session);
    assert.ok(!aIds.includes(cancelled), "cancelled ride deleted");
    assert.ok(aIds.includes(declined), "declined ride with trip-log entries kept");
    for (const keep of [scheduled, requested, completed, paidCancelled]) assert.ok(aIds.includes(keep), "kept " + keep);
    assert.ok((await listIds(worker, B.session)).includes(bCancelled), "other company untouched");

    const left = await sql(persistTo, `
      SELECT
        (SELECT COUNT(*) FROM flight_alerts WHERE ride_id = '${cancelled}') AS alerts,
        (SELECT COUNT(*) FROM driver_locations WHERE ride_id = '${cancelled}') AS locs,
        (SELECT COUNT(*) FROM location_links WHERE ride_id = '${cancelled}') AS links,
        (SELECT COUNT(*) FROM ride_trip_log WHERE ride_id = '${declined}') AS trip,
        (SELECT COUNT(*) FROM sms_messages WHERE company_id = '${companyA}' AND ride_id IS NULL AND status = 'sent') AS sms_unlinked,
        (SELECT COUNT(*) FROM invoices WHERE ride_id = '${paidCancelled}') AS invoices,
        (SELECT COUNT(*) FROM admin_audit WHERE action = 'rides.delete_selected') AS audits`);
    assert.deepEqual(left[0], { alerts: 0, locs: 0, links: 0, trip: 1, sms_unlinked: 1, invoices: 1, audits: 1 });

    // Trial: completed rides only; deleting declined/cancelled rides does not change it.
    const trialAfter = (await call(worker, "/api/trial", { session: A.session })).data;
    assert.deepEqual(trialAfter.trial?.ridesUsed ?? null, trialBefore.trial?.ridesUsed ?? null);

    // Cancelled rides are labeled "Cancelled" on the list (they used to show "Not started"), so owners can spot them.
    const labelCancelled = await newRide(worker, A.session, clientA, 12);
    await cancelRide(worker, A.session, labelCancelled);
    const labelRow = (await call(worker, "/api/rides", { session: A.session })).data.rides.find((r) => r.id === labelCancelled);
    assert.equal(labelRow.status, "cancelled");
    assert.equal(labelRow.schedule.now, "Cancelled");
    assert.equal((await del(worker, A.session, [labelCancelled])).data.deleted, 1);

    // Deleting again: already gone -> not found, nothing deleted.
    const again = await del(worker, A.session, [cancelled]);
    assert.equal(again.data.deleted, 0);
    assert.equal(again.data.rejected[0].reason, "not_found");

    // A declined request without trip-log entries (the usual test ride) is deleted.
    const plainDeclined = await declinedRequest(worker, A, "404-555-0203", 8);
    const plain = await del(worker, A.session, [plainDeclined]);
    assert.equal(plain.status, 200, JSON.stringify(plain.data));
    assert.equal(plain.data.deleted, 1, JSON.stringify(plain.data));
    assert.ok(!(await listIds(worker, A.session)).includes(plainDeclined));

    // ---- PayPal records: skipped and reported, and nothing in PayPal/Stripe is touched ----
    // Cancelled ride whose Nudge invoice is still "unpaid" locally but has a PayPal invoice + PayPal status.
    const ppCancelled = await newRide(worker, A.session, clientA, 9);
    await cancelRide(worker, A.session, ppCancelled);
    // Declined request with only a PayPal webhook event recorded against its invoice's PayPal id.
    const ppDeclined = await declinedRequest(worker, A, "404-555-0204", 10);
    // Cancelled ride with a PayPal invoice that was sent (paypal_sent_at) but no status yet.
    const ppSent = await newRide(worker, A.session, clientA, 11);
    await cancelRide(worker, A.session, ppSent);
    const t2 = Date.now();
    await sql(persistTo, `
      INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, trip_json, created_at, paypal_invoice_id, paypal_status)
        VALUES ('inv-pp-1', '${companyA}', '${ppCancelled}', 'INV-PP1', 14500, '2026-12-01', 'x', 'Sample Rider', '{}', ${t2}, 'INV2-PP-AAA', 'SENT');
      INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, trip_json, created_at, paypal_invoice_id)
        VALUES ('inv-pp-2', '${companyA}', '${ppDeclined}', 'INV-PP2', 14500, '2026-12-01', 'x', 'Test Rider', '{}', ${t2}, 'INV2-PP-BBB');
      INSERT INTO paypal_events (id, event_type, resource_id, company_id, result, received_at)
        VALUES ('WH-PP-BBB', 'INVOICING.INVOICE.PAID', 'INV2-PP-BBB', '${companyA}', 'paid', ${t2});
      INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, trip_json, created_at, paypal_invoice_id, paypal_sent_at)
        VALUES ('inv-pp-3', '${companyA}', '${ppSent}', 'INV-PP3', 14500, '2026-12-01', 'x', 'Sample Rider', '{}', ${t2}, 'INV2-PP-CCC', ${t2});
    `);
    const ppBefore = await sql(persistTo, `SELECT id, ride_id, paypal_invoice_id, paypal_status, paypal_sent_at FROM invoices WHERE id LIKE 'inv-pp-%' ORDER BY id;
      SELECT id, event_type, resource_id, result FROM paypal_events ORDER BY id;`);
    const ppRes = await del(worker, A.session, [ppCancelled, ppDeclined, ppSent]);
    assert.equal(ppRes.status, 200, JSON.stringify(ppRes.data));
    assert.equal(ppRes.data.deleted, 0, JSON.stringify(ppRes.data));
    assert.deepEqual(ppRes.data.skippedIds.map((k) => [k.id, k.reason]).sort(), [[ppCancelled, "paypal"], [ppDeclined, "paypal"], [ppSent, "paypal"]].sort());
    const stillThere = await listIds(worker, A.session);
    for (const id of [ppCancelled, ppDeclined, ppSent]) assert.ok(stillThere.includes(id), "PayPal ride kept " + id);
    const ppAfter = await sql(persistTo, `SELECT id, ride_id, paypal_invoice_id, paypal_status, paypal_sent_at FROM invoices WHERE id LIKE 'inv-pp-%' ORDER BY id;
      SELECT id, event_type, resource_id, result FROM paypal_events ORDER BY id;`);
    assert.deepEqual(ppAfter, ppBefore, "PayPal invoice and event rows unchanged");
    assert.equal(ppBefore.length, 2, "invoices + paypal_events result sets");
    assert.equal(ppBefore[0].length, 3);
    assert.equal(ppBefore[1].length, 1);
    assert.equal(ppBefore[0].find((i) => i.id === "inv-pp-1").paypal_status, "SENT");
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("delete selected rides: the delete code never calls PayPal or Stripe", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../app/index.js", import.meta.url), "utf8");
  const start = src.indexOf("async function deleteSelectedRides(");
  const end = src.indexOf("__name(deleteSelectedRides", start);
  assert.ok(start > 0 && end > start);
  const fn = src.slice(start, end);
  const code = fn.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /\bfetch\s*\(|\bstripe\s*\(|\bpaypal[A-Za-z]*\s*\(|verifyWebhook|applyPayPalStatus|api\.paypal\.com|api\.stripe\.com/i);
  // Every statement in the delete is a D1 statement.
  const sqls = fn.match(/env\.DB\.(prepare|batch)/g) || [];
  assert.ok(sqls.length >= 2);
});
