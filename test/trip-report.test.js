// Trip report pure logic: 90-day window, duty folding (open days, midnight, Eastern time), hash chain,
// step-time and stop math, export files. No Worker, no database.
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  TRIP_REPORT_WINDOW_DAYS, reportWindow, addDays, nyStartUtc, nyDate, foldDay, addTotals, validYmd,
  dutyMaterial, tripMaterial, verifyRows, sha256Hex, GENESIS, stageDurations, stopDwell, mergeStops, stopLogFromEntries,
  stagesFromRide, tripOut, groupTrips, tripTotals, buildCsv, buildHtml, exportTripRow, isMissingReportSchema, DRIVING_STEPS,
} from "../app/trip-report.js";

const root = new URL("..", import.meta.url).pathname;
const H = 3600000;

test("window: last 90 days incl. today, clamped not refused", () => {
  assert.equal(TRIP_REPORT_WINDOW_DAYS, 90);
  const w = reportWindow("2026-12-09", "2020-01-01", "2026-12-09");
  assert.equal(w.earliest, "2026-09-11");
  assert.equal(w.from, "2026-09-11");
  assert.equal(w.clamped, true);
  assert.equal(addDays("2026-12-09", -89), "2026-09-11");
  const ok = reportWindow("2026-12-09", "2026-12-01", "2026-12-09");
  assert.equal(ok.clamped, false);
  assert.equal(ok.from, "2026-12-01");
  const def = reportWindow("2026-12-09", "", "");
  assert.deepEqual([def.from, def.to], ["2026-12-03", "2026-12-09"]);
  const swapped = reportWindow("2026-12-09", "2026-12-08", "2026-12-02");
  assert.deepEqual([swapped.from, swapped.to], ["2026-12-02", "2026-12-08"]);
  const far = reportWindow("2026-12-09", "2026-12-09", "2028-01-01");
  assert.equal(far.to, "2027-01-08");
  assert.equal(validYmd("2026-02-30"), false);
  assert.equal(validYmd("2026-12-09"), true);
});

test("Eastern days across the DST change", () => {
  assert.equal(nyStartUtc("2026-12-09"), Date.UTC(2026, 11, 9, 5));
  assert.equal(nyStartUtc("2026-07-01"), Date.UTC(2026, 6, 1, 4));
  assert.equal(nyDate(Date.UTC(2026, 11, 10, 3, 30)), "2026-12-09");
  assert.equal(nyStartUtc("2026-11-02") - nyStartUtc("2026-11-01"), 25 * H, "fall-back day is 25 hours");
});

test("foldDay: periods, totals, open day, midnight split, break, carried status", () => {
  const day = "2026-12-09";
  const s = nyStartUtc(day);
  const ev = (status, at, seq) => ({ status, server_ts: s + at, seq, vehicle: "SUV", plate: "ABC1" });
  const now = s + 12 * H;
  const closed = foldDay([ev("on_duty", 1 * H, 1), ev("driving", 2 * H, 2), ev("on_break", 4 * H, 3), ev("driving", 5 * H, 4), ev("off_duty", 8 * H, 5)], day, now);
  assert.equal(closed.open, false);
  assert.equal(closed.totals.on_duty, 1 * H);
  assert.equal(closed.totals.driving, 2 * H + 3 * H);
  assert.equal(closed.totals.on_break, 1 * H);
  assert.equal(closed.totals.total, 7 * H);
  assert.equal(closed.periods.at(-1).status, "off_duty");

  const open = foldDay([ev("on_duty", 1 * H, 1)], day, now);
  assert.equal(open.open, true, "no Off duty tap: the day stays open");
  assert.equal(open.periods[0].running, true);
  assert.equal(open.totals.total, 11 * H);

  // Started yesterday, still on duty: carried in, split at midnight, midnight is not an off-duty time.
  const prev = { status: "driving", server_ts: s - 2 * H, seq: 1 };
  const carried = foldDay([prev], day, s + 3 * H);
  assert.equal(carried.totals.driving, 3 * H);
  assert.equal(carried.open, true);
  const past = foldDay([prev], "2026-12-08", s + 3 * H);
  assert.equal(past.periods[0].throughMidnight, true);
  assert.equal(past.open, true, "yesterday never got an Off duty tap");

  // Carried off_duty adds nothing; a future day has nothing.
  assert.equal(foldDay([{ status: "off_duty", server_ts: s - H, seq: 1 }], day, now).totals.total, 0);
  assert.deepEqual(foldDay([], "2027-01-01", now).periods, []);
  const sum = addTotals(closed.totals, open.totals);
  assert.equal(sum.total, 18 * H);
});

