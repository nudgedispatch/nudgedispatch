// Concierge admin (Dec 10, 2026): hotels and concierge invites, run from Jesse's own Nudge sign-in instead of the admin token.
// Routes: /api/concierge-admin/*. Uses the concierge tables from migration 0030; hotel contact fields come from 0031 and
// everything else works without it (the contact fields are simply left out until it is applied).
//
// Access (server side, every route): a signed-in platform admin session, or a signed-in company OWNER whose email is in
// the PLATFORM_ADMIN_EMAILS allowlist (the same secret list the platform admin screen uses). Everyone else gets 404
// (signed out gets 401). Drivers and concierges never qualify. Mutations also need the CSRF header.
//
// Setup links are never stored (only a hash), never logged and never put in the audit log. They are returned once in
// the response (cache-control: no-store) and, when asked, sent by email through Resend.

import { isListedPlatformAdmin } from "./platform-admin.js";
import { geocode, CB_SETUP_MS, cbReady, CB_NOT_READY } from "./concierge-api.js";
import { shortName } from "./concierge.js";

const RESEND_TEST_FROM = "Nudge Dispatch <onboarding@resend.dev>";
const NAME_RE = /^[\p{L}][\p{L} '’.-]{0,39}$/u;

export function isConciergeAdmin(env, user) {
  if (!user) return false;
  if (user.platformAdmin === true) return true;
  return user.role === "owner" && !!user.companyId && isListedPlatformAdmin(env, user.email);
}

async function adminUser(request, env, deps, mutate) {
  const user = await deps.requireUser(request, env);
  if (deps.isResponse(user)) return user;
  if (!isConciergeAdmin(env, user)) return deps.fail(404, "Not found.");
  if (mutate) {
    const csrf = await deps.requireCsrf(request, user);
    if (csrf) return csrf;
  }
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  return user;
}

let contactState = { ok: false, at: 0 };
async function contactReady(env) {
  if (contactState.ok) return true;
  if (Date.now() - contactState.at < 30e3) return false;
  contactState.at = Date.now();
  try {
    await env.DB.prepare("SELECT contact_name, contact_email, contact_phone FROM cb_hotels LIMIT 1").first();
    contactState.ok = true;
    return true;
  } catch {
    return false;
  }
}
export function cbAdminResetCache() {
  contactState = { ok: false, at: 0 };
}

export function emailInfo(env) {
  const key = !!env.RESEND_API_KEY && env.CONCIERGE_INVITE_EMAIL !== "off";
  const from = (env.CONCIERGE_INVITE_FROM || env.CANCEL_NOTIFY_FROM || "").trim() || RESEND_TEST_FROM;
  return { ready: key, testSender: /onboarding@resend\.dev/i.test(from), from };
}

function resendBase(env, request) {
  const test = env && env.CB_RESEND_TEST;
  if (test) {
    const host = new URL(request.url).hostname;
    if (host === "127.0.0.1" || host === "localhost") return String(test).replace(/\/+$/, "");
  }
  return "https://api.resend.com";
}

export const CB_EMAIL_NOT_READY = "Email isn't set up yet, copy or share this link.";

// Can this app email a concierge at all? Needs the Resend key, not switched off, and a sender that is not Resend's
// shared test sender (onboarding@resend.dev only delivers to the Resend account owner, so it is skipped, not tried).
export function emailUsable(env) {
  const info = emailInfo(env);
  return info.ready && !info.testSender;
}

// Sends the setup link. Never throws: returns { sent, reason, skipped }. Logs only a status, never the link or the address.
async function sendInviteEmail(env, request, { to, name, hotel, url, reset }) {
  const info = emailInfo(env);
  if (!emailUsable(env)) return { sent: false, skipped: true, reason: CB_EMAIL_NOT_READY };
  const first = String(name || "").split(" ")[0] || "there";
  const text = [
    `Hi ${first},`,
    "",
    reset ? "Here is your link to set a new Nudge Dispatch concierge password:" : `You have been invited to book rides for ${hotel} on Nudge Dispatch.`,
    reset ? "" : "Open this link to choose your password:",
    url,
    "",
    "The link works once and expires in 7 days. If you were not expecting it, ignore this email.",
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
  try {
    const res = await fetch(resendBase(env, request) + "/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ from: info.from, to: [to], subject: reset ? "Reset your Nudge Dispatch concierge password" : "Your Nudge Dispatch concierge invite", text }),
      signal: AbortSignal.timeout(8e3),
    });
    if (!res.ok) {
      console.log(JSON.stringify({ level: "warn", msg: "concierge invite email not sent", status: res.status, testSender: info.testSender }));
      return { sent: false, reason: "The email was not sent. Copy or share this link." };
    }
    return { sent: true };
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "concierge invite email failed", name: error instanceof Error ? error.name : "Error" }));
    return { sent: false, reason: "The email was not sent. Copy or share this link." };
  }
}

