// Iron Gate parity, batch A (Dec 9, 2026): pure rules, no Worker. The client helpers are cut out of client-app.txt
// between the parity-a markers and run in a bare VM, so the test uses the exact code the phone runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { findDriverOverlap, timeToMinutes, clock12, conflictMessage, ridesTab, readBags, readSource, newPasswordProblem, DOUBLE_BOOK_WINDOW_MIN } from "../app/ride-tools.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const a = client.indexOf("/* parity-a-pure-start */");
const b = client.indexOf("/* parity-a-pure-end */");
assert.ok(a >= 0 && b > a, "parity-a markers present in client-app.txt");
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(client.slice(a, b) + "\nthis.splitOwnerRides = splitOwnerRides; this.filterClients = filterClients; this.clientShareText = clientShareText;", sandbox);
const { splitOwnerRides, filterClients, clientShareText } = sandbox;

test("times and the two-hour double-booking window", () => {
  assert.equal(timeToMinutes("09:30"), 570);
  assert.equal(timeToMinutes("24:00"), null);
  assert.equal(timeToMinutes(""), null);
  assert.equal(clock12("00:05"), "12:05 AM");
  assert.equal(clock12("13:00"), "1:00 PM");
  assert.equal(DOUBLE_BOOK_WINDOW_MIN, 120);
  const rows = [{ id: "a", pickup_time: "10:00", client_name: "Avery" }, { id: "b", pickup_time: "14:00" }];
  assert.equal(findDriverOverlap(rows, "11:59")?.id, "a");
  assert.equal(findDriverOverlap(rows, "12:00"), null, "exactly two hours apart is fine");
  assert.equal(findDriverOverlap(rows, "08:01")?.id, "a");
  assert.equal(findDriverOverlap(rows, "07:59"), null);
  assert.equal(findDriverOverlap(rows, "10:00", "a"), null, "a ride never clashes with itself");
  assert.equal(findDriverOverlap(rows, "bad"), null);
  assert.equal(findDriverOverlap([{ id: "x", pickup_time: "10:30" }, { id: "y", pickup_time: "10:05" }], "10:00").id, "y", "closest ride is named");
  assert.equal(conflictMessage("Dee", rows[0]), "Dee already has a ride at 10:00 AM that day (Avery).");
  assert.equal(conflictMessage("", { pickup_time: "15:15" }), "This driver already has a ride at 3:15 PM that day.");
});

test("form values: tabs, bags, source, new password", () => {
  assert.equal(ridesTab("Unpaid"), "unpaid");
  assert.equal(ridesTab("all"), "all");
  assert.equal(ridesTab("x"), "");
  assert.equal(ridesTab(null), "");
  assert.deepEqual(readBags(""), { value: null, error: "" });
  assert.deepEqual(readBags(undefined), { value: null, error: "" });
  assert.deepEqual(readBags("4"), { value: 4, error: "" });
  assert.deepEqual(readBags(0), { value: 0, error: "" });
  assert.match(readBags(31).error, /0 to 30/);
  assert.match(readBags("2.5").error, /bags/i);
  assert.match(readBags("-1").error, /bags/i);
  assert.equal(readSource("  Phone\n call  "), "Phone call");
  assert.equal(readSource("x".repeat(100)).length, 40);
  assert.equal(readSource(null), "");
  assert.match(newPasswordProblem("old-password-12", "short", "a@b.co"), /12 and 200/);
  assert.match(newPasswordProblem("old-password-12", "A@B.co", "a@b.co"), /12 and 200/);
  assert.match(newPasswordProblem("old-password-12", "a@b.co-a@b.co", "a@b.co-a@b.co"), /not your email/);
  assert.match(newPasswordProblem("same-password-1234", "same-password-1234", "a@b.co"), /different/);
  assert.equal(newPasswordProblem("old-password-12", "brand-new-password", "a@b.co"), "");
});

const ride = (over = {}) => ({ id: "r" + Math.random(), status: "scheduled", payment: "unpaid", date: "2026-12-10", time: "09:00", schedule: { progress: "" }, ...over });

