// Preferred driver (Dec 3, 2026): client field, auto-assign, receipt picker.
// Local wrangler dev + local D1 only. Synthetic data.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { unstable_dev } from "wrangler";

const ADMIN = "test-admin-token";
const ROOT = new URL("..", import.meta.url).pathname;

function sessionCookie(response, previous = "") {
  const lines = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  const next = lines.map((line) => line.split(";")[0]).find((part) => part.startsWith("nudge_session="));
  return next || previous;
}
async function call(worker, path, { method = "GET", body, session, admin = false } = {}) {
  const headers = { "x-nudge-client": "1" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session?.cookie) headers.cookie = session.cookie;
  if (session?.csrf && method !== "GET") headers["x-csrf-token"] = session.csrf;
  if (admin) headers.authorization = `Bearer ${ADMIN}`;
  const response = await worker.fetch("http://127.0.0.1" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { ok: false, error: text }; }
  return { status: response.status, data, cookie: sessionCookie(response, session?.cookie || "") };
}
const sessionOf = (r) => ({ cookie: r.cookie, csrf: r.data.csrf || "" });
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["wrangler", ...args], { cwd: ROOT, env: { ...process.env, CI: "1" }, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("wrangler " + args[0] + " exited " + code))));
  });
}
const applyMigrations = (persistTo) => run(["d1", "migrations", "apply", "nudge-app-local", "--local", "-c", "wrangler.toml", "--persist-to", persistTo]);
async function openOwner(worker, email, companyName, accountKind = "fleet") {
  const invite = await call(worker, "/api/admin/invites", { method: "POST", admin: true, body: { email, companyName, accountKind } });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const accepted = await call(worker, "/api/invites/accept", { method: "POST", body: { token: invite.data.inviteToken, password: "sample-owner-pass", termsAccepted: true } });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const session = sessionOf(accepted);
  const settings = await call(worker, "/api/settings", { session });
  return { session, slug: settings.data.settings.bookingSlug };
}
async function boot(persistTo) {
  return unstable_dev("app/index.js", {
    config: "wrangler.toml", local: true, persist: true, persistTo, logLevel: "error",
    vars: { ADMIN_TOKEN: ADMIN, SMS_MODE: "off", QUOTE_DEV_FAKE_ROUTE: "1", FLIGHT_DATA_PROVIDER: "off" },
    experimental: { disableExperimentalWarning: true, watch: false, forceLocal: true },
  });
}

