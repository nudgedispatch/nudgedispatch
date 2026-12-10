-- 0027 (Dec 9, 2026): per-company Google Tag Manager / Google Analytics 4 id for that company's booking page.
-- Additive only: one new column on booking_settings with a default. Nothing is changed or removed.
-- Do not apply this file to a remote database from this checkout. Applying it to production needs Jesse's typed OK
-- and a D1 backup first.
-- The Worker checks for the column at run time. Deployed before this migration, booking pages simply have no tag and
-- saving an id answers "needs a database update first" (clearing it still works). After the migration the Worker
-- picks the column up within about 30 seconds, no redeploy needed.
ALTER TABLE booking_settings ADD COLUMN analytics_id TEXT NOT NULL DEFAULT '';
