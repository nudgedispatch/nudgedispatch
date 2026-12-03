-- 0022 (Dec 3, 2026): rider receipt link for fleet invoices. Additive only.
-- receipt_token is a random 256-bit URL-safe string created the first time the owner opens a fleet invoice.
-- The public page /r/<token> shows the invoice number, amount and a first-name driver picker, and nothing else.
-- The Worker tolerates this column being missing (invoices still open, there is just no receipt link).
ALTER TABLE invoices ADD COLUMN receipt_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_receipt_token ON invoices(receipt_token) WHERE receipt_token IS NOT NULL;
