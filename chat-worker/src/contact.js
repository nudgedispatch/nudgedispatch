// Contact step (name, mobile, email), parsed in code. Adapted from the Iron Gate chat helper (copied; Iron Gate unchanged).
// Contact step (name, mobile, email), parsed in code. Contact details are returned to the page only:
// never logged, never stored in KV, never put in `fields`/state (the page tells us which ones it has).
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const EMAILISH_RE = /\S+@\S*/;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const NOT_NAMES = /^(yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|hi|hello|hey|done|correct|right|that'?s it|nothing|none|skip)$/i;
const NAME_WORD = "[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*";
const NAME_RE = new RegExp(`^${NAME_WORD}(?:\\s+${NAME_WORD}){0,3}$`);
const NAME_INTRO_RE = new RegExp(`\\b(?:my name is|my name's|name is|name's|call me)\\s+(${NAME_WORD}(?:\\s+${NAME_WORD}){0,3})`, 'i');
// "I'm X" / "this is X" only count as a name when the chat just asked for it.
const SOFT_INTRO_RE = new RegExp(`^(?:this is|it'?s|i'?m|i am)\\s+(${NAME_WORD}(?:\\s+${NAME_WORD}){0,3})$`, 'i');
const NOT_NAME_START = /^(going|heading|flying|landing|leaving|coming|traveling|travelling|looking|at|in|from|to|on|back|here|not|just|still|ready|good|fine|done)\b/i;
const TRIP_WORDS = /\b(atl|airport|terminal|flight|passengers?|people|bags?|luggage|pick ?up|drop ?off|tomorrow|today|am|pm|round|trip|way|street|st|ave|road|rd|north|south|international|delta|united|american)\b/i;

export function normalizePhone(s) {
  const m = PHONE_RE.exec(String(s || ''));
  if (!m) return null;
  let d = m[0].replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10 || /^[01]/.test(d) || /^\d{3}[01]/.test(d)) return null;
  return d;
}
export function normalizeEmail(s) {
  const m = EMAIL_RE.exec(String(s || ''));
  if (!m) return null;
  const e = m[0].toLowerCase();
  return e.length <= 120 && !/\.\./.test(e) ? e : null;
}
function cleanName(raw) {
  const words = String(raw).replace(/[.,!]+$/, '').trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (!words.length || NOT_NAMES.test(words.join(' ')) || TRIP_WORDS.test(words.join(' '))) return null;
  const cap = (w) => (w === w.toLowerCase() || w === w.toUpperCase() ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w);
  const ws = words.map(cap);
  return { first_name: ws[0].slice(0, 60), last_name: ws.length > 1 ? ws.slice(1).join(' ').slice(0, 60) : null };
}
// expect: the contact item the chat just asked for ('name' | 'last_name' | 'phone' | 'email' | null)
export function extractContact(text, expect) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const out = {}, notes = [];
  const email = normalizeEmail(t);
  if (email) out.email = email;
  else if (expect === 'email' && EMAILISH_RE.test(t)) notes.push('That email doesn’t look complete. Could you type it again, like name@example.com?');
  let rest = t.replace(EMAIL_RE, ' ');
  const phone = normalizePhone(rest);
  if (phone) { out.phone = phone; rest = rest.replace(PHONE_RE, ' '); }
  else if (expect === 'phone' && /\d{3,}/.test(rest) && !email) notes.push('That number doesn’t look like a US mobile. Please send all 10 digits, like 404-555-0123.');
  rest = rest.replace(/\b(my )?(e-?mail|phone|cell|mobile|number)( is|:)?\b/gi, ' ').replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  const asked = expect === 'name' || expect === 'last_name';
  const intro = NAME_INTRO_RE.exec(rest) || (asked ? SOFT_INTRO_RE.exec(rest) : null);
  let name = null;
  if (intro && !NOT_NAME_START.test(intro[1])) name = cleanName(intro[1]);
  else if (!intro && asked && NAME_RE.test(rest) && !NOT_NAME_START.test(rest)) name = cleanName(rest);
  if (name) {
    if (expect === 'last_name' && !name.last_name) { out.last_name = name.first_name; }
    else { out.first_name = name.first_name; if (name.last_name) out.last_name = name.last_name; }
  }
  return { contact: out, notes, contactOnly: Object.keys(out).length > 0 && !TRIP_WORDS.test(rest.replace(NAME_INTRO_RE, '')) };
}
// Which contact item is next, from what the page already has (booleans only) plus this turn.
export function contactMissing(have, got) {
  const h = { ...(have || {}) };
  for (const k of ['first_name', 'last_name', 'phone', 'email']) if (got && got[k]) h[k] = true;
  const missing = [];
  if (!h.first_name) missing.push('name');
  else if (!h.last_name) missing.push('last_name');
  if (!h.phone) missing.push('phone');
  if (!h.email) missing.push('email');
  return missing;
}
export function sanitizeHave(v) {
  const o = {};
  if (v && typeof v === 'object') for (const k of ['first_name', 'last_name', 'phone', 'email']) if (v[k] === true) o[k] = true;
  return o;
}

// Remove contact details from text before it can reach the model: emails, phone numbers and "my name is X".
export function redactContact(text) {
  return String(text || '')
    .replace(new RegExp(EMAIL_RE.source, 'gi'), '[contact]')
    .replace(new RegExp(PHONE_RE.source, 'g'), '[contact]')
    .replace(new RegExp(NAME_INTRO_RE.source, 'gi'), '[contact]')
    .replace(/\s+/g, ' ')
    .trim();
}
