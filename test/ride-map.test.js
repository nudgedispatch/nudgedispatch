// In-app ride map: pure checks for the Static Maps query and the driver-pin freshness rule.
import assert from "node:assert/strict";
import test from "node:test";
import { tripPoints, freshDriverFix, staticMapQuery, mapCacheId, isImageResponse } from "../app/ride-map.js";

test("trip points: pickup, stops, drop-off in order; blanks dropped; pipes stripped", () => {
  const pts = tripPoints("10 Peachtree St|Atlanta", ["", "  ", "Midtown\nHotel"], "ATL Airport");
  assert.deepEqual(pts.map((p) => [p.label, p.place]), [["P", "10 Peachtree St Atlanta"], ["1", "Midtown Hotel"], ["D", "ATL Airport"]]);
  assert.equal(tripPoints("", [], "").length, 0);
});

test("static map query: markers and a straight-line path, never a key", () => {
  const q = staticMapQuery(tripPoints("A Street, Atlanta", ["B Stop"], "C Airport"), null);
  assert.match(q, /markers=color:green\|label:P\|A%20Street%2C%20Atlanta/);
  assert.match(q, /markers=color:orange\|label:1\|B%20Stop/);
  assert.match(q, /markers=color:red\|label:D\|C%20Airport/);
  assert.match(q, /path=color:0x1a73e8cc\|weight:4\|A%20Street%2C%20Atlanta\|B%20Stop\|C%20Airport/);
  assert.doesNotMatch(q, /key=/i);
  assert.doesNotMatch(q, /label:C/);
  const withDriver = staticMapQuery(tripPoints("A Street", [], "C Airport"), { lat: 33.75, lng: -84.39 });
  assert.match(withDriver, /markers=color:blue\|label:C\|33.75,-84.39/);
  // One point: a marker, no path.
  assert.doesNotMatch(staticMapQuery(tripPoints("Only place", [], ""), null), /path=/);
  assert.equal(staticMapQuery([], null), "");
});

test("driver pin: only when sharing, with coordinates, and under 15 minutes old", () => {
  const now = 1_000_000_000_000;
  const row = (over) => ({ sharing: 1, lat: 33.75049, lng: -84.39051, fix_at: now - 60_000, ...over });
  assert.deepEqual(freshDriverFix(row(), now), { lat: 33.75, lng: -84.391 });
  assert.equal(freshDriverFix(row({ sharing: 0 }), now), null);
  assert.equal(freshDriverFix(row({ fix_at: now - 15 * 60_000 }), now), null);
  assert.equal(freshDriverFix(row({ fix_at: now - 14 * 60_000 }), now).lat, 33.75);
  assert.equal(freshDriverFix(row({ lat: null }), now), null);
  assert.equal(freshDriverFix(row({ lat: 120 }), now), null);
  assert.equal(freshDriverFix(null, now), null);
});

test("cache id ignores case and reflects the driver pin; image check", () => {
  const a = mapCacheId(tripPoints("Main St", [], "Airport"), null);
  assert.equal(a, mapCacheId(tripPoints("main st", [], "airport"), null));
  assert.notEqual(a, mapCacheId(tripPoints("Main St", [], "Airport"), { lat: 1, lng: 2 }));
  assert.equal(isImageResponse(200, "image/png"), true);
  assert.equal(isImageResponse(200, "text/html"), false);
  assert.equal(isImageResponse(403, "image/png"), false);
});
