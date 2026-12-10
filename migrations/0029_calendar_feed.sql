-- Iron Gate parity E (Dec 10, 2026): owner calendar feed links. Additive only. NOT applied by the PR.
-- One row per link. Only a SHA-256 hash of the link's secret is stored, so a database copy can't open anyone's feed;
-- the full link is shown to the owner once, when they create it. An owner has at most one live link: making a new one
-- or turning the feed off sets revoked_at on the old row, and a revoked or unknown link answers 404.
-- The Worker works without this table: the calendar card in More says "needs a database update first" and /cal/ links 404.
CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS calendar_feed_tokens_owner ON calendar_feed_tokens(company_id, user_id);
