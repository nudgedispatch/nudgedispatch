// Client ride messages: settings, the public confirm page API, and the cron runner. See app/ride-reminders.js for the timing
// rules and migrations/0032_ride_reminders.sql for the tables. Everything here works only after that migration is applied;
// until then the settings page says so and the cron does nothing.
import {
  ZONE, DEFAULTS, DEFAULT_CONFIRM_TEXT, DEFAULT_THANKS_TEXT, CONFIRM_HOURS, THANKS_DELAY, CONFIRM_FIELDS, THANKS_FIELDS,
  clampInt, wallToUnix, localDate, planConfirmation, planThanks, noReplyDue, templateProblem, confirmMessage, thanksMessage,
  emailSubject, emailBody, dayLabel, clock12
} from "./ride-reminders.js";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_PER_RUN = 25;
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 15 * 60e3;
const SENDING_STALE_MS = 10 * 60e3;
const NOTE_MAX = 500;
const DEFAULT_ORIGIN = "https://app.nudgedispatch.com";
const KIND_LABEL = { confirm: "Ride confirmation", thanks: "Thank you" };

export function makeRideReminders(d) {
  let schemaOk = false;
  let schemaCheckedAt = 0;
  async function schemaReady(env) {
    if (schemaOk) return true;
    const now = Date.now();
    if (schemaCheckedAt && now - schemaCheckedAt < 30000) return false;
    schemaCheckedAt = now;
    try {
      await env.DB.prepare("SELECT company_id, confirm_on FROM ride_reminder_settings LIMIT 1").first();
      await env.DB.prepare("SELECT id, response FROM ride_reminders LIMIT 1").first();
      await env.DB.prepare("SELECT reminders_optout_at FROM clients LIMIT 1").first();
      schemaOk = true;
      return true;
    } catch (error) {
      if (!/no such (table|column)|ride_reminder|reminders_optout_at/i.test(String(error && error.message))) throw error;
      return false;
    }
  }

  const originOf = (env) => {
    const o = String((env && env.APP_ORIGIN) || "");
    return /^https:\/\/[a-z0-9.-]+$/i.test(o) || /^http:\/\/127\.0\.0\.1:\d+$/.test(o) ? o : DEFAULT_ORIGIN;
  };

  function settingsFrom(row) {
    if (!row) return { ...DEFAULTS, confirmEnabledAt: null, thanksEnabledAt: null };
    return {
      confirmOn: Number(row.confirm_on) === 1,
      confirmHours: clampInt(row.confirm_hours, CONFIRM_HOURS.min, CONFIRM_HOURS.max, CONFIRM_HOURS.default),
      noReplyFlag: Number(row.confirm_noreply_flag) !== 0,
      confirmText: String(row.confirm_text || ""),
      thanksOn: Number(row.thanks_on) === 1,
      thanksDelayMin: clampInt(row.thanks_delay_min, THANKS_DELAY.min, THANKS_DELAY.max, THANKS_DELAY.default),
      thanksReview: Number(row.thanks_review) !== 0,
      thanksText: String(row.thanks_text || ""),
      confirmEnabledAt: row.confirm_enabled_at || null,
      thanksEnabledAt: row.thanks_enabled_at || null
    };
  }

  async function businessInfo(env, companyId) {
    let row = null;
    try {
      row = await env.DB.prepare("SELECT s.*, c.name AS company_name FROM companies c LEFT JOIN invoice_settings s ON s.company_id = c.id WHERE c.id = ?").bind(companyId).first();
    } catch { row = null; }
    row = row || {};
    return {
      name: String(row.business_name || row.company_name || ""),
      phone: String(row.phone || ""),
      email: String(row.email || ""),
      reviewUrl: typeof row.review_url === "string" ? row.review_url : "",
      reviewReady: "review_url" in row
    };
  }

  // Can this company's account text clients right now? Same gates as the existing On my way and Arrived texts.
  async function smsStatus(env, companyId) {
    const company = await d.billingRow(env, companyId);
    if (!company) return { ready: false, problem: "Account not found.", company: null };
    if (!d.smsOn(company) || !d.smsAllowed(d.planOf(company))) return { ready: false, problem: "The texting add-on is not on for this account.", company };
    if (!d.payingNow(company)) return { ready: false, problem: d.SMS_NOT_PAYING_NOTE, company };
    const problem = d.textingProblem(env);
    return { ready: !problem, problem, company };
  }

  function emailConfig(env) {
    const from = String((env && (env.RIDE_REMINDER_FROM || env.CONCIERGE_INVITE_FROM)) || "").trim();
    if (!env || !env.RESEND_API_KEY || String(env.RIDE_REMINDER_EMAIL || "").toLowerCase() === "off") return { ready: false, from: "" };
    if (!from || /@resend\.dev/i.test(from)) return { ready: false, from: "" };
    return { ready: true, from };
  }

  function fromAddress(from, company) {
    const m = /<([^>]+)>/.exec(from);
    const addr = m ? m[1] : from;
    const name = String(company || "").replace(/["<>\r\n]/g, "").slice(0, 60).trim();
    return name ? `${name} <${addr}>` : addr;
  }

  function previews(settings, business, origin) {
    const sample = { company: business.name || "Your Company", clientName: "Alex Rivera", date: localDate(Date.now() + 36 * 3600e3), time: "09:30", pickup: "123 Main St, Atlanta, GA", link: origin + "/c/" + "x".repeat(8) + "…" };
    return {
      confirm: confirmMessage({ ...sample, template: settings.confirmText }),
      thanks: thanksMessage({ template: settings.thanksText, company: sample.company, clientName: sample.clientName, reviewUrl: business.reviewUrl, includeReview: settings.thanksReview }),
      reviewLinkSet: !!business.reviewUrl
    };
  }

  async function settingsPayload(env, user, request, settings) {
    const business = await businessInfo(env, user.companyId);
    const sms = await smsStatus(env, user.companyId);
    const mail = emailConfig(env);
    return {
      ok: true,
      ready: true,
      settings: { confirmOn: settings.confirmOn, confirmHours: settings.confirmHours, noReplyFlag: settings.noReplyFlag, confirmText: settings.confirmText, thanksOn: settings.thanksOn, thanksDelayMin: settings.thanksDelayMin, thanksReview: settings.thanksReview, thanksText: settings.thanksText },
      defaults: { confirmText: DEFAULT_CONFIRM_TEXT, thanksText: DEFAULT_THANKS_TEXT, confirmHours: CONFIRM_HOURS.default, thanksDelayMin: THANKS_DELAY.default },
      limits: { confirmHours: [CONFIRM_HOURS.min, CONFIRM_HOURS.max], thanksDelayMin: [THANKS_DELAY.min, THANKS_DELAY.max] },
      fields: { confirm: CONFIRM_FIELDS, thanks: THANKS_FIELDS },
      channels: { sms: { ready: sms.ready, problem: sms.ready ? "" : sms.problem }, email: { ready: mail.ready } },
      review: { set: !!business.reviewUrl, available: business.reviewReady },
      previews: previews(settings, business, originOf(env))
    };
  }

  async function getSettings(request, env) {
    const user = await d.authed(request, env, false);
    if (d.isResponse(user)) return user;
    const denied = d.ownerOnly(user);
    if (denied) return denied;
    if (!await schemaReady(env)) return d.json({ ok: true, ready: false });
    const row = await env.DB.prepare("SELECT * FROM ride_reminder_settings WHERE company_id = ?").bind(user.companyId).first();
    return d.json(await settingsPayload(env, user, request, settingsFrom(row)));
  }

  async function putSettings(request, env) {
    const user = await d.authed(request, env, true);
    if (d.isResponse(user)) return user;
    const denied = d.ownerOnly(user);
    if (denied) return denied;
    if (!await schemaReady(env)) return d.fail(409, "Saving these settings needs a database update first. Ask your Nudge Dispatch contact.");
    const body = await d.readJson(request);
    if (d.isResponse(body)) return body;
    const row = await env.DB.prepare("SELECT * FROM ride_reminder_settings WHERE company_id = ?").bind(user.companyId).first();
    const cur = settingsFrom(row);
    const next = { ...cur };
    const bool = (v) => v === true || v === 1 || v === "1" || v === "on";
    if (body.confirmOn !== undefined) next.confirmOn = bool(body.confirmOn);
    if (body.noReplyFlag !== undefined) next.noReplyFlag = bool(body.noReplyFlag);
    if (body.thanksOn !== undefined) next.thanksOn = bool(body.thanksOn);
    if (body.thanksReview !== undefined) next.thanksReview = bool(body.thanksReview);
    if (body.confirmHours !== undefined) {
      const n = Number(body.confirmHours);
      if (!Number.isInteger(n) || n < CONFIRM_HOURS.min || n > CONFIRM_HOURS.max) return d.fail(400, `Send the confirmation between ${CONFIRM_HOURS.min} and ${CONFIRM_HOURS.max} hours before pickup.`);
      next.confirmHours = n;
    }
    if (body.thanksDelayMin !== undefined) {
      const n = Number(body.thanksDelayMin);
      if (!Number.isInteger(n) || n < THANKS_DELAY.min || n > THANKS_DELAY.max) return d.fail(400, `Send the thank-you ${THANKS_DELAY.min} to ${THANKS_DELAY.max} minutes after the ride.`);
      next.thanksDelayMin = n;
    }
    if (body.confirmText !== undefined) {
      const text = typeof body.confirmText === "string" ? body.confirmText.trim() : "";
      const problem = text ? templateProblem(text, CONFIRM_FIELDS) : "";
      if (problem) return d.fail(400, "Confirmation text: " + problem);
      next.confirmText = text;
    }
    if (body.thanksText !== undefined) {
      const text = typeof body.thanksText === "string" ? body.thanksText.trim() : "";
      const problem = text ? templateProblem(text, THANKS_FIELDS) : "";
      if (problem) return d.fail(400, "Thank-you text: " + problem);
      next.thanksText = text;
    }
    if (body.preview === true) return d.json(await settingsPayload(env, user, request, next));
    const now = Date.now();
    // Turning a message on stamps the time, so rides that were already past their reminder time are not texted at that moment.
    const confirmEnabledAt = next.confirmOn && (!cur.confirmOn || !cur.confirmEnabledAt) ? now : cur.confirmEnabledAt;
    const thanksEnabledAt = next.thanksOn && (!cur.thanksOn || !cur.thanksEnabledAt) ? now : cur.thanksEnabledAt;
    await env.DB.prepare(
      `INSERT INTO ride_reminder_settings (company_id, confirm_on, confirm_hours, confirm_enabled_at, confirm_noreply_flag, confirm_text, thanks_on, thanks_delay_min, thanks_enabled_at, thanks_review, thanks_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id) DO UPDATE SET confirm_on = excluded.confirm_on, confirm_hours = excluded.confirm_hours, confirm_enabled_at = excluded.confirm_enabled_at,
         confirm_noreply_flag = excluded.confirm_noreply_flag, confirm_text = excluded.confirm_text, thanks_on = excluded.thanks_on, thanks_delay_min = excluded.thanks_delay_min,
         thanks_enabled_at = excluded.thanks_enabled_at, thanks_review = excluded.thanks_review, thanks_text = excluded.thanks_text, updated_at = excluded.updated_at`
    ).bind(user.companyId, next.confirmOn ? 1 : 0, next.confirmHours, confirmEnabledAt, next.noReplyFlag ? 1 : 0, next.confirmText, next.thanksOn ? 1 : 0, next.thanksDelayMin, thanksEnabledAt, next.thanksReview ? 1 : 0, next.thanksText, now).run();
    await d.writeAudit(env, user.userId, "reminders.settings", "company", user.companyId, { confirmOn: next.confirmOn, confirmHours: next.confirmHours, thanksOn: next.thanksOn, thanksDelayMin: next.thanksDelayMin, thanksReview: next.thanksReview, customConfirmText: !!next.confirmText, customThanksText: !!next.thanksText });
    return d.json(await settingsPayload(env, user, request, { ...next, confirmEnabledAt, thanksEnabledAt }));
  }

  // ---------- owner ride status ----------
  function stateOf(rr, ride, now) {
    if (!rr || rr.status !== "sent") return null;
    const pickupMs = wallToUnix(ride.pickup_date, ride.pickup_time, ZONE);
    const stale = rr.pickup_key && rr.pickup_key !== `${ride.pickup_date} ${ride.pickup_time}`;
    const base = { channel: rr.channel, sentAt: rr.sent_at, respondedAt: rr.responded_at || null, note: rr.response_note || "" };
    if (rr.response === "changed") return { ...base, state: "changed", label: "Change requested" };
    if (rr.response === "yes") return stale ? { ...base, state: "stale", label: "Time changed after confirmation" } : { ...base, state: "confirmed", label: "Confirmed" };
    if (noReplyDue(pickupMs, now)) return { ...base, state: "noreply", label: "No reply" };
    return { ...base, state: "awaiting", label: "Awaiting reply" };
  }

  /** Adds `row.confirmation` to ride rows for the owner. No-op until the migration is applied. */
  async function attach(env, companyId, rows) {
    const list = (rows || []).filter((r) => r && r.status === "scheduled");
    if (!list.length || !await schemaReady(env)) return;
    const byId = new Map();
    const ids = list.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const res = await env.DB.prepare(`SELECT ride_id, status, channel, sent_at, response, response_note, responded_at, pickup_key FROM ride_reminders WHERE company_id = ? AND kind = 'confirm' AND ride_id IN (${chunk.map(() => "?").join(",")})`).bind(companyId, ...chunk).all();
      for (const rr of res.results || []) byId.set(rr.ride_id, rr);
    }
    const now = Date.now();
    for (const r of list) {
      const s = stateOf(byId.get(r.id), r, now);
      if (s) r.confirmation = s;
    }
  }

  // ---------- public confirm page ----------
  async function byToken(env, token) {
    if (!TOKEN_RE.test(token) || !await schemaReady(env)) return null;
    const hash = await d.sha256Hex("rideconfirm:" + token);
    const row = await env.DB.prepare(
      `SELECT rr.id, rr.company_id, rr.ride_id, rr.response, rr.response_note, rr.pickup_key, rr.status AS rr_status,
              r.pickup_date, r.pickup_time, r.pickup, r.dropoff, r.status, r.approval, r.client_id, c.name AS client_name, co.status AS company_status
       FROM ride_reminders rr JOIN rides r ON r.id = rr.ride_id AND r.company_id = rr.company_id
       JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id JOIN companies co ON co.id = rr.company_id
       WHERE rr.token_hash = ? AND rr.kind = 'confirm'`
    ).bind(hash).first();
    if (!row || row.company_status === "suspended") return null;
    return row;
  }

  function pageState(row, now) {
    if (row.status === "cancelled" || row.approval === "declined") return "cancelled";
    if (row.status === "completed") return "past";
    const pickupMs = wallToUnix(row.pickup_date, row.pickup_time, ZONE);
    if (pickupMs === null || now > pickupMs + 3600e3) return "past";
    return "open";
  }

  async function publicGet(request, env, token) {
    if (!await d.rateLimitAllow(env, "confirm:" + await d.sha256Hex("confirm-ip:" + d.clientIp(request)), 15 * 60e3, 120)) return d.fail(429, "Please wait a few minutes and try again.");
    const row = await byToken(env, token);
    if (!row) return d.fail(404, "This link is not valid or has expired.");
    const biz = await businessInfo(env, row.company_id);
    const state = pageState(row, Date.now());
    return d.json({
      ok: true, state, business: biz.name, businessPhone: biz.phone, firstName: d.firstNameOf(row.client_name),
      date: dayLabel(row.pickup_date), dateLong: d.longDate(row.pickup_date), time: clock12(row.pickup_time), pickup: row.pickup, dropoff: row.dropoff,
      response: row.response || "", note: row.response_note || ""
    }, 200, { "cache-control": "no-store", "x-robots-tag": "noindex" });
  }

  async function publicAnswer(request, env, token) {
    if (!await d.rateLimitAllow(env, "confirm-save:" + await d.sha256Hex("confirm-ip:" + d.clientIp(request)), 15 * 60e3, 40)) return d.fail(429, "Please wait a few minutes and try again.");
    const row = await byToken(env, token);
    if (!row) return d.fail(404, "This link is not valid or has expired.");
    const body = await d.readPublicJson(request);
    if (d.isResponse(body)) return body;
    const answer = body.answer === "yes" || body.answer === "changed" ? body.answer : "";
    if (!answer) return d.fail(400, "Choose Yes or Something changed.");
    if (pageState(row, Date.now()) !== "open") return d.fail(409, "This ride is no longer open for a reply. Please contact the company directly.");
    const note = answer === "changed" ? String(typeof body.note === "string" ? body.note : "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, NOTE_MAX) : "";
    const now = Date.now();
    await env.DB.prepare("UPDATE ride_reminders SET response = ?, response_note = ?, responded_at = ?, pickup_key = ? WHERE id = ?").bind(answer, note, now, `${row.pickup_date} ${row.pickup_time}`, row.id).run();
    if (answer === "changed" && row.response !== "changed") {
      try { await d.notifyOwners(env, row.company_id, row.ride_id, "changed"); } catch (error) { console.log(JSON.stringify({ level: "warn", msg: "confirm alert", name: error instanceof Error ? error.name : "Error" })); }
    }
    return d.json({ ok: true, response: answer }, 200, { "cache-control": "no-store" });
  }

  async function publicOptOut(request, env, token) {
    if (!await d.rateLimitAllow(env, "confirm-save:" + await d.sha256Hex("confirm-ip:" + d.clientIp(request)), 15 * 60e3, 40)) return d.fail(429, "Please wait a few minutes and try again.");
    const row = await byToken(env, token);
    if (!row) return d.fail(404, "This link is not valid or has expired.");
    await env.DB.prepare("UPDATE clients SET reminders_optout_at = ? WHERE company_id = ? AND id = ? AND reminders_optout_at IS NULL").bind(Date.now(), row.company_id, row.client_id).run();
    return d.json({ ok: true }, 200, { "cache-control": "no-store" });
  }

  // ---------- sending ----------
  async function sendEmail(env, { from, to, replyTo, subject, text, key }, fetchImpl) {
    const base = /^http:\/\/127\.0\.0\.1:\d+$/.test(String(env.RESEND_API_BASE || "")) ? env.RESEND_API_BASE : "https://api.resend.com";
    try {
      const res = await (fetchImpl || fetch)(base + "/emails", {
        method: "POST",
        headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
        signal: AbortSignal.timeout(8000)
      });
      return res.ok ? { ok: true } : { ok: false, reason: "The email could not be sent." };
    } catch {
      return { ok: false, reason: "The email could not be sent." };
    }
  }

  async function sendText(env, company, ride, kind, to, message) {
    const now = Date.now();
    const msgId = crypto.randomUUID();
    const last4 = to.slice(-4);
    const sent = await d.sendBlandSms(env, to, message, `nudge-${ride.id}-${kind}`);
    if (!sent.ok) {
      await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, NULL, ?, ?, 'failed', ?, ?)")
        .bind(msgId, company.id, ride.id, kind, last4, sent.reason, now).run();
      return { ok: false, reason: sent.reason };
    }
    try {
      await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, provider_message_id, created_at) VALUES (?, ?, ?, NULL, ?, ?, 'sent', ?, ?)")
        .bind(msgId, company.id, ride.id, kind, last4, sent.messageId || null, now).run();
    } catch (error) {
      if (!(error instanceof Error && /UNIQUE/i.test(error.message))) throw error;
      return { ok: true };
    }
    if (company.stripe_customer_id && !d.stripeKeyProblem(env)) {
      try {
        await d.reportSmsUsage(env, company.stripe_customer_id, msgId, 1);
        await env.DB.prepare("UPDATE sms_messages SET meter_reported_at = ? WHERE id = ?").bind(Date.now(), msgId).run();
      } catch (error) {
        console.log(JSON.stringify({ level: "warn", msg: "sms meter", name: error instanceof Error ? error.name : "Error" }));
      }
    }
    return { ok: true };
  }

  // Which channel can reach this client? Text first (company texting add-on on, a valid number, client has not stopped
  // reminders); email only when there is no usable phone or the text channel is off for the company.
  function pickChannel(env, sms, mail, ride) {
    if (ride.reminders_optout_at) return { channel: "", why: "opted_out", permanent: true };
    const to = d.usCanadaE164(ride.client_phone || "");
    if (sms.ready && to) {
      if (d.recipientProblem(env, to)) return { channel: "", why: "test_mode", permanent: false };
      return { channel: "sms", to };
    }
    const email = String(ride.client_email || "").trim();
    if (mail.ready && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 254) return { channel: "email", to: email };
    return { channel: "", why: "no_channel", permanent: false };
  }

  async function claim(env, rr, ride, kind, channel, tokenHash, now) {
    if (!rr.rr_id) {
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO ride_reminders (id, company_id, ride_id, kind, status, channel, attempts, last_attempt_at, token_hash, pickup_key, created_at)
         VALUES (?, ?, ?, ?, 'sending', ?, 1, ?, ?, ?, ?)`
      ).bind(crypto.randomUUID(), ride.company_id, ride.id, kind, channel, now, tokenHash, `${ride.pickup_date} ${ride.pickup_time}`, now).run();
      return { id: null, won: !!(res.meta && res.meta.changes) };
    }
    const res = await env.DB.prepare(
      `UPDATE ride_reminders SET status = 'sending', channel = ?, attempts = attempts + 1, last_attempt_at = ?, token_hash = COALESCE(?, token_hash)
       WHERE id = ? AND attempts < ? AND ((status = 'failed' AND COALESCE(last_attempt_at, 0) <= ?) OR (status = 'sending' AND COALESCE(last_attempt_at, 0) <= ?))`
    ).bind(channel, now, tokenHash, rr.rr_id, MAX_ATTEMPTS, now - RETRY_AFTER_MS, now - SENDING_STALE_MS).run();
    return { id: rr.rr_id, won: !!(res.meta && res.meta.changes) };
  }

  async function finish(env, companyId, rideId, kind, ok, reason, now) {
    await env.DB.prepare(`UPDATE ride_reminders SET status = ?, reason = ?, sent_at = ? WHERE company_id = ? AND ride_id = ? AND kind = ?`)
      .bind(ok ? "sent" : "failed", ok ? "" : String(reason || "").slice(0, 120), ok ? now : null, companyId, rideId, kind).run();
  }

  async function skipRow(env, ride, kind, reason, now) {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO ride_reminders (id, company_id, ride_id, kind, status, channel, reason, attempts, created_at, pickup_key) VALUES (?, ?, ?, ?, 'skipped', '', ?, 0, ?, ?)`
    ).bind(crypto.randomUUID(), ride.company_id, ride.id, kind, String(reason).slice(0, 60), now, `${ride.pickup_date} ${ride.pickup_time}`).run();
  }

  const retryable = (rr, now) => !rr.rr_id || (rr.rr_status === "failed" && rr.attempts < MAX_ATTEMPTS && now - (rr.last_attempt_at || 0) >= RETRY_AFTER_MS)
    || (rr.rr_status === "sending" && rr.attempts < MAX_ATTEMPTS && now - (rr.last_attempt_at || 0) >= SENDING_STALE_MS);

  const RIDE_COLS = `r.id, r.company_id, r.client_id, r.pickup_date, r.pickup_time, r.pickup, r.created_at, r.status, r.approval, r.completed_at, r.picked_up_at,
    c.name AS client_name, c.phone AS client_phone, c.email AS client_email, c.reminders_optout_at,
    rr.id AS rr_id, rr.status AS rr_status, rr.attempts, rr.last_attempt_at`;

  /** Cron entry: confirmations, no-reply flags and thank-yous for every company that switched them on. Returns counts only. */
  async function run(env, nowMs, fetchImpl) {
    const out = { companies: 0, confirmSent: 0, thanksSent: 0, skipped: 0, failed: 0, flagged: 0 };
    if (!await schemaReady(env)) return { ...out, skipped: "schema" };
    const now = nowMs || Date.now();
    const cos = (await env.DB.prepare("SELECT * FROM ride_reminder_settings WHERE confirm_on = 1 OR thanks_on = 1 LIMIT 500").all()).results || [];
    const mail = emailConfig(env);
    const origin = originOf(env);
    let budget = MAX_PER_RUN;
    for (const row of cos) {
      if (budget <= 0) break;
      const s = settingsFrom(row);
      if (!await d.companyOpen(env, row.company_id)) continue;
      out.companies++;
      const sms = await smsStatus(env, row.company_id);
      if (!sms.company) continue;
      const biz = await businessInfo(env, row.company_id);
      const companyName = biz.name || sms.company.name;
      const replyTo = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(biz.email) ? biz.email : "";

      if (s.confirmOn) {
        const from = localDate(now - 864e5), to = localDate(now + 3 * 864e5);
        const rides = (await env.DB.prepare(
          `SELECT ${RIDE_COLS} FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
           LEFT JOIN ride_reminders rr ON rr.ride_id = r.id AND rr.kind = 'confirm'
           WHERE r.company_id = ? AND r.status = 'scheduled' AND COALESCE(r.approval, '') IN ('', 'none', 'approved') AND r.pickup_date >= ? AND r.pickup_date <= ?
             AND (rr.id IS NULL OR rr.status IN ('failed', 'sending')) ORDER BY r.pickup_date, r.pickup_time LIMIT 100`
        ).bind(row.company_id, from, to).all()).results || [];
        for (const ride of rides) {
          if (budget <= 0) break;
          if (!retryable(ride, now)) continue;
          const plan = planConfirmation({ pickupMs: wallToUnix(ride.pickup_date, ride.pickup_time, ZONE), createdMs: ride.created_at, enabledAtMs: s.confirmEnabledAt, hours: s.confirmHours, nowMs: now });
          if (plan.action === "wait") continue;
          if (plan.action === "skip") { await skipRow(env, ride, "confirm", plan.reason, now); out.skipped++; continue; }
          const pick = pickChannel(env, sms, mail, ride);
          if (!pick.channel) {
            if (pick.permanent) { await skipRow(env, ride, "confirm", pick.why, now); out.skipped++; }
            continue;
          }
          const token = d.randomToken();
          const tokenHash = await d.sha256Hex("rideconfirm:" + token);
          const won = await claim(env, ride, ride, "confirm", pick.channel, tokenHash, now);
          if (!won.won) continue;
          budget--;
          const message = confirmMessage({ template: s.confirmText, company: companyName, clientName: ride.client_name, date: ride.pickup_date, time: ride.pickup_time, pickup: ride.pickup, link: origin + "/c/" + token });
          let result;
          if (pick.channel === "sms") result = await sendText(env, sms.company, ride, "confirm", pick.to, message);
          else result = await sendEmail(env, { from: fromAddress(mail.from, companyName), to: pick.to, replyTo, subject: emailSubject("confirm", companyName), text: emailBody(message), key: `nudge-${ride.id}-confirm` }, fetchImpl);
          await finish(env, ride.company_id, ride.id, "confirm", result.ok, result.reason, Date.now());
          if (result.ok) out.confirmSent++; else out.failed++;
        }
        if (s.noReplyFlag) out.flagged += await flagNoReply(env, row.company_id, now);
      }

      if (s.thanksOn) {
        const rides = (await env.DB.prepare(
          `SELECT ${RIDE_COLS} FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
           LEFT JOIN ride_reminders rr ON rr.ride_id = r.id AND rr.kind = 'thanks'
           WHERE r.company_id = ? AND r.status = 'completed' AND r.completed_at IS NOT NULL AND r.picked_up_at IS NOT NULL AND COALESCE(r.approval, '') IN ('', 'none', 'approved')
             AND r.completed_at >= ? AND (rr.id IS NULL OR rr.status IN ('failed', 'sending')) ORDER BY r.completed_at LIMIT 100`
        ).bind(row.company_id, now - 40 * 3600e3).all()).results || [];
        for (const ride of rides) {
          if (budget <= 0) break;
          if (!retryable(ride, now)) continue;
          const plan = planThanks({ completedMs: ride.completed_at, enabledAtMs: s.thanksEnabledAt, delayMin: s.thanksDelayMin, nowMs: now });
          if (plan.action === "wait") continue;
          if (plan.action === "skip") { await skipRow(env, ride, "thanks", plan.reason, now); out.skipped++; continue; }
          const pick = pickChannel(env, sms, mail, ride);
          if (!pick.channel) {
            if (pick.permanent) { await skipRow(env, ride, "thanks", pick.why, now); out.skipped++; }
            continue;
          }
          const won = await claim(env, ride, ride, "thanks", pick.channel, null, now);
          if (!won.won) continue;
          budget--;
          // A review text the owner already sent by hand for this ride is not repeated inside the thank-you.
          const manual = await env.DB.prepare("SELECT id FROM sms_messages WHERE ride_id = ? AND kind = 'review' AND status = 'sent'").bind(ride.id).first();
          const message = thanksMessage({ template: s.thanksText, company: companyName, clientName: ride.client_name, reviewUrl: biz.reviewUrl, includeReview: s.thanksReview && !manual });
          let result;
          if (pick.channel === "sms") result = await sendText(env, sms.company, ride, "thanks", pick.to, message);
          else result = await sendEmail(env, { from: fromAddress(mail.from, companyName), to: pick.to, replyTo, subject: emailSubject("thanks", companyName), text: emailBody(message), key: `nudge-${ride.id}-thanks` }, fetchImpl);
          await finish(env, ride.company_id, ride.id, "thanks", result.ok, result.reason, Date.now());
          if (result.ok) out.thanksSent++; else out.failed++;
        }
      }
    }
    return out;
  }

  // "No reply" a few hours before pickup: one alert per ride to the owners who turned alerts on. The ride badge does not depend on it.
  async function flagNoReply(env, companyId, now) {
    const lo = localDate(now - 864e5), hi = localDate(now + 2 * 864e5);
    const rows = (await env.DB.prepare(
      `SELECT rr.id, r.id AS ride_id, r.pickup_date, r.pickup_time FROM ride_reminders rr JOIN rides r ON r.id = rr.ride_id AND r.company_id = rr.company_id
       WHERE rr.company_id = ? AND rr.kind = 'confirm' AND rr.status = 'sent' AND rr.response = '' AND rr.noreply_flagged_at IS NULL AND r.status = 'scheduled'
         AND r.pickup_date >= ? AND r.pickup_date <= ? LIMIT 50`
    ).bind(companyId, lo, hi).all()).results || [];
    let n = 0;
    for (const x of rows) {
      const pickupMs = wallToUnix(x.pickup_date, x.pickup_time, ZONE);
      if (pickupMs === null || pickupMs <= now || !noReplyDue(pickupMs, now)) continue;
      const res = await env.DB.prepare("UPDATE ride_reminders SET noreply_flagged_at = ? WHERE id = ? AND noreply_flagged_at IS NULL").bind(now, x.id).run();
      if (!(res.meta && res.meta.changes)) continue;
      n++;
      try { await d.notifyOwners(env, companyId, x.ride_id, "noreply"); } catch (error) { console.log(JSON.stringify({ level: "warn", msg: "noreply alert", name: error instanceof Error ? error.name : "Error" })); }
    }
    return n;
  }

  return { schemaReady, getSettings, putSettings, attach, publicGet, publicAnswer, publicOptOut, run, KIND_LABEL };
}
