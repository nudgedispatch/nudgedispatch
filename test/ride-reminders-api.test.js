// Client ride messages end to end on a local Worker, a throwaway D1, a fake Bland (texts) and a fake Resend (email).
// The cron clock is fixed with RIDE_MESSAGES_TEST_NOW (ignored when SMS_MODE is live), so quiet hours are deterministic.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, readdir, copyFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { call, sql, openOwner, applyMigrations, testConfig, etDay, ADMIN, PLATFORM_EMAIL, ROOT } from "./helpers-docs.js";
import { wallToUnix } from "../app/ride-reminders.js";

const PHONE = "+14045550199";
const PHONE_DISPLAY = "404-555-0199";
const REVIEW = "https://g.page/r/CsampleReview/review";
const H = 3600e3;

async function fakeServer(reply) {
  const received = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      received.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply(received.length)));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { received, url: "http://127.0.0.1:" + server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function boot(persistTo, config, nowMs, bland, resend, extra = {}) {
  return unstable_dev("app/index.js", {
    config, local: true, persist: true, persistTo, logLevel: "error", testScheduled: true,
    vars: {
      ADMIN_TOKEN: ADMIN, SMS_MODE: "test", BLAND_API_KEY: "test-bland-key", BLAND_FROM_NUMBER: "+14045550100", BLAND_API_BASE: bland.url, SMS_TEST_ALLOWLIST: PHONE,
      RESEND_API_KEY: "test-resend-key", RESEND_API_BASE: resend.url, RIDE_REMINDER_FROM: "Nudge Dispatch <rides@mail.example.test>", APP_ORIGIN: "http://127.0.0.1:8799",
      RIDE_MESSAGES_TEST_NOW: String(nowMs), OCR_MOCK: "1", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off", ...extra
    },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

const uuid = () => crypto.randomUUID();
const q = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");

function ymd(dayOffset) { return etDay(dayOffset); }

async function addClient(persistTo, cfg, companyId, { name, phone = "", email = "", optout = null }) {
  const id = uuid();
  await sql(persistTo, cfg, `INSERT INTO clients (id, company_id, name, phone, email, notes, created_at, updated_at, reminders_optout_at) VALUES (${q(id)}, ${q(companyId)}, ${q(name)}, ${q(phone)}, ${q(email)}, '', 1, 1, ${q(optout)});`);
  return id;
}
async function addRide(persistTo, cfg, companyId, clientId, { date, time, createdAt, status = "scheduled", approval = "none", completedAt = null, pickedUpAt = null, pickup = "1 Main St, Atlanta, GA" }) {
  const id = uuid();
  await sql(persistTo, cfg, `INSERT INTO rides (id, company_id, client_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, approval, completed_at, picked_up_at)
    VALUES (${q(id)}, ${q(companyId)}, ${q(clientId)}, ${q(date)}, ${q(time)}, ${q(pickup)}, 'ATL Airport', 1, '', 5000, '', ${q(status)}, 'unpaid', ${createdAt}, ${createdAt}, ${q(approval)}, ${q(completedAt)}, ${q(pickedUpAt)});`);
  return id;
}
async function rows(persistTo, cfg, text) { return sql(persistTo, cfg, text, true); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cron(worker, times = 1) {
  await Promise.all(Array.from({ length: times }, () => worker.fetch("http://127.0.0.1/__scheduled?cron=*/5+*+*+*+*")));
  await sleep(2500);
}
async function payingCompany(persistTo, cfg, name) {
  const id = (await rows(persistTo, cfg, `SELECT id FROM companies WHERE name = '${name}'`))[0].id;
  await sql(persistTo, cfg, `UPDATE companies SET billing_plan = 'fleet', sms_addon_enabled = 1, stripe_subscription_id = 'sub_test_local', billing_status = 'active' WHERE id = '${id}';`);
  return id;
}
const tokenIn = (text) => (/\/c\/([A-Za-z0-9_-]{43})/.exec(text) || [])[1];

test("client ride messages: settings, confirmation, replies, thank-you, idempotency, lock rules", { timeout: 600000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ride-msgs-"));
  const cfg = testConfig("ride-msgs");
  const bland = await fakeServer((n) => ({ data: { message_id: "msg_" + n } }));
  const resend = await fakeServer((n) => ({ id: "em_" + n }));
  const D = ymd(0), D1 = ymd(1);
  const now = wallToUnix(D, "12:00"); // a daytime moment, whatever the real clock says
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file, now, bland, resend);
    const A = await openOwner(worker, "msgs-a@example.test", "Gate Limo");
    const B = await openOwner(worker, "msgs-b@example.test", "Locked Limo");
    const idA = await payingCompany(persistTo, cfg.file, "Gate Limo");
    const idB = await payingCompany(persistTo, cfg.file, "Locked Limo");
    assert.equal((await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { businessName: "Gate Limo", prefix: "GL-", email: "office@gate.example.test", reviewUrl: REVIEW } })).status, 200);

    // ---------- settings ----------
    const first = await call(worker, "/api/reminders/settings", { session: A.session });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.ready, true);
    assert.equal(first.data.settings.confirmOn, false, "off until the owner turns it on");
    assert.equal(first.data.settings.thanksOn, false);
    assert.equal(first.data.settings.confirmHours, 24);
    assert.equal(first.data.settings.thanksDelayMin, 45);
    assert.equal(first.data.channels.sms.ready, true);
    assert.equal(first.data.channels.email.ready, true);
    assert.equal(first.data.review.set, true);
    assert.match(first.data.previews.thanks, /Thank you for riding with Gate Limo! We look forward to driving you on your next trip\. Leave us a review: https:\/\/g\.page\/r\/CsampleReview\/review Reply STOP to opt out\./);
    assert.match(first.data.previews.confirm, /^Gate Limo: Hi Alex,/);
    const driver = await call(worker, "/api/reminders/settings", { session: A.session });
    assert.equal(driver.status, 200);
    const bad1 = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmHours: 30 } });
    assert.equal(bad1.status, 400);
    const bad2 = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmText: "Hi {nope}" } });
    assert.equal(bad2.status, 400);
    const bad3 = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { thanksText: "visit https://evil.example" } });
    assert.equal(bad3.status, 400);
    const bad4 = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { thanksDelayMin: 5 } });
    assert.equal(bad4.status, 400);
    const noCsrf = await call(worker, "/api/reminders/settings", { method: "PUT", session: { cookie: A.session.cookie }, body: { confirmOn: true } });
    assert.ok([400, 403].includes(noCsrf.status), "needs the CSRF token: " + noCsrf.status);
    const preview = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { thanksReview: false, preview: true } });
    assert.doesNotMatch(preview.data.previews.thanks, /review/i, "review line can be switched off");
    assert.equal((await call(worker, "/api/reminders/settings", { session: A.session })).data.settings.thanksReview, true, "preview does not save");
    const put = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmOn: true, confirmHours: 24, thanksOn: true, thanksDelayMin: 45 } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.equal(put.data.settings.confirmOn, true);
    const putB = await call(worker, "/api/reminders/settings", { method: "PUT", session: B.session, body: { confirmOn: true, thanksOn: true } });
    assert.equal(putB.status, 200);
    // another company's settings are separate
    assert.equal((await call(worker, "/api/reminders/settings", { session: B.session })).data.settings.confirmHours, 24);
    // switch-on time: set it explicitly (the test clock is not the real clock)
    await sql(persistTo, cfg.file, `UPDATE ride_reminder_settings SET confirm_enabled_at = ${now - 6 * H}, thanks_enabled_at = ${now - 6 * H};`);

    // ---------- rides ----------
    const created = now - 5 * 864e5;
    const avery = await addClient(persistTo, cfg.file, idA, { name: "Avery Cole", phone: PHONE_DISPLAY, email: "avery@example.test" });
    const noPhone = await addClient(persistTo, cfg.file, idA, { name: "Blake Mail", phone: "", email: "blake@example.test" });
    const stopped = await addClient(persistTo, cfg.file, idA, { name: "Casey Stop", phone: PHONE_DISPLAY, email: "casey@example.test", optout: now - 864e5 });
    const dueSms = await addRide(persistTo, cfg.file, idA, avery, { date: D1, time: "12:00", createdAt: created });
    const dueMail = await addRide(persistTo, cfg.file, idA, noPhone, { date: D1, time: "12:00", createdAt: created });
    const optedOut = await addRide(persistTo, cfg.file, idA, stopped, { date: D1, time: "12:00", createdAt: created });
    const cancelled = await addRide(persistTo, cfg.file, idA, avery, { date: D1, time: "12:00", createdAt: created, status: "cancelled" });
    const requested = await addRide(persistTo, cfg.file, idA, avery, { date: D1, time: "12:00", createdAt: created, approval: "requested" });
    const notYet = await addRide(persistTo, cfg.file, idA, avery, { date: D1, time: "13:00", createdAt: created });
    const tooClose = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "13:30", createdAt: now - H });
    const beforeEnabled = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "16:00", createdAt: created });
    const lockedClient = await addClient(persistTo, cfg.file, idB, { name: "Dana Lock", phone: PHONE_DISPLAY });
    const lockedRide = await addRide(persistTo, cfg.file, idB, lockedClient, { date: D1, time: "12:00", createdAt: created });
    // Company B is locked: subscription canceled and the paid period ended.
    await sql(persistTo, cfg.file, `UPDATE companies SET billing_status = 'canceled', billing_paid_through = ${now - 864e5}, billing_last_paid_at = ${now - 40 * 864e5} WHERE id = '${idB}';`);
    // thank-you candidates
    const thanksDue = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "09:00", createdAt: created, status: "completed", completedAt: now - 50 * 60e3, pickedUpAt: now - 90 * 60e3 });
    const thanksSoon = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "09:30", createdAt: created, status: "completed", completedAt: now - 20 * 60e3, pickedUpAt: now - 60 * 60e3 });
    const thanksNoPickup = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "08:00", createdAt: created, status: "completed", completedAt: now - 60 * 60e3, pickedUpAt: null });
    const thanksOptOut = await addRide(persistTo, cfg.file, idA, stopped, { date: D, time: "08:30", createdAt: created, status: "completed", completedAt: now - 60 * 60e3, pickedUpAt: now - 100 * 60e3 });
    const thanksOld = await addRide(persistTo, cfg.file, idA, avery, { date: ymd(-3), time: "08:30", createdAt: created, status: "completed", completedAt: now - 50 * H, pickedUpAt: now - 51 * H });
    const thanksBefore = await addRide(persistTo, cfg.file, idA, avery, { date: D, time: "07:00", createdAt: created, status: "completed", completedAt: now - 7 * H, pickedUpAt: now - 8 * H });
    const thanksMail = await addRide(persistTo, cfg.file, idA, noPhone, { date: D, time: "09:15", createdAt: created, status: "completed", completedAt: now - 55 * 60e3, pickedUpAt: now - 100 * 60e3 });

    // ---------- cron: two overlapping runs send each message exactly once ----------
    await cron(worker, 2);
    const confirmTexts = bland.received.filter((m) => /-confirm$/.test(m.headers["idempotency-key"] || ""));
    const thanksTexts = bland.received.filter((m) => /-thanks$/.test(m.headers["idempotency-key"] || ""));
    assert.equal(confirmTexts.length, 1, "one confirmation text: " + JSON.stringify(bland.received.map((m) => m.headers["idempotency-key"])));
    assert.equal(confirmTexts[0].headers["idempotency-key"], `nudge-${dueSms}-confirm`);
    assert.equal(confirmTexts[0].body.user_number, PHONE);
    const smsBody = confirmTexts[0].body.agent_message;
    assert.match(smsBody, /^Gate Limo: Hi Avery, please confirm your pickup on /);
    assert.match(smsBody, / at 12:00 PM from 1 Main St\./);
    assert.match(smsBody, /Reply STOP to opt out\.$/);
    const token = tokenIn(smsBody);
    assert.ok(token, "the text carries the confirm link");
    assert.equal(thanksTexts.length, 1, "one thank-you text");
    assert.equal(thanksTexts[0].headers["idempotency-key"], `nudge-${thanksDue}-thanks`);
    assert.match(thanksTexts[0].body.agent_message, /^Thank you for riding with Gate Limo! We look forward to driving you on your next trip\. Leave us a review: https:\/\/g\.page\/r\/CsampleReview\/review Reply STOP to opt out\.$/);
    const mails = resend.received;
    const confirmMail = mails.find((m) => /please confirm/.test(m.body.subject));
    const thanksMail1 = mails.find((m) => /Thank you for riding/.test(m.body.subject));
    assert.equal(mails.length, 2, "one confirmation email and one thank-you email: " + mails.map((m) => m.body.subject).join(" | "));
    assert.deepEqual(confirmMail.body.to, ["blake@example.test"]);
    assert.match(confirmMail.body.from, /^Gate Limo <rides@mail\.example\.test>$/);
    assert.equal(confirmMail.body.reply_to, "office@gate.example.test");
    assert.match(confirmMail.body.text, /\/c\/[A-Za-z0-9_-]{43}/);
    assert.doesNotMatch(confirmMail.body.text, /STOP/);
    assert.deepEqual(thanksMail1.body.to, ["blake@example.test"]);
    assert.equal(confirmMail.headers["idempotency-key"], `nudge-${dueMail}-confirm`);

    const rr = await rows(persistTo, cfg.file, "SELECT ride_id, kind, status, channel, reason, response FROM ride_reminders ORDER BY created_at");
    const by = (rideId, kind) => rr.find((x) => x.ride_id === rideId && x.kind === kind);
    assert.equal(by(dueSms, "confirm").status, "sent");
    assert.equal(by(dueSms, "confirm").channel, "sms");
    assert.equal(by(dueMail, "confirm").channel, "email");
    assert.equal(by(optedOut, "confirm").status, "skipped");
    assert.equal(by(optedOut, "confirm").reason, "opted_out");
    assert.equal(by(tooClose, "confirm").reason, "too_close");
    assert.equal(by(beforeEnabled, "confirm").reason, "before_enabled");
    for (const id of [cancelled, requested, notYet, lockedRide]) assert.equal(by(id, "confirm"), undefined, "no reminder row for " + id);
    assert.equal(by(thanksDue, "thanks").status, "sent");
    assert.equal(by(thanksMail, "thanks").channel, "email");
    assert.equal(by(thanksOptOut, "thanks").reason, "opted_out");
    assert.equal(by(thanksOld, "thanks"), undefined, "a ride completed two days ago is never thanked");
    assert.equal(by(thanksBefore, "thanks").reason, "before_enabled");
    for (const id of [thanksSoon, thanksNoPickup]) assert.equal(by(id, "thanks"), undefined, "no thank-you row for " + id);
    // Only the last four digits are kept, never the number or the text.
    const sent = await rows(persistTo, cfg.file, "SELECT kind, to_last4, status, reason FROM sms_messages WHERE kind IN ('confirm', 'thanks')");
    assert.deepEqual(sent.map((x) => [x.kind, x.to_last4, x.status]).sort(), [["confirm", "0199", "sent"], ["thanks", "0199", "sent"]]);
    const dump = JSON.stringify(await rows(persistTo, cfg.file, "SELECT * FROM ride_reminders")) + JSON.stringify(sent);
    assert.ok(!dump.includes(token), "the raw token is never stored");
    assert.ok(!dump.includes("5550199"), "no phone number stored in the new tables");

    // ---------- a second run changes nothing ----------
    const before = { b: bland.received.length, r: resend.received.length };
    await cron(worker, 1);
    assert.deepEqual({ b: bland.received.length, r: resend.received.length }, before, "idempotent: no repeat sends");

    // ---------- owner sees the status; nothing private leaks ----------
    let rides = await call(worker, "/api/rides?tab=all", { session: A.session });
    const rideRow = (id) => rides.data.rides.find((r) => r.id === id);
    assert.equal(rideRow(dueSms).confirmation.state, "awaiting");
    assert.equal(rideRow(dueSms).confirmation.label, "Awaiting reply");
    assert.equal(rideRow(dueSms).confirmation.channel, "sms");
    assert.equal(rideRow(notYet).confirmation, undefined);

    // ---------- the client's page ----------
    const page = await call(worker, "/api/confirm/" + token);
    assert.equal(page.status, 200, JSON.stringify(page.data));
    assert.equal(page.data.state, "open");
    assert.equal(page.data.business, "Gate Limo");
    assert.equal(page.data.firstName, "Avery");
    assert.equal(page.data.time, "12:00 PM");
    assert.equal(page.data.pickup, "1 Main St, Atlanta, GA");
    assert.ok(!JSON.stringify(page.data).includes("5550199"), "no client phone on the public page");
    assert.ok(!JSON.stringify(page.data).includes("avery@example"), "no client email on the public page");
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal((await call(worker, "/api/confirm/" + "A".repeat(43))).status, 404);
    assert.equal((await call(worker, "/api/confirm/short")).status, 404);
    const shell = await worker.fetch("http://127.0.0.1/c/" + token);
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /confirm\.js/);
    assert.match(shell.headers.get("content-security-policy") || "", /style-src 'self'/);
    const js = await worker.fetch("http://127.0.0.1/confirm.js");
    assert.equal(js.status, 200);
    const yes = await call(worker, "/api/confirm/" + token, { method: "POST", body: { answer: "yes" } });
    assert.equal(yes.status, 200, JSON.stringify(yes.data));
    assert.equal((await call(worker, "/api/confirm/" + token, { method: "POST", body: { answer: "maybe" } })).status, 400);
    rides = await call(worker, "/api/rides?tab=all", { session: A.session });
    assert.equal(rideRow(dueSms).confirmation.state, "confirmed");
    // an edit of the pickup time after "all good" is flagged
    await sql(persistTo, cfg.file, `UPDATE rides SET pickup_time = '12:30' WHERE id = '${dueSms}';`);
    rides = await call(worker, "/api/rides?tab=all", { session: A.session });
    assert.equal(rideRow(dueSms).confirmation.state, "stale");
    await sql(persistTo, cfg.file, `UPDATE rides SET pickup_time = '12:00' WHERE id = '${dueSms}';`);
    const note = "Flight moved to 3pm <script>alert(1)</script>";
    const changed = await call(worker, "/api/confirm/" + token, { method: "POST", body: { answer: "changed", note } });
    assert.equal(changed.status, 200);
    const one = await call(worker, "/api/rides/" + dueSms, { session: A.session });
    assert.equal(one.data.ride.confirmation.state, "changed");
    assert.equal(one.data.ride.confirmation.label, "Change requested");
    assert.equal(one.data.ride.confirmation.note, note, "stored as text; the app escapes it when drawing");
    assert.ok([403, 404].includes((await call(worker, "/api/rides/" + dueSms, { session: B.session })).status), "another company cannot read it");
    const long = await call(worker, "/api/confirm/" + token, { method: "POST", body: { answer: "changed", note: "x".repeat(900) } });
    assert.equal(long.status, 200);
    assert.equal((await call(worker, "/api/rides/" + dueSms, { session: A.session })).data.ride.confirmation.note.length, 500);
    // after the ride is cancelled the page is closed
    await sql(persistTo, cfg.file, `UPDATE rides SET status = 'cancelled' WHERE id = '${dueSms}';`);
    assert.equal((await call(worker, "/api/confirm/" + token)).data.state, "cancelled");
    assert.equal((await call(worker, "/api/confirm/" + token, { method: "POST", body: { answer: "yes" } })).status, 409);
    await sql(persistTo, cfg.file, `UPDATE rides SET status = 'scheduled' WHERE id = '${dueSms}';`);

    // ---------- Stop these reminders ----------
    const stop = await call(worker, "/api/confirm/" + token + "/stop", { method: "POST", body: {} });
    assert.equal(stop.status, 200);
    assert.equal((await rows(persistTo, cfg.file, `SELECT reminders_optout_at FROM clients WHERE id = '${avery}'`))[0].reminders_optout_at > 0, true);

    // ---------- Sent texts shows the new kinds ----------
    const list = await call(worker, "/api/sms/messages", { session: A.session });
    assert.deepEqual(list.data.texts.map((t) => t.kindLabel).sort(), ["Ride confirmation", "Thank you"]);

    // ---------- settings off: nothing more is sent ----------
    await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmOn: false, thanksOn: false } });
    const later = await addRide(persistTo, cfg.file, idA, noPhone, { date: D1, time: "12:00", createdAt: created });
    await cron(worker, 1);
    assert.equal((await rows(persistTo, cfg.file, `SELECT count(*) n FROM ride_reminders WHERE ride_id = '${later}'`))[0].n, 0);
  } finally {
    if (worker) await worker.stop();
    await bland.close();
    await resend.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("client ride messages: nothing goes out during quiet hours, and a late booking that cannot be confirmed in time is skipped", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ride-quiet-"));
  const cfg = testConfig("ride-quiet");
  const bland = await fakeServer((n) => ({ data: { message_id: "msg_" + n } }));
  const resend = await fakeServer((n) => ({ id: "em_" + n }));
  const D = ymd(0), D1 = ymd(1);
  const now = wallToUnix(D, "22:00");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file, now, bland, resend);
    const A = await openOwner(worker, "quiet-a@example.test", "Night Limo");
    const id = await payingCompany(persistTo, cfg.file, "Night Limo");
    assert.equal((await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmOn: true, thanksOn: true } })).status, 200);
    await sql(persistTo, cfg.file, `UPDATE ride_reminder_settings SET confirm_enabled_at = ${now - 6 * H}, thanks_enabled_at = ${now - 6 * H};`);
    const c = await addClient(persistTo, cfg.file, id, { name: "Eli Night", phone: PHONE_DISPLAY });
    const atTarget = await addRide(persistTo, cfg.file, id, c, { date: D1, time: "22:00", createdAt: now - 5 * 864e5 });
    const lateBooking = await addRide(persistTo, cfg.file, id, c, { date: D1, time: "09:00", createdAt: now - 3600e3 });
    const thanks = await addRide(persistTo, cfg.file, id, c, { date: D, time: "19:00", createdAt: now - 864e5, status: "completed", completedAt: now - 60 * 60e3, pickedUpAt: now - 100 * 60e3 });
    await cron(worker, 1);
    assert.equal(bland.received.length, 0, "no text at 10pm");
    assert.equal(resend.received.length, 0);
    const rr = await rows(persistTo, cfg.file, "SELECT ride_id, kind, status, reason FROM ride_reminders");
    assert.equal(rr.find((x) => x.ride_id === atTarget), undefined, "waits for 8am, nothing recorded");
    assert.equal(rr.find((x) => x.ride_id === thanks), undefined, "thank-you waits for 8am");
    const skipped = rr.find((x) => x.ride_id === lateBooking);
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.reason, "quiet_too_close");
  } finally {
    if (worker) await worker.stop();
    await bland.close();
    await resend.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("client ride messages: before migration 0032 is applied everything stays quiet and the rest of the app works", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-ride-nomig-"));
  const migDir = await mkdtemp(join(tmpdir(), "nudge-mig-"));
  for (const f of await readdir(join(ROOT, "migrations"))) if (f !== "0032_ride_reminders.sql") await copyFile(join(ROOT, "migrations", f), join(migDir, f));
  const cfgFile = join(ROOT, ".wrangler-test-ride-nomig.toml");
  const src = readFileSync(join(ROOT, "wrangler.toml"), "utf8").replace(/^\[ai\]\nbinding = "AI"\n/m, "").replace('migrations_dir = "migrations"', `migrations_dir = "${migDir}"`);
  writeFileSync(cfgFile, src);
  const bland = await fakeServer((n) => ({ data: { message_id: "msg_" + n } }));
  const resend = await fakeServer((n) => ({ id: "em_" + n }));
  let worker;
  try {
    await applyMigrations(persistTo, cfgFile);
    worker = await boot(persistTo, cfgFile, wallToUnix(ymd(0), "12:00"), bland, resend);
    const A = await openOwner(worker, "nomig@example.test", "Old Schema Limo");
    const get = await call(worker, "/api/reminders/settings", { session: A.session });
    assert.equal(get.status, 200);
    assert.equal(get.data.ready, false);
    const put = await call(worker, "/api/reminders/settings", { method: "PUT", session: A.session, body: { confirmOn: true } });
    assert.equal(put.status, 409);
    assert.match(put.data.error, /database update/);
    assert.equal((await call(worker, "/api/confirm/" + "A".repeat(43))).status, 404);
    await cron(worker, 1);
    assert.equal(bland.received.length, 0);
    const rides = await call(worker, "/api/rides?tab=all", { session: A.session });
    assert.equal(rides.status, 200);
    assert.equal((await call(worker, "/api/rides/" + uuid(), { session: A.session })).status, 404);
  } finally {
    if (worker) await worker.stop();
    await bland.close();
    await resend.close();
    await rm(cfgFile, { force: true });
    await rm(persistTo, { recursive: true, force: true });
    await rm(migDir, { recursive: true, force: true });
  }
});
