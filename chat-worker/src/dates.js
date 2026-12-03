// Deterministic date and time reading for the Nudge assisted-booking chat.
// Adapted from the Iron Gate chat helper (copied here; the Iron Gate repo is unchanged).
// The model's dates are never used: Llama read "next Monday" (said on Mon Nov 23) as Sun Nov 29 and
// "back Thursday" as Wed Dec 2 in the Nov 23 test. Everything here is plain code in America/New_York.

export const TZ = 'America/New_York';
const DAY = 864e5;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WD_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

// ---------- calendar helpers (UTC midnight stands for a New York calendar day) ----------
export function todayInNY(nowMs = Date.now()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  return p; // YYYY-MM-DD
}
export function nowMinutesInNY(nowMs = Date.now()) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(nowMs));
  const [h, m] = p.split(':').map(Number);
  return h * 60 + m;
}
const toUTC = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromUTC(toUTC(iso) + n * DAY);
export const weekdayOf = (iso) => new Date(toUTC(iso)).getUTCDay();
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / DAY);
export function isValidISO(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  return fromUTC(toUTC(iso)) === iso;
}
// Monday-start week id, so "next Friday" said on a Monday skips this week's Friday.
const mondayOf = (iso) => addDays(iso, -((weekdayOf(iso) + 6) % 7));
export function prettyDate(iso) {
  const d = new Date(toUTC(iso));
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}
export function prettyTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}

function weekdayIndex(word) {
  const w = word.toLowerCase().slice(0, 3);
  return WEEKDAYS.findIndex((x) => x.startsWith(w));
}
function monthIndex(word) {
  return MONTHS.indexOf(word.toLowerCase().slice(0, 3));
}
// Explicit month/day with no year: this year, or next year once the day has passed.
function monthDay(today, m, d, y) {
  const ty = Number(today.slice(0, 4));
  let year = y ? (y < 100 ? 2000 + y : y) : ty;
  let iso = `${year}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isValidISO(iso)) return null;
  if (!y && iso < today) {
    iso = `${year + 1}-${iso.slice(5)}`;
    if (!isValidISO(iso)) return null;
  }
  return iso;
}

// Resolve a weekday word. base = the day it is relative to (today, or the outbound date for a return).
// mode: 'this' (on/after base), 'next' (next calendar week when the soonest one is still this week),
// 'bare' (soonest strictly after base).
export function resolveWeekday(base, wd, mode, { strictAfterBase = true } = {}) {
  const baseWd = weekdayOf(base);
  let delta = (wd - baseWd + 7) % 7;
  if (mode === 'this') return { iso: addDays(base, delta), note: null };
  if (delta === 0 && strictAfterBase) delta = 7;
  let iso = addDays(base, delta);
  let note = null;
  if (mode === 'next' && mondayOf(iso) === mondayOf(base)) {
    const soon = iso;
    iso = addDays(iso, 7);
    note = `I read "next ${WEEKDAYS[wd][0].toUpperCase() + WEEKDAYS[wd].slice(1)}" as ${prettyDate(iso)}. If you meant ${prettyDate(soon)}, just tell me.`;
  }
  if (mode === 'bare' && delta === 7) {
    note = `I read ${WEEKDAYS[wd][0].toUpperCase() + WEEKDAYS[wd].slice(1)} as ${prettyDate(iso)}. If you meant today, just tell me.`;
  }
  return { iso, note };
}

// All date mentions in text, in order: [{ index, end, kind, iso?, weekday?, mode?, note? }]
// Weekday mentions keep {weekday, mode} so a return day can be resolved against the outbound date.
export function findDateMentions(text, today) {
  const t = String(text || '');
  const out = [];
  const taken = [];
  const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
  const add = (m, obj) => {
    const a = m.index, b = m.index + m[0].length;
    if (!free(a, b)) return;
    taken.push([a, b]);
    out.push({ index: a, end: b, text: m[0], ...obj });
  };
  let m;
  // Holiday names contain a weekday word (Black Friday, Cyber Monday) but are not a ride date.
  for (const r = /\bblack\s+friday\b|\bcyber\s+monday\b/gi; (m = r.exec(t));) {
    taken.push([m.index, m.index + m[0].length]);
  }
  // ISO
  for (const r = /\b(20\d{2})-(\d{2})-(\d{2})\b/g; (m = r.exec(t));) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    if (isValidISO(iso)) add(m, { kind: 'abs', iso });
  }
  // Month name + day (+ year)
  for (const r = new RegExp(`\\b${MON_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d{2}))?`, 'gi'); (m = r.exec(t));) {
    const iso = monthDay(today, monthIndex(m[1]), Number(m[2]), m[3] ? Number(m[3]) : 0);
    if (iso) add(m, { kind: 'abs', iso });
  }
  // Day + month name
  for (const r = new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}\\b(?:,?\\s+(20\\d{2}))?`, 'gi'); (m = r.exec(t));) {
    const iso = monthDay(today, monthIndex(m[2]), Number(m[1]), m[3] ? Number(m[3]) : 0);
    if (iso) add(m, { kind: 'abs', iso });
  }
  // m/d(/yy)
  for (const r = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g; (m = r.exec(t));) {
    const iso = monthDay(today, Number(m[1]) - 1, Number(m[2]), m[3] ? Number(m[3]) : 0);
    if (iso) add(m, { kind: 'abs', iso });
  }
  // Relative words
  for (const r = /\b(day after tomorrow)\b/gi; (m = r.exec(t));) add(m, { kind: 'abs', iso: addDays(today, 2) });
  for (const r = /\b(tomorrow|tmrw|tmr)\b/gi; (m = r.exec(t));) add(m, { kind: 'abs', iso: addDays(today, 1) });
  for (const r = /\b(today|tonight|this (?:morning|afternoon|evening))\b/gi; (m = r.exec(t));) add(m, { kind: 'abs', iso: today });
  for (const r = /\bin\s+(\d{1,2}|a|one|two|three|four|five|six|seven)\s+days?\b/gi; (m = r.exec(t));) {
    const words = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
    const n = words[m[1].toLowerCase()] ?? Number(m[1]);
    add(m, { kind: 'abs', iso: addDays(today, n) });
  }
  // "same day" (return only)
  for (const r = /\bsame day\b/gi; (m = r.exec(t));) add(m, { kind: 'same' });
  for (const r = /\b(next|following) day\b/gi; (m = r.exec(t));) add(m, { kind: 'nextday' });
  // Weekdays with optional this/next/coming
  for (const r = new RegExp(`\\b(?:(this|next|coming|this coming)\\s+)?${WD_RE}\\b`, 'gi'); (m = r.exec(t));) {
    const wd = weekdayIndex(m[2]);
    if (wd < 0) continue;
    // "sat" / "sun" / "wed" etc. inside other words are excluded by \b. "mar" for March is month only.
    const q = (m[1] || '').toLowerCase();
    const mode = q === 'next' ? 'next' : q.startsWith('this') || q === 'coming' ? 'this' : 'bare';
    add(m, { kind: 'weekday', weekday: wd, mode });
  }
  // "the 5th" (day of month alone)
  for (const r = /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/gi; (m = r.exec(t));) {
    const d = Number(m[1]);
    const ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7)) - 1;
    let iso = monthDay(today, tm, d, ty);
    if (!iso || iso < today) iso = tm === 11 ? monthDay(today, 0, d, ty + 1) : monthDay(today, tm + 1, d, ty);
    if (iso) add(m, { kind: 'abs', iso });
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

