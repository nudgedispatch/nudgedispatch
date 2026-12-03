import assert from "node:assert/strict";
import test from "node:test";
import {
  assistedActive, assistedChatOrigin, assistedEnableProblem, assistedJson, assistedLinePaidThrough, assistedPaid,
  assistedPriceId, parseAssistedConfig, sanitizeAssistedConfig, ASSISTED_BOOKING_PRICE_CENTS, ASSISTED_NOT_PAID_NOTE,
} from "../app/assisted-booking.js";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const DAY = 86400000;
const paying = { stripe_subscription_id: "sub_1", billing_status: "active" };

test("price is $10 a month", () => {
  assert.equal(ASSISTED_BOOKING_PRICE_CENTS, 1000);
});

test("stripe-billed: needs a paying subscription AND a paid add-on invoice", () => {
  assert.equal(assistedPaid({}, NOW).paid, false, "no subscription");
  assert.equal(assistedPaid({ ...paying }, NOW).paid, false, "paying but add-on never paid");
  assert.equal(assistedPaid({ ...paying, assisted_booking_paid_through: NOW + DAY }, NOW).paid, true);
  assert.equal(assistedPaid({ ...paying, assisted_booking_paid_through: NOW - 1 }, NOW).paid, false, "add-on period ended");
  assert.equal(assistedPaid({ stripe_subscription_id: "sub_1", billing_status: "canceled", assisted_booking_paid_through: NOW + DAY }, NOW).paid, false, "subscription canceled");
  assert.equal(assistedPaid({ stripe_subscription_id: "sub_1", billing_status: "incomplete", assisted_booking_paid_through: NOW + DAY }, NOW).paid, false);
  assert.equal(assistedPaid({ assisted_booking_paid_through: NOW + DAY }, NOW).paid, false, "no subscription at all");
  const pastDue = { stripe_subscription_id: "sub_1", billing_status: "past_due", billing_paid_through: NOW + DAY, assisted_booking_paid_through: NOW + DAY };
  assert.equal(assistedPaid(pastDue, NOW).paid, true, "inside the paid period");
  assert.equal(assistedPaid({ ...pastDue, billing_paid_through: NOW - 1 }, NOW).paid, false, "past due and period over");
});

test("grants: paid needs a future date, comped may be open-ended", () => {
  assert.equal(assistedPaid({ assisted_booking_grant: "paid" }, NOW).paid, false);
  assert.equal(assistedPaid({ assisted_booking_grant: "paid", assisted_booking_paid_through: NOW + DAY }, NOW).paid, true);
  assert.equal(assistedPaid({ assisted_booking_grant: "paid", assisted_booking_paid_through: NOW - DAY }, NOW).paid, false);
  assert.equal(assistedPaid({ assisted_booking_grant: "comped" }, NOW).paid, true);
  assert.equal(assistedPaid({ assisted_booking_grant: "comped", assisted_booking_paid_through: NOW - 1 }, NOW).paid, false);
  assert.equal(assistedPaid({ assisted_booking_grant: "junk" }, NOW).how, "stripe", "unknown grant falls back to Stripe rules");
  assert.equal(assistedEnableProblem({}, NOW), ASSISTED_NOT_PAID_NOTE);
  assert.equal(assistedEnableProblem({ assisted_booking_grant: "comped" }, NOW), "");
});

test("active = switched on AND paid right now", () => {
  const c = { assisted_booking_grant: "comped" };
  assert.equal(assistedActive({ ...c }, NOW), false, "ships off");
  assert.equal(assistedActive({ ...c, assisted_booking_enabled: 1 }, NOW), true);
  assert.equal(assistedActive({ assisted_booking_enabled: 1 }, NOW), false, "on but never paid");
  assert.equal(assistedActive({ ...paying, assisted_booking_enabled: 1, assisted_booking_paid_through: NOW - 1 }, NOW), false, "lapses by itself");
  assert.equal(assistedActive(null, NOW), false);
});

