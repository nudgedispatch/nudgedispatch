// Concierge booking, phase 1 part C (Dec 10, 2026): the optional driver picker, per-concierge favorite drivers,
// the busy-requested-driver rule, and the commission ledger (records only: no payouts, no money movement).
//
// Drivers are shown to concierges only when the company allows it (cb_company_settings.show_drivers), as first name,
// last initial and vehicle. A concierge never sees where a driver is. "Any available driver" is always the default.
//
// makeCbExtras(deps) returns the hooks app/concierge-booking-api.js looks for on deps (cbSearchExtras, cbCheckDriver,
// cbPickDriver, cbInboxExtras) plus the ledger and the routes below.

import { shortName, commissionCents, describeRule, earnedMonth } from "./concierge.js";
import { requireConcierge, loadCbSettings, cbReady, CB_NOT_READY } from "./concierge-api.js";
import { formatCents } from "./quote-engine.js";

const MAX_FAVORITES = 30;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function makeCbExtras(deps) {
  async function rosterFor(env, companyId) {
    const rows = (await env.DB.prepare(
      `SELECT m.user_id AS id, d.name, d.vehicle FROM memberships m JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id
       WHERE m.company_id = ? AND m.role = 'driver' AND d.deleted_at IS NULL ORDER BY d.name COLLATE NOCASE LIMIT 50`
    ).bind(companyId).all()).results || [];
    const out = [];
    for (const r of rows) {
      if (await deps.driverAssignBlock(env, companyId, r.id)) continue;
      out.push({ id: r.id, name: shortName(r.name || "") || "Driver", vehicle: String(r.vehicle || "").slice(0, 60) });
    }
    return out;
  }

  async function favoriteIds(env, conciergeId) {
    const rows = (await env.DB.prepare("SELECT driver_user_id FROM cb_favorites WHERE concierge_id = ?").bind(conciergeId).all()).results || [];
    return new Set(rows.map((r) => r.driver_user_id));
  }

  // Search results: each company's drivers (favorites first), or null when the company keeps its drivers private.
  async function cbSearchExtras(env, who, shown) {
    const favs = await favoriteIds(env, who.concierge_id);
    const out = new Map();
    for (const c of shown) {
      if (!c.showDrivers) { out.set(c.id, { drivers: null }); continue; }
      const list = (await rosterFor(env, c.id)).map((d) => ({ ...d, favorite: favs.has(d.id) }));
      list.sort((a, b) => Number(b.favorite) - Number(a.favorite));
      out.set(c.id, { drivers: list });
    }
    return out;
  }

  async function cbCheckDriver(env, companyId, driverId, company) {
    if (!company.showDrivers) return { error: "This company assigns its own drivers. Send with Any available driver." };
    const d = (await rosterFor(env, companyId)).find((x) => x.id === driverId);
    if (!d) return { error: "That driver is not available. Choose another driver or Any available driver." };
    return { driverId: d.id };
  }

  async function driverShort(env, companyId, driverId) {
    const row = await env.DB.prepare("SELECT name, vehicle FROM drivers WHERE company_id = ? AND user_id = ?").bind(companyId, driverId).first();
    return { name: row ? shortName(row.name || "") || "The requested driver" : "The requested driver", vehicle: row ? String(row.vehicle || "").slice(0, 60) : "" };
  }

  // "" when the requested driver can take this ride; otherwise why not.
  async function busyReason(env, companyId, row) {
    const id = row.requested_driver_id;
    if (!(await deps.activeDriver(env, companyId, id))) return "is no longer on the roster";
    const block = await deps.driverAssignBlock(env, companyId, id);
    if (block) return "can't take rides yet";
    const clash = await deps.driverClash(env, companyId, id, row.pickup_date, row.pickup_time, null);
    return clash ? "is already booked at that time" : "";
  }

  // Owner Accept: the requested driver when free. When busy (detected, or the owner says so):
  // busy mode "return" (default) sends it back to the concierge; "assign" needs another driver and tells the concierge.
  async function cbPickDriver(env, user, row, body) {
    if (user.accountKind !== "fleet") return { driverId: user.userId, driverChanged: 0 };
    const req = row.requested_driver_id;
    const choose = async (id) => {
      const chosen = await deps.scheduleDriverFor(env, user, id, { gate: true });
      if (chosen.error) return { error: chosen.error };
      if (chosen.driverId && body.force !== true) {
        const clash = await deps.driverClash(env, user.companyId, chosen.driverId, row.pickup_date, row.pickup_time, null);
        if (clash) return { error: clash };
      }
      return { driverId: chosen.driverId };
    };
    if (!req) {
      if (!body.driverUserId) return { driverId: null, driverChanged: 0 };
      const c = await choose(deps.str(body.driverUserId, 36));
      return c.error ? c : { ...c, driverChanged: 0 };
    }
    const why = body.requestedBusy === true ? "is busy at that time" : await busyReason(env, user.companyId, row);
    if (!why) return { driverId: req, driverChanged: 0 };
    const who = await driverShort(env, user.companyId, req);
    if (row.busy_mode !== "assign") return { status: "returned", reason: `${who.name} ${why}` };
    const other = deps.str(body.driverUserId, 36);
    if (!other || other === req) return { error: deps.fail(409, `${who.name} ${why}. Choose another driver to accept.`) };
    const c = await choose(other);
    if (c.error) return c;
    return { driverId: c.driverId, driverChanged: 1, message: `Accepted with another driver. The concierge will see that ${who.name} was busy.` };
  }

  async function cbInboxExtras(env, user, row) {
    if (!row.requested_driver_id) return { requestedDriver: null };
    const who = await driverShort(env, user.companyId, row.requested_driver_id);
    const why = row.status === "sent" ? await busyReason(env, user.companyId, row) : "";
    return { requestedDriver: { id: row.requested_driver_id, name: who.name, vehicle: who.vehicle }, busyMode: row.busy_mode === "assign" ? "assign" : "return", requestedBusy: why ? `${who.name} ${why}` : "" };
  }

  // ---- Ledger: commission on completed concierge rides only ----
  // action "earn" (ride completed) or "void" (completion undone or ride cancelled). Never fails the ride step.
  async function cbLedger(env, rideId, companyId, action) {
    try {
      if (!action || !(await cbReady(env))) return null;
      if (action === "void") {
        await env.DB.prepare("UPDATE cb_commissions SET status = 'void', updated_at = ? WHERE ride_id = ? AND company_id = ? AND status = 'earned'").bind(Date.now(), rideId, companyId).run();
        return "void";
      }
      const req = await env.DB.prepare("SELECT id, concierge_id, hotel_id FROM cb_requests WHERE ride_id = ? AND company_id = ? AND status = 'accepted'").bind(rideId, companyId).first();
      if (!req) return null;
      const ride = await env.DB.prepare("SELECT fare_cents, completed_at, status FROM rides WHERE id = ? AND company_id = ?").bind(rideId, companyId).first();
      if (!ride || ride.status !== "completed") return null;
      const settings = await loadCbSettings(env);
      const fare = Math.max(0, Number(ride.fare_cents) || 0);
      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO cb_commissions (id, ride_id, request_id, company_id, concierge_id, hotel_id, fare_cents, commission_cents, rule_json, earned_month, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'earned', ?, ?)
         ON CONFLICT(ride_id) DO UPDATE SET status = 'earned', fare_cents = excluded.fare_cents, commission_cents = excluded.commission_cents,
           rule_json = excluded.rule_json, earned_month = excluded.earned_month, updated_at = excluded.updated_at`
      ).bind(crypto.randomUUID(), rideId, req.id, companyId, req.concierge_id, req.hotel_id, fare, commissionCents(fare, settings.commission), JSON.stringify(settings.commission), earnedMonth(ride.completed_at || now), now, now).run();
      return "earn";
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "concierge ledger", name: error instanceof Error ? error.name : "Error" }));
      return null;
    }
  }

  return { cbSearchExtras, cbCheckDriver, cbPickDriver, cbInboxExtras, cbLedger, rosterFor };
}

// ---- Favorites (per concierge) ----
export async function cbFavorites(request, env, deps) {
  const who = await requireConcierge(request, env, deps, false);
  if (deps.isResponse(who)) return who;
  const rows = (await env.DB.prepare(
    `SELECT f.driver_user_id, f.company_id, d.name, d.vehicle, c.name AS company_name, s.business_name
     FROM cb_favorites f
     JOIN drivers d ON d.user_id = f.driver_user_id AND d.company_id = f.company_id AND d.deleted_at IS NULL
     JOIN memberships m ON m.user_id = f.driver_user_id AND m.company_id = f.company_id AND m.role = 'driver'
     JOIN cb_company_settings cs ON cs.company_id = f.company_id AND cs.show_drivers = 1 AND cs.accept_bookings = 1
     JOIN companies c ON c.id = f.company_id LEFT JOIN invoice_settings s ON s.company_id = c.id
     WHERE f.concierge_id = ? ORDER BY f.created_at`
  ).bind(who.concierge_id).all()).results || [];
  return deps.json({ ok: true, favorites: rows.map((r) => ({ driverId: r.driver_user_id, companyId: r.company_id, name: shortName(r.name || "") || "Driver", vehicle: String(r.vehicle || "").slice(0, 60), companyName: r.business_name || r.company_name || "" })) });
}

export async function cbFavoriteAdd(request, env, deps) {
  const who = await requireConcierge(request, env, deps, true);
  if (deps.isResponse(who)) return who;
  const body = await deps.readJson(request);
  if (deps.isResponse(body)) return body;
  const driverId = deps.str(body.driverId, 36);
  const companyId = deps.str(body.companyId, 36);
  const cs = await env.DB.prepare("SELECT show_drivers, accept_bookings FROM cb_company_settings WHERE company_id = ?").bind(companyId).first();
  if (!cs || !cs.show_drivers || !cs.accept_bookings) return deps.fail(404, "That driver can't be saved.");
  const listed = (await deps.cbRoster(env, companyId)).some((d) => d.id === driverId);
  if (!listed) return deps.fail(404, "That driver can't be saved.");
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM cb_favorites WHERE concierge_id = ?").bind(who.concierge_id).first();
  if (count && count.n >= MAX_FAVORITES) return deps.fail(400, `You can keep up to ${MAX_FAVORITES} favorite drivers. Remove one first.`);
  await env.DB.prepare("INSERT OR IGNORE INTO cb_favorites (concierge_id, company_id, driver_user_id, created_at) VALUES (?, ?, ?, ?)").bind(who.concierge_id, companyId, driverId, Date.now()).run();
  return deps.json({ ok: true });
}

export async function cbFavoriteRemove(request, env, deps, driverId) {
  const who = await requireConcierge(request, env, deps, true);
  if (deps.isResponse(who)) return who;
  await env.DB.prepare("DELETE FROM cb_favorites WHERE concierge_id = ? AND driver_user_id = ?").bind(who.concierge_id, driverId).run();
  return deps.json({ ok: true });
}

// ---- Earnings ----
function monthOf(url) {
  const m = new URL(url).searchParams.get("month") || "";
  return MONTH_RE.test(m) ? m : earnedMonth(Date.now());
}
function totals(lines) {
  const earned = lines.filter((l) => l.status === "earned");
  return { rides: earned.length, faresCents: earned.reduce((s, l) => s + l.fareCents, 0), commissionCents: earned.reduce((s, l) => s + l.commissionCents, 0) };
}
function lineJson(r) {
  return { rideId: r.ride_id, date: r.pickup_date, guest: r.guest_name, fareCents: r.fare_cents, fare: formatCents(r.fare_cents), commissionCents: r.commission_cents, commission: formatCents(r.commission_cents), status: r.status };
}
function withMoney(t) {
  return { ...t, fares: formatCents(t.faresCents), commission: formatCents(t.commissionCents) };
}

// GET /api/concierge/earnings?month=YYYY-MM -> what each company owes this concierge (completed rides only).
export async function cbEarnings(request, env, deps) {
  const who = await requireConcierge(request, env, deps, false);
  if (deps.isResponse(who)) return who;
  const month = monthOf(request.url);
  const rows = (await env.DB.prepare(
    `SELECT cm.*, q.guest_name, q.pickup_date, c.name AS company_name, s.business_name FROM cb_commissions cm
     JOIN cb_requests q ON q.id = cm.request_id JOIN companies c ON c.id = cm.company_id LEFT JOIN invoice_settings s ON s.company_id = c.id
     WHERE cm.concierge_id = ? AND cm.earned_month = ? ORDER BY q.pickup_date, q.pickup_time`
  ).bind(who.concierge_id, month).all()).results || [];
  const months = ((await env.DB.prepare("SELECT DISTINCT earned_month FROM cb_commissions WHERE concierge_id = ? ORDER BY earned_month DESC LIMIT 24").bind(who.concierge_id).all()).results || []).map((r) => r.earned_month);
  const now = earnedMonth(Date.now());
  if (!months.includes(now)) months.unshift(now);
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.company_id)) groups.set(r.company_id, { companyId: r.company_id, name: r.business_name || r.company_name || "Ride company", lines: [] });
    groups.get(r.company_id).lines.push(lineJson(r));
  }
  const settings = await loadCbSettings(env);
  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM cb_requests q JOIN rides r ON r.id = q.ride_id WHERE q.concierge_id = ? AND q.status = 'accepted' AND r.status = 'scheduled'"
  ).bind(who.concierge_id).first();
  return deps.json({
    ok: true, month, months: months.sort().reverse(), rule: describeRule(settings.commission),
    totals: withMoney(totals(rows.map(lineJson))),
    upcoming: pending ? pending.n : 0,
    companies: [...groups.values()].map((g) => ({ ...g, ...withMoney(totals(g.lines)) })),
  });
}

// GET /api/concierge-earnings?month=YYYY-MM (owner) -> what this company owes each concierge.
export async function ownerCbEarnings(request, env, deps) {
  const user = await deps.authed(request, env, false);
  if (deps.isResponse(user)) return user;
  const denied = deps.ownerOnly(user);
  if (denied) return denied;
  if (!(await cbReady(env))) return deps.fail(503, CB_NOT_READY);
  const month = monthOf(request.url);
  const rows = (await env.DB.prepare(
    `SELECT cm.*, q.guest_name, q.pickup_date, k.full_name, h.name AS hotel_name FROM cb_commissions cm
     JOIN cb_requests q ON q.id = cm.request_id JOIN cb_concierges k ON k.id = cm.concierge_id JOIN cb_hotels h ON h.id = cm.hotel_id
     WHERE cm.company_id = ? AND cm.earned_month = ? ORDER BY q.pickup_date, q.pickup_time`
  ).bind(user.companyId, month).all()).results || [];
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.concierge_id)) groups.set(r.concierge_id, { concierge: shortName(r.full_name), hotel: r.hotel_name, lines: [] });
    groups.get(r.concierge_id).lines.push(lineJson(r));
  }
  return deps.json({ ok: true, month, totals: withMoney(totals(rows.map(lineJson))), concierges: [...groups.values()].map((g) => ({ ...g, ...withMoney(totals(g.lines)) })) });
}