function statusOf(row) {
  if (row.status !== "active") return "deactivated";
  return row.password_hash ? "active" : "invited";
}

function conciergeJson(row, counts) {
  const status = statusOf(row);
  const pending = !!row.setup_token_hash;
  return {
    id: row.id,
    hotelId: row.hotel_id,
    name: row.full_name,
    short: shortName(row.full_name),
    email: row.email,
    status,
    inviteExpired: pending && (!row.setup_expires_at || row.setup_expires_at < Date.now()),
    invitePending: pending,
    lastSignInAt: row.last_sign_in_at || null,
    createdAt: row.created_at,
    requests: counts || { total: 0, accepted: 0, last30: 0 },
  };
}

function hotelJson(row, withContact) {
  return {
    id: row.id,
    name: row.name,
    address: row.address || "",
    hasPoint: Number.isFinite(row.lat) && Number.isFinite(row.lng),
    status: row.status === "active" ? "active" : "deactivated",
    contactName: withContact ? row.contact_name || "" : "",
    contactEmail: withContact ? row.contact_email || "" : "",
    contactPhone: withContact ? row.contact_phone || "" : "",
    createdAt: row.created_at,
  };
}

function monthOf(ms) {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7);
}

async function audit(env, deps, user, action, targetType, targetId, detail) {
  await deps.writeAudit(env, user.userId, action, targetType, targetId, detail);
}

export async function adminMe(request, env, deps) {
  const user = await adminUser(request, env, deps, false);
  if (deps.isResponse(user)) return user;
  const e = emailInfo(env);
  return deps.json({ ok: true, email: { ready: emailUsable(env), testSender: e.testSender }, contactReady: await contactReady(env) });
}

export async function adminOverview(request, env, deps) {
  const user = await adminUser(request, env, deps, false);
  if (deps.isResponse(user)) return user;
  const withContact = await contactReady(env);
  const cols = "id, name, address, lat, lng, status, created_at" + (withContact ? ", contact_name, contact_email, contact_phone" : "");
  const hotels = (await env.DB.prepare(`SELECT ${cols} FROM cb_hotels ORDER BY lower(name), created_at`).all()).results || [];
  const people = (await env.DB.prepare(
    "SELECT id, hotel_id, email, full_name, status, password_hash, setup_token_hash, setup_expires_at, last_sign_in_at, created_at FROM cb_concierges ORDER BY created_at"
  ).all()).results || [];
  const since = Date.now() - 30 * 864e5;
  const reqRows = (await env.DB.prepare(
    "SELECT concierge_id, COUNT(*) AS total, SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted, SUM(CASE WHEN sent_at >= ? THEN 1 ELSE 0 END) AS last30 FROM cb_requests GROUP BY concierge_id"
  ).bind(since).all()).results || [];
  const counts = new Map(reqRows.map((r) => [r.concierge_id, { total: r.total || 0, accepted: r.accepted || 0, last30: r.last30 || 0 }]));
  const month = monthOf(Date.now());
  const money = (await env.DB.prepare(
    "SELECT hotel_id, COUNT(*) AS lines, SUM(commission_cents) AS commission, SUM(fare_cents) AS fares, SUM(CASE WHEN earned_month = ? THEN commission_cents ELSE 0 END) AS month_commission FROM cb_commissions WHERE status = 'earned' GROUP BY hotel_id"
  ).bind(month).all()).results || [];
  const moneyBy = new Map(money.map((r) => [r.hotel_id, { lines: r.lines || 0, commissionCents: r.commission || 0, fareCents: r.fares || 0, monthCommissionCents: r.month_commission || 0 }]));
  const e = emailInfo(env);
  return deps.json({
    ok: true,
    email: { ready: emailUsable(env), testSender: e.testSender },
    contactReady: withContact,
    month,
    hotels: hotels.map((h) => ({
      ...hotelJson(h, withContact),
      ledger: moneyBy.get(h.id) || { lines: 0, commissionCents: 0, fareCents: 0, monthCommissionCents: 0 },
      concierges: people.filter((p) => p.hotel_id === h.id).map((p) => conciergeJson(p, counts.get(p.id))),
    })),
  });
}