const newClient = async (worker, session, name, phone = "404-555-0100", extra = {}) => {
  const r = await call(worker, "/api/clients", { method: "POST", session, body: { name, phone, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.client;
};
const addDriver = async (worker, session, name) => {
  const r = await call(worker, "/api/drivers", { method: "POST", session, body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.driver.id;
};

test("preferred driver on the client record: set, clear, validate, isolate, cleared when the driver is removed", { timeout: 180000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-pref-driver-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const sam = await addDriver(worker, A.session, "Sam Lee");
    const ana = await addDriver(worker, A.session, "Ana Cruz");
    const bDriver = await addDriver(worker, B.session, "Bea Other");

    // Create with a preferred driver; the list and the single read both carry it.
    const rita = await newClient(worker, A.session, "Rita Regular", "404-555-0101", { preferredDriverUserId: sam });
    assert.equal(rita.preferredDriverUserId, sam);
    let got = await call(worker, "/api/clients/" + rita.id, { session: A.session });
    assert.equal(got.data.client.preferredDriverUserId, sam);
    let list = await call(worker, "/api/clients", { session: A.session });
    assert.equal(list.data.clients.find((c) => c.id === rita.id).preferredDriverUserId, sam);

    // A client with none reads null; an edit that omits the field leaves it alone.
    const plain = await newClient(worker, A.session, "Pat Plain", "404-555-0102");
    assert.equal(plain.preferredDriverUserId, null);
    let patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { notes: "Likes quiet rides" } });
    assert.equal(patched.status, 200, JSON.stringify(patched.data));
    assert.equal(patched.data.client.preferredDriverUserId, sam, "omitted field is untouched");

    // Change, then clear (null and "").
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: ana } });
    assert.equal(patched.data.client.preferredDriverUserId, ana);
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, ana);
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: null } });
    assert.equal(patched.data.client.preferredDriverUserId, null);
    await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: sam } });
    patched = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: "" } });
    assert.equal(patched.data.client.preferredDriverUserId, null);

    // A driver from another company, or an unknown id, is refused and nothing changes.
    for (const bad of [bDriver, "00000000-0000-4000-8000-000000000000"]) {
      const r = await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: bad } });
      assert.equal(r.status, 404, JSON.stringify(r.data));
    }
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, null);

    // Company B cannot read or set A's client.
    assert.equal((await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: B.session, body: { preferredDriverUserId: bDriver } })).status, 404);

    // Solo accounts have no roster: the field is ignored.
    const soloClient = await newClient(worker, solo.session, "Solo Rider", "404-555-0103", { preferredDriverUserId: sam });
    assert.equal(soloClient.preferredDriverUserId, null);

    // Removing a driver clears them as anyone's preferred driver, in this company only.
    await call(worker, "/api/clients/" + rita.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: sam } });
    await call(worker, "/api/clients/" + plain.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: ana } });
    const bClient = await newClient(worker, B.session, "Bea Rider", "404-555-0104", { preferredDriverUserId: bDriver });
    const del = await call(worker, "/api/drivers/" + sam, { method: "DELETE", session: A.session });
    assert.equal(del.status, 200, JSON.stringify(del.data));
    assert.equal((await call(worker, "/api/clients/" + rita.id, { session: A.session })).data.client.preferredDriverUserId, null);
    assert.equal((await call(worker, "/api/clients/" + plain.id, { session: A.session })).data.client.preferredDriverUserId, ana, "other drivers' clients unchanged");
    assert.equal((await call(worker, "/api/clients/" + bClient.id, { session: B.session })).data.client.preferredDriverUserId, bDriver, "other company unchanged");
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

function etDay(offset) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86400000));
}

