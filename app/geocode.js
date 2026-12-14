// Address -> map point for concierge booking (Dec 10, 2026).
// Live bug: saving "Alpharetta" as the base address failed with "We couldn't find that base address on the map."
// The server Google key does the road-distance quotes, but Google Geocoding is not enabled on it, so
// maps.googleapis.com/maps/api/geocode answers REQUEST_DENIED. Fix: when Google Geocoding gives no point, fall back to
// the Iron Gate maps proxy that already powers address suggestions (#72): Places autocomplete for the text, then
// place details for that suggestion's coordinates. City-only text such as "Alpharetta" resolves to "Alpharetta, GA, USA".
// No Google key is sent to the proxy. Results are cached a week (a miss for an hour).

export const IG_MAPS_BASE = "https://irongate-maps.irongatevip.workers.dev";
export const IG_MAPS_AUTOCOMPLETE = IG_MAPS_BASE + "/api/places/autocomplete";
export const IG_MAPS_DETAILS = IG_MAPS_BASE + "/api/places/details";
export const IG_MAPS_ORIGIN = "https://book.irongatevip.com";

// Headers for the Iron Gate maps proxy (Dec 14, 2026). With the Worker secret IG_MAPS_SERVICE_KEY set, Nudge identifies
// itself with X-IG-Service-Key (its own rate limit and log name on the proxy, revocable) and no longer borrows Iron Gate's
// booking-page Origin. Without the secret it falls back to the old Origin header, so deploy order does not matter.
export function igMapsHeaders(env) {
  const key = env && typeof env.IG_MAPS_SERVICE_KEY === "string" ? env.IG_MAPS_SERVICE_KEY.trim() : "";
  return key ? { "content-type": "application/json", "x-ig-service-key": key } : { "content-type": "application/json", Origin: IG_MAPS_ORIGIN };
}

function log(fields) {
  console.log(JSON.stringify({ level: "warn", ...fields }));
}

// Returns { point } or { point: null, status } where status is Google's status (e.g. REQUEST_DENIED) or an HTTP code.
export async function googleGeocode(key, text, fetchImpl = fetch, base = "https://maps.googleapis.com") {
  try {
    const url = base + "/maps/api/geocode/json?region=us&address=" + encodeURIComponent(text) + "&key=" + encodeURIComponent(key);
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(5e3) });
    if (!r.ok) return { point: null, status: "http_" + r.status };
    const j = await r.json();
    const loc = j && j.status === "OK" && j.results && j.results[0] && j.results[0].geometry && j.results[0].geometry.location;
    if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) return { point: { lat: loc.lat, lng: loc.lng }, status: "OK" };
    return { point: null, status: (j && j.status) || "no_result" };
  } catch (error) {
    return { point: null, status: error instanceof Error ? error.name : "Error" };
  }
}

// Pick the suggestion that best matches the typed text: an exact match (ignoring case), else one that starts with it,
// else the first. "Alpharetta" -> "Alpharetta, GA, USA".
export function bestSuggestion(text, suggestions) {
  const list = (suggestions || []).filter((s) => s && typeof s.text === "string" && s.text.trim());
  const q = text.toLowerCase().replace(/[,\s]+$/, "");
  return list.find((s) => s.text.toLowerCase() === q)
    || list.find((s) => s.text.toLowerCase().startsWith(q + ","))
    || list.find((s) => s.text.toLowerCase().startsWith(q))
    || list[0] || null;
}

// Tests only: on localhost, CB_MAPS_PROXY_TEST (a local mock URL) stands in for the proxy, so tests never call it.
function localOverride(env, request, name) {
  const test = env && env[name];
  if (test && request) {
    const host = new URL(request.url).hostname;
    if (host === "127.0.0.1" || host === "localhost") return String(test).replace(/\/+$/, "");
  }
  return null;
}
function proxyBase(env, request) {
  return localOverride(env, request, "CB_MAPS_PROXY_TEST") || IG_MAPS_BASE;
}

