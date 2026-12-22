// Trip report (migration 0023, table ride_trip_log). An append-only, ordered log per ride:
// every entry gets the next seq for that ride and a server timestamp. Nothing is ever edited or
// deleted (database triggers refuse UPDATE and DELETE); a correction is a new entry pointing at the
// entry it corrects.
//
// What lands in the log:
//   pickup   - written by the server when the driver taps Picked up (address = the ride's pickup).
//              The ride's pre-entered stops (stops_json) are appended right after it, source "planned".
//   stop     - added by the driver mid-ride. Allowed only on hourly rides and rides that already
//              have pre-entered stops (Jesse, Dec 7). Source "driver".
//   arrived / departed - driver taps on a stop entry (ref_seq = that stop's seq).
//   dropoff  - written by the server when the driver taps Dropped off (address = the ride's drop-off).
//   correction - a new address for an earlier pickup/stop/dropoff (ref_seq), or note "undo" when a
//              progress step is undone.

export const TRIP_KINDS = ["pickup", "stop", "dropoff", "arrived", "departed", "correction"];
export const DRIVER_KINDS = new Set(["stop", "arrived", "departed", "correction"]);
export const ADDRESS_KINDS = new Set(["pickup", "stop", "dropoff", "correction"]);
export const TRIP_ADDRESS_MAX = 200;
export const TRIP_NOTE_MAX = 200;
export const TRIP_ENTRIES_MAX = 200;
// Corrections and late stop taps are allowed for this long after Dropped off.
export const TRIP_GRACE_MS = 24 * 60 * 60 * 1000;

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, max);
}

// The ride-type rule for mid-ride Add stop. Same rule in the phone UI (client-app.txt canAddTripStop).
export function canAddTripStop(ride) {
  if (!ride) return false;
  const tripType = ride.trip_type ?? ride.tripType ?? "";
  if (tripType === "hourly") return true;
  const stops = Array.isArray(ride.stops) ? ride.stops : parseStops(ride.stops_json);
  return stops.length > 0;
}

export function parseStops(stored) {
  if (!stored) return [];
  try {
    const value = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((s) => typeof s === "string" && s.trim()) : [];
  } catch {
    return [];
  }
}

function coord(value, limit) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > limit) return undefined;
  return Math.round(n * 1e6) / 1e6;
}

// Validates a driver's POST body against the ride and the entries already logged.
// Returns { entry } or { status, error }.
export function readTripEntry(body, ride, entries, now = Date.now()) {
  const source = body && typeof body === "object" ? body : {};
  const kind = typeof source.kind === "string" ? source.kind : "";
  if (!DRIVER_KINDS.has(kind)) return { status: 400, error: "Choose Add stop, Arrived, Departed or a correction." };
  if (ride.status === "cancelled") return { status: 409, error: "A cancelled ride has no trip report." };
  if (ride.approval === "requested" || ride.approval === "declined") return { status: 409, error: "Approve this request first." };
  if (ride.status === "completed" && !(ride.completed_at && now - ride.completed_at <= TRIP_GRACE_MS)) {
    return { status: 409, error: "This ride's trip report is closed." };
  }
  if ((entries || []).length >= TRIP_ENTRIES_MAX) return { status: 409, error: "This ride's trip report is full." };
  const lat = coord(source.lat, 90);
  const lng = coord(source.lng, 180);
  if (lat === undefined || lng === undefined || (lat === null) !== (lng === null)) return { status: 400, error: "Location must be a latitude and longitude, or left out." };
  const note = cleanText(source.note, TRIP_NOTE_MAX);
  if (kind === "stop") {
    if (!canAddTripStop(ride)) return { status: 409, error: "Add stop is for hourly rides and rides with stops." };
    const address = cleanText(source.address, TRIP_ADDRESS_MAX);
    if (!address) return { status: 400, error: "Enter the stop address." };
    return { entry: { kind, source: "driver", address, lat, lng, refSeq: null, note } };
  }
  const refSeq = Number(source.refSeq);
  const target = Number.isInteger(refSeq) ? (entries || []).find((e) => e.seq === refSeq) : null;
  if (kind === "arrived" || kind === "departed") {
    if (!target || target.kind !== "stop") return { status: 400, error: "Choose the stop." };
    return { entry: { kind, source: "driver", address: target.address, lat, lng, refSeq, note } };
  }
  // correction
  if (!target || !ADDRESS_KINDS.has(target.kind) || target.kind === "correction") return { status: 400, error: "Choose the entry to correct." };
  const address = cleanText(source.address, TRIP_ADDRESS_MAX);
  if (!address) return { status: 400, error: "Enter the corrected address." };
  return { entry: { kind, source: "driver", address, lat, lng, refSeq, note } };
}

