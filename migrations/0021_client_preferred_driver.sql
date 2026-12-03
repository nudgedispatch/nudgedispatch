-- 0021 (Dec 3, 2026): preferred driver on the client record.
-- Additive only. NULL = no preferred driver. Holds a users.id of a driver in the same company.
-- The Worker checks the driver is still on the roster every time it reads this, so a stale id is
-- harmless, and deleteDriver also clears it. The Worker tolerates the column being missing
-- (clients list/get/save work, setting a preferred driver answers 409 "database update needed").
ALTER TABLE clients ADD COLUMN preferred_driver_user_id TEXT;

-- Same migration (folded in from a planned 0022 so one migration ships the whole feature): rider receipt link for fleet invoices. Additive only.
-- receipt_token is a random 256-bit URL-safe string created the first time the owner opens a fleet invoice.
-- The public page /r/<token> shows the invoice number, amount and a first-name driver picker, and nothing else.
-- The Worker tolerates this column being missing (invoices still open, there is just no receipt link).
ALTER TABLE invoices ADD COLUMN receipt_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_receipt_token ON invoices(receipt_token) WHERE receipt_token IS NOT NULL;