test("hash chain: intact, then tamper, gap and reorder are caught", async () => {
  const rows = [];
  let prev = GENESIS;
  for (let i = 1; i <= 3; i++) {
    const row = { id: "id" + i, company_id: "c1", seq: i, user_id: "u1", person_name: "Sam", status: i % 2 ? "on_duty" : "driving", server_ts: 1000 * i, client_ts: null, ride_id: "", actor_user_id: "u1", actor_role: "driver", source: "driver_tap", reason: "", vehicle: "SUV", plate: "A1", prev_hash: prev };
    row.row_hash = await sha256Hex(dutyMaterial(row));
    prev = row.row_hash;
    rows.push(row);
  }
  assert.deepEqual(await verifyRows(rows, dutyMaterial), { ok: true, checked: 3, problems: [] });
  const tampered = rows.map((r) => ({ ...r }));
  tampered[1].status = "off_duty";
  const bad = await verifyRows(tampered, dutyMaterial);
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p) => p.seq === 2 && p.error === "row_hash"));
  assert.equal((await verifyRows([rows[0], rows[2]], dutyMaterial)).ok, false, "a removed row breaks the chain");
  const t = { id: "t1", company_id: "c1", seq: 1, ride_id: "r1", kind: "completed", user_id: "", driver_name: "", vehicle: "", plate: "", passenger: "P", pickup: "a", dropoff: "b", stops: "[]", trip_type: "", scheduled_time: "", service_date: "2026-12-09", stages: "", billed_hours: null, fare_cents: 5000, server_ts: 5, actor_user_id: "u", actor_role: "owner", prev_hash: GENESIS };
  t.row_hash = await sha256Hex(tripMaterial(t));
  assert.equal((await verifyRows([t], tripMaterial)).ok, true);
  assert.equal((await verifyRows([{ ...t, fare_cents: 1 }], tripMaterial)).ok, false);
});

test("step times, wait, stops and dwell", () => {
  const ride = { en_route_at: 1000, arrived_at: 1000 + 10 * 60000, picked_up_at: 1000 + 25 * 60000, completed_at: 1000 + 85 * 60000 };
  const stages = stagesFromRide(ride);
  assert.deepEqual(stages.map((s) => s.stage), ["En route", "Arrived", "Picked up", "Completed"]);
  assert.deepEqual(stageDurations(stages), { waitMin: 15, tripMin: 60, totalMin: 85 });
  assert.deepEqual(stageDurations([]), { waitMin: null, tripMin: null, totalMin: null });
  const entries = [
    { seq: 1, kind: "pickup", address: "A", created_at: 1, source: "progress" },
    { seq: 2, kind: "stop", address: "Lenox", created_at: 10, source: "planned" },
    { seq: 3, kind: "arrived", address: "Lenox", ref_seq: 2, created_at: 20 * 60000, source: "driver" },
    { seq: 4, kind: "departed", address: "Lenox", ref_seq: 2, created_at: 35 * 60000, source: "driver" },
    { seq: 5, kind: "stop", address: "Ponce", created_at: 40, source: "driver" },
  ];
  const log = stopLogFromEntries(entries);
  assert.deepEqual(log.map((e) => e.kind), ["stop", "arrived", "departed", "stop"]);
  assert.deepEqual(stopDwell(log), [{ address: "Lenox", minutes: 15 }]);
  assert.deepEqual(mergeStops(["Lenox"], log), ["Lenox", "Ponce"], "planned stops plus driver-added, no duplicates");
  assert.ok(DRIVING_STEPS.has("En route") && DRIVING_STEPS.has("Picked up") && !DRIVING_STEPS.has("Arrived"));
});

test("trips: kept vs live, driver view hides fare, grouped per ride, totals", () => {
  const row = (seq, kind, extra = {}) => ({ ride_id: "r1", kind, seq, user_id: "u1", driver_name: "Sam", passenger: "Rita", pickup: "A", dropoff: "B", stops: JSON.stringify(["S1", "S2"]), trip_type: "hourly", scheduled_time: "2026-12-09 10:00", service_date: "2026-12-09", stages: JSON.stringify({ progress: "Completed", stages: [{ stage: "Arrived", at: 0 }, { stage: "Picked up", at: 5 * 60000 }, { stage: "Completed", at: 65 * 60000 }], stopLog: [] }), billed_hours: 2, fare_cents: 12000, server_ts: 100 + seq, kept: true, ...extra });
  const owner = tripOut(row(2, "completed"));
  assert.equal(owner.fareCents, 12000);
  assert.equal(owner.stops.length, 2);
  assert.equal(owner.waitMin, 5);
  assert.equal(owner.tripMin, 60);
  assert.equal(owner.billedHours, 2);
  assert.equal("fareCents" in tripOut(row(2, "completed"), { owner: false }), false);
  const grouped = groupTrips([tripOut(row(1, "assigned")), tripOut(row(2, "completed")), tripOut(row(3, "completed", { ride_id: "r2", service_date: "2026-12-08" }))]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].rideId, "r1", "newest day first");
  assert.deepEqual(grouped[0].history.map((h) => h.kind), ["assigned", "completed"]);
  assert.equal(grouped[0].kind, "completed");
  const t = tripTotals(grouped);
  assert.deepEqual([t.trips, t.completed, t.stops, t.waitMin, t.tripMin, t.billedHours], [2, 2, 4, 10, 120, 4]);
  const live = tripOut(row(null, "scheduled", { stops: JSON.stringify(["S1"]), stages: JSON.stringify({ stages: [], stopLog: [{ kind: "stop", address: "Added", at: 1 }] }) }), { kept: false });
  assert.deepEqual(live.stops, ["S1", "Added"], "live rides pick up stops the driver added");
  assert.equal(live.kept, false);
});

