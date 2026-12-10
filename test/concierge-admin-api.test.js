// Concierge admin page API (Dec 10, 2026): access rules, hotels, invites (create, resend, cancel), status changes,
// email through a local Resend stand-in, and the read-only lists. Local Worker, throwaway D1.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, applyMigrations, localSql, boot, owner, concierge, hotel } from "./helpers-concierge.js";
import { isConciergeAdmin } from "../app/concierge-admin-api.js";

const BOSS = "boss-owner@example.test";
const PLAT = "platform-admin@example.test";

test("isConciergeAdmin: platform admins and allowlisted owners only", () => {
  const env = { PLATFORM_ADMIN_EMAILS: " Boss-Owner@Example.test , bad" };
  assert.equal(isConciergeAdmin(env, { platformAdmin: true, role: "platform_admin" }), true);
  assert.equal(isConciergeAdmin(env, { role: "owner", companyId: "c1", email: "boss-owner@example.test" }), true);
  assert.equal(isConciergeAdmin(env, { role: "owner", companyId: "c1", email: "other@example.test" }), false);
  assert.equal(isConciergeAdmin(env, { role: "driver", companyId: "c1", email: "boss-owner@example.test" }), false);
  assert.equal(isConciergeAdmin({}, { role: "owner", companyId: "c1", email: "boss-owner@example.test" }), false, "no allowlist: nobody");
  assert.equal(isConciergeAdmin(env, null), false);
});