function readHotel(body, deps) {
  const name = deps.str(body.name, 120);
  const address = deps.str(body.address, 200);
  const contactName = deps.str(body.contactName, 80);
  const contactEmail = body.contactEmail ? deps.normEmail(body.contactEmail) : "";
  const contactPhone = deps.str(body.contactPhone, 30);
  if (!name) return { error: "Enter the hotel name." };
  if (body.contactEmail && !contactEmail) return { error: "Enter a valid contact email, or leave it blank." };
  if (contactPhone && !/^[0-9+()\-.\s]{7,30}$/.test(contactPhone)) return { error: "Enter a valid contact phone, or leave it blank." };
  return { name, address, contactName, contactEmail, contactPhone };
}

const NO_POINT = "We couldn't find that address on the map. Check it and try again.";

export async function adminHotelCreate(request, env, deps) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const h = readHotel(body, deps);
  if (h.error) return deps.fail(400, h.error);
  if (!h.address) return deps.fail(400, "Enter the hotel address. It is the default pickup for the concierge.");
  const point = await geocode(env, request, deps, h.address, "cbadmin");
  if (!point) return deps.fail(400, NO_POINT);
  const id = crypto.randomUUID();
  const now = Date.now();
  if (await contactReady(env)) {
    await env.DB.prepare("INSERT INTO cb_hotels (id, name, address, lat, lng, status, contact_name, contact_email, contact_phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)")
      .bind(id, h.name, h.address, point.lat, point.lng, h.contactName, h.contactEmail, h.contactPhone, now, now).run();
  } else {
    await env.DB.prepare("INSERT INTO cb_hotels (id, name, address, lat, lng, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)")
      .bind(id, h.name, h.address, point.lat, point.lng, now, now).run();
  }
  await audit(env, deps, user, "cb.admin.hotel.create", "cb_hotel", id, { name: h.name });
  return deps.json({ ok: true, hotelId: id }, 201);
}

export async function adminHotelUpdate(request, env, deps, id) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const withContact = await contactReady(env);
  const row = await env.DB.prepare(`SELECT id, name, address, lat, lng, status${withContact ? ", contact_name, contact_email, contact_phone" : ""} FROM cb_hotels WHERE id = ?`).bind(id).first();
  if (!row) return deps.fail(404, "Hotel not found.");
  const h = readHotel({ ...{ name: row.name, address: row.address, contactName: row.contact_name, contactEmail: row.contact_email, contactPhone: row.contact_phone }, ...body }, deps);
  if (h.error) return deps.fail(400, h.error);
  if (!h.address) return deps.fail(400, "Enter the hotel address. It is the default pickup for the concierge.");
  let lat = row.lat;
  let lng = row.lng;
  if (h.address !== row.address || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    const point = await geocode(env, request, deps, h.address, "cbadmin");
    if (!point) return deps.fail(400, NO_POINT);
    ({ lat, lng } = point);
  }
  const now = Date.now();
  if (withContact) {
    await env.DB.prepare("UPDATE cb_hotels SET name = ?, address = ?, lat = ?, lng = ?, contact_name = ?, contact_email = ?, contact_phone = ?, updated_at = ? WHERE id = ?")
      .bind(h.name, h.address, lat, lng, h.contactName, h.contactEmail, h.contactPhone, now, id).run();
  } else {
    await env.DB.prepare("UPDATE cb_hotels SET name = ?, address = ?, lat = ?, lng = ?, updated_at = ? WHERE id = ?").bind(h.name, h.address, lat, lng, now, id).run();
  }
  await audit(env, deps, user, "cb.admin.hotel.update", "cb_hotel", id, { name: h.name, addressChanged: h.address !== row.address });
  return deps.json({ ok: true });
}

export async function adminHotelStatus(request, env, deps, id) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  if (!["active", "deactivated"].includes(body.status)) return deps.fail(400, "status must be active or deactivated.");
  const next = body.status === "active" ? "active" : "suspended";
  const r = await env.DB.prepare("UPDATE cb_hotels SET status = ?, updated_at = ? WHERE id = ?").bind(next, Date.now(), id).run();
  if (!r.meta.changes) return deps.fail(404, "Hotel not found.");
  // Signing everyone at that hotel out; their accounts stay as they were.
  if (next === "suspended") await env.DB.prepare("DELETE FROM cb_sessions WHERE concierge_id IN (SELECT id FROM cb_concierges WHERE hotel_id = ?)").bind(id).run();
  await audit(env, deps, user, "cb.admin.hotel.status", "cb_hotel", id, { status: body.status });
  return deps.json({ ok: true });
}

