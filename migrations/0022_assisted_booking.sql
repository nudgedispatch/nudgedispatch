-- Assisted booking: an optional paid add-on ($10/month) any company can switch on in More.
-- The typed booking assistant (nudge-chat Worker) fills the public booking form; the rider still sends the request.
-- Additive only. Defaults keep every existing company off.
--
-- assisted_booking_enabled:      the owner's switch in More. Ships 0 (off). The server refuses 1 until the add-on is paid.
-- assisted_booking_grant:        'none' = billed on the company's Stripe subscription (add-on invoice must be paid);
--                                'paid' = a platform admin recorded payment collected outside Stripe (needs paid_through);
--                                'comped' = a platform admin waived the charge (paid_through optional).
-- assisted_booking_paid_through: end of the period that is paid (ms). Set from the paid Stripe invoice line for the add-on
--                                price, or by the admin for 'paid' / 'comped'. Past it, the add-on counts as unpaid.
-- assisted_booking_item_id:      the Stripe subscription item for the add-on price (empty until the add-on is added).
ALTER TABLE companies ADD COLUMN assisted_booking_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN assisted_booking_updated_at INTEGER;
ALTER TABLE companies ADD COLUMN assisted_booking_grant TEXT NOT NULL DEFAULT 'none' CHECK (assisted_booking_grant IN ('none', 'paid', 'comped'));
ALTER TABLE companies ADD COLUMN assisted_booking_paid_through INTEGER;
ALTER TABLE companies ADD COLUMN assisted_booking_item_id TEXT;

-- Per-company assistant wording (not entitlement): {"v":1,"serviceArea":"...","fareNote":"..."}. Empty = defaults.
ALTER TABLE booking_settings ADD COLUMN assisted_booking_json TEXT NOT NULL DEFAULT '';
