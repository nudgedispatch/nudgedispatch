// Concierge booking, phase 1 (Dec 10, 2026): accounts, sign-in, platform settings, and the owner's network card.
// Migration 0030_concierge.sql. Until it is applied every route here answers "not open yet" and nothing else changes.
//
// Concierges have their own table, password hashes, sessions and cookie (nudge_cb). A concierge session is never a
// company session: company routes read only nudge_session, and these routes read only nudge_cb. A concierge sees no
// company data except what one of their own requests needs (company name, its estimate, and the driver on that ride).
//
// deps: functions from app/index.js (see CB_DEPS there), so this module stays free of the bundle's internals.

import { CB_DEFAULTS, validateSettings, describeRule, shortName, fakePoint } from "./concierge.js";

export const CB_COOKIE = "nudge_cb";
export const CB_SESSION_MS = 30 * 24 * 60 * 60 * 1e3;
export const CB_SETUP_MS = 7 * 24 * 60 * 60 * 1e3;
export const CB_TERMS_VERSION = "2026-12-10";
export const CB_NOT_READY = "Concierge booking needs a database update first. Ask your Nudge Dispatch contact.";

let tableState = { ok: false, at: 0 };
export async function cbReady(env) {
  if (tableState.ok) return true;
  if (Date.now() - tableState.at < 30e3) return false;
  tableState.at = Date.now();
  try {
    await env.DB.prepare("SELECT id FROM cb_requests LIMIT 1").first();
    await env.DB.prepare("SELECT company_id FROM cb_company_settings LIMIT 1").first();
    tableState.ok = true;
    return true;
  } catch {
    return false;
  }
}
// Tests only: forget the cached answer.
export function cbResetReadyCache() {
  tableState = { ok: false, at: 0 };
}

export async function loadCbSettings(env) {
  let saved = {};
  try {
    const rows = (await env.DB.prepare("SELECT key, value_json FROM cb_settings").all()).results || [];
    for (const row of rows) {
      if (!(row.key in CB_DEFAULTS)) continue;
      try { saved[row.key] = JSON.parse(row.value_json); } catch { /* a broken row falls back to the default */ }
    }
  } catch {
    saved = {};
  }
  // Each key is checked on its own, so one bad saved value only resets that key.
  let out = validateSettings(null).settings;
  for (const [k, v] of Object.entries(saved)) {
    const one = validateSettings({ [k]: v }, out);
    if (one.settings) out = one.settings;
  }
  return out;
}

