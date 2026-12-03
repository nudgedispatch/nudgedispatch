// nudge-chat: multi-tenant assisted-booking chat for Nudge booking pages (Workers AI, Llama 3.3 70B fp8-fast).
// POST /api/chat { slug, message, history?, state?, turn?, expect?, contact_have? } ->
//   { ok, reply, fields, missing, notes, contact?, wants_price, price }
// The model only reads the rider's words and chats. Code decides every field, resolves dates in America/New_York,
// never returns a price, and never submits a booking: the rider reviews the form and sends it themselves.
// A company is served only while its public booking payload says assisted booking is on (paid and enabled).
import { extractContact, sanitizeHave, redactContact } from './contact.js';
import { MODEL, systemPrompt, RESPONSE_SCHEMA, parseModelJSON } from './prompt.js';
import { todayInNY, nowMinutesInNY, resolveSchedule, checkSchedule, prettyDate, prettyTime } from './dates.js';
import { buildFields, sanitizeState, outFields, hasMoney, wantsPrice } from './validate.js';
import { loadTenant } from './tenant.js';

export const LIMITS = { bodyBytes: 8000, messageChars: 500, historyItems: 4, maxTokens: 350, aiTimeoutMs: 15000 };
const DEFAULT_ORIGINS = 'https://app.nudgedispatch.com';
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };

