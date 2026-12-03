// Tenant lookup for the assisted-booking chat. The public booking payload
// (GET /api/public/book/<slug> on nudge-app) is the single source of truth: it only carries an
// `assistedBooking` block when the company has the add-on paid and switched on and its page is open.
// Anything else (unknown slug, off, unpaid, locked, closed, fetch failure) fails closed: no model call.
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TTL_MS = 30000;
const cache = new Map();
export function _resetTenantCache() { cache.clear(); }

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Pure: turn a public payload into the small tenant object the chat needs, or { ok:false, reason }.
export function tenantFromPayload(slug, data) {
  if (!data || data.ok !== true) return { ok: false, reason: 'unknown' };
  if (data.open === false) return { ok: false, reason: 'closed' };
  const ab = data.assistedBooking;
  if (!ab || ab.enabled !== true) return { ok: false, reason: 'off' };
  const quotes = data.quotes && Array.isArray(data.quotes.vehicles) && data.quotes.vehicles.length ? data.quotes : null;
  const vehicles = quotes ? quotes.vehicles.slice(0, 12).map((v) => ({
    id: clean(v.id, 40), name: clean(v.name, 60), seats: Number.isFinite(Number(v.seats)) ? Number(v.seats) : null,
    minHours: Number.isFinite(Number(v.minHours)) && Number(v.minHours) > 0 ? Number(v.minHours) : 1,
  })).filter((v) => v.id && v.name) : [];
  const airports = (Array.isArray(data.airports) ? data.airports : []).slice(0, 4).map((a) => ({ code: clean(a.code, 4).toUpperCase(), name: clean(a.name, 80) })).filter((a) => a.code);
  const cfg = ab.config && typeof ab.config === 'object' ? ab.config : {};
  return {
    ok: true,
    slug,
    name: clean(data.companyName, 80) || 'the operator',
    quotesOn: !!quotes,
    vehicles,
    airports,
    serviceArea: clean(cfg.serviceArea, 200),
    fareNote: clean(cfg.fareNote, 200),
  };
}

export async function loadTenant(env, slug, nowMs = Date.now()) {
  if (typeof slug !== 'string' || slug.length > 40 || !SLUG_RE.test(slug)) return { ok: false, reason: 'unknown' };
  const hit = cache.get(slug);
  if (hit && nowMs - hit.at < TTL_MS) return hit.tenant;
  let tenant = { ok: false, reason: 'unavailable' };
  try {
    const path = '/api/public/book/' + encodeURIComponent(slug);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    const res = env.APP && typeof env.APP.fetch === 'function'
      ? await env.APP.fetch(new Request('https://app.internal' + path, { signal: ctl.signal }))
      : env.APP_ORIGIN ? await fetch(String(env.APP_ORIGIN).replace(/\/+$/, '') + path, { signal: ctl.signal }) : null;
    clearTimeout(timer);
    if (res && res.ok) tenant = tenantFromPayload(slug, await res.json());
    else if (res && res.status === 404) tenant = { ok: false, reason: 'unknown' };
  } catch { tenant = { ok: false, reason: 'unavailable' }; }
  if (cache.size > 200) cache.clear();
  cache.set(slug, { at: nowMs, tenant });
  return tenant;
}
