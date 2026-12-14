import assert from "node:assert/strict";
import test from "node:test";
import { lookupPoint, bestSuggestion, IG_MAPS_AUTOCOMPLETE, IG_MAPS_DETAILS } from "../app/geocode.js";

const res = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockFetch({ google, suggestions, details }) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    calls.push(u.split("?")[0]);
    if (u.startsWith("https://maps.googleapis.com/maps/api/geocode")) return typeof google === "function" ? google() : res(google);
    if (u === IG_MAPS_AUTOCOMPLETE) return res({ ok: true, suggestions });
    if (u === IG_MAPS_DETAILS) return res(details);
    throw new Error("unexpected url");
  };
  f.calls = calls;
  return f;
}

test("geocode: Google REQUEST_DENIED falls back to the maps proxy (autocomplete + details); 'Alpharetta' -> Alpharetta, GA", async () => {
  const f = mockFetch({
    google: { status: "REQUEST_DENIED", results: [] },
    suggestions: [{ id: "p1", text: "Alpharetta High School, Webb Bridge Road, Alpharetta, GA, USA" }, { id: "p2", text: "Alpharetta, GA, USA" }],
    details: { ok: true, lat: 34.0746, lng: -84.2923 },
  });
  const r = await lookupPoint({ GOOGLE_MAPS_SERVER_KEY: "test-key" }, "Alpharetta", f);
  assert.equal(r.via, "proxy");
  assert.deepEqual(r.point, { lat: 34.0746, lng: -84.2923 });
  assert.ok(f.calls.some((c) => c === IG_MAPS_DETAILS));
  // The details call used the city suggestion, not the high school.
  assert.equal(bestSuggestion("Alpharetta", [{ id: "p1", text: "Alpharetta High School, Webb Bridge Road" }, { id: "p2", text: "Alpharetta, GA, USA" }]).id, "p2");
});

test("geocode: Google OK is used and the proxy is not called", async () => {
  const f = mockFetch({ google: { status: "OK", results: [{ geometry: { location: { lat: 1, lng: 2 } } }] } });
  const r = await lookupPoint({ GOOGLE_MAPS_SERVER_KEY: "k" }, "100 Main St", f);
  assert.equal(r.via, "google");
  assert.equal(f.calls.length, 1);
});

test("geocode: no key, or Google throwing, still tries the proxy; nothing found -> null", async () => {
  const noKey = mockFetch({ suggestions: [{ id: "a", text: "Roswell, GA, USA" }], details: { ok: true, lat: 34.02, lng: -84.36 } });
  assert.equal((await lookupPoint({}, "Roswell", noKey)).via, "proxy");
  const thrown = mockFetch({ google: () => { throw new Error("network"); }, suggestions: [{ id: "a", text: "Roswell, GA, USA" }], details: { ok: true, lat: 34.02, lng: -84.36 } });
  assert.equal((await lookupPoint({ GOOGLE_MAPS_SERVER_KEY: "k" }, "Roswell", thrown)).via, "proxy");
  const none = mockFetch({ google: { status: "REQUEST_DENIED" }, suggestions: [], details: {} });
  assert.deepEqual(await lookupPoint({ GOOGLE_MAPS_SERVER_KEY: "k" }, "zzzz nowhere", none), { point: null, via: "none" });
  const badDetails = mockFetch({ google: { status: "ZERO_RESULTS" }, suggestions: [{ id: "a", text: "x y z" }], details: { ok: false } });
  assert.equal((await lookupPoint({ GOOGLE_MAPS_SERVER_KEY: "k" }, "x y z", badDetails)).point, null);
});

test("Iron Gate maps proxy: service key header when IG_MAPS_SERVICE_KEY is set, old origin header otherwise", async () => {
  const { igMapsHeaders, IG_MAPS_ORIGIN } = await import("../app/geocode.js");
  const withKey = igMapsHeaders({ IG_MAPS_SERVICE_KEY: " k".padEnd(40, "x") });
  assert.equal(withKey["x-ig-service-key"], "k".padEnd(39, "x"));
  assert.equal(withKey.Origin, undefined, "no borrowed Iron Gate origin when the key is set");
  assert.equal(igMapsHeaders({}).Origin, IG_MAPS_ORIGIN);
  assert.equal(igMapsHeaders(null).Origin, IG_MAPS_ORIGIN);
});
