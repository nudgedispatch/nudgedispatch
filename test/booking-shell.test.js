import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { applyBookingPageHtml, bookingShortName, escapeHtml } from "../app/booking-shell.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bookHtml = readFileSync(join(root, "app/book.html"), "utf8");
const bookJs = readFileSync(join(root, "app/client-book.txt"), "utf8");
const canvasJs = readFileSync(join(root, "app/client-book-canvas.txt"), "utf8");
const appCss = readFileSync(join(root, "app/app.css"), "utf8");
const bookSw = readFileSync(join(root, "app/client-book-sw.txt"), "utf8");

test("bookingShortName matches the manifest 12-character rule", () => {
  assert.equal(bookingShortName(""), "Book a ride");
  assert.equal(bookingShortName("  "), "Book a ride");
  assert.equal(bookingShortName("Bailey"), "Bailey");
  assert.equal(bookingShortName("Bailey Consulting"), "Bailey");
  assert.equal(bookingShortName("Iron Gate Transportation"), "Iron");
  assert.equal(bookingShortName("AB Super Long Company Name"), "AB Super Lon");
  assert.equal(bookingShortName("the operator"), "the operator");
});

test("escapeHtml encodes attribute and text characters", () => {
  assert.equal(escapeHtml(`Acme <Rides> & "Co'`), "Acme &lt;Rides&gt; &amp; &quot;Co&#39;");
  assert.equal(escapeHtml(""), "");
});

