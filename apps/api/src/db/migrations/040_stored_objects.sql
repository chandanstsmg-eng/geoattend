-- Photo storage inside the database (STORAGE_DRIVER=db), for hosts without a persistent disk or a bucket
-- (Vercel functions: their disk is temporary and not shared between instances). Same contract as the local driver:
-- uploads and downloads go through the API with short-lived signed tokens; an object key is written once only.
-- Only the API's owner login reads or writes it (lib/storage.ts); the restricted company login has no access.
-- Rollback: docs/migrations/040_rollback.sql (drops the table and every photo in it).
CREATE TABLE stored_objects (
  key          TEXT PRIMARY KEY CHECK (key ~ '^[A-Za-z0-9/_-]+\.(jpg|png)$'),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0),
  body         BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Large values are stored compressed out of line already; photos do not compress, so skip the attempt.
ALTER TABLE stored_objects ALTER COLUMN body SET STORAGE EXTERNAL;
REVOKE ALL ON stored_objects FROM PUBLIC;
