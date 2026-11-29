-- Rollback of 044_company_column_attendance_sessions. No record is lost: only the copied company column goes. The
-- policies of 025 come back exactly (company through the employee), and with them the slower per-row checks.
-- The application never names the column, so any code runs with or without it.
BEGIN;
DROP POLICY company_isolation ON tracking_sessions;
CREATE POLICY company_isolation ON tracking_sessions TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM users o WHERE o.id = tracking_sessions.employee_id))
  WITH CHECK (EXISTS (SELECT 1 FROM users o WHERE o.id = tracking_sessions.employee_id)
    AND (employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = tracking_sessions.employee_id))
    AND (shift_id IS NULL OR EXISTS (SELECT 1 FROM shifts p WHERE p.id = tracking_sessions.shift_id))
    AND (workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = tracking_sessions.workplace_id))
    AND (terminated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = tracking_sessions.terminated_by)));
DROP INDEX IF EXISTS tracking_sessions_org_open_idx;
DROP INDEX IF EXISTS tracking_sessions_org_date_idx;
DROP TRIGGER IF EXISTS tracking_sessions_org ON tracking_sessions;
ALTER TABLE tracking_sessions DROP COLUMN org_id;

DROP POLICY company_isolation ON attendance_records;
CREATE POLICY company_isolation ON attendance_records TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM users o WHERE o.id = attendance_records.employee_id))
  WITH CHECK (EXISTS (SELECT 1 FROM users o WHERE o.id = attendance_records.employee_id)
    AND (employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.employee_id))
    AND (workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = attendance_records.workplace_id))
    AND (shift_id IS NULL OR EXISTS (SELECT 1 FROM shifts p WHERE p.id = attendance_records.shift_id))
    AND (session_id IS NULL OR EXISTS (SELECT 1 FROM tracking_sessions p WHERE p.id = attendance_records.session_id))
    AND (photo_id IS NULL OR EXISTS (SELECT 1 FROM attendance_photos p WHERE p.id = attendance_records.photo_id))
    AND (end_photo_id IS NULL OR EXISTS (SELECT 1 FROM attendance_photos p WHERE p.id = attendance_records.end_photo_id))
    AND (face_reviewed_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.face_reviewed_by))
    AND (approved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.approved_by)));
DROP INDEX IF EXISTS attendance_records_org_date_idx;
DROP TRIGGER IF EXISTS attendance_records_org ON attendance_records;
ALTER TABLE attendance_records DROP COLUMN org_id;

DROP FUNCTION IF EXISTS org_of_employee();
DELETE FROM schema_migrations WHERE version = '044_company_column_attendance_sessions';
COMMIT;
