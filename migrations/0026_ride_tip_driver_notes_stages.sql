-- 0026 (Dec 9, 2026): tip, driver-only notes and extra round-trip stage times on rides.
-- Additive only: three new columns on rides, each with a default. Nothing is changed or removed.
-- Do not apply this file to a remote database from this checkout. Applying it to production needs Jesse's typed OK
-- and a D1 backup first. Apply it BEFORE the Worker that writes these columns (or any time after: see below).
--
-- The Worker checks for these columns at run time, so it is safe to deploy it BEFORE this migration:
--   * every ride reads and writes exactly as before (no tip, no driver notes, one-way progress steps only),
--   * saving a ride with a tip or driver notes answers "needs a database update first" and changes nothing,
--   * same-day round trips keep the old steps until the columns exist.
-- Once applied, the Worker notices within about 30 seconds without a redeploy.

-- tip_cents: whole cents, added to the fare when an invoice is created (invoices.amount_cents = fare + tip).
ALTER TABLE rides ADD COLUMN tip_cents INTEGER NOT NULL DEFAULT 0;
-- driver_notes: plain text for the office and the driver. No public page or rider link reads it.
ALTER TABLE rides ADD COLUMN driver_notes TEXT NOT NULL DEFAULT '';
-- stage_times_json: {"Dropped off": ms, "Return on my way": ms, "Return arrived": ms, "Return picked up": ms}
-- for same-day round trips. NULL for every other ride.
ALTER TABLE rides ADD COLUMN stage_times_json TEXT;
