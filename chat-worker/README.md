# nudge-chat: assisted booking chat (Workers AI)

A rider types their trip in their own words on a Nudge booking page (`/book/<slug>/`); the assistant fills the
booking form. The rider still reviews and taps **Request this ride**. The assistant **never submits a booking and
never quotes a price**. When the company has no rate sheet (`quotes` null) it says the company confirms the fare after
the request is sent.

Assisted booking is an optional paid add-on, **$10 per month**, switched on per company in More. It ships off.
This Worker serves a company only while that company's public booking payload (`GET /api/public/book/<slug>` on
nudge-app) carries `assistedBooking.enabled: true`, which the app sends only when the add-on is paid in full and on.

**Status: code only. This Worker is not created on the Cloudflare account.** See "Deploy" below.

```
/book/<slug>/chat.js  --POST /api/chat { slug, message, state, ... }-->  nudge-chat Worker
                                                                          |- GET /api/public/book/<slug> via APP service binding (entitlement + company facts)
                                                                          |- Workers AI @cf/meta/llama-3.3-70b-instruct-fp8-fast (places + one friendly sentence)
                                                                          '- code: dates, hours, counts, flight, airport, vehicle, contact, price stripping
```

- **Fields out** use the Nudge form's names: `tripType` (`one-way|round-trip|hourly`), `hours`, `airportSide`
  (`pickup:CODE` / `dropoff:CODE`, only for airports in that company's `booking_settings`), `pickup`, `dropoff`,
  `stops`, `date`, `time`, `returnDate`, `returnTime`, `flight`, `passengers`, `luggage`, `vehicle`, `notes`.
  Contact comes back separately as `contact: { name, phone, email }`.
- **Privacy:** name, phone and email are read in code and removed from everything the model sees; a contact-only turn
  skips the model. Trip text (places, times) is sent to Workers AI. Cloudflare states Workers AI does not retain or train
  on customer content for standard inference. Jesse's OK is required before rider text goes to it for Nudge.
- **Limits:** allowed Origin required (CORS `https://app.nudgedispatch.com`), 500 chars/message, 8 KB body, 350 output
  tokens, 15 s model timeout, per-IP burst (8/min), daily caps per IP (25), per company (60) and Nudge-wide (120).
  Caps are sized so Nudge plus Iron Gate's reserved 150 messages/day fit inside the account's 10,000 free neurons/day.
- **Logs** carry shape only (counts, timings), never rider words.
- Dates and times are resolved in America/New_York (the same zone the booking page uses).
- Copied from the Iron Gate chat helper and generalised: `dates.js`, `contact.js`. The Iron Gate repo and its Worker are unchanged.

## Tests

`node --test test/chat-worker.test.js` (synthetic trips only; the AI is mocked, nothing calls the network).
There is no live-model test. If one is ever needed, run it locally with clearly fake addresses only.

## Deploy (needs Jesse's typed OK; not done)

1. `npx wrangler kv namespace create nudge-chat-kv`; put the id in `wrangler.toml`.
2. `npx wrangler deploy --config chat-worker/wrangler.toml` (new Worker; AI binding, `APP` service binding to nudge-app,
   rate-limit binding). The workers.dev URL is the `NUDGE_CHAT_URL` value nudge-app needs.
3. Smoke: `GET /health`; a POST with `Origin: https://app.nudgedispatch.com` for a company that has the add-on off returns 403.

## Rollback

Set `ALLOWED_ORIGINS` to an empty value and redeploy, or `npx wrangler delete --name nudge-chat`. Pages call the Worker
only when the company has the add-on on, so turning the add-on off in the app also stops the chat.