// Makes a fresh one-time token for a concierge row and returns the link. The previous token stops working.
async function newSetup(env, request, deps, id) {
  const token = deps.randomToken();
  const now = Date.now();
  const r = await env.DB.prepare("UPDATE cb_concierges SET setup_token_hash = ?, setup_expires_at = ?, updated_at = ? WHERE id = ?")
    .bind(await deps.sha256Hex("cbsetup:" + token), now + CB_SETUP_MS, now, id).run();
  if (!r.meta.changes) return null;
  return { url: new URL(request.url).origin + "/concierge/#/setup/" + token, expiresAt: now + CB_SETUP_MS };
}

async function inviteResult(env, request, deps, row, hotelName, setup, wantEmail, reset) {
  let email = { sent: false, reason: "" };
  if (wantEmail) {
    try {
      if (!emailUsable(env)) email = { sent: false, skipped: true, reason: CB_EMAIL_NOT_READY };
      else if (!(await deps.limitHit(env, "cbadmin-mail", 40, 24 * 60 * 60 * 1e3))) email = { sent: false, reason: "Too many emails today. Copy or share this link." };
      else email = await sendInviteEmail(env, request, { to: row.email, name: row.full_name, hotel: hotelName, url: setup.url, reset });
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "concierge invite email failed", name: error instanceof Error ? error.name : "Error" }));
      email = { sent: false, reason: "The email was not sent. Copy or share this link." };
    }
  }
  const note = email.sent ? "" : email.reason || (emailUsable(env) ? "" : CB_EMAIL_NOT_READY);
  return { setupUrl: setup.url, expiresAt: setup.expiresAt, emailed: email.sent === true, emailRequested: wantEmail === true, emailSkipped: !emailUsable(env), emailNote: note };
}

export async function adminConciergeCreate(request, env, deps, hotelId) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const first = deps.str(body.firstName, 40).replace(/\s+/g, " ");
  const initial = deps.str(body.lastInitial, 3).replace(/\./g, "").trim();
  const email = deps.normEmail(body.email);
  if (!NAME_RE.test(first)) return deps.fail(400, "Enter the concierge's first name.");
  if (!/^\p{L}$/u.test(initial)) return deps.fail(400, "Enter one letter for the last initial.");
  if (!email) return deps.fail(400, "Enter a valid email.");
  const hotel = await env.DB.prepare("SELECT id, name, status FROM cb_hotels WHERE id = ?").bind(hotelId).first();
  if (!hotel) return deps.fail(404, "Hotel not found.");
  if (hotel.status !== "active") return deps.fail(409, "This hotel is deactivated. Reactivate it before inviting someone.");
  const fullName = `${first} ${initial.toUpperCase()}.`;
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare("INSERT INTO cb_concierges (id, hotel_id, email, full_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)")
      .bind(id, hotelId, email, fullName, now, now).run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) {
      const existing = await env.DB.prepare("SELECT id, hotel_id, full_name, status, password_hash FROM cb_concierges WHERE email = ?").bind(email).first();
      return deps.json({ ok: false, error: "A concierge with that email already exists.", existing: existing ? { id: existing.id, hotelId: existing.hotel_id, name: existing.full_name, status: statusOf(existing), sameHotel: existing.hotel_id === hotelId } : null }, 409);
    }
    throw error;
  }
  const setup = await newSetup(env, request, deps, id);
  await audit(env, deps, user, "cb.admin.concierge.invite", "cb_concierge", id, { hotelId });
  const result = await inviteResult(env, request, deps, { email, full_name: fullName }, hotel.name, setup, body.sendEmail === true, false);
  return deps.json({ ok: true, concierge: { id, name: fullName }, ...result }, 201, { "cache-control": "no-store" });
}

async function loadConcierge(env, id) {
  return env.DB.prepare(
    "SELECT k.id, k.hotel_id, k.email, k.full_name, k.status, k.password_hash, k.setup_token_hash, h.name AS hotel_name FROM cb_concierges k JOIN cb_hotels h ON h.id = k.hotel_id WHERE k.id = ?"
  ).bind(id).first();
}

