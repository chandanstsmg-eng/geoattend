-- Rollback of 038_advances_and_loans. Take a backup first, and deploy the earlier code too (this release's code reads
-- the new tables and columns).
-- Lost: every advance / loan request, its approval timeline, skipped months and repayment records, the company's default
-- loan rate, and the loan notifications (requests and decisions).
-- Approved payslips keep the loan instalments in their frozen data and the run totals are unchanged, but reopening such a
-- month after the rollback recomputes it without them. Nothing else changes.
BEGIN;
DROP TABLE IF EXISTS loan_repayments;
DROP TABLE IF EXISTS loan_skips;
DROP TABLE IF EXISTS loan_steps;
DROP TABLE IF EXISTS loans;

-- The loan notification types are unknown to the earlier code. notifications.recipient_id, its index and policy check
-- belong to migration 037 and stay (docs/migrations/037_rollback.sql removes them).
DELETE FROM notifications WHERE type IN ('LOAN_REQUESTED', 'LOAN_DECIDED');

-- Back to the policy migration 036 created.
DROP POLICY IF EXISTS company_isolation ON payroll_settings;
CREATE POLICY company_isolation ON payroll_settings TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payroll_settings.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.updated_by))
              AND (payroll_settings.payslip_updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.payslip_updated_by)));
ALTER TABLE payroll_settings
  DROP COLUMN IF EXISTS loan_settings_updated_at,
  DROP COLUMN IF EXISTS loan_settings_updated_by,
  DROP COLUMN IF EXISTS loan_default_rate;

DELETE FROM schema_migrations WHERE version = '038_advances_and_loans';
COMMIT;