test("config is two plain text lines, stripped and capped", () => {
  assert.deepEqual(sanitizeAssistedConfig(undefined).config, { v: 1, serviceArea: "", fareNote: "" });
  const ok = sanitizeAssistedConfig({ serviceArea: "  Atlanta <b>metro</b>\n and airport ", fareNote: "We confirm the fare", extra: "x" });
  assert.deepEqual(ok.config, { v: 1, serviceArea: "Atlanta b metro /b and airport", fareNote: "We confirm the fare" });
  assert.match(sanitizeAssistedConfig({ serviceArea: "x".repeat(201) }).error, /200/);
  assert.match(sanitizeAssistedConfig({ fareNote: 5 }).error, /text/);
  assert.match(sanitizeAssistedConfig([]).error, /object/);
  assert.deepEqual(parseAssistedConfig("not json"), { v: 1, serviceArea: "", fareNote: "" });
  assert.deepEqual(parseAssistedConfig(JSON.stringify(ok.config)), ok.config);
});

test("config values: price id and chat origin are validated", () => {
  assert.equal(assistedPriceId({ ASSISTED_BOOKING_PRICE_ID: "" }), "");
  assert.equal(assistedPriceId({ ASSISTED_BOOKING_PRICE_ID: "prod_123456789" }), "");
  assert.equal(assistedPriceId({ ASSISTED_BOOKING_PRICE_ID: " price_1Abcdefgh234 " }), "price_1Abcdefgh234");
  assert.equal(assistedChatOrigin({}), "");
  assert.equal(assistedChatOrigin({ NUDGE_CHAT_URL: "https://chat.example.test/x/y" }), "https://chat.example.test");
  assert.equal(assistedChatOrigin({ NUDGE_CHAT_URL: "http://chat.example.test" }), "", "plain http only for localhost");
  assert.equal(assistedChatOrigin({ NUDGE_CHAT_URL: "http://127.0.0.1:8788" }), "http://127.0.0.1:8788");
  assert.equal(assistedChatOrigin({ NUDGE_CHAT_URL: "javascript:alert(1)" }), "");
});

test("only the add-on's own invoice line sets its paid-through date", () => {
  const end = Math.floor((NOW + 20 * DAY) / 1000);
  const other = Math.floor((NOW + 40 * DAY) / 1000);
  const inv = { lines: { data: [
    { price: { id: "price_base" }, period: { end: other } },
    { price: { id: "price_addon1234" }, period: { end } },
  ] } };
  assert.equal(assistedLinePaidThrough(inv, "price_addon1234"), end * 1000);
  assert.equal(assistedLinePaidThrough(inv, "price_other12345"), null);
  assert.equal(assistedLinePaidThrough(inv, ""), null, "no price configured = never");
  const newShape = { lines: { data: [{ pricing: { price_details: { price: "price_addon1234" } }, period: { end } }] } };
  assert.equal(assistedLinePaidThrough(newShape, "price_addon1234"), end * 1000);
  assert.equal(assistedLinePaidThrough({}, "price_addon1234"), null);
});

test("owner view: unavailable until the chat Worker is configured; never claims on when unpaid", () => {
  const env = { NUDGE_CHAT_URL: "https://chat.example.test" };
  const off = assistedJson({}, null, {}, NOW);
  assert.equal(off.available, false);
  assert.equal(off.canEnable, false);
  const unpaid = assistedJson({ assisted_booking_enabled: 1 }, null, env, NOW);
  assert.equal(unpaid.enabled, false, "flag set but unpaid reads as off");
  assert.equal(unpaid.canEnable, false);
  assert.match(unpaid.note, /\$10 per month/);
  const ok = assistedJson({ assisted_booking_enabled: 1, assisted_booking_grant: "comped" }, null, env, NOW);
  assert.equal(ok.enabled, true);
  assert.equal(ok.canEnable, true);
  assert.equal(ok.note, "");
});