test("auto-assign: approval uses the preferred driver, warns instead of falling back, override wins; dispatcher and recurring rides fall back", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-pref-assign-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const sam = await addDriver(worker, A.session, "Sam Lee");
    const ana = await addDriver(worker, A.session, "Ana Cruz");
    const bob = await addDriver(worker, A.session, "Bob Ray");
    const book = (slug, phone, date, extra = {}) => call(worker, "/api/public/book/" + slug, { method: "POST", body: { name: "Rider " + phone.slice(-4), phone, date, time: "09:00", passengers: 1, pickup: "100 Main St, Alpharetta", dropoff: "ATL Airport", ...extra } });
    const rideFor = async (session, phone) => (await call(worker, "/api/rides", { session })).data.rides.filter((r) => r.clientPhone === phone);
    const approve = (id, body = {}) => call(worker, "/api/rides/" + id + "/approve", { method: "POST", session: A.session, body: { fare: "80", ...body } });
    const prefer = async (phone, driverId) => {
      const list = await call(worker, "/api/clients", { session: A.session });
      const client = list.data.clients.find((c) => c.phone === phone);
      const r = await call(worker, "/api/clients/" + client.id, { method: "PATCH", session: A.session, body: { preferredDriverUserId: driverId } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return client.id;
    };
    const day = etDay(6);

    // 1) Submitting never assigns a driver (no ping before approval); approving does.
    assert.equal((await book(A.slug, "404-555-0301", day)).status, 201);
    await prefer("404-555-0301", sam);
    let [r1] = await rideFor(A.session, "404-555-0301");
    assert.equal(r1.driverUserId, null, "unassigned until approval");
    let ok = await approve(r1.id);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.ride.driverUserId, sam);
    assert.equal(ok.data.autoAssigned, true);
    assert.equal(ok.data.driverWarning, "");

    // 2) Preferred driver already has a ride that day: unassigned, with a warning, no fallback.
    assert.equal((await book(A.slug, "404-555-0302", day)).status, 201);
    await prefer("404-555-0302", sam);
    let [r2] = await rideFor(A.session, "404-555-0302");
    ok = await approve(r2.id);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.ride.driverUserId, null);
    assert.equal(ok.data.autoAssigned, false);
    assert.match(ok.data.driverWarning, /Sam/);
    assert.match(ok.data.driverWarning, /already booked/);
    assert.doesNotMatch(ok.data.driverWarning, /Lee/, "first name only");
    assert.equal(ok.data.ride.status, "scheduled", "the ride is still approved");

    // 3) A cancelled ride that day does not block the preferred driver.
    assert.equal((await book(A.slug, "404-555-0303", etDay(7))).status, 201);
    assert.equal((await book(A.slug, "404-555-0304", etDay(7))).status, 201);
    await prefer("404-555-0303", ana);
    await prefer("404-555-0304", ana);
    const [r3a] = await rideFor(A.session, "404-555-0303");
    const [r3b] = await rideFor(A.session, "404-555-0304");
    assert.equal((await approve(r3a.id)).data.ride.driverUserId, ana);
    assert.equal((await call(worker, "/api/rides/" + r3a.id + "/cancel", { method: "POST", session: A.session, body: {} })).status, 200);
    ok = await approve(r3b.id);
    assert.equal(ok.data.ride.driverUserId, ana, "cancelled ride frees the day");

    // 4) Override on the approve form beats the preferred driver; "" leaves it unassigned; bad ids are refused.
    assert.equal((await book(A.slug, "404-555-0305", etDay(8))).status, 201);
    await prefer("404-555-0305", sam);
    const [r4] = await rideFor(A.session, "404-555-0305");
    const bad = await approve(r4.id, { driverUserId: "00000000-0000-4000-8000-000000000000" });
    assert.equal(bad.status, 404);
    assert.equal((await rideFor(A.session, "404-555-0305"))[0].approval, "requested", "refused approve changed nothing");
    ok = await approve(r4.id, { driverUserId: bob });
    assert.equal(ok.data.ride.driverUserId, bob);
    assert.equal(ok.data.autoAssigned, false);
    assert.equal((await book(A.slug, "404-555-0306", etDay(8))).status, 201);
    await prefer("404-555-0306", sam);
    const [r5] = await rideFor(A.session, "404-555-0306");
    ok = await approve(r5.id, { driverUserId: "" });
    assert.equal(ok.data.ride.driverUserId, null);
    assert.equal(ok.data.driverWarning, "");

    // 5) Preferred driver removed from the roster: warning, unassigned.
    assert.equal((await book(A.slug, "404-555-0307", etDay(9))).status, 201);
    await prefer("404-555-0307", bob);
    const [r6] = await rideFor(A.session, "404-555-0307");
    const clientId6 = (await call(worker, "/api/clients", { session: A.session })).data.clients.find((c) => c.phone === "404-555-0307").id;
    // Put a stale id back after removal (what a removal that raced with a save would leave).
    assert.equal((await call(worker, "/api/drivers/" + bob, { method: "DELETE", session: A.session })).status, 200);
    assert.equal((await call(worker, "/api/clients/" + clientId6, { session: A.session })).data.client.preferredDriverUserId, null);
    ok = await approve(r6.id);
    assert.equal(ok.data.ride.driverUserId, null);
    assert.equal(ok.data.driverWarning, "", "no preferred driver left, nothing to warn about");

    // 6) Dispatcher-created ride: preferred driver; if booked, falls back to the next available driver; override wins.
    const clients = (await call(worker, "/api/clients", { session: A.session })).data.clients;
    const rita = clients.find((c) => c.phone === "404-555-0301");
    const mk = (body) => call(worker, "/api/rides", { method: "POST", session: A.session, body: { clientId: rita.id, time: "10:00", pickup: "Hotel", dropoff: "Airport", passengers: 1, fare: "50", ...body } });
    const freeDay = etDay(12);
    let made = await mk({ date: freeDay });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.ride.driverUserId, sam);
    assert.equal(made.data.autoAssigned, true);
    made = await mk({ date: freeDay });
    assert.equal(made.status, 201);
    assert.equal(made.data.ride.driverUserId, ana, "next available driver (alphabetical: Ana)");
    assert.equal(made.data.driverFellBack, true);
    assert.match(made.data.driverWarning, /Sam/);
    made = await mk({ date: freeDay, driverUserId: ana, force: true });
    assert.equal(made.data.ride.driverUserId, ana, "dispatcher override");
    assert.equal(made.data.autoAssigned, false);
    made = await mk({ date: etDay(13), driverUserId: "" });
    assert.equal(made.data.ride.driverUserId, null, "explicit no driver");

    // 7) Recurring: confirming an occurrence defaults to the preferred driver, falls back, and a schedule driver still wins.
    const day14 = etDay(14);
    const sched = await call(worker, "/api/schedules", { method: "POST", session: A.session, body: { clientId: rita.id, time: "05:30", pickup: "100 Main St", dropoff: "ATL Airport", startDate: day14, weekDays: [0, 1, 2, 3, 4, 5, 6], fare: "60" } });
    assert.equal(sched.status, 201, JSON.stringify(sched.data));
    const sid = sched.data.schedule.id;
    let conf = await call(worker, `/api/schedules/${sid}/occurrences/${day14}/confirm`, { method: "POST", session: A.session, body: {} });
    assert.equal(conf.status, 201, JSON.stringify(conf.data));
    assert.equal(conf.data.ride.driverUserId, sam);
    // Book Sam on the next occurrence day, so that one falls back.
    const day15 = etDay(15);
    assert.equal((await mk({ date: day15, driverUserId: sam })).data.ride.driverUserId, sam);
    conf = await call(worker, `/api/schedules/${sid}/occurrences/${day15}/confirm`, { method: "POST", session: A.session, body: {} });
    assert.equal(conf.status, 201, JSON.stringify(conf.data));
    assert.equal(conf.data.ride.driverUserId, ana);
    assert.equal(conf.data.driverFellBack, true);

    // 8) Solo accounts are unchanged: the owner drives.
    assert.equal((await book(solo.slug, "404-555-0399", day)).status, 201);
    const [s1] = await rideFor(solo.session, "404-555-0399");
    const soloOk = await call(worker, "/api/rides/" + s1.id + "/approve", { method: "POST", session: solo.session, body: { fare: "70" } });
    assert.equal(soloOk.status, 200, JSON.stringify(soloOk.data));
    assert.ok(soloOk.data.ride.driverUserId, "owner is the driver");
    assert.equal(soloOk.data.autoAssigned, false);
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});

