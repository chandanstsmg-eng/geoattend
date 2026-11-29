-- Rollback of 040_one_open_session. No data changes: only the database's own guarantee of one open session per
-- employee goes, and two shift starts arriving together can again leave two open sessions (the API's check remains).
-- The code from this release does not need the index, so the earlier code and this code both run with or without it.
BEGIN;
DROP INDEX IF EXISTS tracking_sessions_one_open_per_employee;
DELETE FROM schema_migrations WHERE version = '040_one_open_session';
COMMIT;