function allowed(env) {
  return String(env.ALLOWED_ORIGINS ?? DEFAULT_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
}
function corsFor(origin) {
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin' };
}
function json(data, status, extra) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC, ...(extra || {}) } });
}
async function sha8(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d).slice(0, 8), (x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- limits ----------
// Burst: per-IP rate-limit binding (every request). Daily caps (KV, best effort) count only requests that call the
// model: per IP, per company, and one Nudge-wide cap sized to leave Iron Gate's reserved Workers AI allowance alone
// (Workers AI free tier is 10,000 neurons/day for the whole account; Iron Gate's chat is capped at 150 messages/day).
const memHits = new Map();
export async function burstLimited(env, ip, nowMs) {
  const key = await sha8(ip || 'anon');
  if (env.CHAT_RL && typeof env.CHAT_RL.limit === 'function') {
    const { success } = await env.CHAT_RL.limit({ key });
    return success ? null : 'burst';
  }
  const k = key + ':' + Math.floor(nowMs / 60000);
  const n = (memHits.get(k) || 0) + 1;
  memHits.set(k, n);
  if (memHits.size > 5000) memHits.clear();
  return n > Number(env.BURST_PER_MIN || 8) ? 'burst' : null;
}
export async function dailyLimited(env, ip, slug, today) {
  if (!env.CHAT_KV) return null;
  const ipKey = await sha8(ip || 'anon');
  const keys = { ip: `ip:${today}:${ipKey}`, slug: `slug:${today}:${slug}`, day: `day:${today}` };
  const caps = { ip: Number(env.IP_DAILY_CAP || 25), slug: Number(env.SLUG_DAILY_CAP || 60), day: Number(env.DAILY_CAP || 120) };
  const [a, b, c] = await Promise.all([env.CHAT_KV.get(keys.ip), env.CHAT_KV.get(keys.slug), env.CHAT_KV.get(keys.day)]);
  const n = { ip: Number(a || 0), slug: Number(b || 0), day: Number(c || 0) };
  if (n.ip >= caps.ip) return 'ip-day';
  if (n.slug >= caps.slug) return 'slug-day';
  if (n.day >= caps.day) return 'day';
  const ttl = { expirationTtl: 172800 };
  await Promise.all(['ip', 'slug', 'day'].map((k) => env.CHAT_KV.put(keys[k], String(n[k] + 1), ttl)));
  return null;
}

// ---------- reply ----------
const ASK = {
  trip: 'Where are you headed, and where should we pick you up?',
  pickup: 'What’s the pickup address?',
  dropoff: 'Where are you going? A street address or place is perfect.',
  hours: 'How many hours do you need the car (in half-hour steps)?',
  date: 'What date do you need the ride?',
  time: 'What time should we pick you up?',
  passengers: 'How many passengers?',
  returnDate: 'What day is the return ride?',
  returnTime: 'What time is the return pickup?',
  name: 'Your trip details are in the form. What name should the request be under?',
  phone: 'What’s the best mobile number to reach you?',
};
const TRIP_WORDS = { 'one-way': 'One way', 'round-trip': 'Round trip', hourly: 'Hourly' };
export function summary(f, only) {
  const bits = [];
  const has = (k) => !only || only.includes(k);
  if (f.tripType && has('tripType')) bits.push(TRIP_WORDS[f.tripType]);
  if (f.hours && has('hours')) bits.push(`${f.hours} hours`);
  if (f.pickup && has('pickup')) bits.push(`Pickup: ${f.pickup}`);
  if (f.stops && f.stops.length && has('stops')) bits.push(`Stops: ${f.stops.join('; ')}`);
  if (f.dropoff && has('dropoff')) bits.push(`Drop-off: ${f.dropoff}`);
  if (f.airportSide && has('airportSide')) bits.push(`Airport ${f.airportSide.split(':')[0]}: ${f.airportSide.split(':')[1]}`);
  if (f.date && has('date')) bits.push(`Date: ${prettyDate(f.date)}`);
  if (f.time && has('time')) bits.push(`Pickup time: ${prettyTime(f.time)}`);
  if (f.returnDate && has('returnDate')) bits.push(`Return: ${prettyDate(f.returnDate)}${f.returnTime ? ' ' + prettyTime(f.returnTime) : ''}`);
  else if (f.returnTime && has('returnTime')) bits.push(`Return time: ${prettyTime(f.returnTime)}`);
  if (f.flight && has('flight')) bits.push(`Flight: ${f.flight}`);
  if (f.passengers && has('passengers')) bits.push(`${f.passengers} passenger${f.passengers === 1 ? '' : 's'}`);
  if (f.luggage != null && has('luggage')) bits.push(`${f.luggage} bag${f.luggage === 1 ? '' : 's'}`);
  return bits.join('; ');
}
export function priceLine(tenant) {
  if (tenant.quotesOn) return 'I can’t quote prices in chat. Your estimate appears in the form once the pickup and drop-off are filled in; the operator confirms the final fare when they approve.';
  return `I can’t quote prices in chat. ${tenant.name} confirms your fare after you send the request.`;
}
// Model lead sentence: kept only if it is short, plain, and carries no digit, money or booking claim.
function leadFrom(msg) {
  const t = String(msg || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 140 || /\d|\$|\b(booked|confirmed|price|fare|cost|quote|dollar)/i.test(t)) return '';
  return /[.!?]$/.test(t) ? t : t + '.';
}
function compose({ tenant, modelMessage, fields, notes, missing, wants, filledCount, changed, firstTurn, contact }) {
  const parts = [];
  const lead = leadFrom(modelMessage);
  const added = Object.keys(contact).filter((k) => contact[k]);
  if (lead || !added.length) parts.push(lead || (filledCount ? (firstTurn ? 'Thanks, I’ve added that to the form.' : 'Got it, I’ve added that to the form.') : (firstTurn ? 'Happy to help with your ride.' : 'Got it.')));
  if (filledCount) {
    const sum = summary(fields, changed && changed.length ? changed : null);
    if (sum) parts.push((changed && changed.length ? 'Updated: ' : 'Filled in: ') + sum + '.');
  }
  if (added.length) parts.push(`Thanks${contact.name ? ', ' + contact.name.split(' ')[0] : ''}. I added your ${[contact.name && 'name', contact.phone && 'mobile number', contact.email && 'email'].filter(Boolean).join(' and ')} to the form.`);
  for (const n of notes) parts.push(n);
  if (wants) parts.push(priceLine(tenant));
  if (missing.length) parts.push(ASK[missing[0]] || '');
  else parts.push('That’s everything. Please review the form, then tap Continue and Review request and send it yourself. I don’t send the request; you do.');
  const text = parts.filter(Boolean).join(' ');
  return hasMoney(text) ? text.replace(/\$\s?[\d,.]+|\b\d[\d,]*(\.\d+)?\s?(dollars?|bucks|usd)\b/gi, '[price removed]') : text;
}

// ---------- AI call ----------
export async function callModel(env, today, tenant, prompt, aiRun) {
  if (!aiRun && !(env.AI && typeof env.AI.run === 'function')) return { parsed: null, ms: 0, usage: null, ok: false, error: 'no-ai' };
  const run = aiRun || ((m, i) => env.AI.run(m, i));
  const input = {
    messages: [{ role: 'system', content: systemPrompt(today, tenant) }, { role: 'user', content: prompt }],
    max_tokens: LIMITS.maxTokens,
    temperature: 0,
    response_format: { type: 'json_schema', json_schema: RESPONSE_SCHEMA },
  };
  const t0 = Date.now();
  let timer;
  try {
    const out = await Promise.race([run(env.MODEL || MODEL, input), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), LIMITS.aiTimeoutMs); })]);
    clearTimeout(timer);
    const raw = out && (out.response !== undefined ? out.response : out.result?.response);
    return { parsed: parseModelJSON(raw), ms: Date.now() - t0, usage: out && out.usage ? out.usage : null, ok: true };
  } catch (e) {
    clearTimeout(timer);
    return { parsed: null, ms: Date.now() - t0, usage: null, ok: false, error: (e && e.message) || 'error' };
  }
}