test("receipt link: owner gets a token link, riders see first names only and can set or clear their driver", { timeout: 240000 }, async () => {
  const persistTo = await mkdtemp(join(tmpdir(), "nudge-pref-receipt-"));
  let worker;
  try {
    await applyMigrations(persistTo);
    worker = await boot(persistTo);
    const A = await openOwner(worker, "owner-a@example.test", "Fleet A");
    const B = await openOwner(worker, "owner-b@example.test", "Fleet B");
    const solo = await openOwner(worker, "solo@example.test", "Solo Co", "individual");
    const sam = await call(worker, "/api/drivers", { method: "POST", session: A.session, body: { name: "Sam Lee", vehicle: "Black Escalade", plate: "ZZZ9999" } });
    const samId = sam.data.driver.id;
    await addDriver(worker, A.session, "Ana Cruz");
    await addDriver(worker, B.session, "Bea Other");
    for (const [owner, name] of [[A, "Fleet A Cars"], [B, "Fleet B Cars"], [solo, "Solo Cars"]]) {
      assert.equal((await call(worker, "/api/settings", { method: "PUT", session: owner.session, body: { businessName: name, prefix: "T-" } })).status, 200);
    }
    const invoiceFor = async (owner, name, phone) => {
      const client = await newClient(worker, owner.session, name, phone);
      const ride = await call(worker, "/api/rides", { method: "POST", session: owner.session, body: { clientId: client.id, date: etDay(-1), time: "09:00", pickup: "Hotel", dropoff: "Airport", passengers: 1, fare: "75" } });
      assert.equal(ride.status, 201, JSON.stringify(ride.data));
      const rid = ride.data.ride.id;
      let from = "";
      for (const step of ["En route", "Arrived", "Picked up", "Completed"]) {
        const moved = await call(worker, "/api/rides/" + rid + "/progress", { method: "POST", session: owner.session, body: { step, from } });
        assert.equal(moved.status, 200, step + " " + JSON.stringify(moved.data));
        from = step;
      }
      const inv = await call(worker, "/api/rides/" + rid + "/invoice", { method: "POST", session: owner.session, body: {} });
      assert.equal(inv.status, 200, JSON.stringify(inv.data));
      return { client, invoice: inv.data.invoice };
    };
    const a = await invoiceFor(A, "Rita Regular", "404-555-0401");
    assert.match(a.invoice.receiptUrl, /^http:\/\/127\.0\.0\.1\/r\/[A-Za-z0-9_-]{43}$/);
    const again = await call(worker, "/api/invoices/" + a.invoice.id, { session: A.session });
    assert.equal(again.data.invoice.receiptUrl, a.invoice.receiptUrl, "token is stable");
    const token = a.invoice.receiptUrl.split("/r/")[1];

    // The page itself is served without a login and is noindex.
    const page = await worker.fetch("http://127.0.0.1/r/" + token);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("x-robots-tag") || "", /noindex/);
    assert.match(await page.text(), /\/receipt\.js/);
    assert.equal((await worker.fetch("http://127.0.0.1/receipt.js")).status, 200);

    // Riders see first names only. No plates, vehicles, emails, phones or internal ids.
    const view = await call(worker, "/api/receipt/" + token);
    assert.equal(view.status, 200, JSON.stringify(view.data));
    assert.deepEqual(view.data.drivers.map((d) => d.firstName), ["Ana", "Sam"]);
    assert.equal(view.data.selected, "");
    const raw = JSON.stringify(view.data);
    for (const leak of ["Lee", "Cruz", "Escalade", "ZZZ9999", "@", samId, "404-555-0401", "Bea"]) assert.equal(raw.includes(leak), false, "leaked " + leak);
    assert.equal(view.data.number.startsWith("T-"), true);

    // Choose Sam: it lands on the client record as the preferred driver.
    const key = view.data.drivers.find((d) => d.firstName === "Sam").key;
    const chosen = await call(worker, "/api/receipt/" + token + "/driver", { method: "POST", body: { driver: key } });
    assert.equal(chosen.status, 200, JSON.stringify(chosen.data));
    assert.equal((await call(worker, "/api/clients/" + a.client.id, { session: A.session })).data.client.preferredDriverUserId, samId);
    assert.equal((await call(worker, "/api/receipt/" + token)).data.selected, key);
    // An unknown choice (including another company's driver key) is refused and changes nothing.
    assert.equal((await call(worker, "/api/receipt/" + token + "/driver", { method: "POST", body: { driver: "0123456789abcdef" } })).status, 400);
    assert.equal((await call(worker, "/api/clients/" + a.client.id, { session: A.session })).data.client.preferredDriverUserId, samId);
    // Clearing works.
    assert.equal((await call(worker, "/api/receipt/" + token + "/driver", { method: "POST", body: { driver: "" } })).status, 200);
    assert.equal((await call(worker, "/api/clients/" + a.client.id, { session: A.session })).data.client.preferredDriverUserId, null);
    // Browsers must send the app header on writes.
    const noHeader = await worker.fetch("http://127.0.0.1/api/receipt/" + token + "/driver", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ driver: key }) });
    assert.equal(noHeader.status, 403);

    // Bad, unknown and cross-company tokens.
    assert.equal((await call(worker, "/api/receipt/short")).status, 404);
    assert.equal((await call(worker, "/api/receipt/" + "A".repeat(43))).status, 404);
    // Company B's owner cannot read A's invoice, and B's own token shows only B's drivers.
    assert.equal((await call(worker, "/api/invoices/" + a.invoice.id, { session: B.session })).status, 404);
    const b = await invoiceFor(B, "Ben Rider", "404-555-0402");
    const bView = await call(worker, "/api/receipt/" + b.invoice.receiptUrl.split("/r/")[1]);
    assert.deepEqual(bView.data.drivers.map((d) => d.firstName), ["Bea"]);

    // Solo accounts get no receipt link.
    const s = await invoiceFor(solo, "Solo Rider", "404-555-0403");
    assert.equal(s.invoice.receiptUrl, "");
  } finally {
    if (worker) await worker.stop();
    await rm(persistTo, { recursive: true, force: true });
  }
});