function cbCookie(token, request, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${CB_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function conciergeJson(row, csrf) {
  return {
    concierge: { id: row.concierge_id, name: row.full_name, short: shortName(row.full_name), email: row.email },
    hotel: { id: row.hotel_id, name: row.hotel_name, address: row.hotel_address || "", hasPoint: Number.isFinite(row.hotel_lat) && Number.isFinite(row.hotel_lng) },
    csrf,
  };
}

// The signed-in concierge, or null. Suspended people and suspended hotels are signed out.
export async function currentConcierge(request, env, deps) {
  const token = deps.readCookie(request.headers.get("cookie"), CB_COOKIE);
  if (!token || !(await cbReady(env))) return null;
  const row = await env.DB.prepare(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at, k.id AS concierge_id, k.full_name, k.email, k.status, k.hotel_id,
            h.name AS hotel_name, h.address AS hotel_address, h.lat AS hotel_lat, h.lng AS hotel_lng, h.status AS hotel_status
     FROM cb_sessions s JOIN cb_concierges k ON k.id = s.concierge_id JOIN cb_hotels h ON h.id = k.hotel_id
     WHERE s.token_hash = ?`
  ).bind(await deps.sha256Hex("cb:" + token)).first();
  if (!row) return null;
  if (row.expires_at < Date.now() || row.status !== "active" || row.hotel_status !== "active") {
    await env.DB.prepare("DELETE FROM cb_sessions WHERE id = ?").bind(row.session_id).run();
    return null;
  }
  return { ...row, csrf: row.csrf_token };
}

// Guard for every concierge route. mutate: also needs the CSRF header.
export async function requireConcierge(request, env, deps, mutate) {
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const who = await currentConcierge(request, env, deps);
  if (!who) return deps.fail(401, "Sign in required.");
  if (mutate) {
    const sent = request.headers.get("x-csrf-token") || "";
    if (!sent || !(await deps.safeEqual(sent, who.csrf))) return deps.fail(403, "The form expired. Reload and try again.");
  }
  return who;
}

async function startCbSession(env, request, deps, conciergeId) {
  const token = deps.randomToken();
  const csrf = deps.randomToken();
  const now = Date.now();
  await env.DB.prepare("INSERT INTO cb_sessions (id, concierge_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), conciergeId, await deps.sha256Hex("cb:" + token), csrf, now + CB_SESSION_MS, now).run();
  return { cookie: cbCookie(token, request, Math.floor(CB_SESSION_MS / 1e3)), csrf };
}

async function loadConciergeRow(env, id) {
  return env.DB.prepare(
    `SELECT k.id AS concierge_id, k.full_name, k.email, k.status, k.hotel_id, h.name AS hotel_name, h.address AS hotel_address,
            h.lat AS hotel_lat, h.lng AS hotel_lng, h.status AS hotel_status
     FROM cb_concierges k JOIN cb_hotels h ON h.id = k.hotel_id WHERE k.id = ?`
  ).bind(id).first();
}

export async function cbStatus(request, env, deps) {
  return deps.json({ ok: true, ready: await cbReady(env) });
}

export async function cbLogin(request, env, deps) {
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const email = deps.normEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) return deps.fail(401, "Email or password is wrong.");
  // Separate lockout bucket from company sign-in, same limits.
  const bucket = "cb:" + email;
  if (await deps.loginLocked(env, bucket)) return deps.fail(429, "Too many attempts. Wait a few minutes and try again.");
  const row = await env.DB.prepare("SELECT id, password_hash, password_salt, password_iterations, password_kdf, status FROM cb_concierges WHERE email = ?").bind(email).first();
  let ok = false;
  if (!row || !row.password_hash || row.password_kdf !== deps.PASSWORD_KDF) await deps.dummyVerify(password);
  else ok = await deps.verifyPassword(password, row.password_salt, row.password_hash, row.password_iterations);
  if (!ok) {
    await deps.noteFailure(env, bucket);
    return deps.fail(401, "Email or password is wrong.");
  }
  const who = await loadConciergeRow(env, row.id);
  if (!who || who.status !== "active" || who.hotel_status !== "active") return deps.fail(403, "This concierge account is paused. Ask your Nudge Dispatch contact.");
  await deps.clearFailures(env, bucket);
  await env.DB.prepare("UPDATE cb_concierges SET last_sign_in_at = ? WHERE id = ?").bind(Date.now(), row.id).run();
  const session = await startCbSession(env, request, deps, row.id);
  return deps.json({ ok: true, ...conciergeJson(who, session.csrf) }, 200, { "set-cookie": session.cookie });
}

// Sign out this person. "Switch person" on a shared desk is sign-out plus the device's list of recent people
// (kept in the browser, names and emails only), so the next person signs in with their own password.
export async function cbLogout(request, env, deps) {
  const who = (await cbReady(env)) ? await currentConcierge(request, env, deps) : null;
  if (who) {
    const sent = request.headers.get("x-csrf-token") || "";
    if (!sent || !(await deps.safeEqual(sent, who.csrf))) return deps.fail(403, "The form expired. Reload and try again.");
    await env.DB.prepare("DELETE FROM cb_sessions WHERE id = ?").bind(who.session_id).run();
  }
  return deps.json({ ok: true }, 200, { "set-cookie": cbCookie("", request, 0) });
}

export async function cbMe(request, env, deps) {
  const who = await requireConcierge(request, env, deps, false);
  if (deps.isResponse(who)) return who;
  const settings = await loadCbSettings(env);
  return deps.json({ ok: true, ...conciergeJson(who, who.csrf), commissionRule: describeRule(settings.commission), replyMinutes: settings.replyMinutes });
}

// First sign-in: the one-time setup link from Nudge admin. The person picks a password and confirms their hotel
// allows referral fees. The token is single use and expires after 7 days.
export async function cbSetup(request, env, deps) {
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const token = typeof body.token === "string" ? body.token : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return deps.fail(400, "This setup link is not valid. Ask for a new one.");
  const row = await env.DB.prepare("SELECT id, email, setup_expires_at, status FROM cb_concierges WHERE setup_token_hash = ?").bind(await deps.sha256Hex("cbsetup:" + token)).first();
  if (!row || !row.setup_expires_at || row.setup_expires_at < Date.now()) return deps.fail(400, "This setup link is not valid or has expired. Ask for a new one.");
  if (row.status !== "active") return deps.fail(403, "This concierge account is paused. Ask your Nudge Dispatch contact.");
  const password = typeof body.password === "string" ? body.password : "";
  const problem = deps.passwordProblem(password, row.email);
  if (problem) return deps.fail(400, problem);
  if (body.policyConfirmed !== true) return deps.fail(400, "Confirm that your hotel allows you to accept referral fees.");
  const hashed = await deps.hashPassword(password);
  const now = Date.now();
  const done = await env.DB.prepare(
    `UPDATE cb_concierges SET password_hash = ?, password_salt = ?, password_iterations = ?, password_kdf = ?, setup_token_hash = NULL,
       setup_expires_at = NULL, policy_confirmed_at = ?, updated_at = ? WHERE id = ? AND setup_token_hash IS NOT NULL`
  ).bind(hashed.hash, hashed.salt, hashed.iterations, hashed.kdf, now, now, row.id).run();
  if (!done.meta.changes) return deps.fail(400, "This setup link was already used.");
  await env.DB.prepare("DELETE FROM cb_sessions WHERE concierge_id = ?").bind(row.id).run();
  const who = await loadConciergeRow(env, row.id);
  const session = await startCbSession(env, request, deps, row.id);
  return deps.json({ ok: true, ...conciergeJson(who, session.csrf) }, 200, { "set-cookie": session.cookie });
}

// ---- Map points ----
// Google Geocoding (server key) when GOOGLE_MAPS_SERVER_KEY is set; a stable made-up point on localhost tests
// (QUOTE_DEV_FAKE_ROUTE=1); otherwise none. Results are cached a week; at most 300 uncached lookups per bucket per day.
export async function geocode(env, request, deps, address, bucket) {
  const text = String(address || "").replace(/\s+/g, " ").trim();
  if (text.length < 4) return null;
  const provider = deps.routingProvider(env, request);
  if (provider === "fake") return fakePoint(text, await deps.sha256Hex("geo|" + text.toLowerCase()));
  if (provider !== "google") return null;
  const key = new Request("https://geo-cache.nudgedispatch.invalid/v1/" + (await deps.sha256Hex(text.toLowerCase())));
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const j = await hit.json();
        return j && Number.isFinite(j.lat) ? { lat: j.lat, lng: j.lng } : null;
      }
    } catch { /* cache miss */ }
  }
  if (!(await deps.limitHit(env, "geo:" + bucket, 300, 24 * 60 * 60 * 1e3))) return null;
  let point = null;
  try {
    const url = "https://maps.googleapis.com/maps/api/geocode/json?region=us&address=" + encodeURIComponent(text) + "&key=" + encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY);
    const r = await fetch(url, { signal: AbortSignal.timeout(5e3) });
    if (r.ok) {
      const j = await r.json();
      const loc = j && j.status === "OK" && j.results && j.results[0] && j.results[0].geometry && j.results[0].geometry.location;
      if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) point = { lat: loc.lat, lng: loc.lng };
      else console.log(JSON.stringify({ level: "warn", msg: "geocode", status: j && j.status }));
    } else console.log(JSON.stringify({ level: "warn", msg: "geocode", status: r.status }));
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "geocode", name: error instanceof Error ? error.name : "Error" }));
    return null;
  }
  if (cache) {
    try {
      await cache.put(key, new Response(JSON.stringify(point || {}), { headers: { "content-type": "application/json", "cache-control": "max-age=" + (point ? 604800 : 3600) } }));
    } catch { /* ignore */ }
  }
  return point;
}

// ---- Nudge admin (ADMIN_TOKEN): hotels, concierges, platform settings ----
function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

export async function adminCbHotel(request, env, deps) {
  const denied = await deps.requireAdmin(request, env);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const name = deps.str(body.name, 120);
  const address = deps.str(body.address, 200);
  if (!name) return deps.fail(400, "Enter the hotel name.");
  let lat = num(body.lat);
  let lng = num(body.lng);
  if (Number.isNaN(lat) || Number.isNaN(lng) || (lat === null) !== (lng === null) || (lat !== null && (Math.abs(lat) > 90 || Math.abs(lng) > 180))) return deps.fail(400, "lat and lng must be numbers, or both left out.");
  if (lat === null && address) {
    const p = await geocode(env, request, deps, address, "admin");
    if (p) ({ lat, lng } = p);
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare("INSERT INTO cb_hotels (id, name, address, lat, lng, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)").bind(id, name, address, lat, lng, now, now).run();
  await deps.writeAudit(env, "admin-token", "cb.hotel.create", "cb_hotel", id, { name });
  return deps.json({ ok: true, hotel: { id, name, address, hasPoint: lat !== null } }, 201);
}

// Creates the concierge and returns a one-time setup link (shown once, only its hash is stored).
export async function adminCbConcierge(request, env, deps) {
  const denied = await deps.requireAdmin(request, env);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const email = deps.normEmail(body.email);
  const fullName = deps.str(body.fullName, 80);
  const hotelId = deps.str(body.hotelId, 36);
  if (!email) return deps.fail(400, "Enter a valid email.");
  if (!fullName) return deps.fail(400, "Enter the concierge's name.");
  const hotel = await env.DB.prepare("SELECT id FROM cb_hotels WHERE id = ?").bind(hotelId).first();
  if (!hotel) return deps.fail(404, "Hotel not found.");
  const token = deps.randomToken();
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO cb_concierges (id, hotel_id, email, full_name, setup_token_hash, setup_expires_at, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).bind(id, hotelId, email, fullName, await deps.sha256Hex("cbsetup:" + token), now + CB_SETUP_MS, now, now).run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) return deps.fail(409, "A concierge with that email already exists.");
    throw error;
  }
  await deps.writeAudit(env, "admin-token", "cb.concierge.create", "cb_concierge", id, { hotelId });
  const origin = new URL(request.url).origin;
  return deps.json({ ok: true, concierge: { id, email, fullName, hotelId }, setupUrl: origin + "/concierge/#/setup/" + token, setupToken: token }, 201, { "cache-control": "no-store" });
}

export async function adminCbConciergeStatus(request, env, deps, id) {
  const denied = await deps.requireAdmin(request, env);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  if (!["active", "suspended"].includes(body.status)) return deps.fail(400, "status must be active or suspended.");
  const r = await env.DB.prepare("UPDATE cb_concierges SET status = ?, updated_at = ? WHERE id = ?").bind(body.status, Date.now(), id).run();
  if (!r.meta.changes) return deps.fail(404, "Concierge not found.");
  if (body.status === "suspended") await env.DB.prepare("DELETE FROM cb_sessions WHERE concierge_id = ?").bind(id).run();
  await deps.writeAudit(env, "admin-token", "cb.concierge.status", "cb_concierge", id, { status: body.status });
  return deps.json({ ok: true });
}

export async function adminCbSettings(request, env, deps) {
  const denied = await deps.requireAdmin(request, env);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const current = await loadCbSettings(env);
  if (request.method === "GET") return deps.json({ ok: true, settings: current, defaults: CB_DEFAULTS, commissionText: describeRule(current.commission) });
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const checked = validateSettings(body.settings, current);
  if (checked.error) return deps.fail(400, checked.error);
  const now = Date.now();
  const keys = Object.keys(body.settings || {});
  if (keys.length) {
    await env.DB.batch(keys.map((k) => env.DB.prepare("INSERT INTO cb_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at").bind(k, JSON.stringify(checked.settings[k]), now)));
    await deps.writeAudit(env, "admin-token", "cb.settings", "cb_settings", "platform", { keys });
  }
  return deps.json({ ok: true, settings: checked.settings, commissionText: describeRule(checked.settings.commission) });
}

// ---- Company side: "Accept concierge bookings" in More ----
// Plan gate: a stub in phase 1. Any company whose own booking page is open (not billing-locked, trial not ended) may
// join. The real per-plan rule replaces planAllows() later without touching callers.
export function planAllows(_company, settings) {
  return settings.planGate === "stub";
}

async function companyRow(env, companyId) {
  return env.DB.prepare("SELECT * FROM cb_company_settings WHERE company_id = ?").bind(companyId).first();
}

function networkJson(row, settings, extra) {
  return {
    ready: true,
    acceptBookings: !!(row && row.accept_bookings),
    showDrivers: row ? !!row.show_drivers : true,
    baseAddress: row ? row.base_address : "",
    hasPoint: !!(row && Number.isFinite(row.base_lat) && Number.isFinite(row.base_lng)),
    serviceMiles: row ? row.service_miles : 10,
    commissionText: describeRule(settings.commission),
    replyMinutes: settings.replyMinutes,
    termsVersion: CB_TERMS_VERSION,
    ...extra,
  };
}

export async function getCbNetwork(request, env, deps) {
  const user = await deps.authed(request, env, false);
  if (deps.isResponse(user)) return user;
  const denied = deps.ownerOnly(user);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.json({ ok: true, ready: false });
  const settings = await loadCbSettings(env);
  const open = await deps.cbCompanyOpen(env, user.companyId);
  return deps.json({ ok: true, ...networkJson(await companyRow(env, user.companyId), settings, { allowed: planAllows(null, settings) && open, open }) });
}

export async function putCbNetwork(request, env, deps) {
  const user = await deps.authed(request, env, true);
  if (deps.isResponse(user)) return user;
  const denied = deps.ownerOnly(user);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(409, CB_NOT_READY);
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const settings = await loadCbSettings(env);
  const row = await companyRow(env, user.companyId);
  const accept = body.acceptBookings === undefined ? !!(row && row.accept_bookings) : body.acceptBookings === true;
  const showDrivers = body.showDrivers === undefined ? (row ? !!row.show_drivers : true) : body.showDrivers === true;
  const address = body.baseAddress === undefined ? (row ? row.base_address : "") : deps.str(body.baseAddress, 200);
  let miles = body.serviceMiles === undefined ? (row ? row.service_miles : 10) : Number(body.serviceMiles);
  if (!Number.isFinite(miles) || miles < 1 || miles > 50) return deps.fail(400, "Choose a service area from 1 to 50 miles.");
  miles = Math.round(miles * 10) / 10;
  let lat = row ? row.base_lat : null;
  let lng = row ? row.base_lng : null;
  if (!row || address !== row.base_address) {
    lat = null; lng = null;
    if (address) {
      const p = await geocode(env, request, deps, address, user.companyId);
      if (p) ({ lat, lng } = p);
      else if (accept) return deps.fail(400, "We couldn't find that base address on the map. Check it and try again.");
    }
  }
  if (accept) {
    if (!planAllows(null, settings)) return deps.fail(403, "Concierge bookings are not part of your plan.");
    if (!(await deps.cbCompanyOpen(env, user.companyId))) return deps.fail(403, "Concierge bookings need your booking page to be open. Check your plan or billing first.");
    if (!address || lat === null) return deps.fail(400, "Enter your base address so hotels near you can find you.");
    if (body.acceptTerms !== true && !(row && row.accept_bookings)) return deps.fail(400, "Agree to the concierge commission terms to turn this on.");
  }
  const now = Date.now();
  const joinedAt = accept ? (row && row.joined_at) || now : row ? row.joined_at : null;
  const terms = accept && !(row && row.accept_bookings) ? CB_TERMS_VERSION : row ? row.terms_version : "";
  await env.DB.prepare(
    `INSERT INTO cb_company_settings (company_id, accept_bookings, show_drivers, base_address, base_lat, base_lng, service_miles, terms_version, joined_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET accept_bookings = excluded.accept_bookings, show_drivers = excluded.show_drivers, base_address = excluded.base_address,
       base_lat = excluded.base_lat, base_lng = excluded.base_lng, service_miles = excluded.service_miles, terms_version = excluded.terms_version,
       joined_at = excluded.joined_at, updated_at = excluded.updated_at`
  ).bind(user.companyId, accept ? 1 : 0, showDrivers ? 1 : 0, address, lat, lng, miles, terms || "", joinedAt, now).run();
  if (!row || !!row.accept_bookings !== accept) await deps.writeAudit(env, user.userId, accept ? "cb.network.join" : "cb.network.leave", "company", user.companyId, { terms: terms || "" });
  const open = await deps.cbCompanyOpen(env, user.companyId);
  return deps.json({ ok: true, ...networkJson(await companyRow(env, user.companyId), settings, { allowed: planAllows(null, settings) && open, open }) });
}
