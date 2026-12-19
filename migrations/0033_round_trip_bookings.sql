-- 0033 (Dec 19, 2026): two-leg round-trip booking container (ported from the Iron Gate CRM, migration 0019).
-- Additive only: one new table, five new rides columns, two indexes. Nothing is changed or removed.
-- Apply to production only with Jesse's OK, and only after a D1 backup.
--
-- One booking container (client + contact, booking-level quote / total, derived status) owns two
-- independent leg rows in rides (leg 1 outbound, leg 2 return). Both legs also share group_id, so the
-- 0020 links (trial counting, decline-both, "leg N of 2" labels, per-ride invoices) keep working.
-- Existing single-row rides, legacy same-day round trips (one row with return_date) and legacy
-- 0020 split legs (group_id, no booking_id) continue unchanged.
--
-- The Worker checks for this schema at run time, so it is safe to deploy the Worker BEFORE this migration:
-- round trips are then stored exactly as before (same-day one row, different-date two group_id legs).

CREATE TABLE IF NOT EXISTS bookings (
  id              TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL REFERENCES companies(id),
  client_id       TEXT NOT NULL REFERENCES clients(id),
  group_id        TEXT NOT NULL DEFAULT '',
  contact_name    TEXT NOT NULL DEFAULT '',
  contact_phone   TEXT NOT NULL DEFAULT '',
  contact_email   TEXT NOT NULL DEFAULT '',
  trip_type       TEXT NOT NULL DEFAULT 'round-trip',
  -- Booking-level quote (estimate shown / quoted) and final total, whole cents. NULL = not set.
  quote_cents     INTEGER,
  total_cents     INTEGER,
  payment         TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment IN ('unpaid', 'invoiced', 'paid')),
  -- Derived from the two legs and refreshed after leg changes (key, e.g. in_progress_return_pending).
  status          TEXT NOT NULL DEFAULT 'scheduled',
  return_mode     TEXT NOT NULL DEFAULT 'scheduled' CHECK (return_mode IN ('scheduled', 'on_call')),
  mirror_stops    INTEGER NOT NULL DEFAULT 1,
  -- Booking-level invoice (one invoices row attached to leg 1). '' = none.
  invoice_id      TEXT NOT NULL DEFAULT '',
  notes           TEXT NOT NULL DEFAULT '',
  source          TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_company_client ON bookings (company_id, client_id);
CREATE INDEX IF NOT EXISTS bookings_company_group ON bookings (company_id, group_id);

-- booking_id: bookings.id of the container, '' for rides that are not part of a two-leg booking.
ALTER TABLE rides ADD COLUMN booking_id TEXT NOT NULL DEFAULT '';
-- return_mode: 'scheduled' or 'on_call' ("text when ready"); meaningful on leg 2.
ALTER TABLE rides ADD COLUMN return_mode TEXT NOT NULL DEFAULT 'scheduled' CHECK (return_mode IN ('scheduled', 'on_call'));
-- customer_ready_at: epoch ms when the customer said they are ready for the return; '' = not yet.
ALTER TABLE rides ADD COLUMN customer_ready_at TEXT NOT NULL DEFAULT '';
-- leg_outcome: '' | 'completed' | 'cancelled' | 'no_show'.
ALTER TABLE rides ADD COLUMN leg_outcome TEXT NOT NULL DEFAULT '' CHECK (leg_outcome IN ('', 'completed', 'cancelled', 'no_show'));
-- fare_split: this leg's share of the round-trip fare in whole cents (driver pay / trip reports). NULL = use fare_cents.
ALTER TABLE rides ADD COLUMN fare_split INTEGER;

CREATE INDEX IF NOT EXISTS rides_company_booking ON rides (company_id, booking_id);
