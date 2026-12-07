// Driver documents: pure logic (status, expiry at read time, OCR flagging, upload limits). No network.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DOC_TYPES, DOC_MAX_BYTES, DOC_MIN_BYTES, effectiveStatus, sniffImage, uploadProblem, parseOcrDate, classifyOcr,
  summarizeDocs, blockReason, readExpiry, validIsoDate, OCR_MODEL, mockOcrText,
} from "../app/driver-docs.js";

const TODAY = "2026-12-07";
const jpeg = (n, marker = "") => { const b = new Uint8Array(n); b.set([0xff, 0xd8, 0xff, 0xe0]); b.set(Buffer.from(marker), 4); return b; };

test("status: read-time expiry flips approved and pending to expired; others unchanged", () => {
  assert.equal(effectiveStatus(null, TODAY), "missing");
  assert.equal(effectiveStatus({ status: "approved", expires_on: "2026-12-07" }, TODAY), "approved", "expires today still valid");
  assert.equal(effectiveStatus({ status: "approved", expires_on: "2026-12-06" }, TODAY), "expired");
  assert.equal(effectiveStatus({ status: "pending", expires_on: "2026-12-06" }, TODAY), "expired");
  assert.equal(effectiveStatus({ status: "approved", expires_on: null }, TODAY), "approved");
  assert.equal(effectiveStatus({ status: "rejected", expires_on: "2020-01-01" }, TODAY), "rejected");
  assert.equal(effectiveStatus({ status: "expired", expires_on: "2020-01-01" }, TODAY), "expired");
});

test("upload limits: size, empty, too small, type sniffed from bytes", () => {
  assert.equal(uploadProblem(jpeg(4096)), null);
  assert.equal(uploadProblem(jpeg(DOC_MAX_BYTES)), null);
  assert.equal(uploadProblem(jpeg(DOC_MAX_BYTES + 1)).status, 413);
  assert.equal(uploadProblem(new Uint8Array(0), DOC_MAX_BYTES + 1).status, 413, "declared length checked first");
  assert.equal(uploadProblem(new Uint8Array(0)).status, 400);
  assert.equal(uploadProblem(jpeg(DOC_MIN_BYTES - 1)).status, 400);
  const gif = new Uint8Array(4096); gif.set(Buffer.from("GIF89a"));
  assert.equal(uploadProblem(gif).status, 415);
  const heic = new Uint8Array(4096); heic.set(Buffer.from("\0\0\0\x18ftypheic"));
  assert.equal(uploadProblem(heic).status, 415);
  const png = new Uint8Array(4096); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(sniffImage(png), "image/png");
  const webp = new Uint8Array(4096); webp.set(Buffer.from("RIFF\0\0\0\0WEBP"));
  assert.equal(sniffImage(webp), "image/webp");
  assert.equal(sniffImage(jpeg(20)), "image/jpeg");
});

test("OCR reply parsing and flagging: valid, expired, unreadable", () => {
  assert.equal(parseOcrDate("2028-03-31"), "2028-03-31");
  assert.equal(parseOcrDate("The expiration date is 2028-03-31."), "2028-03-31");
  assert.equal(parseOcrDate("03/31/2028"), "2028-03-31");
  assert.equal(parseOcrDate("3/1/2028"), "2028-03-01");
  assert.equal(parseOcrDate("NONE"), "");
  assert.equal(parseOcrDate("2028-02-30"), "", "impossible date");
  assert.equal(parseOcrDate("1999-01-01"), "", "out of range");
  assert.equal(parseOcrDate(""), "");
  assert.equal(validIsoDate("2026-12-07"), true);
  assert.deepEqual(classifyOcr("2028-03-31", TODAY), { ocrResult: "valid", status: "pending", expiresOn: "2028-03-31" });
  assert.deepEqual(classifyOcr("2026-12-07", TODAY), { ocrResult: "valid", status: "pending", expiresOn: "2026-12-07" });
  assert.deepEqual(classifyOcr("2026-12-06", TODAY), { ocrResult: "expired", status: "expired", expiresOn: "2026-12-06" });
  assert.deepEqual(classifyOcr("", TODAY), { ocrResult: "unreadable", status: "pending", expiresOn: null });
});