// Entries of `kind` written by progress taps that have not been undone.
export function liveProgressEntry(entries, kind) {
  const undone = new Set((entries || []).filter((e) => e.kind === "correction" && e.note === "undo").map((e) => e.ref_seq));
  const hits = (entries || []).filter((e) => e.kind === kind && e.source === "progress" && !undone.has(e.seq));
  return hits.length ? hits[hits.length - 1] : null;
}

// Entries to append when a progress step is saved (or undone). Pure: the caller inserts them.
export function progressEntries(step, undo, ride, entries) {
  if (!undo && step === "Picked up") {
    if (liveProgressEntry(entries, "pickup")) return [];
    const plannedAlready = (entries || []).some((e) => e.source === "planned");
    const out = [{ kind: "pickup", source: "progress", address: cleanText(ride.pickup, TRIP_ADDRESS_MAX), refSeq: null, note: "" }];
    if (!plannedAlready) for (const stop of parseStops(ride.stops_json)) out.push({ kind: "stop", source: "planned", address: cleanText(stop, TRIP_ADDRESS_MAX), refSeq: null, note: "" });
    return out;
  }
  // A same-day round trip logs the first drop-off at "Dropped off"; its final "Completed" then adds nothing.
  if (!undo && (step === "Completed" || step === "Dropped off")) {
    if (liveProgressEntry(entries, "dropoff")) return [];
    return [{ kind: "dropoff", source: "progress", address: cleanText(ride.dropoff, TRIP_ADDRESS_MAX), refSeq: null, note: "" }];
  }
  // Undo goes back one step: from Completed undoes the drop-off, from Picked up undoes the pickup.
  if (undo) {
    const kind = step === "Picked up" ? "dropoff" : step === "Arrived" ? "pickup" : "";
    const live = kind ? liveProgressEntry(entries, kind) : null;
    if (live) return [{ kind: "correction", source: "progress", address: live.address, refSeq: live.seq, note: "undo" }];
  }
  return [];
}

export function tripEntryJson(row) {
  return {
    seq: row.seq,
    kind: row.kind,
    source: row.source,
    address: row.address || "",
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    refSeq: row.ref_seq ?? null,
    note: row.note || "",
    at: row.created_at,
    byDriver: row.actor_role === "driver",
  };
}

// Collapse newlines/tabs/repeated spaces in an address so the maps apps get one clean line.
export function cleanMapsAddress(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

export function mapsDirectionsUrl(address) {
  return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(cleanMapsAddress(address)) + "&travelmode=driving&dir_action=navigate";
}

// Apple Maps directions (driving). With waypoints, Apple chains stops as "A+to:B+to:C" in daddr.
export function appleMapsDirectionsUrl(address, waypoints) {
  const stops = Array.isArray(waypoints) ? waypoints.map(cleanMapsAddress).filter(Boolean) : [];
  const daddr = stops.concat([cleanMapsAddress(address)]).map(encodeURIComponent).join("+to:");
  return "https://maps.apple.com/?daddr=" + daddr + "&dirflg=d";
}

export function isMissingTripSchema(error) {
  const text = error instanceof Error ? error.message + " " + String(error.cause || "") : String(error);
  return /no such table: ride_trip_log/i.test(text);
}
