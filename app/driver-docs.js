// Driver documents (migration 0023). Fleet drivers upload four photos: license front, license back,
// insurance card, vehicle registration. Files live in the private R2 bucket bound as DOC_BUCKET and are
// only ever streamed by the Worker after a permission check. Workers AI (binding AI) reads the expiry date
// at upload. Expiry is evaluated at read time (no cron): an approved or pending document whose expires_on
// is before today (America/New_York) counts as expired everywhere, including the assignment gate.

export const DOC_TYPES = ["license_front", "license_back", "insurance", "registration"];
export const DOC_LABELS = {
  license_front: "License (front)",
  license_back: "License (back)",
  insurance: "Insurance card",
  registration: "Vehicle registration",
};
// Approval needs an expiry date for these. The license front keeps one when OCR or the owner supplies it.
export const EXPIRY_REQUIRED = new Set(["insurance", "registration"]);
// The back of a license has no expiry date, so it is not sent to OCR.
export const OCR_TYPES = new Set(["license_front", "insurance", "registration"]);
export const DOC_MAX_BYTES = 6 * 1024 * 1024;
export const DOC_MIN_BYTES = 1024;
export const DOC_DAILY_UPLOADS = 20;
export const REJECT_REASON_MAX = 200;
export const OCR_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";
export const OCR_TIMEOUT_MS = 20000;
// Statuses stored in driver_documents.status. "missing" is derived (no row); "superseded" is an older
// file replaced by a newer approved one and is never shown as current.
export const STORED_STATUSES = ["pending", "approved", "rejected", "expired", "superseded"];

