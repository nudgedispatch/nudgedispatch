// Driver documents API: permission matrix, uploads + limits, OCR flagging, review transitions,
// read-time expiry, platform read-only view with audit. Local wrangler + local D1 + local R2 only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, sql, boot, openOwner, openPlatform, addDriver, photo, applyMigrations, testConfig } from "./helpers-docs.js";

test("driver documents: permissions, limits, OCR flagging, review, expiry, platform read-only + audit", { timeout: 300000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-docs-"));
  const cfg = testConfig("docs");
  let worker;
  try {
    await applyMigrations(persistTo, cfg.file);
    worker = await boot(persistTo, cfg.file);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const platform = await openPlatform(worker, persistTo, cfg.file);
    const sam = await addDriver(worker, A.session, A.slug, "Sam Lee", "lake48");
    const ana = await addDriver(worker, A.session, A.slug, "Ana Cruz", "river77");
    const bea = await addDriver(worker, B.session, B.slug, "Bea Other", "hill55");
    const up = (who, type, bytes, extra = {}) => call(worker, "/api/driver-docs/me/" + type, { method: "PUT", session: who, raw: bytes, ...extra });

    // ---- who can reach what ----
    assert.equal((await call(worker, "/api/driver-docs/me")).status, 401);
    assert.equal((await call(worker, "/api/driver-docs/me", { session: A.session })).status, 403, "owner has no driver docs");
    assert.equal((await up(A.session, "insurance", photo("2030-01-01"))).status, 403, "owner cannot upload as a driver");
    assert.equal((await call(worker, "/api/driver-docs", { session: solo.session })).status, 403, "solo account has no roster");
    assert.equal((await call(worker, "/api/driver-docs", { session: sam.session })).status, 403, "driver cannot open the review screen");
    assert.equal((await call(worker, "/api/driver-docs/me", { session: platform })).status, 404, "platform admin is not a company user");
    let mine = await call(worker, "/api/driver-docs/me", { session: sam.session });
    assert.equal(mine.status, 200, JSON.stringify(mine.data));
    assert.deepEqual(mine.data.documents.map((d) => d.status), ["missing", "missing", "missing", "missing"]);
    assert.equal(mine.data.required, false, "switch defaults off");

    // ---- upload limits ----
    assert.equal((await up(sam.session, "insurance", photo("2030-01-01"), { csrf: false })).status, 403, "CSRF required");
    assert.equal((await up(sam.session, "passport", photo("2030-01-01"))).status, 404, "unknown document type");
    assert.equal((await up(sam.session, "insurance", photo("", 6 * 1024 * 1024 + 1))).status, 413, "over 6 MB");
    assert.equal((await up(sam.session, "insurance", photo("", 500))).status, 400, "too small");
    const gif = photo("", 4096); gif.set(Buffer.from("GIF89a"));
    assert.equal((await up(sam.session, "insurance", gif, { contentType: "image/jpeg" })).status, 415, "type sniffed, not trusted");
    const heic = photo("", 4096); heic.set(Buffer.from("\0\0\0\x18ftypheic"));
    assert.equal((await up(sam.session, "insurance", heic)).status, 415);
    assert.equal((await call(worker, "/api/driver-docs/me", { session: sam.session })).data.documents.every((d) => d.status === "missing"), true, "refused uploads stored nothing");

    // ---- OCR flagging at upload ----
    const front = await up(sam.session, "license_front", photo("2031-06-30"));
    assert.equal(front.status, 201, JSON.stringify(front.data));
    assert.equal(front.data.document.status, "pending");
    assert.equal(front.data.document.ocrResult, "valid");
    assert.equal(front.data.document.expiresOn, "2031-06-30");
    assert.equal(front.data.document.needsHumanLook, false);
    const back = await up(sam.session, "license_back", photo("2031-06-30"));
    assert.equal(back.data.document.ocrResult, "skipped", "license back is not sent to OCR");
    assert.equal(back.data.document.needsHumanLook, true);
    const insOld = await up(sam.session, "insurance", photo("2024-01-31"));
    assert.equal(insOld.status, 201);
    assert.equal(insOld.data.document.status, "expired", "expired flagged automatically");
    assert.equal(insOld.data.document.ocrResult, "expired");
    assert.match(insOld.data.message, /expired on 2024-01-31/);
    const reg = await up(sam.session, "registration", photo(""));
    assert.equal(reg.data.document.status, "pending");
    assert.equal(reg.data.document.ocrResult, "unreadable");
    assert.equal(reg.data.document.expiresOn, null, "unreadable: no date, human review");
    assert.equal(reg.data.document.needsHumanLook, true);
    const regErr = await up(ana.session, "registration", photo("THROW"));
    assert.equal(regErr.data.document.ocrResult, "unreadable", "OCR failure is treated as unreadable");

    // Owner queue: the auto-expired insurance never reaches review.
    let badge = await call(worker, "/api/driver-docs/badge", { session: A.session });
    assert.equal(badge.data.needsReview, 4, "sam: front, back, registration; ana: registration");
    let overview = await call(worker, "/api/driver-docs", { session: A.session });
    const samRow = () => overview.data.drivers.find((d) => d.id === sam.id);
    assert.equal(samRow().needsReview, 3);
    assert.equal(overview.data.drivers.some((d) => d.id === bea.id), false, "other company's drivers are not listed");

    // ---- file access matrix ----
    const fileId = front.data.document.id;
    const own = await call(worker, "/api/driver-docs/file/" + fileId, { session: sam.session });
    assert.equal(own.status, 200);
    assert.deepEqual(own.bytes, photo("2031-06-30"), "bytes round-trip through R2");
    assert.equal(own.headers.get("cache-control"), "no-store, private");
    assert.equal(own.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId, { session: A.session })).status, 200, "own fleet owner");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId, { session: ana.session })).status, 404, "another driver, same fleet");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId, { session: bea.session })).status, 404, "driver in another fleet");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId, { session: B.session })).status, 404, "another fleet's owner");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId)).status, 401, "signed out");
    assert.equal((await call(worker, "/api/driver-docs/file/" + fileId, { session: platform })).status, 404, "platform must use its own route");
    assert.equal((await call(worker, "/api/platform/driver-docs/file/" + fileId, { session: platform })).status, 200, "platform read-only view");
    assert.equal((await call(worker, "/api/platform/driver-docs/file/" + fileId, { session: A.session })).status, 404, "owners cannot use platform routes");
    assert.equal((await call(worker, "/api/platform/driver-docs/file/" + fileId, { session: sam.session })).status, 404);

    // ---- review: permissions ----
    const approve = (who, id, body = {}) => call(worker, `/api/driver-docs/${id}/approve`, { method: "POST", session: who, body });
    const reject = (who, id, body = {}) => call(worker, `/api/driver-docs/${id}/reject`, { method: "POST", session: who, body });
    assert.equal((await approve(sam.session, fileId)).status, 403, "driver cannot approve own document");
    assert.equal((await approve(B.session, fileId)).status, 404, "other fleet cannot approve");
    assert.equal((await approve(platform, fileId)).status, 404, "platform is read-only");
    assert.equal((await call(worker, `/api/driver-docs/${fileId}/approve`, { method: "POST", session: { cookie: A.session.cookie }, body: {} })).status, 403, "CSRF");

    // ---- review: transitions ----
    let r = await approve(A.session, fileId);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.document.status, "approved");
    assert.equal(r.data.document.expiresOn, "2031-06-30", "OCR date kept");
    assert.equal((await approve(A.session, fileId)).status, 409, "approved -> approved refused");
    assert.equal((await reject(A.session, fileId, { reason: "late" })).status, 409, "approved -> rejected refused");
    assert.equal((await approve(A.session, insOld.data.document.id)).status, 409, "auto-expired cannot be approved");
    const regId = reg.data.document.id;
    assert.equal((await approve(A.session, regId)).status, 400, "registration needs an expiry date");
    assert.equal((await approve(A.session, regId, { expiresOn: "2025-01-01" })).status, 409, "past date refused");
    assert.equal((await approve(A.session, regId, { expiresOn: "31/12/2030" })).status, 400);
    assert.equal((await reject(A.session, regId, {})).status, 400, "reject needs a reason");
    r = await reject(A.session, regId, { reason: "Blurry or hard to read" });
    assert.equal(r.data.document.status, "rejected");
    mine = await call(worker, "/api/driver-docs/me", { session: sam.session });
    const regSlot = mine.data.documents.find((d) => d.type === "registration");
    assert.equal(regSlot.status, "rejected");
    assert.equal(regSlot.current.rejectReason, "Blurry or hard to read", "driver sees the reason");
    // Re-upload replaces the rejected one.
    const reg2 = await up(sam.session, "registration", photo("2030-09-30"));
    assert.equal(reg2.data.document.status, "pending");
    assert.equal((await approve(A.session, reg2.data.document.id)).data.document.expiresOn, "2030-09-30");
    assert.equal((await approve(A.session, back.data.document.id)).status, 200, "license back approves with no date");
    const ins = await up(sam.session, "insurance", photo("2030-03-31"));
    assert.equal((await approve(A.session, ins.data.document.id, { expiresOn: "2030-04-30" })).data.document.expiresOn, "2030-04-30", "owner corrects the date");
    mine = await call(worker, "/api/driver-docs/me", { session: sam.session });
    assert.equal(mine.data.cleared, true);
    assert.deepEqual(mine.data.documents.map((d) => d.status), ["approved", "approved", "approved", "approved"]);

    // Replacing an approved photo: the old approved one keeps counting until the new one is approved.
    const ins2 = await up(sam.session, "insurance", photo("2032-01-01"));
    mine = await call(worker, "/api/driver-docs/me", { session: sam.session });
    assert.equal(mine.data.cleared, true, "still cleared during re-review");
    assert.equal(mine.data.documents.find((d) => d.type === "insurance").status, "pending");
    await approve(A.session, ins2.data.document.id);
    const rows = await sql(persistTo, cfg.file, `SELECT id, status FROM driver_documents WHERE driver_user_id = '${sam.id}' AND doc_type = 'insurance' ORDER BY uploaded_at`, true);
    assert.deepEqual(rows.map((x) => x.status), ["superseded", "superseded", "approved"], "old expired + old approved superseded");

    // Read-time expiry: an approved document whose date passes counts as expired at once.
    await sql(persistTo, cfg.file, `UPDATE driver_documents SET expires_on = '2026-01-01' WHERE id = '${ins2.data.document.id}';`);
    mine = await call(worker, "/api/driver-docs/me", { session: sam.session });
    assert.equal(mine.data.documents.find((d) => d.type === "insurance").status, "expired");
    assert.equal(mine.data.cleared, false);
    await sql(persistTo, cfg.file, `UPDATE driver_documents SET expires_on = '2032-01-01' WHERE id = '${ins2.data.document.id}';`);

    // ---- switch: owner only ----
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: sam.session, body: { required: true } })).status, 403);
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: platform, body: { required: true } })).status, 404);
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: A.session, body: { required: "yes" } })).status, 400);
    assert.equal((await call(worker, "/api/driver-docs/settings", { method: "PUT", session: A.session, body: { required: true } })).data.required, true);
    assert.equal((await call(worker, "/api/driver-docs", { session: A.session })).data.required, true);
    assert.equal((await call(worker, "/api/driver-docs", { session: B.session })).data.required, false, "per company");

    // ---- removed driver: hidden from the owner, files no longer served ----
    const anaFile = regErr.data.document.id;
    assert.equal((await call(worker, "/api/driver-docs/file/" + anaFile, { session: A.session })).status, 200);
    assert.equal((await call(worker, "/api/drivers/" + ana.id, { method: "DELETE", session: A.session })).status, 200);
    assert.equal((await call(worker, "/api/driver-docs/file/" + anaFile, { session: A.session })).status, 404);
    overview = await call(worker, "/api/driver-docs", { session: A.session });
    assert.equal(overview.data.drivers.some((d) => d.id === ana.id), false);

    // ---- platform: read-only summary, company drill-down, audit of every view ----
    const pl = await call(worker, "/api/platform/driver-docs", { session: platform });
    assert.equal(pl.status, 200, JSON.stringify(pl.data));
    assert.equal(pl.data.readOnly, true);
    const fleetA = pl.data.companies.find((c) => c.name === "Fleet A");
    assert.equal(fleetA.cleared, 1);
    assert.equal(fleetA.required, true);
    assert.equal((await call(worker, "/api/platform/driver-docs", { session: A.session })).status, 404);
    const drill = await call(worker, "/api/platform/driver-docs/company/" + fleetA.id, { session: platform });
    assert.equal(drill.data.drivers.length, 1);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      const w = await call(worker, "/api/platform/driver-docs/company/" + fleetA.id, { method: m, session: platform, body: {} });
      assert.ok(w.status === 404 || w.status === 405, m + " has no platform write route: " + w.status);
    }
    const audit = await call(worker, "/api/platform/driver-docs/audit", { session: platform });
    assert.equal(audit.status, 200);
    const views = audit.data.audit.filter((a) => a.action === "view" && a.docId === fileId).map((a) => a.actorRole).sort();
    assert.deepEqual(views, ["driver", "owner", "platform"], "every view logged with the viewer's role");
    assert.ok(audit.data.audit.some((a) => a.action === "list" && a.actorRole === "platform"));
    assert.ok(audit.data.audit.some((a) => a.action === "approve"));
    assert.ok(audit.data.audit.some((a) => a.action === "reject"));
    assert.ok(audit.data.audit.some((a) => a.action === "upload"));
    assert.ok(audit.data.audit.some((a) => a.action === "settings"));
    assert.equal(JSON.stringify(audit.data).includes("OCRMOCK"), false, "no image bytes in the audit");
    await assert.rejects(sql(persistTo, cfg.file, "DELETE FROM driver_document_audit;"), /append-only/);
    await assert.rejects(sql(persistTo, cfg.file, "UPDATE driver_document_audit SET action = 'x';"), /append-only/);
  } finally {
    if (worker) await worker.stop();
    cfg.cleanup();
    await rm(persistTo, { recursive: true, force: true });
  }
});
