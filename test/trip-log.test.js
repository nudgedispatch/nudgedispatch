// Trip report: pure rules (ride-type rule for Add stop, entry validation, progress entries, undo).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { canAddTripStop, readTripEntry, progressEntries, liveProgressEntry, mapsDirectionsUrl, TRIP_GRACE_MS } from "../app/trip-log.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const start = client.indexOf("/* trip-stop-rule-start */");
const end = client.indexOf("/* trip-stop-rule-end */");
assert.ok(start >= 0 && end > start, "trip-stop rule markers present in client-app.txt");
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(client.slice(start, end) + "\nthis.canAddTripStop = canAddTripStop;", sandbox);

const rideRow = (over = {}) => ({ id: "r1", status: "scheduled", approval: "approved", trip_type: "one-way", stops_json: null, pickup: "100 Main St", dropoff: "ATL Airport", completed_at: null, ...over });

test("Add stop visibility rule: hourly and multi-stop only; client and server agree", () => {
  const cases = [
    [{ trip_type: "hourly" }, { tripType: "hourly", stops: [] }, true],
    [{ trip_type: "one-way", stops_json: JSON.stringify(["Stop X"]) }, { tripType: "one-way", stops: ["Stop X"] }, true],
    [{ trip_type: "round-trip", stops_json: JSON.stringify(["Stop X"]) }, { tripType: "round-trip", stops: ["Stop X"] }, true],
    [{ trip_type: "one-way" }, { tripType: "one-way", stops: [] }, false],
    [{ trip_type: "round-trip" }, { tripType: "round-trip", stops: [] }, false],
    [{ trip_type: "" }, { tripType: "", stops: [] }, false],
    [{ trip_type: "one-way", stops_json: "[]" }, { tripType: "one-way", stops: [] }, false],
    [{ trip_type: "one-way", stops_json: JSON.stringify(["  "]) }, { tripType: "one-way", stops: ["  "] }, false],
  ];
  for (const [row, json, want] of cases) {
    assert.equal(canAddTripStop(rideRow(row)), want, "server " + JSON.stringify(row));
    assert.equal(sandbox.canAddTripStop(json), want, "client " + JSON.stringify(json));
  }
  assert.equal(sandbox.canAddTripStop(null), false);
});

test("readTripEntry: add stop rule enforced server-side, validation, arrived/departed need a stop", () => {
  const hourly = rideRow({ trip_type: "hourly" });
  assert.equal(readTripEntry({ kind: "stop", address: "5 Elm" }, rideRow(), []).status, 409, "one-way with no stops refused");
  assert.equal(readTripEntry({ kind: "stop", address: "5 Elm" }, rideRow({ trip_type: "round-trip" }), []).status, 409);
  const ok = readTripEntry({ kind: "stop", address: "  5   Elm St ", lat: 33.7, lng: -84.4 }, hourly, []);
  assert.deepEqual(ok.entry, { kind: "stop", source: "driver", address: "5 Elm St", lat: 33.7, lng: -84.4, refSeq: null, note: "" });
  assert.equal(readTripEntry({ kind: "stop", address: "" }, hourly, []).status, 400);
  assert.equal(readTripEntry({ kind: "stop", address: "x", lat: 95, lng: 1 }, hourly, []).status, 400);
  assert.equal(readTripEntry({ kind: "stop", address: "x", lat: 30 }, hourly, []).status, 400, "lat without lng");
  assert.equal(readTripEntry({ kind: "pickup", address: "x" }, hourly, []).status, 400, "pickup/dropoff come only from progress taps");
  assert.equal(readTripEntry({ kind: "stop", address: "x" }, { ...hourly, status: "cancelled" }, []).status, 409);
  assert.equal(readTripEntry({ kind: "stop", address: "x" }, { ...hourly, approval: "requested" }, []).status, 409);
  const now = Date.now();
  assert.ok(readTripEntry({ kind: "stop", address: "x" }, { ...hourly, status: "completed", completed_at: now - 1000 }, [], now).entry, "grace after drop-off");
  assert.equal(readTripEntry({ kind: "stop", address: "x" }, { ...hourly, status: "completed", completed_at: now - TRIP_GRACE_MS - 1 }, [], now).status, 409);
  const entries = [{ seq: 1, kind: "pickup", address: "100 Main St" }, { seq: 2, kind: "stop", address: "5 Elm St" }];
  assert.equal(readTripEntry({ kind: "arrived", refSeq: 2 }, rideRow(), entries).entry.address, "5 Elm St", "arrived works on any ride with a stop");
  assert.equal(readTripEntry({ kind: "arrived", refSeq: 1 }, rideRow(), entries).status, 400, "not on the pickup");
  assert.equal(readTripEntry({ kind: "departed", refSeq: 9 }, rideRow(), entries).status, 400);
  assert.equal(readTripEntry({ kind: "correction", refSeq: 2, address: "7 Elm St" }, rideRow(), entries).entry.refSeq, 2);
  assert.equal(readTripEntry({ kind: "correction", refSeq: 2, address: "" }, rideRow(), entries).status, 400);
});