test("readExpiry: Workers AI binding is called with the vision model; failures and timeouts mean unreadable", async () => {
  const calls = [];
  const ai = (reply) => ({ AI: { run: async (model, input) => { calls.push({ model, input }); if (reply instanceof Error) throw reply; return reply; } } });
  assert.deepEqual(await readExpiry(ai({ response: "2029-01-15" }), "insurance", jpeg(2048)), { date: "2029-01-15", ran: true });
  assert.equal(calls[0].model, OCR_MODEL);
  assert.ok(Array.isArray(calls[0].input.image) && calls[0].input.image.length === 2048);
  assert.match(calls[0].input.messages[0].content, /YYYY-MM-DD/);
  assert.deepEqual(await readExpiry(ai({ response: "NONE" }), "registration", jpeg(2048)), { date: "", ran: true });
  assert.deepEqual(await readExpiry(ai(new Error("boom")), "registration", jpeg(2048)), { date: "", ran: true });
  const before = calls.length;
  assert.deepEqual(await readExpiry(ai({ response: "2029-01-15" }), "license_back", jpeg(2048)), { date: "", ran: false }, "license back is never sent to OCR");
  assert.equal(calls.length, before);
  assert.deepEqual(await readExpiry({}, "insurance", jpeg(2048)), { date: "", ran: false }, "no binding: goes to human review");
  // Local mock: only when there is no AI binding and OCR_MOCK=1.
  assert.deepEqual(await readExpiry({ OCR_MOCK: "1" }, "insurance", jpeg(2048, "OCRMOCK:2030-01-02")), { date: "2030-01-02", ran: true });
  assert.deepEqual(await readExpiry({ OCR_MOCK: "1" }, "insurance", jpeg(2048, "OCRMOCK:THROW")), { date: "", ran: true });
  assert.equal(mockOcrText(jpeg(2048)), "NONE");
  const real = await readExpiry({ OCR_MOCK: "1", ...ai({ response: "2031-05-05" }) }, "insurance", jpeg(2048, "OCRMOCK:2030-01-02"));
  assert.equal(real.date, "2031-05-05", "mock is ignored when the real binding exists");
});

test("summary: cleared only with four approved, unexpired docs; insurance and registration need a date; older approved counts during re-review", () => {
  let n = 0;
  const row = (doc_type, status, expires_on = "2030-01-01", ageMs = 0) => ({ id: "d" + ++n, doc_type, status, expires_on, uploaded_at: 1000000 - ageMs });
  const all = DOC_TYPES.map((t) => row(t, "approved", t === "license_back" ? null : "2030-01-01"));
  assert.equal(summarizeDocs(all, TODAY).cleared, true);
  assert.equal(summarizeDocs(all.slice(1), TODAY).cleared, false);
  assert.deepEqual(summarizeDocs(all.slice(1), TODAY).notCleared, ["license_front"]);
  const noDate = all.map((r) => (r.doc_type === "insurance" ? { ...r, expires_on: null } : r));
  assert.deepEqual(summarizeDocs(noDate, TODAY).notCleared, ["insurance"]);
  const expired = all.map((r) => (r.doc_type === "registration" ? { ...r, expires_on: "2026-12-01" } : r));
  const s = summarizeDocs(expired, TODAY);
  assert.deepEqual(s.notCleared, ["registration"]);
  assert.match(blockReason("Sam", s, TODAY), /Sam can't take rides yet: Vehicle registration expired/);
  // A new pending upload of insurance: the older approved one still clears the driver.
  const replaced = [...all.map((r) => ({ ...r, uploaded_at: 1 })), row("insurance", "pending", "2031-01-01")];
  const r2 = summarizeDocs(replaced, TODAY);
  assert.equal(r2.cleared, true);
  assert.equal(r2.byType.insurance.current.status, "pending");
  // Superseded rows never count.
  assert.equal(summarizeDocs(all.map((r) => ({ ...r, status: "superseded" })), TODAY).cleared, false);
  assert.match(blockReason("Ana", summarizeDocs([], TODAY), TODAY), /License \(front\) missing, License \(back\) missing, Insurance card missing, Vehicle registration missing/);
});
