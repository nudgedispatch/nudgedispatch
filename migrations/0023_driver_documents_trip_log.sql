-- 0023 (Dec 7, 2026): driver documents and the per-ride trip report. Additive only.
-- Do not apply this file to a remote database from this checkout. Applying it to production needs
-- Jesse's typed OK and a D1 backup first (see BUILD-REPORT.md).
-- The Worker tolerates every object here being missing: with no tables the document routes answer
-- "database update needed", the assignment gate stays off, and progress taps skip the trip log.

-- Per-company switch. 0 = off (default): nobody is blocked from rides by documents.
ALTER TABLE companies ADD COLUMN require_driver_docs INTEGER NOT NULL DEFAULT 0;

-- One row per uploaded file. driver_user_id is the same users.id as drivers.user_id (the roster row
-- createDriver makes); there is no FK to drivers because legacy email-invite drivers may have no roster row.
-- Image bytes live in R2 (DOC_BUCKET) under r2_key; D1 keeps only metadata.
-- "missing" is derived (no row). "expired" is also derived at read time from expires_on; it is stored
-- only when OCR read a date that had already passed at upload.
CREATE TABLE driver_documents (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  driver_user_id TEXT NOT NULL REFERENCES users(id),
  doc_type TEXT NOT NULL CHECK (doc_type IN ('license_front', 'license_back', 'insurance', 'registration')),
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'superseded')),
  ocr_result TEXT NOT NULL DEFAULT 'skipped' CHECK (ocr_result IN ('valid', 'expired', 'unreadable', 'skipped')),
  ocr_expires_on TEXT,
  expires_on TEXT,
  reject_reason TEXT NOT NULL DEFAULT '',
  uploaded_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by_user_id TEXT,
  purged_at INTEGER
);
CREATE INDEX driver_documents_driver ON driver_documents(company_id, driver_user_id, doc_type, uploaded_at);
CREATE INDEX driver_documents_review ON driver_documents(company_id, status);

-- Every document view (driver, fleet owner, platform admin), upload, review and switch change.
-- Append-only.
CREATE TABLE driver_document_audit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  doc_id TEXT NOT NULL DEFAULT '',
  driver_user_id TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('driver', 'owner', 'platform')),
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX driver_document_audit_company ON driver_document_audit(company_id, created_at);
CREATE TRIGGER driver_document_audit_no_update BEFORE UPDATE ON driver_document_audit
BEGIN SELECT RAISE(ABORT, 'driver_document_audit is append-only'); END;
CREATE TRIGGER driver_document_audit_no_delete BEFORE DELETE ON driver_document_audit
BEGIN SELECT RAISE(ABORT, 'driver_document_audit is append-only'); END;

-- Trip report: ordered, append-only log of addresses and stop taps per ride.
-- (Named ride_trip_log because rides.stops_json already holds the planned stops.)
CREATE TABLE ride_trip_log (
  id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL REFERENCES rides(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('pickup', 'stop', 'dropoff', 'arrived', 'departed', 'correction')),
  source TEXT NOT NULL CHECK (source IN ('progress', 'planned', 'driver')),
  address TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 200),
  lat REAL,
  lng REAL,
  ref_seq INTEGER,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  actor_user_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('driver', 'owner')),
  created_at INTEGER NOT NULL,
  UNIQUE (ride_id, seq)
);
CREATE INDEX ride_trip_log_company ON ride_trip_log(company_id, ride_id);
CREATE TRIGGER ride_trip_log_no_update BEFORE UPDATE ON ride_trip_log
BEGIN SELECT RAISE(ABORT, 'ride_trip_log is append-only'); END;
CREATE TRIGGER ride_trip_log_no_delete BEFORE DELETE ON ride_trip_log
BEGIN SELECT RAISE(ABORT, 'ride_trip_log is append-only'); END;