export async function proxyGeocode(text, fetchImpl = fetch, base = IG_MAPS_BASE, bias = null, env = null) {
  const tok = crypto.randomUUID().replace(/-/g, "");
  const headers = igMapsHeaders(env);
  try {
    const a = await fetchImpl(base + "/api/places/autocomplete", { method: "POST", headers, body: JSON.stringify({ input: text, session: tok, ...(bias ? { bias } : {}) }), signal: AbortSignal.timeout(5e3) });
    if (!a.ok) return { point: null, status: "http_" + a.status };
    const aj = await a.json();
    const pick = aj && aj.ok ? bestSuggestion(text, aj.suggestions) : null;
    if (!pick || !pick.id) return { point: null, status: "no_suggestion" };
    const d = await fetchImpl(base + "/api/places/details", { method: "POST", headers, body: JSON.stringify({ id: pick.id, session: tok }), signal: AbortSignal.timeout(5e3) });
    if (!d.ok) return { point: null, status: "details_http_" + d.status };
    const dj = await d.json();
    if (dj && dj.ok && Number.isFinite(dj.lat) && Number.isFinite(dj.lng)) return { point: { lat: dj.lat, lng: dj.lng }, status: "OK", matched: String(pick.text).slice(0, 120) };
    return { point: null, status: "details_no_point" };
  } catch (error) {
    return { point: null, status: error instanceof Error ? error.name : "Error" };
  }
}

// Google Geocoding first (when a key is set), then the proxy. Logs only statuses, never the key or the address.
export async function lookupPoint(env, text, fetchImpl = fetch, request = null, bias = null) {
  let google = { point: null, status: "no_key" };
  if (env.GOOGLE_MAPS_SERVER_KEY) {
    google = await googleGeocode(env.GOOGLE_MAPS_SERVER_KEY, text, fetchImpl, localOverride(env, request, "CB_GOOGLE_GEOCODE_TEST") || "https://maps.googleapis.com");
    if (google.point) return { point: google.point, via: "google" };
  }
  const proxy = await proxyGeocode(text, fetchImpl, proxyBase(env, request), bias, env);
  if (proxy.point) {
    console.log(JSON.stringify({ level: "info", msg: "geocode", via: "proxy", google: google.status }));
    return { point: proxy.point, via: "proxy" };
  }
  log({ msg: "geocode", via: "none", google: google.status, proxy: proxy.status });
  return { point: null, via: "none" };
}

// ---- Bare place names in quotes (Dec 11, 2026) ----
// Live bug: the public quote for "Roswell" -> "Alpharetta, GA" said "longer than we estimate online". The road-distance
// lookup hands the typed text to Google Routes as an address, and Routes reads bare "Roswell" as Roswell, NM, about
// 1,300 miles away. Fix: for a bare place name (letters and spaces only), list the places with that exact name through
// the Iron Gate maps proxy (autocomplete returns ids, details returns coordinates) and use the one nearest the company's
// base. If none is within BARE_PLACE_MAX_MILES of the base, or anything fails, the typed text is kept unchanged.

export const BARE_PLACE_MAX_MILES = 100;