test("progress entries: pickup + planned stops on Picked up, drop-off on Completed, undo appends a correction, redo logs again", () => {
  const ride = rideRow({ stops_json: JSON.stringify(["Stop X", "Stop Y"]) });
  const p = progressEntries("Picked up", false, ride, []);
  assert.deepEqual(p.map((e) => [e.kind, e.source, e.address]), [["pickup", "progress", "100 Main St"], ["stop", "planned", "Stop X"], ["stop", "planned", "Stop Y"]]);
  assert.deepEqual(progressEntries("En route", false, ride, []), []);
  assert.deepEqual(progressEntries("Arrived", false, ride, []), []);
  const log = p.map((e, i) => ({ ...e, seq: i + 1, ref_seq: null }));
  assert.deepEqual(progressEntries("Picked up", false, ride, log), [], "idempotent");
  const d = progressEntries("Completed", false, ride, log);
  assert.deepEqual(d.map((e) => [e.kind, e.address]), [["dropoff", "ATL Airport"]]);
  log.push({ ...d[0], seq: 4, ref_seq: null });
  const undo = progressEntries("Picked up", true, ride, log);
  assert.deepEqual(undo.map((e) => [e.kind, e.refSeq, e.note]), [["correction", 4, "undo"]]);
  log.push({ ...undo[0], seq: 5, ref_seq: 4 });
  assert.equal(liveProgressEntry(log, "dropoff"), null);
  assert.equal(progressEntries("Completed", false, ride, log).length, 1, "redo logs a fresh drop-off");
  // Undo Picked up, then pick up again: planned stops are not duplicated.
  const u2 = progressEntries("Arrived", true, ride, log);
  assert.deepEqual(u2.map((e) => [e.kind, e.refSeq]), [["correction", 1]]);
  log.push({ ...u2[0], seq: 6, ref_seq: 1 });
  assert.deepEqual(progressEntries("Picked up", false, ride, log).map((e) => e.kind), ["pickup"]);
  // Same pickup and drop-off address is logged twice, once each.
  const same = rideRow({ pickup: "1 Peachtree St", dropoff: "1 Peachtree St" });
  const a = progressEntries("Picked up", false, same, []);
  const b = progressEntries("Completed", false, same, a.map((e, i) => ({ ...e, seq: i + 1 })));
  assert.equal(a[0].address, b[0].address);
  assert.deepEqual([a[0].kind, b[0].kind], ["pickup", "dropoff"]);
});

test("navigate link opens Google Maps directions to the stop", () => {
  assert.equal(mapsDirectionsUrl("5 Elm St, Atlanta"), "https://www.google.com/maps/dir/?api=1&destination=5%20Elm%20St%2C%20Atlanta&travelmode=driving&dir_action=navigate");
});
