# Nudge Dispatch app

This file is the app guide. The repository root `README.md` is the public GitHub profile page and is left unchanged.

Canonical repository: [nudgedispatch/nudgedispatch](https://github.com/nudgedispatch/nudgedispatch).

## What is in this tree

The Worker in `app/` is the operator app recovered from the deployed Cloudflare Worker `nudge-app` (version 29, uploaded 2026-11-10). `app/index.js` is that Worker's esbuild bundle. The other files under `app/` are the modules it imports (shell, quote engine, trial, billing access, Stripe billing helpers, and the Bland texting module).

The private repository `nudgedispatch/Nudge-Dispatch-` was not readable from this environment. Its installation token can see only this public repository, so the unmerged branches were not fetched as git history. The deployed Worker is the combined app those branches grew into, plus trial and Stripe test-mode billing that landed after the 2026-11-09 handoff. The Iron Gate CRM port (`cursor/crm-on-stack-146d`, `cursor/crm-d1-146d`) is not in this Worker. The Iron Gate CRM Worker, its Apps Script, and the Iron Gate D1 database are not part of this tree.

## Local run

Requirements: Node 22.

```bash
npm ci
cp .dev.vars.example .dev.vars
npx wrangler d1 migrations apply nudge-app-local --local
node scripts/seed-local.js
npm run dev
```

`.dev.vars` is gitignored. Leave `PLATFORM_ADMIN_EMAILS` empty unless you are testing a local platform admin.

Open http://127.0.0.1:8787 . The seed script prints two sample logins. They exist only in the local D1 database under `.wrangler/`.

`SMS_MODE` is `off` in `wrangler.toml`. The app will not send texts. Do not set `SMS_MODE` to `live` or `test` unless you intend to. Do not run `wrangler deploy` from this checkout. `wrangler.toml` points at a placeholder local database id, not production.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run build` bundles with `wrangler deploy --dry-run` and does not upload.

## Data stores

The operator app reads and writes Cloudflare D1 through the `DB` binding.

| | |
|---|---|
| Production database name | `nudge-app-db` |
| Local name in this repo | `nudge-app-local` |

Tables: `booking_settings`, `flight_alerts`, `companies`, `users`, `clients`, `rides`, `sessions`, `memberships`, `drivers`, `invites`, `invoice_settings`, `invoices`, `rate_sheets`, `ride_requests`, `booking_pages`, `booking_limits`, `driver_locations`, `location_links`, `sms_messages`, `stripe_events`, `admin_audit`, `login_attempts`, `static_assets`.

`drivers` is the fleet roster (name, vehicle type, plate, passcode hash, `deleted_at`) and points at the driver user. Rides still store that user id in `rides.driver_user_id`. Renaming a driver updates the roster name only. A fleet owner adds, edits, and removes drivers from More, then sets the passcode on that screen. Removing a driver sets `deleted_at`, clears the passcode, and ends their sessions. Upcoming rides (not completed or cancelled) become unassigned. Completed and cancelled rides keep the driver id, so the name stays on those records. The driver signs in with the company code, their name, and the passcode. Older driver accounts that were invited by email still sign in with email and a password until they are removed.

Clients (Nov 20, 2026, migration `0018_client_archive.sql`): the company owner can **Delete client** on the client page. A client with no rides, invoices or regular schedules is deleted. A client with history is archived instead (`clients.archived_at`): rides, invoices and billed totals stay, active regular schedules are paused (`active = 0`), and the client is hidden from Clients and New ride until restored from Clients > Archived. Restore does not resume schedules. Drivers get 403; every query is scoped to the owner's `company_id`. Actions are written to `admin_audit` (`client.delete`, `client.archive`, `client.restore`; ids only).

Driver ride progress is `""` (not started), `En route`, `Arrived`, `Picked up`, then `Completed`, stored on `rides.progress` with timestamps `en_route_at`, `arrived_at`, `picked_up_at`, and `completed_at`. Older rides without `arrived_at` stay valid. Tapping Arrived can send one passenger text through Bland when the company texting add-on is on and `SMS_MODE` allows it; a texting failure does not block the step.

This app does not read or write Google Sheets. CSV export is a file download. Distance quotes, when a key is configured, call the Google Routes API (`routes.googleapis.com`), not Sheets. The Iron Gate CRM spreadsheet is a separate system and is not connected here.

## Environment and secrets

Set these on the Worker host. Do not commit values.

| Name | Kind | Role |
|---|---|---|
| `DB` | D1 binding | All operator data |
| `ADMIN_TOKEN` | secret | Bearer token for the non-UI admin API. Empty hides that API |
| `PLATFORM_ADMIN_EMAILS` | secret | Comma-separated emails allowed to be platform admins. Unset or empty means nobody is a platform admin, including accounts already flagged in D1. Set this on the `nudge-app` Worker before the next deploy |
| `BLAND_API_KEY` | secret | Bland SMS. Unused while `SMS_MODE` is `off` |
| `BLAND_FROM_NUMBER` | plain text | Bland sending number |
| `SMS_MODE` | plain text | `off` (default here), `test`, or `live` |
| `SMS_TEST_ALLOWLIST` | plain text | Comma-separated +1 numbers used only when `SMS_MODE` is `test` |
| `CONCIERGE_INVITE_FROM` | plain text | Optional sender for concierge invite emails (Concierge admin page). Defaults to `CANCEL_NOTIFY_FROM`, then Resend's test sender, which only reaches the Resend account owner. Uses `RESEND_API_KEY`; without it the page offers copy and share only |
| `CONCIERGE_INVITE_EMAIL` | plain text | `off` hides the "email the link" option even when `RESEND_API_KEY` is set |
| `RIDE_REMINDER_FROM` | plain text | Sender for the email fallback of client ride messages (confirmation and thank-you), e.g. `Nudge Dispatch <rides@nudgedispatch.com>`. Must be on a domain verified in Resend. Unset (or a `resend.dev` sender) means no email fallback: clients without a phone number are skipped. Falls back to `CONCIERGE_INVITE_FROM`. Uses `RESEND_API_KEY` |
| `RIDE_REMINDER_EMAIL` | plain text | `off` disables the email fallback even when a sender is set |
| `APP_ORIGIN` | plain text | Origin used in the client confirm links (`/c/<token>`). Defaults to `https://app.nudgedispatch.com` |
| `GOOGLE_MAPS_SERVER_KEY` | secret | Google Routes API for distance quotes. Omit to skip distance lookup |
| `PLACES_AUTOCOMPLETE` | plain text | `on` shows address suggestions on the booking page through the Worker (`/api/public/book/<slug>/places`, Places API (New) on `GOOGLE_MAPS_SERVER_KEY`). Default off. The key needs Places API (New) enabled |
| `FLIGHT_DATA_PROVIDER` | plain text | `aeroapi` (FlightAware AeroAPI) turns on flight alerts for airport pickups. Default off |
| `FLIGHT_DATA_API_KEY` | secret | AeroAPI key. Unset means no flight lookups |
| `STRIPE_SECRET_KEY` | secret | `sk_test_` / `rk_test_` or `sk_live_` / `rk_live_`. The key selects the mode |
| `STRIPE_MODE` | plain text | Unset or `test` allows a test key only. `live` is required before a live key is used. A mismatch is refused |
| `STRIPE_WEBHOOK_SECRET` | secret | Signing secret for the webhook endpoint on this Worker. One secret at a time |
| `STRIPE_PORTAL_CONFIGURATION` | plain text | Stripe customer portal configuration id for the same mode as the secret key |
| `BLAND_API_BASE` | optional | Local mock only (`http://127.0.0.1:<port>`) |
| `STRIPE_API_BASE` | optional | Local mock only (`http://127.0.0.1:<port>`) |

## Stripe go-live

Production host: `https://app.nudgedispatch.com` (Worker `nudge-app`). The mode follows `STRIPE_SECRET_KEY`. Test keys behave as they do today while `STRIPE_MODE` is unset. A live key does nothing until `STRIPE_MODE` is `live`, so replacing the secret by itself cannot start live charges. Do not change `SMS_MODE` or the Bland settings as part of this.

Lookup keys stay the same in live mode (`nudge_solo_monthly`, `nudge_setup_solo`, `nudge_small_base_monthly`, `nudge_small_extra_driver_monthly`, `nudge_setup_small`, `nudge_fleet_base_monthly`, `nudge_fleet_extra_driver_monthly`, `nudge_setup_fleet`, `nudge_sms_monthly`, `nudge_sms_overage_metered`, `nudge_sms_setup`). The meter event stays `nudge_sms_text` with payload keys `stripe_customer_id` and `value`. Price IDs differ per mode; the app looks them up by those keys. `FOUNDER50` is looked up in whichever mode the key is in, so a live founding-offer signup needs that promotion code on the live account.

Checklist, in order:

1. Deploy this code while the Worker still has the test secret key and `STRIPE_MODE` is unset. Billing stays in test mode.
2. In the live Stripe dashboard, add a webhook endpoint `https://app.nudgedispatch.com/api/stripe/webhook`. Subscribe to `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `customer.subscription.updated`, and `customer.subscription.deleted`. Those are `HANDLED_EVENTS` in `app/stripe_webhook.js`. Live events are ignored until step 4, so the endpoint can exist first.
3. Point `STRIPE_PORTAL_CONFIGURATION` at the live customer portal configuration (card update and invoice history). Test and live configuration ids are different.
4. Set the Worker secret `STRIPE_SECRET_KEY` to the live secret or restricted key, the Worker secret `STRIPE_WEBHOOK_SECRET` to that endpoint's signing secret, and the plain var `STRIPE_MODE` to `live`. This Worker keeps one webhook secret. Remove any test-mode endpoint that posts to the same URL so test deliveries are not signed with a different secret. `wrangler secret put` deploys a new version; set the key and `STRIPE_MODE` in the same change. Until they agree, billing calls fail closed and live webhook events are not applied.
5. Run the signed self-check below. Expect `keyClass` of `sk_live_` or `rk_live_`, `mode` `live`, `testMode` false, and `stripe` `ok`. The platform billing card should say live mode, not "No real charges."

Self-check (does not print the secret). `STRIPE_WEBHOOK_SECRET` must already be in the environment. The event type `nudge.self_check` is handled before the livemode gate and returns key classes only.

```bash
BODY='{"id":"evt_self_check","type":"nudge.self_check"}'
node --input-type=module -e '
import { signForTest } from "./app/stripe_webhook.js";
const body = process.argv[1];
const secret = process.env.STRIPE_WEBHOOK_SECRET;
if (!secret) { console.error("Set STRIPE_WEBHOOK_SECRET in the environment."); process.exit(1); }
const header = await signForTest(body, secret, Math.floor(Date.now() / 1000));
const res = await fetch("https://app.nudgedispatch.com/api/stripe/webhook", {
  method: "POST",
  headers: { "stripe-signature": header, "content-type": "application/json" },
  body
});
console.log(res.status, await res.text());
' "$BODY"
```

## Airport bookings, vehicles, and flight alerts

Each fleet sets these in Rates (owner only), stored in `booking_settings`:

- **Airports.** "Use the ATL terminals" loads the example config from `app/airport-booking.js` (`AIRPORT_PRESETS.ATL`): Domestic Terminal North, Domestic Terminal South (Delta), International Terminal; black SUV pickups meet at the Legacy West Curb (W1 and W2) only, shown as a fixed meeting point (sedans and vans keep curbside or inside meet-and-greet); drop-offs at Domestic Terminal South (Delta) are topside or curbside, topside by default for SUVs, same fare, and other terminals show no drop-off side (`dropoffStyle.spots`). When a vehicle class has only one meeting option, the booking page shows it as text instead of a choice. With no airports set the booking page has no airport connection.
- **Airport side.** "Airport connection" decides which end is the terminal dropdown. The other end is always a typed address. Quote links and place chips never write the airport into the other end. The ATL Airport chip, when airports are configured, switches that control (Drop-off at ATL if pickup already has a street address) instead of pasting "ATL Airport" into the address box.
- **Field order.** Trip type, airport connection, pickup, meeting point, drop-off (typed address or terminal, plus topside/curbside at Delta), date and time, flight number (tracking only; the pickup time the client picks is the pickup time), passengers and luggage, quote (only once both ends are filled), vehicle, contact, review, submit. Drop-off sits with pickup so a phone first screen still shows the address box when Pickup at ATL is selected.
- **Booking honeypot.** The public book API still returns a silent 201 for bot fields (`hp_extra` or a raw `website` property), but it no longer treats `company_website` as a trap. That name was in the form, browsers autofilled it, and the owner dashboard never saw a ride.
- **Autofill and cache.** Pickup and drop-off use distinct `autocomplete` section tokens, plus a hidden street-address decoy, so the browser does not copy the same saved address into both boxes. Same pickup and drop-off shows "Pickup and drop-off are the same address" instead of a generic "Price on request". The booking HTML, `/book.js`, and the booking service worker are served `Cache-Control: no-store`; `/book.js` is cache-busted with a content hash. The page refetches airport settings when the tab becomes visible, so turning on ATL does not require a manual refresh of an already-open tab.
- **Vehicles.** Rate-sheet vehicles whose type the roster doesn't run are hidden (an SUV-only roster hides Sedan). With no vehicle types on the roster, every rate-sheet vehicle is offered. Passenger limits per vehicle type: sedan 3 by default. Only vehicles that seat everyone are listed, and the server rejects a vehicle that is too small.
- **Flight alerts.** A cron (`*/5 * * * *`) checks airport pickups with a flight number from 6 hours before to 3 hours after pickup and records alerts the assigned driver sees on the ride: cancelled, diverted, delayed over 30 minutes, early by 15 minutes or more (owner can set 15 to 30), and any other change (new time, terminal, gate, departed, landed). The ride's pickup time is never changed. Drivers have no phone number on the roster, so alerts are in the app only.

Quote or website links can prefill the booking page: `/book/<slug>?airport=pickup&code=ATL&spot=domestic-south&dropoff=...` (`airport` also accepts `from_atl` / `to_atl`).

Each booking page has a shareable QR page at `/book/<slug>/qr/` (Settings, Your booking page, QR code). It shows the logo, a QR for `/book/<slug>/` (error correction H, encoded in the Worker with the vendored MIT `app/vendor/qrcodegen.js`), Share (Web Share with the PNG where supported, else copy link) and Save image. Images: `/book/<slug>/qr.png` and `/book/<slug>/qr.svg`. It has its own manifest and service worker scoped to `/book/<slug>/qr/`, so Add to Home Screen opens straight to the QR. The PNG gets the logo overlay only for PNG logos. Local checks: `node scripts/e2e/qr-shots.mjs [logo.png] [logo.webp]`.

## Assisted booking add-on ($10/month, Dec 3, 2026)

Optional, off by default, any company can opt in from More (owner only). A typed assistant on `/book/<slug>/` fills the booking form; the rider reviews and sends the request themselves. It never submits and never quotes a price. The assistant runs in the separate `nudge-chat` Worker (`chat-worker/`, see its README); this Worker holds the switch, the payment gate, and the per-company wording.

- Migration `0022_assisted_booking.sql` (additive, defaults off). Apply it before deploying this code. If the code goes out first, the booking page still works (the public query falls back) and assisted booking stays off.
- Gate (server side, `app/assisted-booking.js`): `PUT /api/assisted-booking {enabled:true}` is refused (403) unless the add-on is paid. Paid means, for Stripe-billed companies, `payingNow()` AND `assisted_booking_paid_through` in the future; that date is set only by the `invoice.paid` webhook for an invoice line carrying `ASSISTED_BOOKING_PRICE_ID`. The public book payload re-checks on every request, so a lapse, cancellation, or past-due period drops the assistant with no cleanup job.
- Platform admin: `POST /api/platform/companies/<id>/assisted-booking` with `{stripeItem:"add"|"remove"}` (adds the $10 price to the company's subscription, `always_invoice`), `{grant:"paid", paidThrough:"YYYY-MM-DD"}` (billed outside Stripe, e.g. an invoice), `{grant:"comped"}` (waived), `{grant:"none"}` (back to Stripe rules; switches it off if nothing is paid). Audited as `assisted.*`.
- Owner turns it off: the Stripe item is deleted with no proration and no refund; the paid month stays paid.
- Config (empty in the repo, set at deploy): `ASSISTED_BOOKING_PRICE_ID` (recurring $10/month Stripe price, created by hand in Stripe) and `NUDGE_CHAT_URL` (origin of the deployed nudge-chat Worker). Either empty means the card is hidden and it cannot be turned on. No Stripe objects are created by code.

## Booking deploy gate

`scripts/predeploy-e2e.sh` (CI job `booking-walkthrough`) runs real client journeys at 390px and 1024px on a local Worker with a throwaway D1: quote links with the airport prefilled, switching the airport connection both ways, the passenger and vehicle rules, through review. It blocks any real submit. `scripts/deploy-prod.sh` refuses to deploy unless `npm run check` and that walkthrough passed on the same clean commit, and `NUDGE_DEPLOY_CONFIRM=yes` is set. It never applies D1 migrations.

## Self-serve signup

Public signup lives at `/signup` (app.nudgedispatch.com/signup). The only public plan is Solo. The plan setup fee is waived by omitting the setup line from Checkout (no typable promo codes). There is no trial for new signups (Jan 1, 2027; the 15-ride trial of Nov 17 to Dec 31, 2026 is retired): Checkout saves the card in setup mode, then the Worker starts the Solo subscription with no trial so Stripe charges the first $39 at once (`payment_behavior=error_if_incomplete`; a declined card creates no account). The company is stored with `trial_status = 'active'` and `trial_billing = 'paid'`. Companies already on a trial (`trial_billing = 'auto'`) keep it and its rules (see `app/trial.js`). Texting stays on Small fleet and up; the Solo form has no texting checkbox.

The company code / booking slug is chosen during signup, reserved on the pending row, and is permanent after the account is created. Owners cannot change it in settings. The owner's phone number is required (US format, stored as E.164). If the optional business phone is left blank, it defaults to the owner phone.

Signup includes an optional Branding step: a logo (client-resized to a 384px PNG data URL under 180000 characters, the same limit as `invoice_settings.logo_data_url`) and a theme color (presets or a custom hex). Both can be skipped and edited later in Settings. The theme is stored on `invoice_settings.theme_color`. An empty value keeps the current teal-on-dark booking header; a custom hex becomes the booking and QR page header background, with text color chosen for WCAG 4.5:1 contrast. The public booking page loads `/book/<slug>/theme.css` so the color works under the page CSP.

If `invoice_settings.website` (Settings, Website) is a valid http(s) address, the public booking page shows it as a header link (bare domains are treated as `https://`). Other invoice settings stay off the public API.

Turnstile: set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. If the secret is empty (local tests), verification is skipped.

## Driver ride alerts (Web Push, Nov 19, 2026)

- Drivers tap **Turn on ride alerts** on their Rides screen. The browser subscription is stored in `push_subscriptions` (migration 0017).
- The Worker sends an RFC 8291 (aes128gcm) encrypted, RFC 8292 VAPID-signed push when a ride is assigned or reassigned (owner edit, regular-schedule Confirm, approval with a driver), and a lower-priority one when it is moved off a driver or cancelled. Pushes run in `ctx.waitUntil` after the response; a failed push never fails the assignment. 404/410 deletes the subscription (after a 10-minute grace for brand-new ones, since FCM briefly answers 410 right after subscribing).
- Lock-screen text is pickup day/time and a short pickup area only (no rider name, phone or street address).
- **Sound:** a push notification plays the phone's default notification sound. Web push cannot use a custom sound on iPhone or Android. When the app is open, it plays `/sounds/ride-alert.mp3` (chime + "You've got a ride"), vibrates, and shows a banner; it also checks for new rides every 30 s while open as a fallback.
- **iPhone:** push works only after Add to Home Screen (iOS 16.4+), opened from the Home Screen icon. The card explains this when Safari is not in standalone mode.
- Secrets: `VAPID_PUBLIC_KEY` (65-byte uncompressed P-256 point, base64url) and `VAPID_PRIVATE_KEY` (32-byte d, base64url). Optional var `VAPID_SUBJECT` (default `https://nudgedispatch.com`). Without the keys the feature is hidden. `PUSH_TEST_ENDPOINT_ORIGIN` is for local tests only.
- Sound source: `scripts/sounds/make-ride-alert.py` (original synthesized chime + Kokoro-82M TTS, Apache-2.0), sources in `app/sounds/source/`.
- Tests: `test/push.test.js` (RFC 8291 vectors, VAPID JWT), `test/push-api.test.js` (mock push service), `scripts/e2e/driver-alerts.mjs` (browser opt-in, assign, service worker push, banner + sound).

## Concierge admin (Dec 10, 2026)

`#/concierge-admin` (More > Admin, or Accounts for a platform admin session) lets Jesse add and edit hotels, invite concierges, resend or cancel invites, deactivate or reactivate people and hotels, and see commission record totals and recent requests. Routes are `/api/concierge-admin/*` in `app/concierge-admin-api.js`.

Access is decided on the server for every route: a signed-in platform admin session, or a signed-in company owner whose email is in the `PLATFORM_ADMIN_EMAILS` allowlist. Anyone else gets 404 (signed out: 401). The admin token is not accepted here. Actions are written to `admin_audit` as `cb.admin.*` (ids only: never links, tokens or email addresses). Setup links are shown once, can be emailed through Resend, and are otherwise copied or shared from the page. Migration `0031_concierge_hotel_contact.sql` adds optional hotel contact columns; the page works without it.

## Client ride messages (Dec 10, 2026, migration `0032_ride_reminders.sql`)

Two optional automatic messages per company, configured by the owner in More > Business > Client messages (`#/settings/messages`). Both are **off until the owner turns them on**.

- **Ride confirmation.** Sent once per ride 12 to 24 hours before pickup (default 24). The text names the company, pickup time and place, and links to `/c/<token>` where the client taps "Yes, all good" or "Something changed" (with a note). The owner sees Confirmed, Change requested, Awaiting reply or No reply on the ride (list and detail). "Something changed" and, optionally, "no reply 3 hours before pickup" send an owner push alert (the same opt-in alerts as new booking requests). A ride booked inside the window is sent about 5 minutes after booking, only when pickup is more than 2 hours away.
- **Thank-you.** Sent once, 30 to 60 minutes (default 45) after the ride is completed, for rides that were actually picked up (never cancelled rides). Includes the Business details review link when one is set.
- **Quiet hours** 9 PM to 8 AM Eastern: nothing is sent; a send moves to 8 AM (confirmation: never later than 2 hours before pickup, else it moves back to 8:30 PM the evening before, else it is skipped).
- **Channel.** Text first, through the same Bland add-on gates as On my way and Arrived (add-on on, paying, `SMS_MODE`, valid US/Canada number, metered and listed in Sent texts as "Ride confirmation" and "Thank you"). Email through Resend only when the client has no usable phone (or the company has no texting add-on) and `RIDE_REMINDER_FROM` is a verified sender. A client who taps "Stop these reminders" on the confirm page (`clients.reminders_optout_at`) gets nothing further.
- **Idempotency.** One `ride_reminders` row per ride and kind is claimed before anything is sent; the Bland and Resend calls carry an idempotency key. Failures retry up to 3 times, 15 minutes apart. The confirm token is random, only its SHA-256 is stored, and it is never logged.
- **Cron.** Runs from the existing `*/5 * * * *` Cron Trigger (no new schedule). Locked or trial-ended companies are skipped (same rule as concierge booking). At most 25 messages per run. Rides booked before an owner turned a message on, whose send time had already passed, are not messaged at the moment of switching on.
- Until migration 0032 is applied the Worker behaves exactly as before: the cron does nothing, the settings page says it needs a database update, and `/c/<token>` answers 404.
