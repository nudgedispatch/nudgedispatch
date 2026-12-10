-- Client ride messages (Dec 10, 2026): ride-confirmation reminder and post-ride thank-you text.
-- Additive only. NOT applied by the PR and never applied to a remote database from a checkout. The Worker works without it:
-- the cron does nothing, the owner settings page says "needs a database update first", and the public confirm link answers 404.

-- Per company switches and wording. Both messages default to OFF, so applying this changes nothing until an owner turns one on.
-- confirm_hours: 12..24 hours before pickup. thanks_delay_min: 30..60 minutes after the ride is completed.
-- *_enabled_at: when the owner switched the message on; rides already past their reminder time then are not texted.
-- confirm_text / thanks_text: the owner's own wording ('' = the default wording). thanks_review: add the Business details review link.
CREATE TABLE IF NOT EXISTS ride_reminder_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  confirm_on INTEGER NOT NULL DEFAULT 0 CHECK (confirm_on IN (0, 1)),
  confirm_hours INTEGER NOT NULL DEFAULT 24 CHECK (confirm_hours BETWEEN 12 AND 24),
  confirm_enabled_at INTEGER,
  confirm_noreply_flag INTEGER NOT NULL DEFAULT 1 CHECK (confirm_noreply_flag IN (0, 1)),
  confirm_text TEXT NOT NULL DEFAULT '',
  thanks_on INTEGER NOT NULL DEFAULT 0 CHECK (thanks_on IN (0, 1)),
  thanks_delay_min INTEGER NOT NULL DEFAULT 45 CHECK (thanks_delay_min BETWEEN 30 AND 60),
  thanks_enabled_at INTEGER,
  thanks_review INTEGER NOT NULL DEFAULT 1 CHECK (thanks_review IN (0, 1)),
  thanks_text TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

-- One row per ride and kind: the idempotency record. A row exists before anything is sent (status 'sending'), so two cron runs
-- can never both send. token_hash is the SHA-256 of the client's confirm-page token; the token itself is never stored.
-- response: '' (none yet), 'yes' (all good) or 'changed' (with response_note). pickup_key: "date time" the client answered for.
CREATE TABLE IF NOT EXISTS ride_reminders (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  ride_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('confirm', 'thanks')),
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'skipped')),
  channel TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER,
  token_hash TEXT,
  pickup_key TEXT NOT NULL DEFAULT '',
  sent_at INTEGER,
  response TEXT NOT NULL DEFAULT '' CHECK (response IN ('', 'yes', 'changed')),
  response_note TEXT NOT NULL DEFAULT '',
  responded_at INTEGER,
  noreply_flagged_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ride_reminders_ride_kind ON ride_reminders(ride_id, kind);
CREATE UNIQUE INDEX IF NOT EXISTS ride_reminders_token ON ride_reminders(token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS ride_reminders_company ON ride_reminders(company_id, created_at);

-- A client who taps "Stop these reminders" on the confirm page gets no more automatic confirmation or thank-you messages.
ALTER TABLE clients ADD COLUMN reminders_optout_at INTEGER;
