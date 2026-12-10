// Timing, quiet hours, time zones and wording for the client ride messages. Pure functions with a fixed clock.
import assert from "node:assert/strict";
import test from "node:test";
import {
  wallToUnix, inQuiet, nextQuietEnd, lastBeforeQuiet, planConfirmation, planThanks, noReplyDue, templateProblem, confirmMessage, thanksMessage,
  emailBody, localDate, CONFIRM_FIELDS, THANKS_FIELDS, DEFAULT_THANKS_TEXT
} from "../app/ride-reminders.js";

const ET = "America/New_York";
const at = (date, time, zone = ET) => wallToUnix(date, time, zone);
const H = 3600e3;

test("wallToUnix handles standard time, daylight time and both clock changes", () => {
  assert.equal(new Date(at("2026-12-12", "09:30")).toISOString(), "2026-12-12T14:30:00.000Z");
  assert.equal(new Date(at("2026-07-01", "09:30")).toISOString(), "2026-07-01T13:30:00.000Z");
  assert.equal(new Date(at("2026-03-08", "08:00")).toISOString(), "2026-03-08T12:00:00.000Z"); // spring forward day
  assert.equal(new Date(at("2026-11-01", "08:00")).toISOString(), "2026-11-01T13:00:00.000Z"); // fall back day
  assert.equal(new Date(at("2026-12-12", "09:30", "America/Los_Angeles")).toISOString(), "2026-12-12T17:30:00.000Z");
  assert.equal(at("2026-13-40", "09:30"), null);
});

test("quiet hours are 9pm to 8am in the company zone, not in UTC", () => {
  assert.equal(inQuiet(at("2026-12-11", "20:59")), false);
  assert.equal(inQuiet(at("2026-12-11", "21:00")), true);
  assert.equal(inQuiet(at("2026-12-12", "07:59")), true);
  assert.equal(inQuiet(at("2026-12-12", "08:00")), false);
  const t = at("2026-12-11", "22:00");
  assert.equal(inQuiet(t, "America/Los_Angeles"), false); // 7pm in Los Angeles
  assert.equal(nextQuietEnd(t), at("2026-12-12", "08:00"));
  assert.equal(nextQuietEnd(at("2026-12-12", "03:00")), at("2026-12-12", "08:00"));
  assert.equal(nextQuietEnd(at("2026-12-12", "12:00")), at("2026-12-12", "12:00"));
  assert.equal(lastBeforeQuiet(at("2026-12-12", "03:00")), at("2026-12-11", "20:30"));
  assert.equal(lastBeforeQuiet(at("2026-12-11", "23:00")), at("2026-12-11", "20:30"));
  assert.equal(localDate(at("2026-12-11", "23:30")), "2026-12-11");
});

test("confirmation: waits until 24 hours before pickup, then sends", () => {
  const pickup = at("2026-12-12", "14:00");
  const created = at("2026-12-05", "10:00");
  assert.deepEqual(plan({ pickup, created, now: pickup - 25 * H }).action, "wait");
  const p = plan({ pickup, created, now: pickup - 24 * H + 60e3 });
  assert.equal(p.action, "send");
  assert.equal(p.at, pickup - 24 * H);
});

test("confirmation: the window is configurable between 12 and 24 hours", () => {
  const pickup = at("2026-12-12", "20:00");
  const created = at("2026-12-05", "10:00");
  assert.equal(plan({ pickup, created, hours: 12, now: pickup - 13 * H }).action, "wait");
  assert.equal(plan({ pickup, created, hours: 12, now: pickup - 12 * H + 1000 }).action, "send");
  // out of range values are clamped
  assert.equal(plan({ pickup, created, hours: 48, now: pickup - 24 * H + 1000 }).action, "send");
  assert.equal(plan({ pickup, created, hours: 1, now: pickup - 12 * H + 1000 }).action, "send");
});

