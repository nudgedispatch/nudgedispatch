-- Iron Gate parity D (Dec 10, 2026): per-company review link for the one-tap "Ask for a review" text.
-- Additive only. NOT applied by the PR. The Worker works without it: the review text button answers "Add your
-- review link in More first" and saving a link answers "needs a database update first". Nothing else reads it.
ALTER TABLE invoice_settings ADD COLUMN review_url TEXT NOT NULL DEFAULT '';