// Times: "6:30am", "7am", "9:15 pm", "noon", "midnight", "19:30". A bare "at 7" needs a day-part word.
export function findTimeMentions(text) {
  const t = String(text || '');
  const out = [];
  const taken = [];
  const add = (m, hh, mm) => {
    const a = m.index, b = m.index + m[0].length;
    if (taken.some(([x, y]) => a < y && b > x)) return;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return;
    taken.push([a, b]);
    out.push({ index: a, end: b, text: m[0], hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` });
  };
  let m;
  for (const r = /\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?|am|pm|a|p)(?![a-z])/gi; (m = r.exec(t));) {
    let h = Number(m[1]) % 12;
    const pm = /^p/i.test(m[3]);
    if (pm) h += 12;
    add(m, h, Number(m[2] || 0));
  }
  for (const r = /\b(noon|midday)\b/gi; (m = r.exec(t));) add(m, 12, 0);
  for (const r = /\bmidnight\b/gi; (m = r.exec(t));) add(m, 0, 0);
  for (const r = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g; (m = r.exec(t));) {
    // 24-hour only when no am/pm follows (handled above) and not part of a date like 11/23.
    const h = Number(m[1]);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 4);
    if (/^\s*(a|p)/i.test(after)) continue;
    // 1:00-11:59 with no am/pm: use a day-part word if any
    if (h >= 1 && h <= 11) {
      const ctx = t.slice(m.index, m.index + m[0].length + 24).toLowerCase();
      if (/\b(evening|night|tonight|afternoon)\b/.test(ctx)) { add(m, h + 12, Number(m[2])); continue; }
      if (/\bmorning\b/.test(ctx)) { add(m, h, Number(m[2])); continue; }
      if (h < 7 || h > 11) continue; // ambiguous; ask
    }
    add(m, h, Number(m[2]));
  }
  // "at 7 in the morning" / "at 8 tonight"
  for (const r = /\bat\s+(1[0-2]|[1-9])\s+(?:in the\s+)?(morning|evening|night|tonight|afternoon)\b/gi; (m = r.exec(t));) {
    const h = Number(m[1]) % 12 + (/morning/i.test(m[2]) ? 0 : 12);
    add(m, h, 0);
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

const RETURN_RE = /\b(back|return(?:ing)?|coming home|come home|head(?:ing)? home|fly(?:ing)? (?:back|home)|round[- ]?trip back)\b/i;

// Read the outbound and return date/time from one rider message.
// prev: { date, time, return_date, return_time } already known from earlier turns (validated).
// Returns { date, time, return_date, return_time, notes[], said: { date, time, return_date, return_time } }
export function resolveSchedule(text, { today, prev = {}, roundTrip = false } = {}) {
  const t = String(text || '');
  const notes = [];
  const said = {};
  const rm = RETURN_RE.exec(t);
  const cut = rm ? rm.index : Infinity;
  const dates = findDateMentions(t, today);
  const times = findTimeMentions(t);
  const outD = dates.filter((d) => d.index < cut && d.kind !== 'same' && d.kind !== 'nextday');
  let retD = dates.filter((d) => d.index >= cut);
  const outT = times.filter((x) => x.index < cut);
  let retT = times.filter((x) => x.index >= cut);
  // "Friday 7am and Sunday 5pm" on a round trip with no "back"/"return" word: second mention is the return.
  if (!rm && roundTrip && outD.length >= 2) { retD = [outD.pop()]; }
  if (!rm && roundTrip && outT.length >= 2 && retT.length === 0) { retT = [outT.pop()]; }

  let date = prev.date || null;
  if (outD.length) {
    const d = outD[0];
    if (d.kind === 'abs') date = d.iso;
    else { const r = resolveWeekday(today, d.weekday, d.mode); date = r.iso; if (r.note) notes.push(r.note); }
    said.date = true;
    if (outD.length > 1) notes.push(`You mentioned more than one day; I used ${prettyDate(date)}.`);
  }
  let time = prev.time || null;
  if (outT.length) { time = outT[0].hhmm; said.time = true; }

  let return_date = prev.return_date || null;
  if (retD.length) {
    const d = retD[0];
    if (d.kind === 'same') return_date = date;
    else if (d.kind === 'nextday') return_date = date ? addDays(date, 1) : null;
    else if (d.kind === 'abs') return_date = d.iso;
    else {
      // "back Thursday": the first Thursday after the outbound day (or after today if no outbound yet).
      const base = date || today;
      return_date = resolveWeekday(base, d.weekday, d.mode === 'this' ? 'bare' : d.mode).iso;
    }
    said.return_date = true;
  }
  let return_time = prev.return_time || null;
  if (retT.length) { return_time = retT[0].hhmm; said.return_time = true; }
  return { date, time, return_date, return_time, notes, said };
}

// Calendar checks. Returns { date, time, return_date, return_time, problems[] } with bad values nulled.
export function checkSchedule(s, { today, nowMin = 0, maxDaysAhead = 365 } = {}) {
  const r = { ...s };
  const problems = [];
  if (r.date && (!isValidISO(r.date) || r.date < today)) { problems.push('That pickup date has already passed. What date do you need?'); r.date = null; }
  else if (r.date && daysBetween(today, r.date) > maxDaysAhead) { problems.push('We book up to a year ahead. What date do you need?'); r.date = null; }
  if (r.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) r.time = null;
  if (r.date === today && r.time) {
    const [h, m] = r.time.split(':').map(Number);
    if (h * 60 + m < nowMin) { problems.push(`${prettyTime(r.time)} today has already passed. What time do you need?`); r.time = null; }
    else if (h * 60 + m < nowMin + 120) problems.push('Same-day rides under two hours out depend on availability; the operator will confirm.');
  }
  if (r.return_date && (!isValidISO(r.return_date) || (r.date && r.return_date < r.date) || r.return_date < today)) {
    problems.push('The return date is before the pickup date. When do you come back?');
    r.return_date = null;
  }
  if (r.return_date && r.date && r.return_date === r.date && r.time && r.return_time && r.return_time <= r.time) {
    problems.push('The return time is before the pickup time. What time do you come back?');
    r.return_time = null;
  }
  if (r.return_time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.return_time)) r.return_time = null;
  return { ...r, problems };
}