test("confirmation: a send time inside quiet hours moves to 8am", () => {
  const pickup = at("2026-12-12", "06:00"); // 24h before is 6am the day before: quiet
  const created = at("2026-12-01", "10:00");
  const p = plan({ pickup, created, now: pickup - 24 * H + 60e3 });
  assert.equal(p.action, "wait");
  assert.equal(p.reason, "not_yet");
  assert.equal(p.at, at("2026-12-11", "08:00"));
  const later = plan({ pickup, created, now: at("2026-12-11", "08:01") });
  assert.equal(later.action, "send");
});

test("confirmation: never later than 2 hours before pickup, so it moves back to 8:30pm the evening before", () => {
  const pickup = at("2026-12-12", "09:00");
  const created = at("2026-12-01", "10:00");
  const p = planConfirmation({ pickupMs: pickup, createdMs: created, hours: 12, nowMs: at("2026-12-11", "20:45") });
  assert.equal(p.action, "send");
  assert.equal(p.at, at("2026-12-11", "20:30"));
  // The cron was down until after quiet hours began: 8am is too late, so the reminder is skipped, not sent at night.
  const late = planConfirmation({ pickupMs: pickup, createdMs: created, hours: 12, nowMs: at("2026-12-11", "21:30") });
  assert.equal(late.action, "skip");
  assert.equal(late.reason, "quiet_too_close");
  // No send in the 2 hours before pickup either.
  const close = planConfirmation({ pickupMs: pickup, createdMs: created, hours: 12, nowMs: at("2026-12-12", "07:30") });
  assert.equal(close.action, "skip");
  assert.equal(close.reason, "too_close");
});

test("confirmation: booked inside the window is sent shortly after booking only when pickup is more than 2 hours away", () => {
  const now = at("2026-12-11", "12:00");
  const pickup = now + 10 * H;
  const created = now;
  assert.equal(plan({ pickup, created, now: now + 60e3 }).action, "wait"); // 5 minute settle delay
  const p = plan({ pickup, created, now: now + 6 * 60e3 });
  assert.equal(p.action, "send");
  assert.equal(p.at, created + 5 * 60e3);
  // pickup 1.5 hours away: skipped
  const near = plan({ pickup: now + 1.5 * H, created, now: now + 6 * 60e3 });
  assert.equal(near.action, "skip");
  // exactly 2 hours: the send time (created + 5 min) is later than pickup - 2h
  assert.equal(plan({ pickup: now + 2 * H, created, now: now + 6 * 60e3 }).action, "skip");
  assert.equal(plan({ pickup: now + 2 * H + 10 * 60e3, created, now: now + 6 * 60e3 }).action, "send");
});

test("confirmation: booked inside the window at night waits for 8am if that is early enough, else is skipped", () => {
  const created = at("2026-12-11", "22:00");
  const early = plan({ pickup: at("2026-12-12", "14:00"), created, now: created + 6 * 60e3 });
  assert.equal(early.action, "wait");
  assert.equal(early.at, at("2026-12-12", "08:00"));
  const tooSoon = plan({ pickup: at("2026-12-12", "09:00"), created, now: created + 6 * 60e3 });
  assert.equal(tooSoon.action, "skip");
  assert.equal(tooSoon.reason, "quiet_too_close");
});

test("confirmation: rides that were already past their reminder time when the owner turned it on are skipped", () => {
  const enabled = at("2026-12-10", "12:00");
  const pickup = at("2026-12-11", "10:00"); // reminder time was Dec 10 10:00, before switching on
  const old = planConfirmation({ pickupMs: pickup, createdMs: at("2026-12-01", "09:00"), enabledAtMs: enabled, nowMs: enabled + 60e3 });
  assert.equal(old.action, "skip");
  assert.equal(old.reason, "before_enabled");
  // a ride whose reminder time is still ahead is handled normally
  const future = planConfirmation({ pickupMs: at("2026-12-12", "15:00"), createdMs: at("2026-12-01", "09:00"), enabledAtMs: enabled, nowMs: at("2026-12-11", "15:01") });
  assert.equal(future.action, "send");
  // a ride booked after switching on is handled normally, even when booked late
  const fresh = planConfirmation({ pickupMs: at("2026-12-11", "12:00"), createdMs: enabled + H, enabledAtMs: enabled, nowMs: enabled + H + 6 * 60e3 });
  assert.equal(fresh.action, "send");
});