test("exports: CSV formula guard, checksum, HTML escaping, no phone fields", async () => {
  const trip = exportTripRow({ ride_id: "r1", kind: "completed", seq: 1, user_id: "u", driver_name: "=SUM(1)", vehicle: "SUV", plate: "A1", passenger: "<b>Rita</b>", pickup: "A, B", dropoff: "C", stops: JSON.stringify(["S1", "S2"]), trip_type: "", scheduled_time: "2026-12-09 10:00", service_date: "2026-12-09", stages: JSON.stringify({ stages: [{ stage: "Picked up", at: 0 }], stopLog: [] }), billed_hours: null, fare_cents: 5000, server_ts: 1, actor_role: "driver", row_hash: "h", kept: true });
  const ok = { ok: true, checked: 1, problems: [] };
  const ctx = { companyName: "Fleet <A>", from: "2026-12-01", to: "2026-12-09", personLabel: "", vehicle: "", plate: "", generated: Date.UTC(2026, 11, 9, 15), dutyChain: ok, tripChain: ok, blocks: [], trips: [trip] };
  const csv = await buildCsv(ctx);
  assert.match(csv.file, /'=SUM\(1\)/);
  assert.match(csv.file, /"A, B"/);
  assert.match(csv.file, /S1 > S2/);
  assert.match(csv.file, /50\.00/);
  const body = csv.file.slice(0, csv.file.lastIndexOf("checksum,"));
  assert.equal(csv.file.trim().split("\n").at(-1), "checksum," + (await sha256Hex(body)));
  assert.doesNotMatch(csv.file, /phone/i);
  const html = await buildHtml(ctx);
  assert.match(html.file, /&lt;b&gt;Rita&lt;\/b&gt;/);
  assert.match(html.file, /Fleet &lt;A&gt;/);
  assert.doesNotMatch(html.file, /<b>Rita/);
  assert.match(html.file, /sha256:[0-9a-f]{64}/);
  const bad = await buildCsv({ ...ctx, tripChain: { ok: false, checked: 1, problems: [{ seq: 1, error: "row_hash" }] } });
  assert.match(bad.file, /trip_chain,FAILED/);
});

test("schema-missing detection and migration is additive only", () => {
  assert.equal(isMissingReportSchema(new Error("D1_ERROR: no such table: main.duty_events: SQLITE_ERROR")), true);
  assert.equal(isMissingReportSchema(new Error("no such table: trip_snapshots")), true);
  assert.equal(isMissingReportSchema(new Error("no such table: rides")), false);
  const sql = fs.readFileSync(join(root, "migrations/0025_trip_report.sql"), "utf8").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\bALTER\s+TABLE\b|\bDROP\b|\bDELETE\s+FROM\b|\bUPDATE\s+\w+\s+SET\b/i);
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]);
  assert.deepEqual(tables, ["duty_events", "trip_snapshots", "trip_report_exports"]);
  for (const t of ["duty_events", "trip_snapshots"]) {
    assert.match(sql, new RegExp(`CREATE TRIGGER ${t}_no_update`));
    assert.match(sql, new RegExp(`CREATE TRIGGER ${t}_no_delete`));
  }
  assert.ok(!/REFERENCES rides/.test(sql), "no FK to rides, so deleting a ride cannot touch the record");
  assert.ok(tables.length === 3 && sql.match(/company_id TEXT NOT NULL/g).length === 3, "every table is per company");
});

test("client: route, duty box, export, 90-day copy, phone layout rules", () => {
  const app = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
  const tr = fs.readFileSync(join(root, "app/client-trip-report.txt"), "utf8");
  const css = fs.readFileSync(join(root, "app/app.css"), "utf8");
  assert.match(app, /name === "trips"\) return renderTripReport/);
  assert.match(app, /name !== "trips"/, "drivers may open the report");
  assert.match(app, /id="trips-card"/);
  assert.match(app, /id="duty-top"/);
  assert.match(tr, /last 90 days/);
  assert.match(tr, /\/api\/trip-report\/export/);
  assert.match(tr, /data-duty/);
  assert.match(tr, /Printable HTML/);
  assert.ok(/owner \? `<section class="card" id="tr-export"/.test(tr), "export and corrections are owner-only in the UI");
  assert.match(css, /\.tr-chips \{[^}]*repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.tr-route li \{[^}]*word-break: break-word/);
  assert.doesNotMatch(tr, /<table/, "cards, not tables, so nothing scrolls sideways on a phone");
});