// "Roswell", "Sandy Springs", "St. Simons Island" -> true. Anything with a comma, digit, or other symbol is left alone.
export function isBarePlaceName(text) {
  const t = String(text || "").trim();
  return t.length >= 3 && t.length <= 60 && /^[\p{L}][\p{L}\s.'’-]*$/u.test(t) && !/\b(airport|terminal|intl|international)\b/i.test(t);
}

const normName = (s) => String(s || "").toLowerCase().replace(/[.'’]/g, "").replace(/\s+/g, " ").trim();

export function milesBetweenPoints(a, b) {
  const R = 3958.8, rad = (d) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Suggestions that are the place itself: "Roswell, GA, USA" for "Roswell". Streets and businesses are skipped.
export function sameNameSuggestions(text, suggestions) {
  const q = normName(text);
  return (suggestions || []).filter((s) => s && typeof s.id === "string" && s.id && typeof s.text === "string"
    && normName(s.text.split(",")[0]) === q && s.text.includes(","));
}

// Returns { address, point, miles } for the same-name place nearest the base, or null to keep the typed text.
export async function nearestSameNamePlace(env, text, base, fetchImpl = fetch, request = null) {
  if (!base || !Number.isFinite(base.lat) || !Number.isFinite(base.lng) || !isBarePlaceName(text)) return null;
  const root = proxyBase(env, request);
  const tok = crypto.randomUUID().replace(/-/g, "");
  const headers = igMapsHeaders(env);
  try {
    const a = await fetchImpl(root + "/api/places/autocomplete", { method: "POST", headers, body: JSON.stringify({ input: text.trim(), session: tok }), signal: AbortSignal.timeout(4e3) });
    if (!a.ok) return null;
    const aj = await a.json();
    const cands = aj && aj.ok ? sameNameSuggestions(text, aj.suggestions).slice(0, 5) : [];
    if (!cands.length) return null;
    const points = await Promise.all(cands.map(async (c) => {
      try {
        const d = await fetchImpl(root + "/api/places/details", { method: "POST", headers, body: JSON.stringify({ id: c.id, session: tok }), signal: AbortSignal.timeout(4e3) });
        if (!d.ok) return null;
        const dj = await d.json();
        if (dj && dj.ok && Number.isFinite(dj.lat) && Number.isFinite(dj.lng)) return { address: c.text, point: { lat: dj.lat, lng: dj.lng } };
      } catch { /* skip this candidate */ }
      return null;
    }));
    let best = null;
    for (const p of points) {
      if (!p) continue;
      const miles = milesBetweenPoints(base, p.point);
      if (!best || miles < best.miles) best = { ...p, miles };
    }
    if (!best || best.miles > BARE_PLACE_MAX_MILES) return null;
    return best;
  } catch {
    return null;
  }
}

// Address suggestions for the booking page and owner app, with ids, so bare place names can be ordered by distance
// from the company's base. Same two sources and order as the existing suggestion lookup: Nudge's own Places key when
// PLACES_AUTOCOMPLETE=on (biased to the base), else the Iron Gate maps proxy. bias = { lat, lng } or null.
export async function suggestPlacesWithIds(env, q, session, bias, fetchImpl = fetch, request = null) {
  const tok = /^[A-Za-z0-9_-]{8,64}$/.test(session || "") ? session : crypto.randomUUID().replace(/-/g, "");
  if (String(env.PLACES_AUTOCOMPLETE || "off").toLowerCase() === "on" && env.GOOGLE_MAPS_SERVER_KEY) {
    try {
      const body = { input: q, includedRegionCodes: ["us"], sessionToken: tok };
      if (bias) body.locationBias = { circle: { center: { latitude: bias.lat, longitude: bias.lng }, radius: 5e4 } };
      const r = await fetchImpl("https://places.googleapis.com/v1/places:autocomplete", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_MAPS_SERVER_KEY, "x-goog-fieldmask": "suggestions.placePrediction.placeId,suggestions.placePrediction.text" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4e3)
      });
      if (r.ok) {
        const data = await r.json();
        return (data.suggestions || []).map((x) => x.placePrediction && ({ id: x.placePrediction.placeId, text: x.placePrediction.text && x.placePrediction.text.text }))
          .filter((x) => x && typeof x.text === "string" && x.text.trim()).slice(0, 5).map((x) => ({ id: x.id, text: x.text.trim() }));
      }
    } catch {
    }
  }
  try {
    const r = await fetchImpl(proxyBase(env, request) + "/api/places/autocomplete", {
      method: "POST",
      headers: igMapsHeaders(env),
      body: JSON.stringify({ input: q, session: tok, ...(bias ? { bias: { lat: bias.lat, lng: bias.lng } } : {}) }),
      signal: AbortSignal.timeout(4e3)
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (!data || !data.ok) return null;
    return (Array.isArray(data.suggestions) ? data.suggestions : []).filter((x) => x && typeof x.text === "string" && x.text.trim())
      .slice(0, 5).map((x) => ({ id: typeof x.id === "string" ? x.id : "", text: x.text.trim() }));
  } catch {
    return null;
  }
}

// For a bare place name, move the same-name place nearest the base to the top; everything else keeps its order.
// Returns the (possibly reordered) list of suggestion texts.
export async function orderSuggestionsNearBase(env, q, list, base, fetchImpl = fetch, request = null) {
  const texts = list.map((x) => x.text);
  if (!base || !isBarePlaceName(q)) return texts;
  const same = sameNameSuggestions(q, list);
  if (same.length < 2) return texts;
  const root = proxyBase(env, request);
  const tok = crypto.randomUUID().replace(/-/g, "");
  const headers = igMapsHeaders(env);
  const scored = await Promise.all(same.map(async (c) => {
    try {
      const d = await fetchImpl(root + "/api/places/details", { method: "POST", headers, body: JSON.stringify({ id: c.id, session: tok }), signal: AbortSignal.timeout(3e3) });
      const dj = d.ok ? await d.json() : null;
      if (dj && dj.ok && Number.isFinite(dj.lat) && Number.isFinite(dj.lng)) return { c, miles: milesBetweenPoints(base, dj) };
    } catch { /* unplaced candidates sort last */ }
    return { c, miles: Infinity };
  }));
  const placed = scored.filter((x) => Number.isFinite(x.miles)).sort((x, y) => x.miles - y.miles);
  if (!placed.length || placed[0].miles > BARE_PLACE_MAX_MILES) return texts;
  const top = placed[0].c;
  return [top.text, ...texts.filter((t, i) => list[i] !== top)];
}
