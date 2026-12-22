import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mapsDirectionsUrl, appleMapsDirectionsUrl, cleanMapsAddress } from "../app/trip-log.js";

// iPhone navigation links (Dec 22, 2026): Gold Standard Limo reported that "Navigate to pickup" on iPhone
// opened Google Maps without the route. Google links now carry travelmode + dir_action=navigate, and
// iPhone/iPad get Apple Maps (same-window handoff) with Google Maps as a second button.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(join(root, "app/client-app.txt"), "utf8");
const worker = fs.readFileSync(join(root, "app/index.js"), "utf8");
const G = "&travelmode=driving&dir_action=navigate";

function slice(src, from, to) {
  const a = src.indexOf(from);
  assert.ok(a >= 0, "found " + from);
  const b = src.indexOf(to, a);
  assert.ok(b > a, "found " + to);
  return src.slice(a, b);
}

test("trip-log Google Maps link starts the driving route", () => {
  assert.equal(mapsDirectionsUrl("5 Elm St, Atlanta"), "https://www.google.com/maps/dir/?api=1&destination=5%20Elm%20St%2C%20Atlanta" + G);
});

test("addresses are trimmed and newlines/extra spaces collapse to single spaces", () => {
  assert.equal(cleanMapsAddress("  5 Elm St,\n Atlanta \t GA  "), "5 Elm St, Atlanta GA");
  assert.equal(mapsDirectionsUrl("\n5 Elm St,\r\n  Atlanta"), mapsDirectionsUrl("5 Elm St, Atlanta"));
  assert.equal(appleMapsDirectionsUrl("\n5 Elm St,\r\n  Atlanta"), appleMapsDirectionsUrl("5 Elm St, Atlanta"));
});

test("Apple Maps link uses daddr + driving dirflg", () => {
  assert.equal(appleMapsDirectionsUrl("5 Elm St, Atlanta"), "https://maps.apple.com/?daddr=5%20Elm%20St%2C%20Atlanta&dirflg=d");
  assert.equal(appleMapsDirectionsUrl("Airport", ["Office", "Gym"]), "https://maps.apple.com/?daddr=Office+to:Gym+to:Airport&dirflg=d");
});

// The Worker's own builders live in the bundle (app/index.js); run just those functions.
const workerFns = (() => {
  const src = slice(worker, "function cleanMapsAddress(value)", "function rideSchedule(ride)");
  const ctx = { __name: (t) => t };
  vm.createContext(ctx);
  vm.runInContext(src + "\nthis.g = mapsDirectionsUrl; this.a = appleMapsDirectionsUrl;", ctx);
  return ctx;
})();

test("worker schedule.nav Google link has travelmode + dir_action, with and without stops", () => {
  assert.equal(workerFns.g("Hotel"), "https://www.google.com/maps/dir/?api=1&destination=Hotel" + G);
  assert.equal(workerFns.g("Airport", ["Office", "Gym"]), "https://www.google.com/maps/dir/?api=1&destination=Airport&waypoints=" + encodeURIComponent("Office|Gym") + G);
  assert.equal(workerFns.g("  Hotel\n Lobby "), "https://www.google.com/maps/dir/?api=1&destination=Hotel%20Lobby" + G);
});

test("worker schedule.nav Apple link, with and without stops", () => {
  assert.equal(workerFns.a("Hotel"), "https://maps.apple.com/?daddr=Hotel&dirflg=d");
  assert.equal(workerFns.a("Airport", ["Office", "Gym"]), "https://maps.apple.com/?daddr=Office+to:Gym+to:Airport&dirflg=d");
  assert.match(worker, /nav: navAddress \? \{ label: navLabel, url: mapsDirectionsUrl\(navAddress, stops\), appleUrl: appleMapsDirectionsUrl\(navAddress, stops\) \} : null/);
});

const IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 15; SM-S931U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

