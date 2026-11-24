-- Rollback of 037_payroll_approval. Take a backup first, and deploy the earlier code too (this release's code reads
-- the new table and columns). Roll back 038 first when it is applied (its loan notifications use recipient_id).
-- Lost: every approval request (who asked, notes, snapshots, rejections), who processed and who marked a month paid,
-- and the notifications addressed to one administrator (payroll decisions sent to the requester; the earlier code
-- would show them to every owner) and the payroll notification types. Runs and payslips are untouched. Approved months that were not yet processed
-- become visible to their employees again (the earlier code shows every current run's payslips).
BEGIN;
DROP TABLE IF EXISTS payroll_approval_requests;

DROP POLICY IF EXISTS company_isolation ON payroll_runs;
CREATE POLICY company_isolation ON payroll_runs TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payroll_runs.approved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.approved_by))
              AND (payroll_runs.superseded_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.superseded_by)));
ALTER TABLE payroll_runs DROP COLUMN IF EXISTS processed_at, DROP COLUMN IF EXISTS processed_by, DROP COLUMN IF EXISTS paid_by;

-- The payroll notification types are unknown to the earlier code.
DELETE FROM notifications WHERE recipient_id IS NOT NULL OR type IN ('PAYROLL_APPROVAL_REQUESTED', 'PAYROLL_APPROVED', 'PAYROLL_REJECTED', 'PAYSLIP_PUBLISHED');
DROP POLICY IF EXISTS company_isolation ON notifications;
CREATE POLICY company_isolation ON notifications TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (notifications.employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = notifications.employee_id))
              AND (notifications.workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = notifications.workplace_id))
              AND (notifications.session_id IS NULL OR EXISTS (SELECT 1 FROM tracking_sessions p WHERE p.id = notifications.session_id)));
DROP INDEX IF EXISTS notifications_recipient_idx;
ALTER TABLE notifications DROP COLUMN IF EXISTS recipient_id;

DELETE FROM schema_migrations WHERE version = '037_payroll_approval';
COMMIT;
