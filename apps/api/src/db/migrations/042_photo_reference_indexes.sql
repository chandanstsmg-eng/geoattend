-- Indexes for the reverse look-up "is this photo still in use?" (modules/jobs/retention.ts PHOTO_IN_USE).
-- Rollback: docs/migrations/042_rollback.sql.
--
-- The hourly retention job asks, for every photo of a company past its retention date, whether an attendance record,
-- an overtime entry or a face reference still points at it. None of those columns was indexed, so each photo meant a
-- full scan of attendance_records: measured on the audit's synthetic data (docs/audit/DATABASE_AUDIT_REPORT.md,
-- 112,555 photos and records), the job's photo query ran for minutes instead of milliseconds, beyond the 30 s query
-- timeout, so the job failed every hour once photos were old enough, whether or not photo deletion is switched on.
--
-- Additive: no row changes. Partial indexes (only rows that hold a photo), so they stay small. Each CREATE INDEX
-- blocks writes to its table while it builds (measured: about a second at 112,000 attendance records); reads continue.
-- On a large live database, build them first with CREATE INDEX CONCURRENTLY under the same names: IF NOT EXISTS
-- then skips them here.
CREATE INDEX IF NOT EXISTS attendance_records_photo_idx     ON attendance_records (photo_id)     WHERE photo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attendance_records_end_photo_idx ON attendance_records (end_photo_id) WHERE end_photo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS overtime_entries_start_photo_idx ON overtime_entries (start_photo_id) WHERE start_photo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS overtime_entries_end_photo_idx   ON overtime_entries (end_photo_id)   WHERE end_photo_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS employee_faces_photo_idx         ON employee_faces (photo_id);
-- Two more foreign keys on growing tables that a parent delete has to search (demo reset deletes sessions and photos,
-- modules/demo/demo.routes.ts): notifications.session_id (ON DELETE SET NULL: every deleted session scanned all
-- notifications) and session_breaks.photo_id. The other foreign keys without an index point at users, shifts,
-- workplaces, organizations, editions or platform administrators, which the application never deletes; see
-- docs/audit/DATABASE_AUDIT_REPORT.md for the full list and why each is left alone.
CREATE INDEX IF NOT EXISTS notifications_session_idx  ON notifications (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS session_breaks_photo_idx   ON session_breaks (photo_id)  WHERE photo_id IS NOT NULL;
