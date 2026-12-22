// HTTP handlers for driver documents and trip reports. index.js passes its own auth and response
// helpers in `d` (authed, platformUser, json, fail, isResponse, ownerOnly, ownedRide), so this module
// keeps the same session, CSRF, billing-lock and platform-admin rules as the rest of the app.
import {
  DOC_TYPES, DOC_LABELS, EXPIRY_REQUIRED, DOC_DAILY_UPLOADS, REJECT_REASON_MAX,
  todayEt, validIsoDate, effectiveStatus, sniffImage, uploadProblem, readExpiry, classifyOcr,
  sha256Hex, docKey, summarizeDocs, blockReason, docJson, slotsJson, isMissingDocsSchema,
} from "./driver-docs.js";
import { readTripEntry, progressEntries, tripEntryJson, canAddTripStop, mapsDirectionsUrl, appleMapsDirectionsUrl, isMissingTripSchema } from "./trip-log.js";

const ID_RE = /^[0-9a-f-]{36}$/;
const SCHEMA_MISSING = "Database update needed before driver documents can be used.";

function schemaGuard(d, error) {
  if (isMissingDocsSchema(error)) return d.fail(409, SCHEMA_MISSING);
  throw error;
}

async function audit(env, row) {
  await env.DB.prepare(
    "INSERT INTO driver_document_audit (id, company_id, doc_id, driver_user_id, actor_user_id, actor_role, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), row.companyId, row.docId || "", row.driverUserId || "", row.actorUserId, row.actorRole, row.action, JSON.stringify(row.detail || {}), Date.now()).run();
}

async function docRows(env, companyId, driverUserId) {
  const rows = await env.DB.prepare(
    "SELECT * FROM driver_documents WHERE company_id = ? AND driver_user_id = ? AND purged_at IS NULL AND status != 'superseded' ORDER BY uploaded_at DESC"
  ).bind(companyId, driverUserId).all();
  return rows.results || [];
}

// Active roster members with role driver (owners are exempt from the document rule).
async function rosterDrivers(env, companyId) {
  const rows = await env.DB.prepare(
    `SELECT u.id, COALESCE(NULLIF(d.name, ''), u.email) AS name
     FROM memberships m JOIN users u ON u.id = m.user_id
     LEFT JOIN drivers d ON d.user_id = u.id AND d.company_id = m.company_id
     WHERE m.company_id = ? AND m.role = 'driver' AND d.deleted_at IS NULL
     ORDER BY name COLLATE NOCASE`
  ).bind(companyId).all();
  return rows.results || [];
}

async function companyRequires(env, companyId) {
  try {
    const row = await env.DB.prepare("SELECT require_driver_docs FROM companies WHERE id = ?").bind(companyId).first();
    return !!(row && Number(row.require_driver_docs) === 1);
  } catch (error) {
    if (isMissingDocsSchema(error)) return false;
    throw error;
  }
}

// The assignment gate. Returns "" when the driver may be assigned, otherwise the reason.
// Off unless the company switched it on. Owners (role owner) are never blocked.
export async function driverAssignBlock(env, companyId, driverUserId) {
  if (!driverUserId) return "";
  if (!(await companyRequires(env, companyId))) return "";
  const member = await env.DB.prepare(
    `SELECT m.role, COALESCE(NULLIF(d.name, ''), u.email) AS name FROM memberships m JOIN users u ON u.id = m.user_id
     LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id
     WHERE m.company_id = ? AND m.user_id = ?`
  ).bind(companyId, driverUserId).first();
  if (!member || member.role !== "driver") return "";
  let rows;
  try {
    rows = await docRows(env, companyId, driverUserId);
  } catch (error) {
    if (isMissingDocsSchema(error)) return "";
    throw error;
  }
  const today = todayEt();
  const summary = summarizeDocs(rows, today);
  return summary.cleared ? "" : blockReason(String(member.name || "").split(/\s+/)[0], summary, today);
}

// ---------- driver ----------

export async function myDocs(request, env, d) {
  const user = await d.authed(request, env, false);
  if (d.isResponse(user)) return user;
  if (user.role !== "driver" || user.accountKind !== "fleet") return d.fail(403, "Only fleet drivers upload documents.");
  try {
    const today = todayEt();
    const summary = summarizeDocs(await docRows(env, user.companyId, user.userId), today);
    return d.json({ ok: true, required: await companyRequires(env, user.companyId), cleared: summary.cleared, today, documents: slotsJson(summary, today) });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function uploadMyDoc(request, env, d, docType) {
  const user = await d.authed(request, env, true);
  if (d.isResponse(user)) return user;
  if (user.role !== "driver" || user.accountKind !== "fleet") return d.fail(403, "Only fleet drivers upload documents.");
  if (!DOC_TYPES.includes(docType)) return d.fail(404, "Unknown document.");
  if (!env.DOC_BUCKET || typeof env.DOC_BUCKET.put !== "function") return d.fail(503, "Document storage is not set up yet.");
  const declared = Number(request.headers.get("content-length") || "NaN");
  const early = uploadProblem(new Uint8Array(0), declared);
  if (early && early.status === 413) return d.fail(413, early.error);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const problem = uploadProblem(bytes, declared);
  if (problem) return d.fail(problem.status, problem.error);
  try {
    const since = Date.now() - 864e5;
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM driver_documents WHERE company_id = ? AND driver_user_id = ? AND uploaded_at > ?").bind(user.companyId, user.userId, since).first();
    if (recent && recent.n >= DOC_DAILY_UPLOADS) return d.fail(429, "Too many uploads today. Try again tomorrow.");
    const contentType = sniffImage(bytes);
    const id = crypto.randomUUID();
    const key = docKey(user.companyId, user.userId, docType, id, contentType);
    const hash = await sha256Hex(bytes);
    const today = todayEt();
    const ocr = await readExpiry(env, docType, bytes);
    const outcome = ocr.ran ? classifyOcr(ocr.date, today) : { ocrResult: "skipped", status: "pending", expiresOn: null };
    await env.DOC_BUCKET.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { sha256: hash, companyId: user.companyId, driverUserId: user.userId, docType } });
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO driver_documents (id, company_id, driver_user_id, doc_type, r2_key, content_type, bytes, sha256, status, ocr_result, ocr_expires_on, expires_on, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, user.companyId, user.userId, docType, key, contentType, bytes.length, hash, outcome.status, outcome.ocrResult, ocr.date || null, outcome.expiresOn, now).run();
    // An older pending or rejected photo of the same type is replaced by this one. An older approved
    // photo keeps counting until this one is approved.
    await env.DB.prepare(
      "UPDATE driver_documents SET status = 'superseded' WHERE company_id = ? AND driver_user_id = ? AND doc_type = ? AND id != ? AND status IN ('pending', 'rejected', 'expired')"
    ).bind(user.companyId, user.userId, docType, id).run();
    await audit(env, { companyId: user.companyId, docId: id, driverUserId: user.userId, actorUserId: user.userId, actorRole: "driver", action: "upload", detail: { docType, bytes: bytes.length, ocr: outcome.ocrResult } });
    const row = await env.DB.prepare("SELECT * FROM driver_documents WHERE id = ?").bind(id).first();
    const message = outcome.ocrResult === "expired"
      ? `This ${DOC_LABELS[docType].toLowerCase()} shows it expired on ${outcome.expiresOn}. Upload a current one.`
      : outcome.ocrResult === "valid" ? `Sent for review. Expiry read as ${outcome.expiresOn}.` : "Sent for review.";
    return d.json({ ok: true, document: docJson(row, today), message }, 201);
  } catch (error) {
    return schemaGuard(d, error);
  }
}

// ---------- file streaming (driver, owner, platform) ----------

async function streamDoc(env, d, row) {
  if (!env.DOC_BUCKET || typeof env.DOC_BUCKET.get !== "function") return d.fail(503, "Document storage is not set up yet.");
  const obj = await env.DOC_BUCKET.get(row.r2_key);
  if (!obj) return d.fail(404, "File not found.");
  return new Response(obj.body, {
    status: 200,
    headers: {
      "content-type": row.content_type,
      "cache-control": "no-store, private",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

export async function docFile(request, env, d, docId) {
  const user = await d.authed(request, env, false);
  if (d.isResponse(user)) return user;
  if (!ID_RE.test(docId)) return d.fail(404, "File not found.");
  try {
    const row = await env.DB.prepare("SELECT * FROM driver_documents WHERE id = ? AND company_id = ? AND purged_at IS NULL").bind(docId, user.companyId).first();
    // Driver: own files only. Owner: drivers in their own company that are still on the roster.
    if (!row) return d.fail(404, "File not found.");
    if (user.role === "driver" && row.driver_user_id !== user.userId) return d.fail(404, "File not found.");
    if (user.role === "owner") {
      const onRoster = (await rosterDrivers(env, user.companyId)).some((r) => r.id === row.driver_user_id);
      if (!onRoster) return d.fail(404, "File not found.");
    } else if (user.role !== "driver") return d.fail(404, "File not found.");
    await audit(env, { companyId: user.companyId, docId, driverUserId: row.driver_user_id, actorUserId: user.userId, actorRole: user.role, action: "view" });
    return streamDoc(env, d, row);
  } catch (error) {
    return schemaGuard(d, error);
  }
}

// ---------- fleet owner ----------

async function fleetOwner(request, env, d, mutate) {
  const user = await d.authed(request, env, mutate);
  if (d.isResponse(user)) return user;
  const denied = d.ownerOnly(user);
  if (denied) return denied;
  if (user.accountKind !== "fleet") return d.fail(403, "Driver documents are for fleet accounts.");
  return user;
}

async function companyOverview(env, companyId) {
  const today = todayEt();
  const drivers = [];
  let needsReview = 0;
  for (const drv of await rosterDrivers(env, companyId)) {
    const rows = await docRows(env, companyId, drv.id);
    const summary = summarizeDocs(rows, today);
    const pending = rows.filter((r) => effectiveStatus(r, today) === "pending").length;
    needsReview += pending;
    drivers.push({ id: drv.id, name: drv.name, cleared: summary.cleared, needsReview: pending, approvedCount: 4 - summary.notCleared.length, documents: slotsJson(summary, today) });
  }
  return { drivers, needsReview, today };
}

export async function ownerDocs(request, env, d) {
  const user = await fleetOwner(request, env, d, false);
  if (d.isResponse(user)) return user;
  try {
    const overview = await companyOverview(env, user.companyId);
    return d.json({ ok: true, required: await companyRequires(env, user.companyId), ...overview });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function ownerDocsBadge(request, env, d) {
  const user = await fleetOwner(request, env, d, false);
  if (d.isResponse(user)) return user;
  try {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM driver_documents dd
       JOIN memberships m ON m.company_id = dd.company_id AND m.user_id = dd.driver_user_id AND m.role = 'driver'
       LEFT JOIN drivers d ON d.user_id = dd.driver_user_id AND d.company_id = dd.company_id
       WHERE dd.company_id = ? AND dd.status = 'pending' AND dd.purged_at IS NULL AND d.deleted_at IS NULL
         AND (dd.expires_on IS NULL OR dd.expires_on >= ?)`
    ).bind(user.companyId, todayEt()).first();
    return d.json({ ok: true, needsReview: Number(row?.n || 0) });
  } catch (error) {
    if (isMissingDocsSchema(error)) return d.json({ ok: true, needsReview: 0 });
    throw error;
  }
}

async function ownedDoc(env, user, docId) {
  if (!ID_RE.test(docId)) return null;
  const row = await env.DB.prepare("SELECT * FROM driver_documents WHERE id = ? AND company_id = ? AND purged_at IS NULL").bind(docId, user.companyId).first();
  if (!row) return null;
  const onRoster = (await rosterDrivers(env, user.companyId)).some((r) => r.id === row.driver_user_id);
  return onRoster ? row : null;
}

export async function reviewDoc(request, env, d, docId, decision) {
  const user = await fleetOwner(request, env, d, true);
  if (d.isResponse(user)) return user;
  const type = request.headers.get("content-type") || "";
  const body = type.toLowerCase().includes("application/json") ? await request.json().catch(() => ({})) : {};
  try {
    const row = await ownedDoc(env, user, docId);
    if (!row) return d.fail(404, "Document not found.");
    const today = todayEt();
    const current = effectiveStatus(row, today);
    if (current !== "pending") return d.fail(409, current === "expired" ? "This document has expired. Ask the driver for a current one." : "This document was already reviewed.");
    const now = Date.now();
    if (decision === "approve") {
      let expiresOn = row.expires_on || null;
      if (body && body.expiresOn !== undefined && body.expiresOn !== null && body.expiresOn !== "") {
        if (!validIsoDate(String(body.expiresOn))) return d.fail(400, "Enter the expiry date as YYYY-MM-DD.");
        expiresOn = String(body.expiresOn);
      }
      if (EXPIRY_REQUIRED.has(row.doc_type) && !expiresOn) return d.fail(400, "Enter the expiry date before approving.");
      if (expiresOn && expiresOn < today) return d.fail(409, "That expiry date has passed. Reject it and ask for a current one.");
      const res = await env.DB.prepare(
        "UPDATE driver_documents SET status = 'approved', expires_on = ?, reviewed_at = ?, reviewed_by_user_id = ?, reject_reason = '' WHERE id = ? AND company_id = ? AND status = 'pending'"
      ).bind(expiresOn, now, user.userId, row.id, user.companyId).run();
      if (!res.meta.changes) return d.fail(409, "This document was already reviewed.");
      await env.DB.prepare(
        "UPDATE driver_documents SET status = 'superseded' WHERE company_id = ? AND driver_user_id = ? AND doc_type = ? AND id != ? AND status = 'approved'"
      ).bind(user.companyId, row.driver_user_id, row.doc_type, row.id).run();
    } else {
      const reason = typeof body?.reason === "string" ? body.reason.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, REJECT_REASON_MAX) : "";
      if (!reason) return d.fail(400, "Give the driver a reason, such as blurry or wrong side.");
      const res = await env.DB.prepare(
        "UPDATE driver_documents SET status = 'rejected', reject_reason = ?, reviewed_at = ?, reviewed_by_user_id = ? WHERE id = ? AND company_id = ? AND status = 'pending'"
      ).bind(reason, now, user.userId, row.id, user.companyId).run();
      if (!res.meta.changes) return d.fail(409, "This document was already reviewed.");
    }
    await audit(env, { companyId: user.companyId, docId: row.id, driverUserId: row.driver_user_id, actorUserId: user.userId, actorRole: "owner", action: decision, detail: { docType: row.doc_type } });
    const fresh = await env.DB.prepare("SELECT * FROM driver_documents WHERE id = ?").bind(row.id).first();
    return d.json({ ok: true, document: docJson(fresh, today) });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function setDocsRequired(request, env, d) {
  const user = await fleetOwner(request, env, d, true);
  if (d.isResponse(user)) return user;
  const body = await request.json().catch(() => null);
  if (!body || typeof body.required !== "boolean") return d.fail(400, "Choose on or off.");
  try {
    await env.DB.prepare("UPDATE companies SET require_driver_docs = ? WHERE id = ?").bind(body.required ? 1 : 0, user.companyId).run();
    await audit(env, { companyId: user.companyId, actorUserId: user.userId, actorRole: "owner", action: "settings", detail: { required: body.required } });
    return d.json({ ok: true, required: body.required });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

// ---------- platform owner (read-only) ----------

export async function platformDocs(request, env, d) {
  const user = await d.platformUser(request, env, false);
  if (d.isResponse(user)) return user;
  try {
    const companies = await env.DB.prepare("SELECT id, name, require_driver_docs FROM companies WHERE kind = 'fleet' ORDER BY name COLLATE NOCASE").all();
    const out = [];
    for (const c of companies.results || []) {
      const o = await companyOverview(env, c.id);
      out.push({ id: c.id, name: c.name, required: Number(c.require_driver_docs) === 1, drivers: o.drivers.length, cleared: o.drivers.filter((x) => x.cleared).length, needsReview: o.needsReview });
    }
    return d.json({ ok: true, readOnly: true, companies: out });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function platformCompanyDocs(request, env, d, companyId) {
  const user = await d.platformUser(request, env, false);
  if (d.isResponse(user)) return user;
  try {
    const company = await env.DB.prepare("SELECT id, name, require_driver_docs FROM companies WHERE id = ?").bind(companyId).first();
    if (!company) return d.fail(404, "Company not found.");
    const o = await companyOverview(env, companyId);
    await audit(env, { companyId, actorUserId: user.userId, actorRole: "platform", action: "list" });
    return d.json({ ok: true, readOnly: true, company: { id: company.id, name: company.name, required: Number(company.require_driver_docs) === 1 }, ...o });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function platformDocFile(request, env, d, docId) {
  const user = await d.platformUser(request, env, false);
  if (d.isResponse(user)) return user;
  if (!ID_RE.test(docId)) return d.fail(404, "File not found.");
  try {
    const row = await env.DB.prepare("SELECT * FROM driver_documents WHERE id = ? AND purged_at IS NULL").bind(docId).first();
    if (!row) return d.fail(404, "File not found.");
    await audit(env, { companyId: row.company_id, docId, driverUserId: row.driver_user_id, actorUserId: user.userId, actorRole: "platform", action: "view" });
    return streamDoc(env, d, row);
  } catch (error) {
    return schemaGuard(d, error);
  }
}

export async function platformDocAudit(request, env, d) {
  const user = await d.platformUser(request, env, false);
  if (d.isResponse(user)) return user;
  try {
    const rows = await env.DB.prepare(
      `SELECT a.*, c.name AS company_name FROM driver_document_audit a LEFT JOIN companies c ON c.id = a.company_id ORDER BY a.created_at DESC LIMIT 100`
    ).all();
    return d.json({ ok: true, audit: (rows.results || []).map((r) => ({ id: r.id, companyId: r.company_id, companyName: r.company_name || "", docId: r.doc_id, driverUserId: r.driver_user_id, actorRole: r.actor_role, action: r.action, detail: r.detail, createdAt: r.created_at })) });
  } catch (error) {
    return schemaGuard(d, error);
  }
}

// ---------- trip report ----------

async function tripRows(env, companyId, rideId) {
  const rows = await env.DB.prepare("SELECT * FROM ride_trip_log WHERE company_id = ? AND ride_id = ? ORDER BY seq").bind(companyId, rideId).all();
  return rows.results || [];
}

// Appends entries in order. seq = MAX(seq)+1 inside the INSERT; UNIQUE(ride_id, seq) makes a racing
// writer fail, and we retry with the next number.
async function appendTrip(env, companyId, rideId, actor, entries) {
  for (const e of entries) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await env.DB.prepare(
          `INSERT INTO ride_trip_log (id, ride_id, company_id, seq, kind, source, address, lat, lng, ref_seq, note, actor_user_id, actor_role, created_at)
           SELECT ?, ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM ride_trip_log WHERE ride_id = ?`
        ).bind(crypto.randomUUID(), rideId, companyId, e.kind, e.source, e.address || "", e.lat ?? null, e.lng ?? null, e.refSeq ?? null, e.note || "", actor.userId, actor.role === "driver" ? "driver" : "owner", Date.now(), rideId).run();
        break;
      } catch (error) {
        if (attempt < 4 && /UNIQUE/i.test(String(error && error.message))) continue;
        throw error;
      }
    }
  }
}

// Called by applyProgress after a step is saved. Never fails the step.
export async function logProgress(env, user, ride, step, undo) {
  try {
    const entries = await tripRows(env, user.companyId, ride.id);
    const add = progressEntries(step, undo, ride, entries);
    if (add.length) await appendTrip(env, user.companyId, ride.id, user, add);
  } catch (error) {
    if (!isMissingTripSchema(error)) console.log(JSON.stringify({ level: "error", msg: "trip log", name: error instanceof Error ? error.name : "Error" }));
  }
}

function tripJson(ride, rows, user) {
  return {
    rideId: ride.id,
    canWrite: !!(user && ride.driver_user_id && ride.driver_user_id === user.userId),
    canAddStop: canAddTripStop(ride),
    entries: rows.map(tripEntryJson),
    navigate: rows.filter((r) => r.kind === "stop").map((r) => ({ seq: r.seq, url: mapsDirectionsUrl(r.address), appleUrl: appleMapsDirectionsUrl(r.address) })),
  };
}

export async function getTripLog(request, env, d, rideId) {
  const user = await d.authed(request, env, false);
  if (d.isResponse(user)) return user;
  // ownedRide scopes by company, and for drivers also by driver_user_id.
  const ride = await d.ownedRide(env, user, rideId);
  if (!ride) return d.fail(404, "Ride not found.");
  try {
    return d.json({ ok: true, trip: tripJson(ride, await tripRows(env, user.companyId, rideId), user) });
  } catch (error) {
    if (isMissingTripSchema(error)) return d.json({ ok: true, trip: { rideId, canAddStop: false, entries: [], navigate: [] }, schemaMissing: true });
    throw error;
  }
}

export async function postTripLog(request, env, d, rideId) {
  const user = await d.authed(request, env, true);
  if (d.isResponse(user)) return user;
  const ride = await d.ownedRide(env, user, rideId);
  if (!ride) return d.fail(404, "Ride not found.");
  // Only the driver on this ride writes to its trip report (a fleet owner reads it).
  if (ride.driver_user_id !== user.userId) return d.fail(403, "Only the ride's driver adds to the trip report.");
  const body = await request.json().catch(() => null);
  try {
    const entries = await tripRows(env, user.companyId, rideId);
    const read = readTripEntry(body, ride, entries);
    if (!read.entry) return d.fail(read.status, read.error);
    await appendTrip(env, user.companyId, rideId, user, [read.entry]);
    const rows = await tripRows(env, user.companyId, rideId);
    return d.json({ ok: true, trip: tripJson(ride, rows, user), entry: tripEntryJson(rows[rows.length - 1]) }, 201);
  } catch (error) {
    if (isMissingTripSchema(error)) return d.fail(409, "Database update needed before trip reports can be used.");
    throw error;
  }
}

export async function platformTripLog(request, env, d, rideId) {
  const user = await d.platformUser(request, env, false);
  if (d.isResponse(user)) return user;
  const ride = await env.DB.prepare("SELECT id, company_id, trip_type, stops_json FROM rides WHERE id = ?").bind(rideId).first();
  if (!ride) return d.fail(404, "Ride not found.");
  try {
    const rows = await tripRows(env, ride.company_id, rideId);
    await env.DB.prepare(
      "INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'trip_log.view', 'ride', ?, ?, ?)"
    ).bind(crypto.randomUUID(), user.userId, rideId, JSON.stringify({ companyId: ride.company_id }), Date.now()).run();
    return d.json({ ok: true, readOnly: true, trip: tripJson(ride, rows, null) });
  } catch (error) {
    if (isMissingTripSchema(error)) return d.json({ ok: true, readOnly: true, trip: { rideId, canAddStop: false, entries: [], navigate: [] }, schemaMissing: true });
    throw error;
  }
}
