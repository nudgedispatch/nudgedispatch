-- Concierge admin page (Dec 10, 2026): an optional contact for each hotel. Additive only: three nullable-by-default
-- text columns on cb_hotels. NOT applied by the PR. Apply only with Jesse's typed OK, after a D1 backup.
-- The Worker probes for these columns, so deploying the code first is safe: the hotel contact fields are simply
-- hidden until this is applied. Nothing else in the admin page needs it.
ALTER TABLE cb_hotels ADD COLUMN contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE cb_hotels ADD COLUMN contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE cb_hotels ADD COLUMN contact_phone TEXT NOT NULL DEFAULT '';
