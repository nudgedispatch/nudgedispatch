-- 0024 (Dec 9, 2026): per-company "Free account (no charge)" switch for the platform admin. Additive only.
-- Do not apply this file to a remote database from this checkout. Applying it to production needs
-- Jesse's typed OK and a D1 backup first. Apply it BEFORE deploying the Worker that reads the column.
-- The Worker tolerates the column being missing: with no column every company is non-exempt, nothing changes,
-- and the new admin route answers "database update needed" instead of changing anything.

-- 1 = free account: no trial limit, no conversion to paid, no billing lock, no subscription or setup fee.
-- 0 (default) = normal rules. Existing rows become 0.
ALTER TABLE companies ADD COLUMN billing_exempt INTEGER NOT NULL DEFAULT 0 CHECK (billing_exempt IN (0, 1));
-- When the switch was last turned ON (ms since epoch); NULL when never on. Who/when is also in admin_audit.
ALTER TABLE companies ADD COLUMN billing_exempt_at INTEGER;
