-- Rollback of 042_photo_reference_indexes. No data changes: the retention job's "photo still in use?" check becomes a
-- full scan per photo again (slow once a company has many old photos). Any code runs with or without these indexes.
BEGIN;
DROP INDEX IF EXISTS session_breaks_photo_idx;
DROP INDEX IF EXISTS notifications_session_idx;
DROP INDEX IF EXISTS employee_faces_photo_idx;
DROP INDEX IF EXISTS overtime_entries_end_photo_idx;
DROP INDEX IF EXISTS overtime_entries_start_photo_idx;
DROP INDEX IF EXISTS attendance_records_end_photo_idx;
DROP INDEX IF EXISTS attendance_records_photo_idx;
DELETE FROM schema_migrations WHERE version = '042_photo_reference_indexes';
COMMIT;
