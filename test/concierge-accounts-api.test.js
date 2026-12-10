import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { call, applyMigrations, boot, owner, concierge, hotel } from "./helpers-concierge.js";

test("concierge accounts: own sign-in, switch person, separate from company sessions; owner network card; platform settings", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-acct-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    assert.equal((await call(worker, "/api/concierge/status")).data.ready, true);

    // Admin-only setup routes hide without the token.
    assert.equal((await call(worker, "/api/admin/concierge/hotels", { method: "POST", body: { name: "X" } })).status, 404);
    const h = await hotel(worker);
    assert.equal(h.hasPoint, true);
    const maya = await concierge(worker, { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: h.id });
    assert.match(maya.cookie, /^nudge_cb=/);

    // The setup link is single use.
    const again = await call(worker, "/api/admin/concierge/concierges", { method: "POST", admin: true, body: { email: "maya@avalon.example", fullName: "Maya Torres", hotelId: h.id } });
    assert.equal(again.status, 409);

    const me = await call(worker, "/api/concierge/me", { session: maya });
    assert.equal(me.status, 200);
    assert.equal(me.data.concierge.short, "Maya T.");
    assert.equal(me.data.hotel.name, "Avalon Hotel");
    assert.equal(me.data.commissionRule, "Up to 10% of the fare (10% is the cap)");

    // Wrong password, then right password.
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "maya@avalon.example", password: "wrong-password-xx" } })).status, 401);
    const login = await call(worker, "/api/concierge/login", { method: "POST", body: { email: "maya@avalon.example", password: "concierge-pass-123" } });
    assert.equal(login.status, 200);
    const maya2 = { cookie: login.cbCookie, csrf: login.data.csrf };

    // A company owner session can't open concierge routes, and a concierge session can't open company routes.
    const own = await owner(worker, "owner@peachtree.example", "Peachtree Black Car");
    assert.equal((await call(worker, "/api/concierge/me", { session: own })).status, 401);
    assert.equal((await call(worker, "/api/rides", { session: maya2 })).status, 401);
    assert.equal((await call(worker, "/api/me", { session: maya2 })).status, 401);
    assert.equal((await call(worker, "/api/concierge-network", { session: maya2 })).status, 401);
    // Company owners and concierges with the same email are still different accounts.
    assert.equal((await call(worker, "/api/login", { method: "POST", body: { email: "maya@avalon.example", password: "concierge-pass-123" } })).status, 401);

    // Logout (Switch person) needs the CSRF header, then ends only this session.
    assert.equal((await call(worker, "/api/concierge/logout", { method: "POST", body: {}, session: { cookie: maya2.cookie } })).status, 403);
    const out = await call(worker, "/api/concierge/logout", { method: "POST", body: {}, session: maya2 });
    assert.equal(out.status, 200);
    assert.equal((await call(worker, "/api/concierge/me", { session: maya2 })).status, 401);
    assert.equal((await call(worker, "/api/concierge/me", { session: maya })).status, 200);

    // Suspending a concierge signs them out everywhere.
    const priya = await concierge(worker, { email: "priya@avalon.example", fullName: "Priya Shah", hotelId: h.id });
    assert.equal((await call(worker, `/api/admin/concierge/concierges/${priya.id}/status`, { method: "POST", admin: true, body: { status: "suspended" } })).status, 200);
    assert.equal((await call(worker, "/api/concierge/me", { session: priya })).status, 401);
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "priya@avalon.example", password: "concierge-pass-123" } })).status, 403);

    // Owner card in More: off by default; turning on needs a base address and the commission terms.
    const net = await call(worker, "/api/concierge-network", { session: own });
    assert.equal(net.status, 200);
    assert.equal(net.data.ready, true);
    assert.equal(net.data.acceptBookings, false);
    assert.equal(net.data.showDrivers, true);
    assert.equal(net.data.allowed, true);
    assert.equal((await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: true } })).status, 400);
    assert.match((await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: true, baseAddress: "Alpharetta, GA @34.08,-84.29" } })).data.error, /terms/);
    const on = await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: true, baseAddress: "Alpharetta, GA @34.08,-84.29", acceptTerms: true, serviceMiles: 15, showDrivers: false } });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.equal(on.data.acceptBookings, true);
    assert.equal(on.data.hasPoint, true);
    assert.equal(on.data.showDrivers, false);
    assert.equal(on.data.serviceMiles, 15);
    const off = await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: false } });
    assert.equal(off.data.acceptBookings, false);

    // Platform settings: admin token only; 10% stays the cap.
    assert.equal((await call(worker, "/api/admin/concierge/settings")).status, 404);
    const st = await call(worker, "/api/admin/concierge/settings", { admin: true });
    assert.equal(st.data.settings.busyDriver, "return");
    assert.equal(st.data.settings.driverSeesCommission, false);
    assert.equal((await call(worker, "/api/admin/concierge/settings", { method: "PUT", admin: true, body: { settings: { commission: { capBp: 2000 } } } })).status, 400);
    const put = await call(worker, "/api/admin/concierge/settings", { method: "PUT", admin: true, body: { settings: { commission: { mode: "tiered", flatCents: 700, thresholdCents: 10000, percentBp: 1000 }, busyDriver: "assign" } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.match(put.data.commissionText, /\$7 on rides under \$100/);
    assert.equal((await call(worker, "/api/admin/concierge/settings", { admin: true })).data.settings.busyDriver, "assign");

    // The concierge app shell is served with the strict CSP.
    const page = await call(worker, "/concierge/", { raw: true });
    assert.equal(page.status, 200);
    const csp = page.headers.get("content-security-policy");
    assert.match(csp, /script-src 'self';/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.match(await page.text(), /\/concierge\.js/);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("before migration 0030 the concierge app says not open and the owner card says it needs an update", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-cb-pre-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    const { localSql } = await import("./helpers-concierge.js");
    for (const t of ["cb_commissions", "cb_favorites", "cb_requests", "cb_company_settings", "cb_settings", "cb_sessions", "cb_concierges", "cb_hotels"]) await localSql(persistTo, `DROP TABLE ${t}`);
    worker = await boot(persistTo);
    assert.equal((await call(worker, "/api/concierge/status")).data.ready, false);
    assert.equal((await call(worker, "/api/concierge/login", { method: "POST", body: { email: "a@b.example", password: "x" } })).status, 503);
    const own = await owner(worker, "owner2@example.test", "Fleet Two");
    const net = await call(worker, "/api/concierge-network", { session: own });
    assert.equal(net.status, 200);
    assert.equal(net.data.ready, false);
    assert.equal((await call(worker, "/api/concierge-network", { method: "PUT", session: own, body: { acceptBookings: true } })).status, 409);
    // Everything else still works.
    assert.equal((await call(worker, "/api/rides", { session: own })).status, 200);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
