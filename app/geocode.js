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

export async function proxyGeocode(text, fetchImpl = fetch, base = IG_MAPS_BASE) {
  const tok = crypto.randomUUID().replace(/-/g, "");
  const headers = { "content-type": "application/json", Origin: IG_MAPS_ORIGIN };
  try {
    const a = await fetchImpl(base + "/api/places/autocomplete", { method: "POST", headers, body: JSON.stringify({ input: text, session: tok }), signal: AbortSignal.timeout(5e3) });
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
export async function lookupPoint(env, text, fetchImpl = fetch, request = null) {
  let google = { point: null, status: "no_key" };
  if (env.GOOGLE_MAPS_SERVER_KEY) {
    google = await googleGeocode(env.GOOGLE_MAPS_SERVER_KEY, text, fetchImpl, localOverride(env, request, "CB_GOOGLE_GEOCODE_TEST") || "https://maps.googleapis.com");
    if (google.point) return { point: google.point, via: "google" };
  }
  const proxy = await proxyGeocode(text, fetchImpl, proxyBase(env, request));
  if (proxy.point) {
    console.log(JSON.stringify({ level: "info", msg: "geocode", via: "proxy", google: google.status }));
    return { point: proxy.point, via: "proxy" };
  }
  log({ msg: "geocode", via: "none", google: google.status, proxy: proxy.status });
  return { point: null, via: "none" };
}