test("applyBookingPageHtml sets escaped title and short apple-mobile-web-app-title", () => {
  const html = applyBookingPageHtml(bookHtml, {
    jsSrc: "/book.js?v=test",
    companyName: `Acme <Rides> & "Co'`,
  });
  assert.match(html, /src="\/book\.js\?v=test"/);
  assert.match(html, /<title>Acme &lt;Rides&gt; &amp; &quot;Co&#39;<\/title>/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Acme">/);
  assert.doesNotMatch(html, /<title>Book a ride<\/title>/);
  assert.doesNotMatch(html, /content="Book a ride"/);
  assert.doesNotMatch(html, /<Rides>/);
  assert.doesNotMatch(html, /content="Acme <Rides>/);
});

test("applyBookingPageHtml short name is escaped when it contains markup", () => {
  const html = applyBookingPageHtml(bookHtml, { companyName: `<A&B> Cars And More` });
  assert.match(html, /<title>&lt;A&amp;B&gt; Cars And More<\/title>/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="&lt;A&amp;B&gt;">/);
});

test("applyBookingPageHtml keeps the default titles when no company name is given", () => {
  const html = applyBookingPageHtml(bookHtml, { jsSrc: "/book.js?v=test" });
  assert.match(html, /<title>Book a ride<\/title>/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Book a ride">/);
  assert.match(html, /src="\/book\.js\?v=test"/);
});

test("the booking page includes a CSP-safe install prompt and v9 service worker cache", () => {
  assert.match(bookHtml, /id="installBar"/);
  assert.match(bookHtml, /id="installApp"/);
  assert.match(bookHtml, />Install app</);
  assert.match(bookHtml, /Tap Share, then Add to Home Screen/);
  assert.doesNotMatch(bookHtml, /style="/);
  assert.doesNotMatch(bookHtml, /<script(?![^>]*src=)/);
  assert.match(bookJs, /beforeinstallprompt/);
  assert.match(bookJs, /display-mode: standalone/);
  assert.match(bookJs, /nudge-book-install-dismissed/);
  assert.match(bookJs, /setupInstallPrompt/);
  assert.match(bookJs, /document\.title = companyName/);
  assert.match(bookSw, /nudge-book-shell-v9/);
});

test("the booking page header has a hidden website link with a safe target", () => {
  assert.match(bookHtml, /id="coSite"/);
  assert.match(bookHtml, /id="coSite"[^>]*target="_blank"/);
  assert.match(bookHtml, /id="coSite"[^>]*rel="noopener noreferrer"/);
  assert.match(bookJs, /function setCompanyWebsite/);
  assert.match(bookJs, /setCompanyWebsite\(result\.data\.website\)/);
  assert.match(bookJs, /rel = "noopener noreferrer"/);
  assert.match(bookJs, /target = "_blank"/);
});

test("the booking page logo is wrapped in a website link that shares setCompanyWebsite", () => {
  assert.match(bookHtml, /<a id="coLogoLink" class="logolink"><img id="coLogo"/);
  assert.doesNotMatch(bookHtml, /id="coLogoLink"[^>]*href=/);
  assert.match(bookJs, /const logo = \$\("#coLogoLink"\)/);
  assert.match(bookJs, /aria-label", "Visit " \+ labelName \+ " website"/);
  assert.match(bookJs, /logo\.setAttribute\("tabindex", "-1"\)/);
  assert.match(bookJs, /logo\.removeAttribute\("href"\)/);
  assert.match(bookJs, /logo\.removeAttribute\("tabindex"\)/);
  assert.match(bookJs, /logo\.href = href/);
  assert.match(bookJs, /logo\.target = "_blank"/);
  assert.match(bookJs, /logo\.rel = "noopener noreferrer"/);
});

test("applyBookingPageHtml sets color-scheme to only light or only dark", () => {
  const dark = applyBookingPageHtml(bookHtml, {});
  assert.match(dark, /<meta name="color-scheme" content="only dark">/);
  const light = applyBookingPageHtml(bookHtml, { colorScheme: "only light" });
  assert.match(light, /<meta name="color-scheme" content="only light">/);
  assert.doesNotMatch(light, /content="only dark"/);
  const fallback = applyBookingPageHtml(bookHtml, { colorScheme: "light" });
  assert.match(fallback, /<meta name="color-scheme" content="only dark">/);
});

test("the booking canvas painter keeps filled buttons and chips gold under Samsung dark sites, CSP-safe", () => {
  // Candidates: filled buttons and chips on the booking page, any theme.
  assert.match(canvasJs, /body\.bookpage \.btn, body\.bookpage \.chip/);
  // The canvas is hidden from assistive tech and never takes pointer events.
  assert.match(canvasJs, /setAttribute\("aria-hidden", "true"\)/);
  assert.match(appCss, /body\.bookpage canvas\.gcv \{[^}]*pointer-events: none/);
  assert.match(appCss, /body\.bookpage canvas\.gcv \{[^}]*z-index: -1/);
  // Real text stays in the DOM, transparent; print and forced colors fall back to the CSS fill.
  assert.match(appCss, /\.gcv-on \{[^}]*-webkit-text-fill-color: transparent/);
  assert.match(appCss, /@media print, \(forced-colors: active\)/);
  // Redraws on resize, mutation (steps, selection, dynamic nodes) and DPR change.
  assert.match(canvasJs, /addEventListener\("resize"/);
  assert.match(canvasJs, /new MutationObserver/);
  assert.match(canvasJs, /new ResizeObserver/);
  assert.match(canvasJs, /devicePixelRatio/);
  // The page CSP is style-src 'self': no injected <style> and no style attributes via markup.
  assert.doesNotMatch(canvasJs, /createElement\(["']style["']\)/);
  assert.doesNotMatch(canvasJs, /setAttribute\(["']style["']/);
  assert.doesNotMatch(canvasJs, /innerHTML|insertAdjacentHTML|eval\(|new Function/);
});

test("canvas fills are opt-in per tenant: the meta is added only when asked, so other pages stay inert", () => {
  const off = applyBookingPageHtml(bookHtml, { jsSrc: "/book.js?v=t", companyName: "Other Cars" });
  assert.doesNotMatch(off, /nudge-canvas-fills/);
  const on = applyBookingPageHtml(bookHtml, { jsSrc: "/book.js?v=t", companyName: "Gold Standard Limo", canvasFills: true });
  assert.match(on, /<meta name="nudge-canvas-fills" content="1">/);
  assert.match(canvasJs, /meta\[name="nudge-canvas-fills"\]/);
});