test("Rides sections: Today, approvals, and what each tab keeps", () => {
  const today = "2026-12-10";
  const rides = [
    ride({ id: "pend", status: "requested", date: "2026-12-20" }),
    ride({ id: "today-late", date: today, time: "21:00" }),
    ride({ id: "today-early", date: today, time: "07:00" }),
    ride({ id: "today-done", date: today, time: "05:00", status: "completed", payment: "paid" }),
    ride({ id: "moving", date: "2026-12-08", schedule: { progress: "En route" } }),
    ride({ id: "future", date: "2026-12-12" }),
    ride({ id: "past-unpaid", date: "2026-12-01" }),
    ride({ id: "past-paid", date: "2026-11-30", payment: "paid", status: "completed" }),
    ride({ id: "cancel", date: "2026-12-14", status: "cancelled" }),
    ride({ id: "decl", date: "2026-12-15", status: "declined" }),
    ride({ id: "cancel-today", date: today, status: "cancelled" }),
  ];
  const ids = (list) => list.map((r) => r.id);
  const up = splitOwnerRides(rides, "upcoming", today);
  assert.deepEqual(ids(up.today), ["moving", "today-early", "today-late", "today-done"], "in progress and today's rides; finished ones last");
  assert.deepEqual(ids(up.pending), ["pend"]);
  assert.deepEqual(ids(up.up), ["future"]);
  assert.equal(up.showPast, false);
  const unpaid = splitOwnerRides(rides, "unpaid", today);
  assert.deepEqual(ids(unpaid.up), ["future"]);
  assert.deepEqual(ids(unpaid.past), ["past-unpaid"], "paid and closed rides are not unpaid");
  assert.deepEqual(ids(unpaid.today), ids(up.today), "Today is the same on every tab");
  assert.equal(unpaid.showPast, true);
  const all = splitOwnerRides(rides, "all", today);
  assert.deepEqual(ids(all.up), ["cancel-today", "future", "cancel", "decl"]);
  assert.deepEqual(ids(all.past), ["past-unpaid", "past-paid"], "past runs newest first");
  assert.ok(ids(all.up).includes("cancel") && ids(all.up).includes("decl") && !ids(all.today).includes("cancel-today"));
  assert.ok(all.showPast);
  assert.deepEqual(splitOwnerRides([], "all", today).today, []);
});

test("client search: name, or three or more phone digits", () => {
  const clients = [{ name: "Avery Cole", phone: "(404) 555-0199" }, { name: "Maria Hernandez", phone: "770.555.0144" }, { name: "Bo", phone: "" }];
  const names = (q) => filterClients(clients, q).map((c) => c.name);
  assert.deepEqual(names(""), ["Avery Cole", "Maria Hernandez", "Bo"]);
  assert.deepEqual(names("  "), ["Avery Cole", "Maria Hernandez", "Bo"]);
  assert.deepEqual(names("ave"), ["Avery Cole"]);
  assert.deepEqual(names("HERN"), ["Maria Hernandez"]);
  assert.deepEqual(names("770-555"), ["Maria Hernandez"]);
  assert.deepEqual(names("0199"), ["Avery Cole"]);
  assert.deepEqual(names("55"), [], "two digits is not a phone search");
  assert.deepEqual(names("555"), ["Avery Cole", "Maria Hernandez"]);
  assert.deepEqual(names("zzz"), []);
});

test("Share with client text", () => {
  const base = { driverName: "Dee Driver", driverVehicle: "Black Suburban", driverPlate: "ATL 7731", date: "2026-12-11", time: "10:00", pickup: "Ritz-Carlton Buckhead" };
  assert.equal(clientShareText(base, "Peachtree Black Car"),
    "Your driver is Dee Driver, in a Black Suburban, plate ATL 7731. Pickup Fri Dec 11, 2026, 10:00 AM at Ritz-Carlton Buckhead. - Peachtree Black Car");
  assert.equal(clientShareText({ ...base, driverVehicle: "", driverPlate: "" }, "Co"), "Your driver is Dee Driver. Pickup Fri Dec 11, 2026, 10:00 AM at Ritz-Carlton Buckhead. - Co");
  assert.equal(clientShareText({ ...base, driverPlate: "" }, "Co").includes("plate"), false);
  assert.match(clientShareText({ ...base, driverName: "", driverVehicle: "", driverPlate: "", time: "00:30" }, "Solo Cars"), /^Your driver is Solo Cars\. Pickup Fri Dec 11, 2026, 12:30 AM at/);
  assert.match(clientShareText({ ...base, time: "13:05" }, ""), /1:05 PM at Ritz-Carlton Buckhead\.$/);
});
