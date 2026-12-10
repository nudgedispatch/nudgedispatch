// Iron Gate parity, batch D (Dec 10, 2026): invoice extra charges, server PDF, texted invoice link, review request text.
// Pure functions. Nothing here touches PayPal, the database, or the network.
import { encodeQrMatrix } from "./invoice-qr.js";

export const ADDON_MAX_LINES = 8;
export const ADDON_MAX_QTY = 99;
export const ADDON_MAX_UNIT_CENTS = 500000;
export const ADDON_MAX_TOTAL_CENTS = 5000000;
export const ADDON_LABEL_MAX = 60;

function clean(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function dollarsToCents(value) {
  const text = String(value ?? "").replace(/[$,\s]/g, "");
  if (!text || !/^\d{0,7}(\.\d{0,2})?$/.test(text) || text === ".") return null;
  return Math.round(Number(text) * 100);
}

// body.addons: [{ label, qty, unit }]. unit is dollars. Rows with no label and no price are ignored.
// Returns { addons: [{ label, qty, unitCents }], totalCents } or { error }.
export function readAddons(raw) {
  if (raw === undefined || raw === null || raw === "") return { addons: [], totalCents: 0 };
  if (!Array.isArray(raw)) return { error: "Extra charges must be a list." };
  if (raw.length > ADDON_MAX_LINES * 2) return { error: `Add up to ${ADDON_MAX_LINES} extra charges.` };
  const addons = [];
  let totalCents = 0;
  for (const row of raw) {
    if (!row || typeof row !== "object") return { error: "Each extra charge needs a name and an amount." };
    const label = clean(row.label, ADDON_LABEL_MAX);
    const unitBlank = row.unit === undefined || row.unit === null || String(row.unit).trim() === "";
    if (!label && unitBlank) continue;
    if (!label) return { error: "Name each extra charge (for example Wait time)." };
    const unitCents = dollarsToCents(row.unit);
    if (unitCents === null) return { error: `Enter an amount in dollars for "${label}".` };
    if (unitCents > ADDON_MAX_UNIT_CENTS) return { error: `"${label}" is over $5,000 each. Check the amount.` };
    const qtyRaw = row.qty === undefined || row.qty === null || String(row.qty).trim() === "" ? 1 : Number(row.qty);
    if (!Number.isInteger(qtyRaw) || qtyRaw < 1 || qtyRaw > ADDON_MAX_QTY) return { error: `"${label}" needs a whole quantity from 1 to ${ADDON_MAX_QTY}.` };
    if (unitCents === 0) continue;
    addons.push({ label, qty: qtyRaw, unitCents });
    totalCents += qtyRaw * unitCents;
  }
  if (addons.length > ADDON_MAX_LINES) return { error: `Add up to ${ADDON_MAX_LINES} extra charges.` };
  if (totalCents > ADDON_MAX_TOTAL_CENTS) return { error: "The extra charges add up to more than $50,000. Check the amounts." };
  return { addons, totalCents };
}

// Stored in invoices.trip_json. Reads defensively: older invoices have none.
export function storedAddons(trip) {
  const list = trip && Array.isArray(trip.addons) ? trip.addons : [];
  const out = [];
  for (const a of list) {
    const qty = Number(a && a.qty);
    const unitCents = Number(a && a.unitCents);
    if (!Number.isInteger(qty) || !Number.isInteger(unitCents) || qty < 1 || unitCents < 1) continue;
    out.push({ label: clean(a.label, ADDON_LABEL_MAX), qty, unitCents });
  }
  return out;
}

export function addonTotalCents(addons) {
  return (addons || []).reduce((sum, a) => sum + a.qty * a.unitCents, 0);
}

// Plain-text lines for the invoice snapshot, numbered from `first`.
export function addonTextLines(addons, first, money) {
  return (addons || []).map((a, i) => {
    const detail = a.qty > 1 ? ` (${a.qty} x ${money(a.unitCents)})` : "";
    return `${first + i}. ${a.label}${detail}    ${money(a.qty * a.unitCents)}`;
  });
}

// ---- Cash App QR (server drawn, the rider scans it to pay the invoice amount) ----

export function qrSvgOf(text) {
  const { size, dark } = encodeQrMatrix(text);
  const border = 2;
  const full = size + border * 2;
  let path = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (dark[y][x]) path += "M" + (x + border) + "," + (y + border) + "h1v1h-1z";
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + full + " " + full + '" shape-rendering="crispEdges" role="img"><rect width="' + full + '" height="' + full + '" fill="#ffffff"/><path d="' + path + '" fill="#000000"/></svg>';
}

// ---- Texts. Always sent by an owner's tap, never on a timer. Same shape as the other Nudge texts (company prefix, STOP). ----
function firstName(name) {
  return String(name || "").trim().split(/\s+/)[0] || "there";
}
function prefix(company) {
  return String(company || "").trim().slice(0, 60) || "Your car service";
}
export function invoiceLinkMessage({ company, clientName, number, amount, url }) {
  return `${prefix(company)}: Hi ${firstName(clientName)}, invoice ${String(number || "").slice(0, 30)} for ${amount} is ready. Details and receipt: ${url} Reply STOP to opt out.`;
}
export function reviewMessage({ company, clientName, url }) {
  return `${prefix(company)}: Hi ${firstName(clientName)}, thanks for riding with us. If you have a minute, a review helps a lot: ${url} Reply STOP to opt out.`;
}
// A review link must be a plain https URL; anything else is rejected, not rewritten.
export function readReviewUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return { url: "" };
  if (text.length > 300 || /[\s<>"'\\]/.test(text)) return { error: "Enter the review link as one web address, like https://g.page/r/..." };
  let parsed;
  try { parsed = new URL(text); } catch { return { error: "Enter the review link as one web address, like https://g.page/r/..." }; }
  if (parsed.protocol !== "https:" || !parsed.hostname.includes(".") || parsed.username || parsed.password) return { error: "The review link must start with https://" };
  return { url: parsed.toString() };
}

// ---- Invoice PDF: one self-contained file, Helvetica, text and vector shapes only. ----
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;

function pdfText(value) {
  let out = "";
  for (const ch of String(value ?? "")) {
    const code = ch.codePointAt(0);
    if (ch === "\\" || ch === "(" || ch === ")") out += "\\" + ch;
    else if (code === 0x2019 || code === 0x2018) out += "'";
    else if (code === 0x201c || code === 0x201d) out += '"';
    else if (code === 0x2013 || code === 0x2014) out += "-";
    else if (code === 0x00b7) out += "\\267";
    else if (code < 32) out += " ";
    else if (code < 127) out += ch;
    else if (code < 256) out += "\\" + code.toString(8).padStart(3, "0");
    else out += "?";
  }
  return out;
}

function wrap(text, maxChars) {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (let word of words) {
    while (word.length > maxChars) {
      if (line) { lines.push(line); line = ""; }
      lines.push(word.slice(0, maxChars));
      word = word.slice(maxChars);
    }
    if (!line) line = word;
    else if ((line + " " + word).length <= maxChars) line += " " + word;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

// doc: { business, contact, number, issued, due, total, billTo: [lines], trip: [[label, value]], items: [[label, amount]],
//        payLines: [string], notes: [string], qr: { text, caption } | null }
export function buildInvoicePdf(doc) {
  const pages = [[]];
  let y = PAGE_H - MARGIN;
  const put = (s) => pages[pages.length - 1].push(s);
  const need = (h) => {
    if (y - h < MARGIN) { pages.push([]); y = PAGE_H - MARGIN; }
  };
  const text = (x, size, value, bold = false) => {
    put(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y.toFixed(1)} Td (${pdfText(value)}) Tj ET`);
  };
  const rightText = (rightX, size, value, bold = false) => {
    const w = String(value).length * size * 0.52;
    put(`BT /${bold ? "F2" : "F1"} ${size} Tf ${(rightX - w).toFixed(1)} ${y.toFixed(1)} Td (${pdfText(value)}) Tj ET`);
  };
  const rule = () => { put(`0.8 w 0.75 G ${MARGIN} ${y.toFixed(1)} m ${PAGE_W - MARGIN} ${y.toFixed(1)} l S`); };

  text(MARGIN, 20, "INVOICE", true); y -= 22;
  text(MARGIN, 12, doc.business || "", true); y -= 15;
  for (const line of wrap(doc.contact || "", 88)) { if (line) { text(MARGIN, 9, line); y -= 12; } }
  y -= 6; rule(); y -= 18;
  text(MARGIN, 11, "Invoice #: " + doc.number, true); y -= 14;
  text(MARGIN, 10, "Issued: " + doc.issued); y -= 13;
  text(MARGIN, 10, "Due: " + (doc.due || "on receipt")); y -= 17;
  text(MARGIN, 14, "Amount due: " + doc.total, true); y -= 22;
  text(MARGIN, 10, "Bill to", true); y -= 13;
  for (const line of doc.billTo || []) { if (line) { text(MARGIN, 10, line); y -= 13; } }
  y -= 8; rule(); y -= 16;
  text(MARGIN, 10, "Trip", true); y -= 14;
  for (const [label, value] of doc.trip || []) {
    const lines = wrap(value, 76);
    need(lines.length * 13);
    text(MARGIN, 9, label, true);
    for (const l of lines) { text(MARGIN + 92, 10, l); y -= 13; }
  }
  y -= 6; rule(); y -= 16;
  need(40);
  text(MARGIN, 10, "Charges", true); y -= 14;
  for (const [label, amount] of doc.items || []) {
    const lines = wrap(label, 62);
    need(lines.length * 13 + 4);
    const startY = y;
    for (const l of lines) { text(MARGIN, 10, l); y -= 13; }
    const keep = y;
    y = startY; rightText(PAGE_W - MARGIN, 10, amount); y = keep;
  }
  need(26);
  rule(); y -= 15;
  text(MARGIN, 11, "Total", true);
  const keepY = y; rightText(PAGE_W - MARGIN, 11, doc.total, true); y = keepY - 20;
  if ((doc.payLines || []).length || doc.qr) {
    need(40);
    text(MARGIN, 10, "Pay with", true); y -= 14;
    for (const line of doc.payLines || []) {
      const lines = wrap(line, 88);
      need(lines.length * 12);
      for (const l of lines) { text(MARGIN, 9, l); y -= 12; }
    }
    if (doc.qr && doc.qr.text) {
      const qr = encodeQrMatrix(doc.qr.text);
      const quiet = 2;
      const cells = qr.size + quiet * 2;
      const scale = 3;
      const side = cells * scale;
      need(side + 24);
      y -= 4;
      const left = MARGIN, bottom = y - side;
      put(`1 g ${left} ${bottom.toFixed(1)} ${side} ${side} re f 0 g`);
      for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) {
        if (qr.dark[r][c]) put(`${left + (c + quiet) * scale} ${(y - (r + quiet + 1) * scale).toFixed(1)} ${scale} ${scale} re f`);
      }
      y = bottom - 12;
      text(MARGIN, 9, doc.qr.caption || "Scan to pay"); y -= 14;
    }
  }
  y -= 4;
  for (const note of doc.notes || []) {
    const lines = wrap(note, 92);
    need(lines.length * 12 + 4);
    for (const l of lines) { text(MARGIN, 9, l); y -= 12; }
    y -= 3;
  }

  // Assemble: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then one page + one content stream each.
  const objects = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  const kids = [];
  pages.forEach((ops, i) => {
    const pageId = 5 + i * 2;
    const streamId = pageId + 1;
    const stream = ops.join("\n");
    kids.push(`${pageId} 0 R`);
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R >>`;
    objects[streamId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += String(offsets[id]).padStart(10, "0") + " 00000 n \n";
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}