test("confirmation: past pickups and bad input are skipped", () => {
  const pickup = at("2026-12-12", "14:00");
  assert.equal(plan({ pickup, created: pickup - 5 * H, now: pickup + 1 }).reason, "past");
  assert.equal(planConfirmation({ pickupMs: NaN, nowMs: 1 }).action, "skip");
});

test("confirmation in another zone uses that zone's quiet hours", () => {
  const pickup = at("2026-12-12", "09:00", "America/Los_Angeles");
  const created = at("2026-12-01", "10:00", "America/Los_Angeles");
  // 24h before = 9am Pacific = noon Eastern: fine in both zones
  const p = planConfirmation({ pickupMs: pickup, createdMs: created, nowMs: pickup - 24 * H + 1000, zone: "America/Los_Angeles" });
  assert.equal(p.action, "send");
  // 6am Pacific pickup: 24h before is 6am Pacific (quiet in Pacific, not in Eastern where it is 9am)
  const early = at("2026-12-12", "06:00", "America/Los_Angeles");
  const pacific = planConfirmation({ pickupMs: early, createdMs: created, nowMs: early - 24 * H + 1000, zone: "America/Los_Angeles" });
  const eastern = planConfirmation({ pickupMs: early, createdMs: created, nowMs: early - 24 * H + 1000, zone: ET });
  assert.equal(pacific.action, "wait");
  assert.equal(pacific.at, at("2026-12-11", "08:00", "America/Los_Angeles"));
  assert.equal(eastern.action, "send");
});

test("confirmation across the fall-back clock change still lands 24 hours before and outside quiet hours", () => {
  const pickup = at("2026-11-02", "10:00"); // Monday after fall back
  const created = at("2026-10-25", "10:00");
  const p = planConfirmation({ pickupMs: pickup, createdMs: created, nowMs: pickup - 24 * H + 1000 });
  assert.equal(p.action, "send");
  assert.equal(localDate(p.at), "2026-11-01");
  assert.equal(inQuiet(p.at), false);
});

test("thank-you: sent after the delay, never in quiet hours, never for old rides", () => {
  const done = at("2026-12-11", "10:00");
  assert.equal(planThanks({ completedMs: done, delayMin: 45, nowMs: done + 44 * 60e3 }).action, "wait");
  assert.equal(planThanks({ completedMs: done, delayMin: 45, nowMs: done + 46 * 60e3 }).action, "send");
  assert.equal(planThanks({ completedMs: done, delayMin: 20, nowMs: done + 31 * 60e3 }).action, "send"); // clamped up to 30
  assert.equal(planThanks({ completedMs: done, delayMin: 20, nowMs: done + 29 * 60e3 }).action, "wait");
  assert.equal(planThanks({ completedMs: done, delayMin: 600, nowMs: done + 61 * 60e3 }).action, "send"); // clamped down to 60
  // completed at 8:30pm: 45 minutes later is 9:15pm, so it waits for 8am
  const night = at("2026-12-11", "20:30");
  const p = planThanks({ completedMs: night, delayMin: 45, nowMs: night + 2 * H });
  assert.equal(p.action, "wait");
  assert.equal(p.at, at("2026-12-12", "08:00"));
  assert.equal(planThanks({ completedMs: night, delayMin: 45, nowMs: at("2026-12-12", "08:01") }).action, "send");
  assert.equal(planThanks({ completedMs: night, delayMin: 45, nowMs: at("2026-12-12", "23:00") }).action, "wait");
  assert.equal(planThanks({ completedMs: done, nowMs: done + 37 * H }).reason, "too_late");
  assert.equal(planThanks({ completedMs: done, enabledAtMs: done + H, nowMs: done + 2 * H }).reason, "before_enabled");
  assert.equal(planThanks({ completedMs: null, nowMs: done }).action, "skip");
});

