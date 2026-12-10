// Per-company analytics tag on that company's booking page (Dec 9, 2026). Pure helpers, no network.
// The owner saves ONE id: a Google Tag Manager container (GTM-XXXXXXX) or a Google Analytics 4 measurement id (G-XXXXXXXXXX).
// The booking page then loads a small same-origin script that adds the Google tag. Only the booking page of the company
// that saved the id gets it, and only Google's own hosts are added to that page's content security policy. Everything
// else (the owner app, receipts, location links, other companies' pages) keeps the strict policy.

const GTM_RE = /^GTM-[A-Z0-9]{4,10}$/;
const GA4_RE = /^G-[A-Z0-9]{6,12}$/;
export const ANALYTICS_HELP = "Enter a Google Tag Manager ID like GTM-ABC1234, or a Google Analytics 4 ID like G-ABC123XYZ0. Leave it blank to turn tracking off.";

// "" clears it. Anything else must be a GTM or GA4 id (letters and numbers only, so it can never carry markup).
export function readAnalyticsId(input) {
  if (input === null || input === undefined) return { id: "" };
  if (typeof input !== "string") return { error: ANALYTICS_HELP };
  const id = input.trim().toUpperCase();
  if (!id) return { id: "" };
  if (GTM_RE.test(id) || GA4_RE.test(id)) return { id };
  return { error: ANALYTICS_HELP };
}

// A stored value is trusted only if it still passes the same check.
export function storedAnalyticsId(value) {
  const r = readAnalyticsId(typeof value === "string" ? value : "");
  return r.error ? "" : r.id;
}

const GOOGLE_SCRIPT = "https://www.googletagmanager.com";
const GOOGLE_CONNECT = "https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com";
const GOOGLE_IMG = "https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com";

// Adds Google's hosts to a content security policy string (header or meta). Nothing inline is allowed.
export function allowAnalyticsCsp(csp) {
  return String(csp)
    .replace("img-src 'self' data:", "img-src 'self' data: " + GOOGLE_IMG)
    .replace("script-src 'self'", "script-src 'self' " + GOOGLE_SCRIPT)
    .replace("connect-src 'self'", "connect-src 'self' " + GOOGLE_CONNECT);
}

// The booking page HTML with the tag script added. Same-origin script, so no inline code is needed.
export function withAnalyticsHtml(html, id) {
  if (!id) return html;
  return allowAnalyticsCsp(String(html)).replace("</head>", '<script src="analytics.js" defer></script>\n</head>');
}

// The loader served at /book/<slug>/analytics.js. The id is validated again here, so it is safe inside the string.
export function analyticsLoaderJs(id) {
  const clean = storedAnalyticsId(id);
  if (!clean) return "";
  const src = GOOGLE_SCRIPT + (clean.startsWith("GTM-") ? "/gtm.js?id=" : "/gtag/js?id=") + clean;
  const start = clean.startsWith("GTM-")
    ? `window.dataLayer=window.dataLayer||[];window.dataLayer.push({"gtm.start":Date.now(),event:"gtm.js"});`
    : `window.dataLayer=window.dataLayer||[];function gtag(){window.dataLayer.push(arguments);}gtag("js",new Date());gtag("config",${JSON.stringify(clean)});`;
  return `(function(){${start}var s=document.createElement("script");s.async=true;s.src=${JSON.stringify(src)};document.head.appendChild(s);})();\n`;
}
