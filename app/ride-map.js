// In-app ride map (Dec 10, 2026): builds the Google Static Maps request for one ride. Pure helpers, no I/O.
// The Worker fetches the image server-side with the server Maps key, so no key reaches the browser.
// Markers: P = pickup, 1..5 = stops, D = drop-off, joined by a straight line (approximate, no Routes call).
// Owners only: a blue "C" pin for the driver's live position.

export const MAP_WIDTH = 640;
export const MAP_HEIGHT = 400;
export const MAP_SCALE = 2;
export const DRIVER_PIN_MAX_AGE_MS = 15 * 60 * 1000;

const cleanPlace = (value) => String(value || "").replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);

/** Points of the planned trip in order: pickup, stops, drop-off. Blank addresses are dropped. */
export function tripPoints(pickup, stops, dropoff) {
  const points = [];
  const p = cleanPlace(pickup);
  if (p) points.push({ kind: "pickup", label: "P", place: p });
  let stopNo = 0;
  for (const stop of (Array.isArray(stops) ? stops : []).slice(0, 5)) {
    const s = cleanPlace(stop);
    if (s) points.push({ kind: "stop", label: String(++stopNo), place: s });
  }
  const d = cleanPlace(dropoff);
  if (d) points.push({ kind: "dropoff", label: "D", place: d });
  return points;
}

/** A driver fix usable for the owner's pin: sharing on, has coordinates, and under 15 minutes old. */
export function freshDriverFix(row, nowMs) {
  if (!row || !row.sharing || row.lat === null || row.lat === undefined || row.lng === null || row.lng === undefined || !row.fix_at) return null;
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (nowMs - Number(row.fix_at) >= DRIVER_PIN_MAX_AGE_MS || Number(row.fix_at) - nowMs > 5 * 60 * 1000) return null;
  // Round to about 100 m so tiny GPS jitter does not defeat the cache.
  return { lat: Math.round(lat * 1e3) / 1e3, lng: Math.round(lng * 1e3) / 1e3 };
}

/**
 * Static Maps query string WITHOUT the key (the caller appends it). Returns "" when there is nothing to draw.
 */
export function staticMapQuery(points, driverFix) {
  if (!points.length) return "";
  const params = new URLSearchParams();
  params.set("size", `${MAP_WIDTH}x${MAP_HEIGHT}`);
  params.set("scale", String(MAP_SCALE));
  params.set("maptype", "roadmap");
  params.set("format", "png");
  const parts = [];
  for (const kind of ["pickup", "stop", "dropoff"]) {
    const group = points.filter((p) => p.kind === kind);
    if (!group.length) continue;
    const style = kind === "pickup" ? "color:green" : kind === "dropoff" ? "color:red" : "color:orange";
    for (const p of group) parts.push(`markers=${style}|label:${p.label}|${encodeURIComponent(p.place)}`);
  }
  if (points.length >= 2) parts.push("path=" + ["color:0x1a73e8cc", "weight:4", ...points.map((p) => encodeURIComponent(p.place))].join("|"));
  if (driverFix) parts.push(`markers=color:blue|label:C|${driverFix.lat},${driverFix.lng}`);
  return params.toString() + "&" + parts.join("&");
}

/** Cache identity for one rendered map (no key in it). */
export function mapCacheId(points, driverFix) {
  return JSON.stringify([points.map((p) => [p.label, p.place.toLowerCase()]), driverFix ? [driverFix.lat, driverFix.lng] : null]);
}

/** True when the upstream response is a usable image. */
export function isImageResponse(status, contentType) {
  return status === 200 && /^image\//i.test(String(contentType || ""));
}