export function todayEt(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function validIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Read-time expiry: the stored status, unless the date has passed.
export function effectiveStatus(row, today = todayEt()) {
  if (!row) return "missing";
  const status = row.status;
  if ((status === "approved" || status === "pending") && row.expires_on && row.expires_on < today) return "expired";
  return status;
}

// Sniff the bytes; never trust the client's content type. HEIC/HEIF and everything else is refused.
export function sniffImage(bytes) {
  if (!bytes || bytes.length < 12) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return "";
}

export function uploadProblem(bytes, declaredLength) {
  if (Number.isFinite(declaredLength) && declaredLength > DOC_MAX_BYTES) return { status: 413, error: "That photo is too large. Try again; the app shrinks photos before sending." };
  if (!bytes || bytes.length === 0) return { status: 400, error: "Choose a photo first." };
  if (bytes.length > DOC_MAX_BYTES) return { status: 413, error: "That photo is too large. Try again; the app shrinks photos before sending." };
  if (bytes.length < DOC_MIN_BYTES) return { status: 400, error: "That photo is too small to read. Take it again." };
  if (!sniffImage(bytes)) return { status: 415, error: "Send a JPEG, PNG or WebP photo." };
  return null;
}

// Pull a date out of the model's reply. Accepts YYYY-MM-DD or MM/DD/YYYY; anything else is unreadable.
export function parseOcrDate(text) {
  const s = String(text || "");
  if (/\bNONE\b/i.test(s) && !/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}/.test(s)) return "";
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso && validIsoDate(iso[0])) return iso[0];
  const us = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (us) {
    const value = `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
    if (validIsoDate(value)) return value;
  }
  return "";
}

// OCR outcome -> what gets stored. Expired is flagged automatically and never reaches the owner's queue;
// valid waits for a one-tap approve with the date filled in; unreadable waits for a human look, no date.
export function classifyOcr(date, today = todayEt()) {
  if (!date) return { ocrResult: "unreadable", status: "pending", expiresOn: null };
  if (date < today) return { ocrResult: "expired", status: "expired", expiresOn: date };
  return { ocrResult: "valid", status: "pending", expiresOn: date };
}

export function ocrPrompt(docType) {
  return `This is a photo of a United States ${DOC_LABELS[docType] || "document"}. Find its expiration date ` +
    `(it may be labeled EXP, Expires, Expiration, Valid through, or the end of a policy period). ` +
    `Reply with only that date in YYYY-MM-DD format, or the single word NONE if you cannot read an expiration date.`;
}

// Runs the vision model. Any failure, timeout, or missing binding returns "" (unreadable -> human review).
export async function readExpiry(env, docType, bytes) {
  if (!OCR_TYPES.has(docType)) return { date: "", ran: false };
  // Local tests only: with no AI binding and OCR_MOCK="1", read a marker baked into the test image.
  // Production always has the AI binding, so this branch never runs there.
  if (env && !env.AI && env.OCR_MOCK === "1") {
    try { return { date: parseOcrDate(mockOcrText(bytes)), ran: true }; } catch { return { date: "", ran: true }; }
  }
  if (!env || !env.AI || typeof env.AI.run !== "function") return { date: "", ran: false };
  try {
    const call = env.AI.run(OCR_MODEL, {
      messages: [{ role: "user", content: ocrPrompt(docType) }],
      image: Array.from(bytes),
      max_tokens: 24,
      temperature: 0,
    });
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), OCR_TIMEOUT_MS); });
    const out = await Promise.race([call, timeout]).finally(() => clearTimeout(timer));
    const text = out && typeof out === "object" ? out.response || out.description || "" : String(out || "");
    return { date: parseOcrDate(text), ran: true };
  } catch {
    return { date: "", ran: true };
  }
}

export function mockOcrText(bytes) {
  const text = String.fromCharCode(...bytes.subarray(0, 4096));
  const m = /OCRMOCK:([0-9A-Za-z\/-]+)/.exec(text);
  if (!m) return "NONE";
  if (m[1] === "THROW") throw new Error("mock OCR failure");
  return m[1];
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function docKey(companyId, driverUserId, docType, docId, contentType) {
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
  return `fleet/${companyId}/driver/${driverUserId}/${docType}/${docId}.${ext}`;
}

// Per-type summary for one driver from all their non-superseded rows (newest first).
// current = newest upload; approvedValid = an approved, unexpired row (an older approved file keeps
// counting while a replacement waits for review).
export function summarizeDocs(rows, today = todayEt()) {
  const byType = {};
  for (const type of DOC_TYPES) byType[type] = { current: null, approvedValid: null };
  const sorted = [...(rows || [])].sort((a, b) => (b.uploaded_at || 0) - (a.uploaded_at || 0));
  for (const row of sorted) {
    const slot = byType[row.doc_type];
    if (!slot || row.status === "superseded") continue;
    if (!slot.current) slot.current = row;
    if (!slot.approvedValid && effectiveStatus(row, today) === "approved") slot.approvedValid = row;
  }
  const missing = [];
  for (const type of DOC_TYPES) {
    const slot = byType[type];
    const ok = slot.approvedValid && (!EXPIRY_REQUIRED.has(type) || slot.approvedValid.expires_on);
    if (!ok) missing.push(type);
  }
  return { byType, cleared: missing.length === 0, notCleared: missing };
}

export function blockReason(name, summary, today = todayEt()) {
  const parts = summary.notCleared.map((type) => {
    const cur = summary.byType[type].current;
    const st = effectiveStatus(cur, today);
    const what = st === "missing" ? "missing" : st === "pending" ? "waiting for review" : st === "rejected" ? "rejected" : st === "expired" ? "expired" : "not approved";
    return `${DOC_LABELS[type]} ${what}`;
  });
  return `${name || "This driver"} can't take rides yet: ${parts.join(", ")}.`;
}

export function docJson(row, today = todayEt()) {
  return {
    id: row.id,
    type: row.doc_type,
    label: DOC_LABELS[row.doc_type] || row.doc_type,
    status: effectiveStatus(row, today),
    storedStatus: row.status,
    ocrResult: row.ocr_result || "",
    ocrExpiresOn: row.ocr_expires_on || null,
    expiresOn: row.expires_on || null,
    rejectReason: row.reject_reason || "",
    uploadedAt: row.uploaded_at,
    reviewedAt: row.reviewed_at || null,
    bytes: row.bytes,
    needsHumanLook: row.status === "pending" && row.ocr_result !== "valid",
  };
}

export function slotsJson(summary, today = todayEt()) {
  return DOC_TYPES.map((type) => {
    const slot = summary.byType[type];
    return {
      type,
      label: DOC_LABELS[type],
      expiryRequired: EXPIRY_REQUIRED.has(type),
      status: effectiveStatus(slot.current, today),
      current: slot.current ? docJson(slot.current, today) : null,
      approved: slot.approvedValid ? docJson(slot.approvedValid, today) : null,
    };
  });
}

export function isMissingDocsSchema(error) {
  const text = error instanceof Error ? error.message + " " + String(error.cause || "") : String(error);
  return /no such table: driver_documents|no such table: driver_document_audit|no such column: require_driver_docs/i.test(text);
}
