// Iron Gate parity, batch E (Dec 10, 2026): pure checks for the owner calendar feed and the booking request alert text.
import assert from "node:assert/strict";
import test from "node:test";
import { buildFeed, foldLine, icsText, riderLabel, FEED_TOKEN_RE } from "../app/calendar-feed.js";
import { rideAlertPayload } from "../app/push.js";

const ride = (over = {}) => ({
  id: "11111111-1111-4111-8111-111111111111", pickup_date: "2026-12-12", pickup_time: "09:30", pickup: "1 Main St, Atlanta, GA", dropoff: "ATL Airport", passengers: 2,
  flight: "DL12", trip_type: "one-way", hours: null, stops_json: JSON.stringify(["Midtown Hotel"]), return_date: "", return_time: "", updated_at: 1765000000000,
  client_name: "Avery Cole", driver_name: "Sam Lee",
  // None of these are ever read by the feed, so none can come out of it.
  client_phone: "4045550177", client_email: "secret.rider@example.test", fare_cents: 12345, notes: "SECRET-CLIENT-NOTE", driver_notes: "SECRET-DRIVER-NOTE", tip_cents: 999,
  ...over
});

test("calendar feed: valid iCalendar, no phone, email, fare, or notes", () => {
  const text = buildFeed({ companyName: "Gate, Limo; Co", origin: "https://app.example.test", rides: [ride(), ride({ id: "22222222-2222-4222-8222-222222222222", trip_type: "hourly", hours: 3, return_date: "2026-12-12", return_time: "18:00", driver_name: "" })], nowMs: 1765000000000 });
  assert.ok(text.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n") && text.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/(?<!\r)\n/.test(text), "CRLF line endings only");
  for (const line of text.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, "folded: " + line);
  assert.equal(text.match(/BEGIN:VEVENT/g).length, 3, "two rides plus one return event");
  assert.match(text, /X-WR-CALNAME:Gate\\, Limo\\; Co rides/);
  assert.match(text, /DTSTART;TZID=America\/New_York:20261212T093000/);
  assert.match(text, /DTEND;TZID=America\/New_York:20261212T103000/);
  assert.match(text, /DTEND;TZID=America\/New_York:20261212T123000/, "hourly 3h");
  assert.match(text, /SUMMARY:Pickup 9:30 AM · Avery C\. · Sam/);
  assert.match(text, /BEGIN:VTIMEZONE/);
  const unfolded = text.replace(/\r\n /g, "");
  assert.match(unfolded, /Stop 1: Midtown Hotel/);
  assert.match(unfolded, /Open in Nudge: https:\/\/app\.example\.test\/#\/rides\/11111111/);
  assert.match(unfolded, /UID:22222222-2222-4222-8222-222222222222-return@nudge-dispatch/);
  for (const secret of ["4045550177", "secret.rider", "12345", "123.45", "SECRET-CLIENT-NOTE", "SECRET-DRIVER-NOTE", "Cole", "999"]) assert.ok(!unfolded.includes(secret), secret + " must not appear");
});

test("calendar feed: text is escaped so an address can't add calendar properties", () => {
  const evil = ride({ pickup: "1 Main\r\nATTENDEE:mailto:x@y.test\nEND:VEVENT", client_name: "Eve\nX-INJECT:1 Doe" });
  const text = buildFeed({ companyName: "Co", rides: [evil], origin: "", nowMs: 1 });
  assert.ok(!/\r\nATTENDEE:/.test(text) && !/\r\nX-INJECT/.test(text));
  assert.equal(text.split("\r\n").filter((l) => l === "END:VEVENT").length, 1);
  assert.equal(text.split("\r\n").filter((l) => /^(ATTENDEE|X-INJECT)/.test(l)).length, 0);
  assert.equal(icsText("a;b,c\\d\ne"), "a\\;b\\,c\\\\d\\ne");
  assert.equal(riderLabel("  Avery   Q. Cole "), "Avery C.");
  assert.equal(riderLabel("Cher"), "Cher");
  assert.equal(riderLabel(""), "Rider");
  assert.equal(foldLine("A".repeat(200)).split("\r\n ").map((l) => l.length).join(), "75,74,51");
  // A multi-byte character is never cut in half.
  const folded = foldLine("é".repeat(60));
  assert.ok(folded.split("\r\n ").every((l) => new TextEncoder().encode(l).length <= 75));
  assert.equal(folded.replace(/\r\n /g, ""), "é".repeat(60));
  assert.ok(FEED_TOKEN_RE.test("A".repeat(43)) && !FEED_TOKEN_RE.test("A".repeat(42)) && !FEED_TOKEN_RE.test("A".repeat(43) + "."));
});

test("booking request alert: pickup time and area only", () => {
  const p = rideAlertPayload("request", { id: "r1", pickup_date: "2026-12-12", pickup_time: "09:30", pickup: "123 Main St, Atlanta, GA 30303", client_name: "Avery Cole", client_phone: "4045550177" }, "Fleet A");
  assert.equal(p.kind, "request");
  assert.equal(p.title, "New booking request");
  assert.equal(p.body, "Pickup Sat Dec 12, 9:30 AM · Atlanta, GA");
  assert.equal(p.url, "/#/rides");
  assert.equal(p.requireInteraction, true);
  assert.doesNotMatch(JSON.stringify(p), /Avery|4045550177|Main St/);
});
