-- 0025 (Dec 9, 2026): owner trip report with driver hours (duty log), per-trip snapshots and an export audit.
-- Additive only: three new tables, their indexes and append-only triggers. No existing table is changed.
-- Do not apply this file to a remote database from this checkout. Applying it to production needs
-- Jesse's typed OK and a D1 backup first. Apply it BEFORE the Worker that writes these tables.
-- The Worker tolerates every object here being missing: the report then lists live rides only, duty taps
-- answer "database update needed", and ride steps, assignments and cancellations skip the new records.
-- No retention job and no purge. Rows stay. The report shows a rolling 90-day window by query filter
-- (TRIP_REPORT_WINDOW_DAYS in app/trip-report.js), the same way Iron Gate keeps its rows.
-- Everything is per company (company_id on every row, one hash chain per company).
-- Do not UPDATE or DELETE these rows. A correction is a new duty event. Triggers reject both.

-- Driver hours: one row each time a person taps On duty / Driving / On break / Off duty, when a ride step
-- starts driving automatically, or when the fleet owner adds a correction (with a reason).
-- user_id is users.id (a driver, or the owner of an individual account). No FK so a removed driver keeps history.
CREATE TABLE duty_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  user_id TEXT NOT NULL,
  person_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('on_duty', 'driving', 'on_break', 'off_duty')),
  server_ts INTEGER NOT NULL,
  client_ts INTEGER,
  ride_id TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('driver', 'owner')),
  source TEXT NOT NULL CHECK (source IN ('driver_tap', 'ride_progress', 'owner_correction')),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  vehicle TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '',
  prev_hash TEXT NOT NULL,
  row_hash TEXT NOT NULL,
  UNIQUE (company_id, seq)
);
CREATE INDEX duty_events_person ON duty_events(company_id, user_id, server_ts);
CREATE INDEX duty_events_company_ts ON duty_events(company_id, server_ts);
CREATE TRIGGER duty_events_no_update BEFORE UPDATE ON duty_events
BEGIN SELECT RAISE(ABORT, 'duty_events is append-only'); END;
CREATE TRIGGER duty_events_no_delete BEFORE DELETE ON duty_events
BEGIN SELECT RAISE(ABORT, 'duty_events is append-only'); END;

-- Point-in-time trip record, written when a ride is assigned to a driver, completed, or cancelled.
-- The live ride stays editable and can be deleted; this row is what the report uses after that.
-- No FK to rides, so deleting a ride cannot cascade into it. stops is a JSON array of addresses in trip
-- order (planned stops plus stops the driver added); stages is JSON with the step times and the stop log.
CREATE TABLE trip_snapshots (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  ride_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('assigned', 'completed', 'cancelled')),
  user_id TEXT NOT NULL DEFAULT '',
  driver_name TEXT NOT NULL DEFAULT '',
  vehicle TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '',
  passenger TEXT NOT NULL DEFAULT '',
  pickup TEXT NOT NULL DEFAULT '',
  dropoff TEXT NOT NULL DEFAULT '',
  stops TEXT NOT NULL DEFAULT '',
  trip_type TEXT NOT NULL DEFAULT '',
  scheduled_time TEXT NOT NULL DEFAULT '',
  service_date TEXT NOT NULL DEFAULT '',
  stages TEXT NOT NULL DEFAULT '',
  billed_hours REAL,
  fare_cents INTEGER,
  server_ts INTEGER NOT NULL,
  actor_user_id TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  prev_hash TEXT NOT NULL,
  row_hash TEXT NOT NULL,
  UNIQUE (company_id, seq)
);
CREATE INDEX trip_snapshots_date ON trip_snapshots(company_id, service_date);
CREATE INDEX trip_snapshots_driver ON trip_snapshots(company_id, user_id, service_date);
CREATE INDEX trip_snapshots_ride ON trip_snapshots(company_id, ride_id);
CREATE TRIGGER trip_snapshots_no_update BEFORE UPDATE ON trip_snapshots
BEGIN SELECT RAISE(ABORT, 'trip_snapshots is append-only'); END;
CREATE TRIGGER trip_snapshots_no_delete BEFORE DELETE ON trip_snapshots
BEGIN SELECT RAISE(ABORT, 'trip_snapshots is append-only'); END;

-- One row each time an owner exports the report: who, when, the range and filters, and the file checksum.
CREATE TABLE trip_report_exports (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  created_at INTEGER NOT NULL,
  actor_user_id TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  driver_user_id TEXT NOT NULL DEFAULT '',
  vehicle TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL CHECK (format IN ('csv', 'html')),
  sha256 TEXT NOT NULL,
  chain_ok INTEGER NOT NULL CHECK (chain_ok IN (0, 1)),
  byte_length INTEGER NOT NULL
);
CREATE INDEX trip_report_exports_company ON trip_report_exports(company_id, created_at);