function clientEnv(navigator, extra = {}) {
  const sandbox = {
    navigator,
    esc: (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    ...extra,
  };
  vm.createContext(sandbox);
  vm.runInContext(slice(client, "function shouldAutoOpenMaps(step, undo)", "function stepContactNote(nextStep, smsInfo)")
    + "\nthis.isIos = isIos; this.navButtonsHtml = navButtonsHtml; this.stopNavHtml = stopNavHtml; this.openMapsWhenStepSaved = openMapsWhenStepSaved;", sandbox);
  return sandbox;
}

const nav = {
  label: "Navigate to pickup",
  url: "https://www.google.com/maps/dir/?api=1&destination=Hotel" + G,
  appleUrl: "https://maps.apple.com/?daddr=Hotel&dirflg=d",
};

test("isIos detects iPhone, iPad and iPadOS desktop UA, not Android", () => {
  assert.equal(clientEnv({ userAgent: IOS_UA, platform: "iPhone", maxTouchPoints: 5 }).isIos(), true);
  assert.equal(clientEnv({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", platform: "iPad" }).isIos(), true);
  assert.equal(clientEnv({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", platform: "MacIntel", maxTouchPoints: 5 }).isIos(), true);
  assert.equal(clientEnv({ userAgent: ANDROID_UA, platform: "Linux armv8l", maxTouchPoints: 5 }).isIos(), false);
  assert.equal(clientEnv({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", platform: "MacIntel", maxTouchPoints: 0 }).isIos(), false);
});

test("Android/desktop keep one Google Maps navigate button in a new tab", () => {
  const c = clientEnv({ userAgent: ANDROID_UA, platform: "Linux armv8l" });
  const html = c.navButtonsHtml(nav);
  assert.match(html, /id="maps" href="https:\/\/www\.google\.com\/maps\/dir\/\?api=1&amp;destination=Hotel&amp;travelmode=driving&amp;dir_action=navigate" target="_blank" rel="noopener">Navigate to pickup</);
  assert.doesNotMatch(html, /maps-google|apple/);
  assert.equal(c.navButtonsHtml(null), "");
  assert.match(c.stopNavHtml({ url: nav.url, appleUrl: nav.appleUrl }), /google\.com.*target="_blank".*>Navigate</);
});

test("iPhone shows Apple Maps as the main button (same window) plus a Google Maps button", () => {
  const c = clientEnv({ userAgent: IOS_UA, platform: "iPhone", maxTouchPoints: 5 });
  const html = c.navButtonsHtml(nav);
  assert.match(html, /id="maps" href="https:\/\/maps\.apple\.com\/\?daddr=Hotel&amp;dirflg=d">Navigate to pickup</);
  assert.match(html, /id="maps-google" href="https:\/\/www\.google\.com\/maps\/dir\/[^"]*dir_action=navigate" target="_blank" rel="noopener">Google Maps</);
  const stop = c.stopNavHtml({ url: nav.url, appleUrl: nav.appleUrl });
  assert.match(stop, /maps\.apple\.com.*Navigate \(Apple Maps\)/);
  assert.match(stop, /id=|google\.com/);
  // Older API responses without appleUrl fall back to the Google button.
  assert.match(c.navButtonsHtml({ label: "Navigate to pickup", url: nav.url }), /id="maps" href="https:\/\/www\.google\.com/);
});

function fakeWindow(ios) {
  const opened = [];
  const location = { href: "https://app.nudgedispatch.com/#/rides/1" };
  const window = {
    open(url) {
      const w = { closed: false, location: url, close() { this.closed = true; } };
      opened.push(w);
      return w;
    },
  };
  return { opened, location, window };
}

test("auto-open after a step: iPhone goes straight to Apple Maps, no blank tab", () => {
  const f = fakeWindow(true);
  const c = clientEnv({ userAgent: IOS_UA, platform: "iPhone", maxTouchPoints: 5 }, { window: f.window, location: f.location });
  const maps = c.openMapsWhenStepSaved("En route");
  assert.equal(f.opened.length, 0, "no about:blank tab on iOS");
  maps.go(nav.url, nav.appleUrl);
  assert.equal(f.location.href, nav.appleUrl);
  assert.equal(f.opened.length, 0);
});

test("auto-open after a step: Android still uses the pre-opened tab with the Google link", () => {
  const f = fakeWindow(false);
  const c = clientEnv({ userAgent: ANDROID_UA, platform: "Linux armv8l" }, { window: f.window, location: f.location });
  const maps = c.openMapsWhenStepSaved("Picked up");
  assert.equal(f.opened.length, 1);
  assert.equal(f.opened[0].location, "about:blank");
  maps.go(nav.url, nav.appleUrl);
  assert.equal(f.opened[0].location, nav.url);
  assert.equal(f.location.href, "https://app.nudgedispatch.com/#/rides/1");
});

test("both step handlers pass appleUrl to the maps opener", () => {
  assert.equal((client.match(/maps\.go\(nav && nav\.url, nav && nav\.appleUrl\)/g) || []).length, 2);
});
