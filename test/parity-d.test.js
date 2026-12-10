// Iron Gate parity, batch D (Dec 10, 2026): pure checks for invoice extra charges, QR, PDF, texts.
import assert from "node:assert/strict";
import test from "node:test";
import { readAddons, storedAddons, addonTotalCents, addonTextLines, qrSvgOf, invoiceLinkMessage, reviewMessage, readReviewUrl, buildInvoicePdf } from "../app/invoice-extras.js";

const money = (c) => "$" + (c / 100).toFixed(2);

test("extra charges: parsing, totals, limits", () => {
  assert.deepEqual(readAddons(undefined), { addons: [], totalCents: 0 });
  assert.deepEqual(readAddons([]), { addons: [], totalCents: 0 });
  const ok = readAddons([{ label: " Wait time ", qty: "3", unit: "$20" }, { label: "Late night", unit: "20.5" }, { label: "", unit: "" }]);
  assert.deepEqual(ok.addons, [{ label: "Wait time", qty: 3, unitCents: 2000 }, { label: "Late night", qty: 1, unitCents: 2050 }]);
  assert.equal(ok.totalCents, 6000 + 2050);
  assert.equal(addonTotalCents(ok.addons), ok.totalCents);
  assert.match(readAddons([{ label: "x", unit: "abc" }]).error, /amount in dollars/);
  assert.match(readAddons([{ label: "", unit: "5" }]).error, /Name each/);
  assert.match(readAddons([{ label: "x", unit: "-5" }]).error, /amount in dollars/);
  assert.match(readAddons([{ label: "x", unit: "5", qty: 0 }]).error, /whole quantity/);
  assert.match(readAddons([{ label: "x", unit: "5", qty: 1.5 }]).error, /whole quantity/);
  assert.match(readAddons([{ label: "x", unit: "5001" }]).error, /over \$5,000/);
  assert.match(readAddons("nope").error, /list/);
  assert.match(readAddons(Array.from({ length: 9 }, (_, i) => ({ label: "L" + i, unit: "1" }))).error, /up to 8/);
  assert.equal(readAddons([{ label: "Zero", unit: "0" }]).addons.length, 0, "a $0 line is dropped");
  assert.equal(readAddons([{ label: "A".repeat(200), unit: "1" }]).addons[0].label.length, 60);
  // Stored shape is read defensively.
  assert.deepEqual(storedAddons({ addons: [{ label: "Hi", qty: 2, unitCents: 500 }, { label: "bad", qty: 0, unitCents: 5 }, null] }), [{ label: "Hi", qty: 2, unitCents: 500 }]);
  assert.deepEqual(storedAddons({}), []);
  assert.deepEqual(addonTextLines([{ label: "Wait time", qty: 3, unitCents: 2000 }, { label: "Holiday", qty: 1, unitCents: 2500 }], 3, money), ["3. Wait time (3 x $20.00)    $60.00", "4. Holiday    $25.00"]);
});

test("Cash App QR is a plain SVG built on the server", () => {
  const svg = qrSvgOf("https://cash.app/$testcash/145.50");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.length > 500 && svg.includes("<path"));
  assert.ok(!/<script|href=|onload/i.test(svg));
});

test("texts: company prefix, STOP line, link; review link must be https", () => {
  const inv = invoiceLinkMessage({ company: "Gate Limo", clientName: "Avery Cole", number: "G-12", amount: "$145.00", url: "https://x.test/r/abc" });
  assert.equal(inv, "Gate Limo: Hi Avery, invoice G-12 for $145.00 is ready. Details and receipt: https://x.test/r/abc Reply STOP to opt out.");
  const rev = reviewMessage({ company: "", clientName: "", url: "https://g.page/r/x" });
  assert.match(rev, /^Your car service: Hi there,/);
  assert.match(rev, /Reply STOP to opt out\.$/);
  assert.deepEqual(readReviewUrl(""), { url: "" });
  assert.equal(readReviewUrl("https://g.page/r/CabC/review").url, "https://g.page/r/CabC/review");
  for (const bad of ["http://g.page/r/x", "javascript:alert(1)", "https://user:pw@g.page/x", "g.page/r/x", "https://nodot", "https://a.b/ x", "https://a.b/\"x"]) assert.ok(readReviewUrl(bad).error, bad);
});

test("PDF: a valid single-file PDF with the charges, a QR and page breaks", () => {
  const doc = {
    business: "Gate Limo (Atlanta)", contact: "1 Main St | 404 | a@b.test", number: "G-12", issued: "Thu, Dec 10, 2026", total: "$185.00",
    billTo: ["Avery Cole", "", "avery@example.test"],
    trip: [["When", "Thu, Dec 10, 2026, 9:30 AM"], ["Pickup", "Caf\u00e9 \u201cOne\u201d (north)"], ["Drop-off", "ATL Airport"]],
    items: [["Car service", "$145.00"], ["Wait time (2 x $20.00)", "$40.00"]],
    payLines: ["Cash App: $testcash https://cash.app/$testcash/185.00"], notes: ["Due on receipt.", "Price does not include gratuity."],
    qr: { text: "https://cash.app/$testcash/185.00", caption: "Scan to pay with Cash App" }
  };
  const bytes = buildInvoicePdf(doc);
  const text = Buffer.from(bytes).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n") && text.trimEnd().endsWith("%%EOF"));
  assert.match(text, /\/Count 1/);
  assert.ok(text.includes("(Amount due: $185.00)") && text.includes("(Wait time \\(2 x $20.00\\))"), "text is escaped, not dropped");
  assert.ok(text.includes("Caf\\351"), "latin-1 letters are escaped to octal");
  assert.ok(!text.includes("\u201c"), "no raw non-latin1 characters");
  // The xref table points at the right objects.
  const startxref = Number(/startxref\n(\d+)\n/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), "xref");
  const count = Number(/xref\n0 (\d+)\n/.exec(text)[1]);
  const entries = text.slice(startxref).split("\n").filter((l) => /^\d{10} 00000 n $/.test(l));
  assert.equal(entries.length, count - 1);
  entries.forEach((entry, i) => assert.equal(text.slice(Number(entry.slice(0, 10)), Number(entry.slice(0, 10)) + String(i + 1).length + 6), `${i + 1} 0 obj`));
  // Long invoices flow onto more pages and stay valid.
  const long = buildInvoicePdf({ ...doc, items: Array.from({ length: 80 }, (_, i) => ["Line " + i, "$1.00"]) });
  const longText = Buffer.from(long).toString("latin1");
  assert.ok(Number(/\/Count (\d+)/.exec(longText)[1]) >= 2);
});
