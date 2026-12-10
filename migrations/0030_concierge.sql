-- Concierge booking, phase 1 (Dec 10, 2026). Additive only: new tables, no change to any existing table.
-- NOT applied by the PR. Apply only with Jesse's typed OK, after a D1 backup, before deploying the code that uses it.
-- Until it is applied the Worker behaves exactly as before: /concierge/ says "not open yet", the owner card in More
-- says it needs a database update, and no company route reads these tables.
--
-- Concierges are NOT users: they have their own table, their own password hashes and their own sessions
-- (cookie nudge_cb), so a concierge session can never open a company route and a company session can never
-- open a concierge route.

-- Hotels (created by Nudge admin at launch). lat/lng is the hotel's map point; it is the default pickup.
CREATE TABLE IF NOT EXISTS cb_hotels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  address TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 200),
  lat REAL,
  lng REAL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per concierge person. Invite-only: admin creates the row with a one-time setup token (hash only);
-- the concierge picks a password on /concierge/ with that token.
CREATE TABLE IF NOT EXISTS cb_concierges (
  id TEXT PRIMARY KEY,
  hotel_id TEXT NOT NULL REFERENCES cb_hotels(id),
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 80),
  password_hash TEXT NOT NULL DEFAULT '',
  password_salt TEXT NOT NULL DEFAULT '',
  password_iterations INTEGER NOT NULL DEFAULT 0,
  password_kdf TEXT NOT NULL DEFAULT '',
  setup_token_hash TEXT,
  setup_expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  policy_confirmed_at INTEGER,
  last_sign_in_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cb_concierges_hotel ON cb_concierges(hotel_id);
CREATE UNIQUE INDEX IF NOT EXISTS cb_concierges_setup ON cb_concierges(setup_token_hash) WHERE setup_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS cb_sessions (
  id TEXT PRIMARY KEY,
  concierge_id TEXT NOT NULL REFERENCES cb_concierges(id),
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cb_sessions_concierge ON cb_sessions(concierge_id);

-- Platform settings (commission rule, busy-driver behaviour, reply window, search radius, ranking, driver visibility).
-- One JSON value per key; code defaults apply for any missing key. Changed only through the admin-token API.
CREATE TABLE IF NOT EXISTS cb_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Per-company concierge network settings. No row = not accepting concierge bookings (off by default).
CREATE TABLE IF NOT EXISTS cb_company_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  accept_bookings INTEGER NOT NULL DEFAULT 0 CHECK (accept_bookings IN (0, 1)),
  show_drivers INTEGER NOT NULL DEFAULT 1 CHECK (show_drivers IN (0, 1)),
  base_address TEXT NOT NULL DEFAULT '' CHECK (length(base_address) <= 200),
  base_lat REAL,
  base_lng REAL,
  service_miles REAL NOT NULL DEFAULT 10,
  terms_version TEXT NOT NULL DEFAULT '',
  joined_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- One guest booking request, sent to one company at a time. Resending to another company makes a new row
-- that points back at the first (parent_id), so each company's answer stays on the record.
-- status: sent -> accepted | declined | expired | returned (requested driver busy) | cancelled (by concierge) | withdrawn
-- ride_id is set on accept: the request becomes a normal ride in that company's app.
CREATE TABLE IF NOT EXISTS cb_requests (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  concierge_id TEXT NOT NULL REFERENCES cb_concierges(id),
  hotel_id TEXT NOT NULL REFERENCES cb_hotels(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  status TEXT NOT NULL CHECK (status IN ('sent', 'accepted', 'declined', 'expired', 'returned', 'cancelled', 'withdrawn')),
  trip_json TEXT NOT NULL,
  guest_name TEXT NOT NULL DEFAULT '',
  guest_phone TEXT NOT NULL DEFAULT '',
  pickup_date TEXT NOT NULL,
  pickup_time TEXT NOT NULL,
  vehicle_id TEXT NOT NULL DEFAULT '',
  vehicle_name TEXT NOT NULL DEFAULT '',
  estimate_cents INTEGER,
  estimate_json TEXT,
  locked_cents INTEGER,
  requested_driver_id TEXT,
  assigned_driver_id TEXT,
  driver_changed INTEGER NOT NULL DEFAULT 0,
  busy_mode TEXT NOT NULL DEFAULT '',
  ride_id TEXT UNIQUE,
  reason TEXT NOT NULL DEFAULT '',
  reply_by INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  seen_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cb_requests_concierge ON cb_requests(concierge_id, created_at);
CREATE INDEX IF NOT EXISTS cb_requests_company ON cb_requests(company_id, status, reply_by);
CREATE INDEX IF NOT EXISTS cb_requests_open ON cb_requests(status, reply_by);

-- Favorite drivers, per concierge.
CREATE TABLE IF NOT EXISTS cb_favorites (
  concierge_id TEXT NOT NULL REFERENCES cb_concierges(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  driver_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (concierge_id, driver_user_id)
);

-- Commission ledger: one line per completed concierge ride. Records what is owed; no money moves.
-- rule_json snapshots the rule used, so a later settings change never rewrites past lines.
-- status 'void' when the completion is undone or the ride is cancelled.
CREATE TABLE IF NOT EXISTS cb_commissions (
  id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  concierge_id TEXT NOT NULL,
  hotel_id TEXT NOT NULL,
  fare_cents INTEGER NOT NULL,
  commission_cents INTEGER NOT NULL,
  rule_json TEXT NOT NULL,
  earned_month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'earned' CHECK (status IN ('earned', 'void')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cb_commissions_concierge ON cb_commissions(concierge_id, earned_month);
CREATE INDEX IF NOT EXISTS cb_commissions_company ON cb_commissions(company_id, earned_month);