// Resend / regenerate: a new link for an invited person, or a password-reset link for an active one.
export async function adminConciergeInvite(request, env, deps, id) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const row = await loadConcierge(env, id);
  if (!row) return deps.fail(404, "Concierge not found.");
  if (row.status !== "active") return deps.fail(409, "This concierge is deactivated. Reactivate them first.");
  const reset = !!row.password_hash;
  const setup = await newSetup(env, request, deps, id);
  await audit(env, deps, user, reset ? "cb.admin.concierge.reset_link" : "cb.admin.concierge.reinvite", "cb_concierge", id, { hotelId: row.hotel_id });
  const result = await inviteResult(env, request, deps, row, row.hotel_name, setup, body.sendEmail === true, reset);
  return deps.json({ ok: true, reset, ...result }, 200, { "cache-control": "no-store" });
}

// Cancel a pending invite: only for someone who never set a password (they can have no sessions or requests).
export async function adminConciergeCancel(request, env, deps, id) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const row = await loadConcierge(env, id);
  if (!row) return deps.fail(404, "Concierge not found.");
  if (row.password_hash) {
    // Someone already signed up: only a pending password-reset link can be cancelled; the account stays.
    if (!row.setup_token_hash) return deps.fail(409, "There is no pending link to cancel.");
    await env.DB.prepare("UPDATE cb_concierges SET setup_token_hash = NULL, setup_expires_at = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
    await audit(env, deps, user, "cb.admin.concierge.cancel_reset", "cb_concierge", id, { hotelId: row.hotel_id });
    return deps.json({ ok: true, removed: false });
  }
  await env.DB.prepare("DELETE FROM cb_sessions WHERE concierge_id = ?").bind(id).run();
  await env.DB.prepare("DELETE FROM cb_concierges WHERE id = ? AND password_hash = ''").bind(id).run();
  await audit(env, deps, user, "cb.admin.concierge.cancel_invite", "cb_concierge", id, { hotelId: row.hotel_id });
  return deps.json({ ok: true, removed: true });
}

export async function adminConciergeStatus(request, env, deps, id) {
  const user = await adminUser(request, env, deps, true);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  if (!["active", "deactivated"].includes(body.status)) return deps.fail(400, "status must be active or deactivated.");
  const next = body.status === "active" ? "active" : "suspended";
  const r = await env.DB.prepare("UPDATE cb_concierges SET status = ?, updated_at = ? WHERE id = ?").bind(next, Date.now(), id).run();
  if (!r.meta.changes) return deps.fail(404, "Concierge not found.");
  if (next === "suspended") await env.DB.prepare("DELETE FROM cb_sessions WHERE concierge_id = ?").bind(id).run();
  await audit(env, deps, user, "cb.admin.concierge.status", "cb_concierge", id, { status: body.status });
  return deps.json({ ok: true });
}

// Read-only: the latest requests (no guest names, phones or addresses) for one hotel or all.
export async function adminRequests(request, env, deps) {
  const user = await adminUser(request, env, deps, false);
  if (deps.isResponse(user)) return user;
  const url = new URL(request.url);
  const hotelId = (url.searchParams.get("hotelId") || "").slice(0, 36);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const rows = (await env.DB.prepare(
    `SELECT q.id, q.status, q.pickup_date, q.pickup_time, q.estimate_cents, q.locked_cents, q.sent_at, k.full_name AS concierge, h.name AS hotel, c.name AS company
     FROM cb_requests q JOIN cb_concierges k ON k.id = q.concierge_id JOIN cb_hotels h ON h.id = q.hotel_id LEFT JOIN companies c ON c.id = q.company_id
     ${hotelId ? "WHERE q.hotel_id = ?" : ""} ORDER BY q.sent_at DESC LIMIT ${limit}`
  ).bind(...(hotelId ? [hotelId] : [])).all()).results || [];
  return deps.json({ ok: true, requests: rows.map((r) => ({
    id: r.id, status: r.status, pickupDate: r.pickup_date, pickupTime: r.pickup_time, sentAt: r.sent_at,
    cents: r.locked_cents != null ? r.locked_cents : r.estimate_cents, concierge: shortName(r.concierge), hotel: r.hotel, company: r.company || "",
  })) });
}

export async function adminPlaces(request, env, deps) {
  const user = await adminUser(request, env, deps, false);
  if (deps.isResponse(user)) return user;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  return deps.json({ ok: true, suggestions: await deps.placesSuggestions(env, body.q, deps.str(body.session, 64)) });
}