export async function handleChat(req, env, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const origin = req.headers.get('Origin') || '';
  const okOrigin = origin && allowed(env).includes(origin);
  const ch = okOrigin ? corsFor(origin) : {};
  if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: { ...ch, ...SEC } });
  if (req.method !== 'POST') return json({ ok: false, error: 'Not found' }, 404, ch);
  if (!okOrigin) return json({ ok: false, error: 'forbidden' }, 403);
  if (!/^application\/json\b/i.test(req.headers.get('Content-Type') || '')) return json({ ok: false, error: 'Bad request' }, 415, ch);
  const raw = await req.text();
  if (raw.length > LIMITS.bodyBytes) return json({ ok: false, error: 'Message too long' }, 413, ch);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: false, error: 'Bad request' }, 400, ch); }
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'Bad request' }, 400, ch);
  const message = typeof body.message === 'string' ? body.message.replace(/\s+/g, ' ').trim() : '';
  if (!message) return json({ ok: false, error: 'Type a message' }, 400, ch);
  if (message.length > LIMITS.messageChars) return json({ ok: false, error: `Please keep messages under ${LIMITS.messageChars} characters.` }, 413, ch);

  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (await burstLimited(env, ip, nowMs)) return json({ ok: false, error: 'You’re sending messages quickly. Please wait a minute and try again.', limited: 'burst' }, 429, ch);

  // Entitlement on every request: the company must have assisted booking paid and on right now.
  const tenant = await loadTenant(env, typeof body.slug === 'string' ? body.slug : '', nowMs);
  if (!tenant.ok) return json({ ok: false, error: 'The booking assistant isn’t available. Please use the form.', unavailable: tenant.reason }, 403, ch);

  const history = (Array.isArray(body.history) ? body.history : []).filter((h) => typeof h === 'string').map((h) => h.slice(0, LIMITS.messageChars)).slice(-LIMITS.historyItems);
  const prev = sanitizeState(body.state);
  const turnIn = Number.isInteger(body.turn) && body.turn >= 0 && body.turn < 1000 ? body.turn : 0;
  const priorReplies = Math.max(turnIn, history.length, Object.keys(prev).length ? 1 : 0);
  const firstTurn = priorReplies === 0;
  const have = sanitizeHave(body.contact_have);
  const expect = ['name', 'last_name', 'phone', 'email'].includes(body.expect) ? body.expect : null;
  // Contact details are parsed here, in code. They are removed from anything the model sees, and a contact-only turn skips the model.
  const cx = extractContact(message, expect);
  const skipModel = Object.keys(prev).length > 0 && (cx.contactOnly || (expect && cx.notes.length > 0));

  const today = opts.today || todayInNY(nowMs);
  if (!skipModel) {
    const limited = await dailyLimited(env, ip, tenant.slug, today);
    if (limited) return json({ ok: false, error: 'The booking assistant is resting for today. Please use the form; it works the same.', limited }, 429, ch);
  }

  const safeMessage = redactContact(message);
  const prompt = [
    Object.keys(prev).length ? `Already known (JSON): ${JSON.stringify(prev)}` : '',
    history.length ? `Earlier rider messages:\n${history.map((h) => '- ' + redactContact(h)).join('\n')}` : '',
    `Prior assistant replies: ${priorReplies}`,
    `Latest rider message:\n${safeMessage}`,
  ].filter(Boolean).join('\n\n');
  const ai = skipModel ? { ok: true, parsed: {}, ms: 0, skipped: true } : await callModel(env, today, tenant, prompt, opts.aiRun);
  const model = ai.parsed || {};

  const roundTrip = prev.tripType === 'round-trip' || /\bround[- ]?trip\b|\band back\b/i.test(message);
  const sched = resolveSchedule(safeMessage, { today, prev: { date: prev.date, time: prev.time, return_date: prev.returnDate, return_time: prev.returnTime }, roundTrip });
  const checked = checkSchedule(sched, { today, nowMin: nowMinutesInNY(nowMs) });
  const built = buildFields({ model, text: safeMessage, prev, schedule: { ...checked, said: sched.said }, tenant });
  const fields = outFields(built.fields);

  // Contact: name + phone are needed for the form; email is optional and never asked for.
  const contact = {};
  if (cx.contact.first_name) contact.name = [cx.contact.first_name, cx.contact.last_name].filter(Boolean).join(' ');
  if (cx.contact.phone) contact.phone = cx.contact.phone;
  if (cx.contact.email) contact.email = cx.contact.email;
  const needContact = [];
  if (!have.first_name && !contact.name) needContact.push('name');
  if (!have.phone && !contact.phone) needContact.push('phone');
  const missing = built.missing.length ? built.missing : needContact;
  const notes = [...sched.notes, ...checked.problems, ...built.notes, ...cx.notes];
  const wants = wantsPrice(message);
  const changedKeys = Object.keys(fields).filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(prev[k]));
  const filledCount = changedKeys.length;
  const contactCount = Object.keys(contact).length;
  if (!ai.ok && !filledCount && !contactCount) notes.unshift('Sorry, I couldn’t read that just now. You can keep typing here or use the form below.');
  const reply = compose({ tenant, modelMessage: model.assistant_message, fields, notes, missing, wants, filledCount, changed: Object.keys(prev).length ? changedKeys : null, firstTurn, contact });
  // Log shape only: never the rider's words, addresses, or contact details.
  console.log(JSON.stringify({ msg: 'chat', slug: tenant.slug, ai_ok: ai.ok, ai_ms: ai.ms, tokens: ai.usage ? ai.usage.total_tokens : null, filled: filledCount, contact_items: contactCount, model_skipped: !!ai.skipped, missing: missing.length, wants }));
  return json({ ok: true, reply, fields, missing, notes, contact: contactCount ? contact : undefined, wants_price: wants, price: wants ? { quotes: tenant.quotesOn, message: priceLine(tenant) } : null, ai: { ok: ai.ok, ms: ai.ms } }, 200, ch);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/chat') {
      try { return await handleChat(req, env); } catch (e) {
        console.log(JSON.stringify({ level: 'error', msg: 'chat', name: (e && e.name) || 'Error' }));
        const origin = req.headers.get('Origin') || '';
        return json({ ok: false, error: 'The booking assistant hit a snag. Please use the form.' }, 500, origin && allowed(env).includes(origin) ? corsFor(origin) : {});
      }
    }
    if (url.pathname === '/health') return json({ ok: true, model: env.MODEL || MODEL });
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain', ...SEC } });
    return json({ ok: false, error: 'Not found' }, 404);
  },
};