test("no reply shows from 3 hours before pickup", () => {
  const pickup = at("2026-12-12", "14:00");
  assert.equal(noReplyDue(pickup, pickup - 3.5 * H), false);
  assert.equal(noReplyDue(pickup, pickup - 3 * H), true);
  assert.equal(noReplyDue(pickup, pickup + H), true);
});

test("confirmation text names the company, pickup time and place, includes the link and the STOP line", () => {
  const msg = confirmMessage({ company: "Gate Limo", clientName: "Avery Cole", date: "2026-12-12", time: "09:30", pickup: "1 Main St, Atlanta, GA 30303", link: "https://app.example/c/TOKEN" });
  assert.match(msg, /^Gate Limo: Hi Avery,/);
  assert.match(msg, /Sat Dec 12 at 9:30 AM/);
  assert.match(msg, /from 1 Main St\./);
  assert.match(msg, /https:\/\/app\.example\/c\/TOKEN/);
  assert.match(msg, /Reply STOP to opt out\.$/);
  assert.ok(msg.length < 320, "short enough for two SMS segments: " + msg.length);
});

test("an owner's own wording is used, and the link is added when the wording leaves it out", () => {
  const msg = confirmMessage({ template: "{company} here. {name}, still good for {time}?", company: "Gate Limo", clientName: "Avery", date: "2026-12-12", time: "15:05", pickup: "x", link: "https://app.example/c/T" });
  assert.match(msg, /^Gate Limo here\. Avery, still good for 3:05 PM\? https:\/\/app\.example\/c\/T Reply STOP/);
  const own = confirmMessage({ template: "Reply here {link} thanks. Text STOP to end.", company: "G", clientName: "A", date: "2026-12-12", time: "09:30", pickup: "x", link: "https://app.example/c/T" });
  assert.equal((own.match(/STOP/g) || []).length, 1);
});

test("thank-you: standard wording, review link added by default when set, left out when not", () => {
  const base = { company: "Gate Limo", clientName: "Avery Cole" };
  const noLink = thanksMessage({ ...base });
  assert.equal(noLink, `${DEFAULT_THANKS_TEXT.replace("{company}", "Gate Limo")} Reply STOP to opt out.`);
  assert.doesNotMatch(noLink, /review/i);
  const withLink = thanksMessage({ ...base, reviewUrl: "https://g.page/r/abc/review" });
  assert.match(withLink, /next trip\. Leave us a review: https:\/\/g\.page\/r\/abc\/review Reply STOP to opt out\.$/);
  assert.doesNotMatch(thanksMessage({ ...base, reviewUrl: "https://g.page/r/abc/review", includeReview: false }), /review/i);
  const custom = thanksMessage({ ...base, template: "Thanks {name}! {review}", reviewUrl: "https://g.page/r/abc/review" });
  assert.match(custom, /^Thanks Avery! Leave us a review: https:\/\/g\.page\/r\/abc\/review Reply STOP/);
  assert.equal(thanksMessage({ ...base, template: "Thanks {name}! {review}" }), "Thanks Avery! Reply STOP to opt out.");
});

test("wording is validated: known fields only, no typed links, length limit", () => {
  assert.equal(templateProblem("Hi {name}, {time} {link}", CONFIRM_FIELDS), "");
  assert.match(templateProblem("Hi {nam}", CONFIRM_FIELDS), /not a known field/);
  assert.match(templateProblem("{link}", THANKS_FIELDS), /not a known field/);
  assert.match(templateProblem("see https://evil.example", CONFIRM_FIELDS), /web links/);
  assert.match(templateProblem("x".repeat(301), CONFIRM_FIELDS), /under 300/);
  assert.match(templateProblem("Hi {name", CONFIRM_FIELDS), /not closed/);
});

test("email fallback copy has no STOP line and no private data beyond the text", () => {
  const body = emailBody("Gate Limo: Hi Avery, confirm: https://app.example/c/T Reply STOP to opt out.");
  assert.doesNotMatch(body, /STOP/);
  assert.match(body, /https:\/\/app\.example\/c\/T/);
});

function plan({ pickup, created, now, hours = 24 }) {
  return planConfirmation({ pickupMs: pickup, createdMs: created, hours, nowMs: now });
}