test("concierge admin API: access, hotels, invites, resend, cancel, status, email, lists", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-admin-"));
  const mails = [];
  const mock = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      mails.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body || "{}") });
      res.setHeader("content-type", "application/json");
      if (mails.failNext) { mails.failNext = false; res.statusCode = 403; return res.end("{}"); }
      res.end('{"id":"x"}');
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo, { PLATFORM_ADMIN_EMAILS: `${BOSS},${PLAT}`, RESEND_API_KEY: "test-resend-key", CB_RESEND_TEST: "http://127.0.0.1:" + mock.address().port, CANCEL_NOTIFY_FROM: "Nudge <invites@example.test>" });

    const boss = await owner(worker, BOSS, "Boss Limo");
    const plain = await owner(worker, "plain-owner@example.test", "Plain Limo");
    await owner(worker, PLAT, "Placeholder");
    await localSql(persistTo, `UPDATE users SET platform_admin = 1 WHERE email = '${PLAT}'`);
    const platLogin = await call(worker, "/api/login", { method: "POST", body: { email: PLAT, password: "sample-owner-pass" } });
    assert.equal(platLogin.status, 200);
    const plat = { cookie: platLogin.cookie, csrf: platLogin.data.csrf };

    // The profile tells the app who sees the Admin entry.
    assert.equal((await call(worker, "/api/me", { session: boss })).data.conciergeAdmin, true);
    assert.equal((await call(worker, "/api/me", { session: plat })).data.conciergeAdmin, true);
    assert.equal((await call(worker, "/api/me", { session: plain })).data.conciergeAdmin, false);

    // Access: signed out 401; plain owner, concierge session and the admin token alone: 404. Never data.
    const h = await hotel(worker, "Existing Hotel");
    const maya = await concierge(worker, { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: h.id });
    const routes = [["GET", "/api/concierge-admin/overview"], ["GET", "/api/concierge-admin/requests"], ["GET", "/api/concierge-admin/me"], ["POST", "/api/concierge-admin/hotels"],
      ["PUT", `/api/concierge-admin/hotels/${h.id}`], ["POST", `/api/concierge-admin/hotels/${h.id}/status`], ["POST", `/api/concierge-admin/hotels/${h.id}/concierges`],
      ["POST", `/api/concierge-admin/concierges/${maya.id}/invite`], ["POST", `/api/concierge-admin/concierges/${maya.id}/cancel`], ["POST", `/api/concierge-admin/concierges/${maya.id}/status`], ["POST", "/api/concierge-admin/places"]];
    for (const [method, path] of routes) {
      const body = method === "GET" ? undefined : {};
      assert.equal((await call(worker, path, { method, body })).status, 401, "signed out " + path);
      assert.equal((await call(worker, path, { method, body, session: plain })).status, 404, "plain owner " + path);
      assert.equal((await call(worker, path, { method, body, session: maya })).status, 401, "concierge session " + path);
      assert.equal((await call(worker, path, { method, body, admin: true })).status, 401, "admin token is not a sign-in " + path);
    }
    // A driver of the allowlisted owner's own company never qualifies.
    const driver = await call(worker, "/api/drivers", { method: "POST", session: boss, body: { name: "Dee Driver", vehicle: "SUV", plate: "ABC1234" } });
    assert.ok(driver.status === 200 || driver.status === 201, JSON.stringify(driver.data));
    // CSRF is needed for changes.
    assert.equal((await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: { cookie: boss.cookie }, body: { name: "X", address: "1 Main St" } })).status, 403);
    // Even the allowlisted address does not help on a mismatched list.
    const noList = await boot(persistTo, { PLATFORM_ADMIN_EMAILS: "" });
    assert.equal((await call(noList, "/api/concierge-admin/overview", { session: boss })).status, 404, "empty allowlist: nobody");
    await noList.stop();

    // Hotels: add (geocoded), validation, edit, contact fields, deactivate and reactivate.
    assert.equal((await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: boss, body: { name: "", address: "x" } })).status, 400);
    assert.equal((await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: boss, body: { name: "No Address" } })).status, 400);
    const made = await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: boss, body: { name: "Avalon Hotel", address: "400 Avalon Blvd, Alpharetta, GA", contactName: "Front Desk", contactEmail: "desk@avalon.example", contactPhone: "(404) 555-0100" } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const hid = made.data.hotelId;
    let ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    assert.equal(ov.ok, true);
    assert.equal(ov.email.ready, true);
    const av = ov.hotels.find((x) => x.id === hid);
    assert.equal(av.hasPoint, true);
    assert.equal(av.status, "active");
    assert.equal(av.contactEmail, "desk@avalon.example");
    assert.equal(ov.hotels.length, 2);
    const edit = await call(worker, `/api/concierge-admin/hotels/${hid}`, { method: "PUT", session: plat, body: { name: "Avalon Hotel Alpharetta", address: "400 Avalon Blvd, Alpharetta, GA", contactName: "Night Desk" } });
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    av.name = "";
    ov = (await call(worker, "/api/concierge-admin/overview", { session: plat })).data;
    const av2 = ov.hotels.find((x) => x.id === hid);
    assert.equal(av2.name, "Avalon Hotel Alpharetta");
    assert.equal(av2.contactName, "Night Desk");
    assert.equal(av2.contactEmail, "desk@avalon.example", "unsent fields keep their value");
    assert.equal((await call(worker, `/api/concierge-admin/hotels/${hid}`, { method: "PUT", session: boss, body: { contactEmail: "nope" } })).status, 400);
    assert.equal((await call(worker, `/api/concierge-admin/hotels/${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`, { method: "PUT", session: boss, body: {} })).status, 404);

    // Invite: validation, create with email, link returned once, hash only stored.
    const inv = (body, session = boss) => call(worker, `/api/concierge-admin/hotels/${hid}/concierges`, { method: "POST", session, body });
    assert.equal((await inv({ firstName: "", lastInitial: "B", email: "jesse@avalon.example" })).status, 400);
    assert.equal((await inv({ firstName: "Jesse", lastInitial: "BB", email: "jesse@avalon.example" })).status, 400);
    assert.equal((await inv({ firstName: "Jesse", lastInitial: "B", email: "not-an-email" })).status, 400);
    const one = await inv({ firstName: "Jesse", lastInitial: "b", email: "Jesse@Avalon.example", sendEmail: true });
    assert.equal(one.status, 201, JSON.stringify(one.data));
    assert.equal(one.data.concierge.name, "Jesse B.");
    assert.match(one.data.setupUrl, /^http:\/\/127\.0\.0\.1\/concierge\/#\/setup\/[A-Za-z0-9_-]{43}$/);
    assert.equal(one.data.emailed, true);
    assert.equal(mails.length, 1);
    assert.equal(mails[0].path, "/emails");
    assert.equal(mails[0].auth, "Bearer test-resend-key");
    assert.deepEqual(mails[0].body.to, ["jesse@avalon.example"]);
    assert.ok(mails[0].body.text.includes(one.data.setupUrl), "the email carries the link");
    assert.equal(mails[0].body.from, "Nudge <invites@example.test>");
    assert.equal((await inv({ firstName: "Jesse", lastInitial: "B", email: "jesse@avalon.example" })).status, 409, "same email twice");
    const noMail = await inv({ firstName: "Pat", lastInitial: "Q", email: "pat@avalon.example" });
    assert.equal(noMail.data.emailed, false);
    assert.equal(mails.length, 1, "no email unless asked");
    mails.failNext = true;
    const failed = await inv({ firstName: "Lee", lastInitial: "Z", email: "lee@avalon.example", sendEmail: true });
    assert.equal(failed.status, 201);
    assert.equal(failed.data.emailed, false);
    assert.ok(failed.data.emailNote && failed.data.setupUrl, "a failed email still gives the link");

    ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    const list = ov.hotels.find((x) => x.id === hid).concierges;
    assert.deepEqual(list.map((c) => [c.name, c.status]), [["Jesse B.", "invited"], ["Pat Q.", "invited"], ["Lee Z.", "invited"]]);
    assert.ok(!JSON.stringify(ov).includes(one.data.setupUrl.split("/").pop()), "the token is never listed");

    // The link works once on the concierge side.
    const token = one.data.setupUrl.split("/").pop();
    const setup = await call(worker, "/api/concierge/setup", { method: "POST", body: { token, password: "concierge-pass-123", policyConfirmed: true } });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    assert.equal((await call(worker, "/api/concierge/setup", { method: "POST", body: { token, password: "concierge-pass-123", policyConfirmed: true } })).status, 400);
    ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    const jesse = ov.hotels.find((x) => x.id === hid).concierges.find((c) => c.name === "Jesse B.");
    assert.equal(jesse.status, "active");
    assert.ok(jesse.lastSignInAt === null, "setup is not a sign-in");
    await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } });
    ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    assert.ok(ov.hotels.find((x) => x.id === hid).concierges.find((c) => c.name === "Jesse B.").lastSignInAt > 0);

    // Resend (invited): a new link, the old one stops working, optional email.
    const pat = list.find((c) => c.name === "Pat Q.");
    const oldToken = noMail.data.setupUrl.split("/").pop();
    const re = await call(worker, `/api/concierge-admin/concierges/${pat.id}/invite`, { method: "POST", session: boss, body: { sendEmail: true } });
    assert.equal(re.status, 200, JSON.stringify(re.data));
    assert.equal(re.data.reset, false);
    assert.equal(re.data.emailed, true);
    assert.equal(mails.length, 3, "one earlier send was refused by the mock");
    assert.notEqual(re.data.setupUrl.split("/").pop(), oldToken);
    assert.equal((await call(worker, "/api/concierge/setup", { method: "POST", body: { token: oldToken, password: "concierge-pass-123", policyConfirmed: true } })).status, 400, "old link is dead");
    // Active person: a password-reset link instead (they stay active until they use it).
    const jesseReset = await call(worker, `/api/concierge-admin/concierges/${jesse.id}/invite`, { method: "POST", session: boss, body: {} });
    assert.equal(jesseReset.data.reset, true);
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/cancel`, { method: "POST", session: boss, body: {} })).data.removed, false, "cancelling a reset link keeps the account");
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/cancel`, { method: "POST", session: boss, body: {} })).status, 409);

    // Cancel a pending invite: the row goes away and the email is free again.
    const lee = list.find((c) => c.name === "Lee Z.");
    const cancel = await call(worker, `/api/concierge-admin/concierges/${lee.id}/cancel`, { method: "POST", session: boss, body: {} });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.data.removed, true);
    assert.equal((await call(worker, "/api/concierge/setup", { method: "POST", body: { token: failed.data.setupUrl.split("/").pop(), password: "concierge-pass-123", policyConfirmed: true } })).status, 400);
    assert.equal((await inv({ firstName: "Lee", lastInitial: "Z", email: "lee@avalon.example" })).status, 201, "email can be invited again");

    // Deactivate / reactivate a concierge: signed out and blocked, then back.
    const sessionJ = await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } });
    const sj = { cookie: sessionJ.cbCookie, csrf: sessionJ.data.csrf };
    assert.equal((await call(worker, "/api/concierge/me", { session: sj })).status, 200);
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/status`, { method: "POST", session: boss, body: { status: "bogus" } })).status, 400);
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/status`, { method: "POST", session: boss, body: { status: "deactivated" } })).status, 200);
    assert.equal((await call(worker, "/api/concierge/me", { session: sj })).status, 401, "deactivating signs them out");
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } })).status, 403);
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/invite`, { method: "POST", session: boss, body: {} })).status, 409, "no links for a deactivated person");
    ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    assert.equal(ov.hotels.find((x) => x.id === hid).concierges.find((c) => c.id === jesse.id).status, "deactivated");
    assert.equal((await call(worker, `/api/concierge-admin/concierges/${jesse.id}/status`, { method: "POST", session: boss, body: { status: "active" } })).status, 200);
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } })).status, 200);

    // Deactivate a hotel: its people can't sign in; no invites; reactivate restores.
    assert.equal((await call(worker, `/api/concierge-admin/hotels/${hid}/status`, { method: "POST", session: boss, body: { status: "deactivated" } })).status, 200);
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } })).status, 403);
    assert.equal((await inv({ firstName: "New", lastInitial: "P", email: "new@avalon.example" })).status, 409);
    assert.equal((await call(worker, `/api/concierge-admin/hotels/${hid}/status`, { method: "POST", session: boss, body: { status: "active" } })).status, 200);
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "jesse@avalon.example", password: "concierge-pass-123" } })).status, 200);

    // Audit: actions are recorded by the signed-in admin, with no links, tokens or emails in the detail.
    const aud = await call(worker, "/api/platform/audit", { session: plat });
    const mine = aud.data.audit.filter((a) => a.action.startsWith("cb.admin."));
    assert.ok(mine.length >= 10, String(mine.length));
    assert.ok(mine.some((a) => a.action === "cb.admin.concierge.invite") && mine.some((a) => a.action === "cb.admin.concierge.cancel_invite") && mine.some((a) => a.action === "cb.admin.hotel.create"));
    const blob = JSON.stringify(mine);
    assert.ok(!blob.includes("/setup/") && !blob.includes("@avalon.example") && !blob.includes(token));

    // Read-only lists: requests (no guest data) and commission totals, from seeded rows.
    const now = Date.now();
    const month = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7);
    await localSql(persistTo, `INSERT INTO cb_commissions (id, ride_id, request_id, company_id, concierge_id, hotel_id, fare_cents, commission_cents, rule_json, earned_month, status, created_at, updated_at) VALUES ('c1','r1','q1','co1','${jesse.id}','${hid}',10000,1000,'{}','${month}','earned',${now},${now}), ('c2','r2','q2','co1','${jesse.id}','${hid}',5000,500,'{}','2020-01','earned',${now},${now}), ('c3','r3','q3','co1','${jesse.id}','${hid}',9000,900,'{}','${month}','void',${now},${now})`);
    const co = (await call(worker, "/api/me", { session: boss })).data;
    assert.ok(co.companyName);
    ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    const ledger = ov.hotels.find((x) => x.id === hid).ledger;
    assert.deepEqual(ledger, { lines: 2, commissionCents: 1500, fareCents: 15000, monthCommissionCents: 1000 }, "void lines are left out");
    const rq = await call(worker, `/api/concierge-admin/requests?hotelId=${hid}`, { session: boss });
    assert.equal(rq.status, 200);
    assert.deepEqual(rq.data.requests, []);
    // Address suggestions route answers for admins (local: no Google key, proxy unreachable offline: empty list is fine).
    const places = await call(worker, "/api/concierge-admin/places", { method: "POST", session: plat, body: { q: "40" } });
    assert.equal(places.status, 200);
    assert.deepEqual(places.data.suggestions, []);
  } finally {
    if (worker) await worker.stop();
    mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("concierge admin API: works before migration 0031 (no hotel contact columns), and without email set up", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-admin-pre-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    for (const c of ["contact_name", "contact_email", "contact_phone"]) await localSql(persistTo, `ALTER TABLE cb_hotels DROP COLUMN ${c}`);
    worker = await boot(persistTo, { PLATFORM_ADMIN_EMAILS: BOSS });
    const boss = await owner(worker, BOSS, "Boss Limo");
    const made = await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: boss, body: { name: "Avalon Hotel", address: "400 Avalon Blvd, Alpharetta, GA", contactName: "ignored" } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    assert.equal(ov.contactReady, false);
    assert.equal(ov.email.ready, false, "no Resend key: no email");
    assert.equal(ov.hotels[0].contactName, "");
    assert.equal((await call(worker, `/api/concierge-admin/hotels/${made.data.hotelId}`, { method: "PUT", session: boss, body: { name: "Avalon Renamed", address: "400 Avalon Blvd, Alpharetta, GA" } })).status, 200);
    const inv = await call(worker, `/api/concierge-admin/hotels/${made.data.hotelId}/concierges`, { method: "POST", session: boss, body: { firstName: "Jesse", lastInitial: "B", email: "jesse@avalon.example", sendEmail: true } });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.emailed, false);
    assert.match(inv.data.emailNote, /set up yet/);
    assert.ok(inv.data.setupUrl);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("concierge admin API: prod-like Resend test sender (403) still returns the setup link; duplicate email points at the existing person", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-admin-403-"));
  const hits = [];
  const mock = createServer((req, res) => {
    hits.push(req.url);
    res.statusCode = 403;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ statusCode: 403, message: "You can only send testing emails to your own email address." }));
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo, { PLATFORM_ADMIN_EMAILS: BOSS, RESEND_API_KEY: "test-resend-key", CB_RESEND_TEST: "http://127.0.0.1:" + mock.address().port, CANCEL_NOTIFY_FROM: "Nudge Dispatch <onboarding@resend.dev>" });
    const boss = await owner(worker, BOSS, "Boss Limo");
    const made = await call(worker, "/api/concierge-admin/hotels", { method: "POST", session: boss, body: { name: "Hotel Avalon", address: "400 Avalon Blvd, Alpharetta, GA" } });
    const hid = made.data.hotelId;
    const ov = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data;
    assert.equal(ov.email.ready, false, "test sender: the page does not offer email");
    assert.equal(ov.email.testSender, true);

    const inv = await call(worker, `/api/concierge-admin/hotels/${hid}/concierges`, { method: "POST", session: boss, body: { firstName: "Jesse", lastInitial: "B", email: "jesse@avalon.example", sendEmail: true } });
    assert.equal(inv.status, 201, JSON.stringify(inv.data));
    assert.match(inv.data.setupUrl, /\/concierge\/#\/setup\/[A-Za-z0-9_-]{43}$/, "link returned");
    assert.equal(inv.data.emailed, false);
    assert.equal(inv.data.emailNote, "Email isn't set up yet, copy or share this link.");
    assert.equal(hits.length, 0, "the test sender is skipped, not called");
    const id = inv.data.concierge.id;

    // New link on the invited person.
    const re = await call(worker, `/api/concierge-admin/concierges/${id}/invite`, { method: "POST", session: boss, body: { sendEmail: true } });
    assert.equal(re.status, 200);
    assert.match(re.data.setupUrl, /\/concierge\/#\/setup\/[A-Za-z0-9_-]{43}$/);
    assert.notEqual(re.data.setupUrl, inv.data.setupUrl);
    assert.equal(re.data.emailNote, "Email isn't set up yet, copy or share this link.");
    const setup = await call(worker, "/api/concierge/setup", { method: "POST", body: { token: re.data.setupUrl.split("/").pop(), password: "concierge-pass-123", policyConfirmed: true } });
    assert.equal(setup.status, 200, "the newest link works");

    // Duplicate email: 409 carries the existing person so the UI can offer New link / Show.
    const dup = await call(worker, `/api/concierge-admin/hotels/${hid}/concierges`, { method: "POST", session: boss, body: { firstName: "Jesse", lastInitial: "B", email: "JESSE@avalon.example" } });
    assert.equal(dup.status, 409);
    assert.deepEqual(dup.data.existing, { id, hotelId: hid, name: "Jesse B.", status: "active", sameHotel: true });

    // The hotel's concierge list includes the invited/active person.
    const list = (await call(worker, "/api/concierge-admin/overview", { session: boss })).data.hotels.find((h) => h.id === hid).concierges;
    assert.equal(list.length, 1);
    assert.equal(list[0].id, id);
  } finally {
    if (worker) await worker.stop();
    mock.close();
    await rm(persistTo, { recursive: true, force: true });
  }
});
