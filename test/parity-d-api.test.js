// Iron Gate parity, batch D (Dec 10, 2026): invoice extra charges, Cash App QR, PDF, owner-tapped invoice link text,
// review request text. Local Worker + throwaway D1 + a fake Bland only. The second test runs without migration 0028.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unstable_dev } from "wrangler";
import { call, sql, openOwner, applyMigrations, testConfig, etDay, ADMIN, PLATFORM_EMAIL } from "./helpers-docs.js";

const PHONE = "+14045550199";
const REVIEW = "https://g.page/r/CsampleReview/review";

async function startFakeBland() {
  const received = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      received.push({ url: req.url, idempotency: req.headers["idempotency-key"], body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { message_id: "msg_" + received.length } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { received, url: "http://127.0.0.1:" + server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function boot(persistTo, config, bland) {
  return unstable_dev("app/index.js", {
    config, local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "test", BLAND_API_KEY: "test-bland-key", BLAND_FROM_NUMBER: "+14045550100", BLAND_API_BASE: bland.url, SMS_TEST_ALLOWLIST: PHONE, OCR_MOCK: "1", PLATFORM_ADMIN_EMAILS: PLATFORM_EMAIL, QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

async function completedRide(worker, who, { fare = "100", tip = "", phone = "404-555-0199", name = "Avery Cole" } = {}) {
  const client = await call(worker, "/api/clients", { method: "POST", session: who.session, body: { name, phone, email: "avery@example.test" } });
  assert.equal(client.status, 201, JSON.stringify(client.data));
  const ride = await call(worker, "/api/rides", { method: "POST", session: who.session, body: { clientId: client.data.client.id, date: etDay(2), time: "10:00", pickup: "1 Main St", dropoff: "ATL Airport", passengers: 2, fare, force: true, ...(tip ? { tip } : {}) } });
  assert.equal(ride.status, 201, JSON.stringify(ride.data));
  let from = "";
  for (const step of ["En route", "Arrived", "Picked up", "Completed"]) {
    const moved = await call(worker, `/api/rides/${ride.data.ride.id}/progress`, { method: "POST", session: who.session, body: { step, from } });
    assert.equal(moved.status, 200, step + " " + JSON.stringify(moved.data));
    from = step;
  }
  return ride.data.ride;
}

// Existing step texts (On my way, Arrived) also reach the fake Bland while the add-on is on; these count only batch D's kinds.
const mine = (bland) => bland.received.filter((m) => /-(invoice|review)$/.test(m.idempotency || ""));

async function pdfOf(worker, who, invoiceId) {
  const headers = { "x-nudge-client": "1", cookie: who.session.cookie };
  const res = await worker.fetch(`http://127.0.0.1/api/invoices/${invoiceId}/pdf`, { headers });
  return { status: res.status, type: res.headers.get("content-type") || "", disposition: res.headers.get("content-disposition") || "", text: Buffer.from(await res.arrayBuffer()).toString("latin1") };
}

async function setup(who, worker, persistTo, config, { review = true } = {}) {
  const saved = await call(worker, "/api/settings", { method: "PUT", session: who.session, body: { businessName: "Gate Limo", prefix: "GL-", paymentMethods: { cash: { on: true }, cashapp: { on: true, handle: "$testcash" } }, ...(review ? { reviewUrl: REVIEW } : {}) } });
  return saved;
}

test("batch D: extra charges, Cash App QR, PDF, invoice link text, review text", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-d-"));
  const cfg = testConfig("parity-d");
  const bland = await startFakeBland();
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file, bland);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const saved = await setup(A, worker, persistTo, cfg.file);
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.settings.reviewUrl, REVIEW);
    assert.equal(saved.data.settings.reviewReady, true);
    const bad = await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { reviewUrl: "http://insecure.example/x" } });
    assert.equal(bad.status, 400);
    const cleared = await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { reviewUrl: "" } });
    assert.equal(cleared.data.settings.reviewUrl, "");
    await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { reviewUrl: REVIEW } });
    const idA = (await sql(persistTo, cfg.file, "SELECT id FROM companies WHERE name = 'Fleet A'", true))[0].id;
    await sql(persistTo, cfg.file, `UPDATE companies SET billing_plan = 'fleet', sms_addon_enabled = 1, stripe_subscription_id = 'sub_test_local', billing_status = 'active' WHERE id = '${idA}';`);
    await call(worker, "/api/settings", { method: "PUT", session: B.session, body: { businessName: "Other Limo" } });

    // ---------- 1. Extra charges flow into the invoice total ----------
    const ride = await completedRide(worker, A, { fare: "100", tip: "10" });
    const refused = await call(worker, `/api/rides/${ride.id}/invoice`, { method: "POST", session: A.session, body: { addons: [{ label: "Wait time", qty: 2, unit: "abc" }] } });
    assert.equal(refused.status, 400);
    assert.equal((await sql(persistTo, cfg.file, "SELECT count(*) n FROM invoices", true))[0].n, 0, "a refused request makes no invoice");
    const made = await call(worker, `/api/rides/${ride.id}/invoice`, { method: "POST", session: A.session, body: { addons: [{ label: "Wait time", qty: 2, unit: "$20" }, { label: "Late night", qty: 1, unit: "25.50" }, { label: "", unit: "" }] } });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const inv = made.data.invoice;
    assert.equal(inv.amountCents, 10000 + 1000 + 4000 + 2550);
    assert.equal(inv.fare, "$175.50");
    assert.equal(inv.trip.fareCents, 10000);
    assert.equal(inv.trip.tipCents, 1000);
    assert.deepEqual(inv.trip.addons, [{ label: "Wait time", qty: 2, unitCents: 2000 }, { label: "Late night", qty: 1, unitCents: 2550 }]);
    assert.match(inv.snapshotText, /Amount due: \$175\.50/);
    assert.match(inv.snapshotText, /1\. Car service +\$100\.00/);
    assert.match(inv.snapshotText, /2\. Tip +\$10\.00/);
    assert.match(inv.snapshotText, /3\. Wait time \(2 x \$20\.00\) +\$40\.00/);
    assert.match(inv.snapshotText, /4\. Late night +\$25\.50/);
    // Cash App link carries the full amount; the QR is drawn from that same link.
    const cash = inv.payWith.find((o) => o.kind === "cashapp");
    assert.match(cash.url, /\/175\.50$/);
    assert.match(cash.qrSvg, /^<svg /);
    assert.ok(!inv.payWith.filter((o) => o.kind !== "cashapp").some((o) => "qrSvg" in o));
    assert.ok(!inv.payLines.join("\n").includes("<svg"));
    // The stored amount is what the PayPal path reads.
    assert.equal((await sql(persistTo, cfg.file, `SELECT amount_cents FROM invoices WHERE id = '${inv.id}'`, true))[0].amount_cents, 17550);
    // Asking again returns the same invoice; extras can't be changed afterward.
    const again = await call(worker, `/api/rides/${ride.id}/invoice`, { method: "POST", session: A.session, body: { addons: [{ label: "Sneaky", qty: 1, unit: "999" }] } });
    assert.equal(again.data.invoice.amountCents, 17550);
    // No body at all still works (older callers) and a plain ride is unchanged.
    const plainRide = await completedRide(worker, A, { fare: "80" });
    const plain = await call(worker, `/api/rides/${plainRide.id}/invoice`, { method: "POST", session: A.session });
    assert.equal(plain.status, 200, JSON.stringify(plain.data));
    assert.equal(plain.data.invoice.amountCents, 8000);
    assert.equal(plain.data.invoice.trip.addons, undefined);
    assert.doesNotMatch(plain.data.invoice.snapshotText, /3\./);

    // ---------- 2. PDF ----------
    const pdf = await pdfOf(worker, A, inv.id);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.type, "application/pdf");
    assert.match(pdf.disposition, /attachment; filename="invoice-GL-\d+\.pdf"/);
    assert.ok(pdf.text.startsWith("%PDF-1.4"));
    assert.ok(pdf.text.includes("(Amount due: $175.50)") && pdf.text.includes("Wait time \\(2 x $20.00\\)") && pdf.text.includes("(Tip)"));
    assert.equal((await pdfOf(worker, B, inv.id)).status, 404, "another company can't read it");
    const anon = await worker.fetch(`http://127.0.0.1/api/invoices/${inv.id}/pdf`, { headers: { "x-nudge-client": "1" } });
    assert.equal(anon.status, 401);

    // ---------- 3. Invoice link text: preview first, once, owner tapped ----------
    const pre = await call(worker, `/api/invoices/${inv.id}/text`, { method: "POST", session: A.session, body: { preview: true } });
    assert.equal(pre.status, 200, JSON.stringify(pre.data));
    assert.equal(mine(bland).length, 0, "preview sends nothing");
    assert.match(pre.data.preview, /^Gate Limo: Hi Avery, invoice GL-\d+ for \$175\.50 is ready\. Details and receipt: http:\/\/127\.0\.0\.1\/r\/[A-Za-z0-9_-]{43} Reply STOP to opt out\.$/);
    assert.equal(pre.data.toLast4, "0199");
    assert.ok(!JSON.stringify(pre.data).includes("4045550199"));
    const sent = await call(worker, `/api/invoices/${inv.id}/text`, { method: "POST", session: A.session, body: {} });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(mine(bland).length, 1);
    assert.equal(mine(bland)[0].body.user_number, PHONE);
    assert.equal(mine(bland)[0].idempotency, `nudge-${ride.id}-invoice`);
    assert.equal((await call(worker, `/api/invoices/${inv.id}/text`, { method: "POST", session: A.session, body: {} })).status, 409);
    assert.equal(mine(bland).length, 1, "never twice");
    const receipt = await call(worker, "/api/receipt/" + new URL(inv.receiptUrl).pathname.split("/").pop());
    assert.equal(receipt.data.fare, "$175.50");
    // Not on for another company, and not for a paid ride.
    const rideB = await completedRide(worker, B, { name: "Other Rider" });
    const invB = await call(worker, `/api/rides/${rideB.id}/invoice`, { method: "POST", session: B.session, body: {} });
    assert.equal(invB.status, 200, JSON.stringify(invB.data));
    assert.equal((await call(worker, `/api/invoices/${invB.data.invoice.id}/text`, { method: "POST", session: B.session, body: {} })).status, 403);
    assert.equal((await call(worker, `/api/invoices/${inv.id}/text`, { method: "POST", session: B.session, body: {} })).status, 404);
    await call(worker, `/api/rides/${plainRide.id}`, { method: "PATCH", session: A.session, body: { payment: "paid" } });
    assert.equal((await call(worker, `/api/invoices/${plain.data.invoice.id}/text`, { method: "POST", session: A.session, body: {} })).status, 409);

    // ---------- 4. Review text ----------
    const revPre = await call(worker, `/api/rides/${ride.id}/review-text`, { method: "POST", session: A.session, body: { preview: true } });
    assert.equal(revPre.status, 200, JSON.stringify(revPre.data));
    assert.match(revPre.data.preview, new RegExp("^Gate Limo: Hi Avery, thanks for riding with us\\. .* " + REVIEW.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + " Reply STOP to opt out\\.$"));
    assert.equal(mine(bland).length, 1);
    assert.equal((await call(worker, `/api/rides/${ride.id}/review-text`, { method: "POST", session: A.session, body: {} })).status, 200);
    assert.equal(mine(bland).length, 2);
    assert.equal((await call(worker, `/api/rides/${ride.id}/review-text`, { method: "POST", session: A.session, body: {} })).status, 409);
    const openRide = await call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: (await call(worker, "/api/clients", { method: "POST", session: A.session, body: { name: "Later Rider", phone: "404-555-0199" } })).data.client.id, date: etDay(3), time: "11:00", pickup: "A", dropoff: "B", passengers: 1, fare: "50", force: true } });
    assert.equal((await call(worker, `/api/rides/${openRide.data.ride.id}/review-text`, { method: "POST", session: A.session, body: { preview: true } })).status, 409, "only after the ride is complete");
    const texts = await call(worker, "/api/sms/messages", { session: A.session });
    const kinds = texts.data.texts.map((t) => t.kindLabel);
    assert.ok(kinds.includes("Invoice link") && kinds.includes("Review request"), kinds.join());
    assert.ok(texts.data.texts.every((t) => t.toLast4 === "0199"));
  } finally {
    if (worker) await worker.stop();
    await bland.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("batch D before migration 0028: invoices and extras work, review link says a database update is needed", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-parity-d-pre-"));
  const cfg = testConfig("parity-d-pre");
  const bland = await startFakeBland();
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    await sql(persistTo, cfg.file, "ALTER TABLE invoice_settings DROP COLUMN review_url;");
    worker = await boot(persistTo, cfg.file, bland);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const saved = await setup(A, worker, persistTo, cfg.file, { review: false });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.settings.reviewReady, false);
    assert.equal(saved.data.settings.reviewUrl, "");
    const noSave = await call(worker, "/api/settings", { method: "PUT", session: A.session, body: { reviewUrl: REVIEW } });
    assert.equal(noSave.status, 409);
    assert.match(noSave.data.error, /database update/);
    const idA = (await sql(persistTo, cfg.file, "SELECT id FROM companies WHERE name = 'Fleet A'", true))[0].id;
    await sql(persistTo, cfg.file, `UPDATE companies SET billing_plan = 'fleet', sms_addon_enabled = 1, stripe_subscription_id = 'sub_test_local', billing_status = 'active' WHERE id = '${idA}';`);
    const ride = await completedRide(worker, A, { fare: "100" });
    const made = await call(worker, `/api/rides/${ride.id}/invoice`, { method: "POST", session: A.session, body: { addons: [{ label: "Holiday", qty: 1, unit: "25" }] } });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.equal(made.data.invoice.amountCents, 12500);
    assert.equal((await pdfOf(worker, A, made.data.invoice.id)).status, 200);
    const rev = await call(worker, `/api/rides/${ride.id}/review-text`, { method: "POST", session: A.session, body: { preview: true } });
    assert.equal(rev.status, 409);
    assert.match(rev.data.error, /review link/);
    assert.equal(mine(bland).length, 0);
  } finally {
    if (worker) await worker.stop();
    await bland.close();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
