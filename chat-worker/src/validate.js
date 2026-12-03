// Field rules for the Nudge assisted-booking chat. The model's output is untrusted: places must appear in the
// rider's own words, counts and flight numbers are read by code, dates come from dates.js, and the output keys
// are exactly the Nudge booking form's field names (app/book.html): tripType, hours, pickup, dropoff, stops,
// date, time, returnDate, returnTime, flight, passengers, luggage, vehicle, airportSide, notes.
export const MAX_STOPS = 5;
export const MAX_PASSENGERS = 14;
export const MAX_LUGGAGE = 30;
export const MAX_HOURS = 12;
const ADDR_MAX = 200;
const NOTES_MAX = 300;
const TRIPS = ['one-way', 'round-trip', 'hourly'];
export const OUT_KEYS = ['tripType', 'hours', 'airportSide', 'pickup', 'dropoff', 'stops', 'date', 'time', 'returnDate', 'returnTime', 'flight', 'passengers', 'luggage', 'vehicle', 'notes'];

const MONEY_RE = /\$\s?\d|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks|usd)\b/i;
const PRICE_ASK_RE = /\b(how much|price|prices|pricing|cost|costs|fare|fares|quote|rate|rates|estimate|charge)\b/i;
export const hasMoney = (s) => MONEY_RE.test(String(s || ''));
export const wantsPrice = (s) => PRICE_ASK_RE.test(String(s || ''));

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function cleanText(v, max = ADDR_MAX) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.;:]+|[\s,.;]+$/g, '').slice(0, max).trim();
  return t || null;
}
const inText = (v, text) => { const a = norm(v); return !!a && norm(text).includes(a); };

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const num = (w) => (/^\d+$/.test(w) ? Number(w) : WORDS[String(w).toLowerCase()]);
export function findPassengers(text) {
  const m = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(people|persons?|passengers?|pax|travell?ers?|adults?|guests?|riders?|of us)\b/i.exec(String(text || ''))
    || /\b(?:party|group) of (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(String(text || ''));
  return m ? num(m[1]) : null;
}
export function findBags(text) {
  const t = String(text || '');
  if (/\bno (bags|luggage|suitcases)\b/i.test(t)) return 0;
  const m = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(bags?|suitcases?|luggage|pieces(?: of luggage)?|carry[- ]?ons?|checked bags?)\b/i.exec(t);
  return m ? num(m[1]) : null;
}
// "DL412" typed in capitals, or "flight DL 412". Free text on the form, so this is only a helper.
export function findFlight(text) {
  const t = String(text || '');
  const a = /\bflight\s*(?:#|no\.?|number)?\s*([A-Za-z0-9]{2})\s?-?(\d{1,4})\b/i.exec(t);
  if (a && /[A-Za-z]/.test(a[1])) return (a[1] + a[2]).toUpperCase();
  const b = /\b([A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4})\b/.exec(t);
  return b ? b[1] + b[2] : null;
}

function findHours(text) {
  const m = /\b(\d{1,2}(?:\.\d)?)\s*(?:hours?|hrs?)\b/i.exec(String(text || ''));
  return m ? Math.round(Number(m[1]) * 2) / 2 : null;
}
function findNotes(text) {
  const m = /\bnotes?\s*:\s*(.+)$/i.exec(String(text || ''));
  return m ? cleanText(m[1], NOTES_MAX) : null;
}

// Airport on this company's page (booking_settings.airports). Side = which end is the airport.
function findAirport(text, tenant) {
  const t = String(text || '');
  for (const a of tenant.airports || []) {
    const hit = new RegExp('\\b' + a.code + '\\b', 'i').test(t) || (a.name && inText(a.name, t));
    if (!hit) continue;
    const code = a.code;
    const from = new RegExp('\\b(from|leaving|out of)\\s+(the\\s+)?(airport|' + code + ')\\b|\\b(land|lands|landing|arrive|arrives|arriving|arrival)\\b|\\bpick(?:ed)?\\s*(?:me\\s*)?up\\s+(?:at|from)\\s+(?:the\\s+)?(airport|' + code + ')\\b', 'i').test(t);
    const to = new RegExp('\\b(to|for)\\s+(the\\s+)?(airport|' + code + ')\\b|\\bdrop(?:\\s*me)?\\s*off\\s+at\\s+(the\\s+)?(airport|' + code + ')\\b|\\b(depart|departs|departing|departure|catch(?:ing)?)\\b', 'i').test(t);
    return { code, name: a.name, side: from && !to ? 'pickup' : to && !from ? 'dropoff' : '' };
  }
  return null;
}
const isAirportPlace = (v, tenant) => (tenant.airports || []).some((a) => norm(v) === norm(a.code) || (a.name && norm(v).includes(norm(a.name))));

// model: parsed model JSON (untrusted). text: latest rider message (contact details already removed or not needed).
// prev: validated fields so far. schedule: resolveSchedule + checkSchedule output (snake_case keys).
export function buildFields({ model = {}, text = '', prev = {}, schedule = {}, tenant = {} }) {
  const notes = [];
  const f = { ...prev };
  const said = (re) => re.test(text);

  // Trip type
  if (said(/\bround[- ]?trip\b|\band back\b|\bthere and back\b/i) || (schedule.said && (schedule.said.return_date || schedule.said.return_time))) f.tripType = 'round-trip';
  else if (said(/\bhourly\b|\bby the hour\b|\b\d{1,2}(?:\.\d)?\s*(?:hours?|hrs?)\b|\bas directed\b/i)) f.tripType = 'hourly';
  else if (said(/\bone[- ]?way\b/i)) f.tripType = 'one-way';

  // Places: must be in the rider's words (or already validated earlier).
  let pickup = cleanText(model.pickup);
  let dropoff = cleanText(model.dropoff);
  if (pickup && !inText(pickup, text)) pickup = null;
  if (dropoff && !inText(dropoff, text)) dropoff = null;
  const ap = findAirport(text, tenant);
  if (ap && ap.side) {
    f.airportSide = ap.side + ':' + ap.code;
    if (ap.side === 'pickup') { pickup = null; delete f.pickup; } else { dropoff = null; delete f.dropoff; }
  } else if (ap) {
    notes.push('I see the airport. Is that where you are picked up, or where you are dropped off?');
  }
  if (pickup && isAirportPlace(pickup, tenant)) pickup = null;
  if (dropoff && isAirportPlace(dropoff, tenant)) dropoff = null;
  if (pickup) f.pickup = pickup;
  if (dropoff) f.dropoff = dropoff;
  if (f.tripType === 'round-trip' && f.pickup && f.dropoff && norm(f.pickup) === norm(f.dropoff)) { delete f.dropoff; }

  // Stops
  if (Array.isArray(model.stops)) {
    const seen = new Set([norm(f.pickup), norm(f.dropoff)]);
    const stops = [];
    for (const s of model.stops) {
      const c = cleanText(s);
      if (!c || !inText(c, text) || seen.has(norm(c))) continue;
      seen.add(norm(c));
      stops.push(c);
    }
    if (stops.length > MAX_STOPS) notes.push(`I added the first ${MAX_STOPS} stops; put any others in the notes.`);
    if (stops.length) f.stops = stops.slice(0, MAX_STOPS);
  }

  // Vehicle (only when the page offers a choice)
  for (const v of tenant.vehicles || []) if (inText(v.name, text)) f.vehicle = v.id;

  // Hourly hours (steps of half an hour, vehicle minimum, 12 at most)
  if (f.tripType === 'hourly') {
    const h = findHours(text);
    const veh = (tenant.vehicles || []).find((v) => v.id === f.vehicle);
    const all = (tenant.vehicles || []).map((v) => v.minHours);
    const min = Math.max(1, veh ? veh.minHours : all.length ? Math.min(...all) : 1);
    if (h != null) {
      if (h < min) notes.push(`The minimum for hourly is ${min} hours. How many hours would you like?`);
      else if (h > MAX_HOURS) notes.push(`Hourly requests go up to ${MAX_HOURS} hours. Tell me how many hours, or add the details in the notes.`);
      else f.hours = h;
    }
  } else { delete f.hours; }

  // Counts and flight (code only)
  const pax = findPassengers(text);
  if (pax != null) { if (pax >= 1 && pax <= MAX_PASSENGERS) f.passengers = pax; else notes.push(`I can fill in 1 to ${MAX_PASSENGERS} passengers. For a bigger group, add it to the notes.`); }
  const bags = findBags(text);
  if (bags != null) { if (bags >= 0 && bags <= MAX_LUGGAGE) f.luggage = bags; else notes.push(`Luggage can be 0 to ${MAX_LUGGAGE}.`); }
  const flight = findFlight(text);
  if (flight) f.flight = flight;
  const n = findNotes(text);
  if (n) f.notes = n;

  if (!f.tripType && (f.pickup || f.dropoff)) f.tripType = 'one-way';

  // Dates and times from code
  const map = { date: 'date', time: 'time', returnDate: 'return_date', returnTime: 'return_time' };
  for (const [k, s] of Object.entries(map)) if (schedule[s] !== undefined) f[k] = schedule[s];
  if (f.tripType !== 'round-trip') { delete f.returnDate; delete f.returnTime; }
  for (const k of Object.keys(f)) if (f[k] == null) delete f[k];

  const missing = [];
  const airportSide = f.airportSide ? f.airportSide.split(':')[0] : '';
  if (!f.tripType && !f.pickup && !f.dropoff && !f.airportSide) missing.push('trip');
  else {
    if (!f.pickup && airportSide !== 'pickup') missing.push('pickup');
    if (f.tripType !== 'hourly' && !f.dropoff && airportSide !== 'dropoff') missing.push('dropoff');
    if (f.tripType === 'hourly' && !f.hours) missing.push('hours');
    if (!f.date) missing.push('date');
    if (!f.time) missing.push('time');
    if (!f.passengers) missing.push('passengers');
    if (f.tripType === 'round-trip') { if (!f.returnDate) missing.push('returnDate'); if (!f.returnTime) missing.push('returnTime'); }
  }
  return { fields: f, notes, missing };
}

export function sanitizeState(s) {
  const out = {};
  if (!s || typeof s !== 'object') return out;
  const str = (k, ok) => { if (typeof s[k] === 'string' && ok(s[k])) out[k] = s[k]; };
  str('tripType', (v) => TRIPS.includes(v));
  for (const k of ['pickup', 'dropoff']) str(k, (v) => cleanText(v) === v);
  str('notes', (v) => cleanText(v, NOTES_MAX) === v);
  str('airportSide', (v) => /^(pickup|dropoff):[A-Z]{3,4}$/.test(v));
  str('date', (v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
  str('returnDate', (v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
  str('time', (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
  str('returnTime', (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v));
  str('flight', (v) => /^[A-Z0-9]{2}\d{1,4}$/.test(v));
  str('vehicle', (v) => /^[A-Za-z0-9_-]{1,40}$/.test(v));
  if (typeof s.hours === 'number' && s.hours >= 1 && s.hours <= MAX_HOURS && s.hours * 2 === Math.round(s.hours * 2)) out.hours = s.hours;
  if (Number.isInteger(s.passengers) && s.passengers >= 1 && s.passengers <= MAX_PASSENGERS) out.passengers = s.passengers;
  if (Number.isInteger(s.luggage) && s.luggage >= 0 && s.luggage <= MAX_LUGGAGE) out.luggage = s.luggage;
  if (Array.isArray(s.stops)) { const st = s.stops.filter((x) => typeof x === 'string' && cleanText(x) === x).slice(0, MAX_STOPS); if (st.length) out.stops = st; }
  return out;
}

export function outFields(f) {
  const o = {};
  for (const k of OUT_KEYS) if (f[k] !== undefined && f[k] !== null && !(Array.isArray(f[k]) && !f[k].length)) o[k] = f[k];
  return o;
}
