-- Rollback of 038_advances_and_loans. Take a backup first, and deploy the earlier code too (this release's code reads
-- the new tables and columns).
-- Lost: every advance / loan request, its approval timeline, skipped months and repayment records, the company's default
-- loan rate, and the notifications addressed to one administrator (loan requests and decisions).
-- Approved payslips keep the loan instalments in their frozen data and the run totals are unchanged, but reopening such a
-- month after the rollback recomputes it without them. Nothing else changes.
BEGIN;
DROP TABLE IF EXISTS loan_repayments;
DROP TABLE IF EXISTS loan_skips;
DROP TABLE IF EXISTS loan_steps;
DROP TABLE IF EXISTS loans;

-- Notifications addressed to one administrator would show to everyone at the site with the earlier code.
DELETE FROM notifications WHERE recipient_id IS NOT NULL;
DROP POLICY IF EXISTS company_isolation ON notifications;
DROP INDEX IF EXISTS notifications_recipient_idx;
ALTER TABLE notifications DROP COLUMN IF EXISTS recipient_id;
-- The policy as migration 025 builds it: the company, and every reference to another record must exist for the caller.
DO $$
DECLARE fk RECORD; chk TEXT := 'org_id = app_org()';
BEGIN
  FOR fk IN
    SELECT a.attname AS col, r.relname AS parent, ra.attname AS parent_col
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.confrelid
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND c.conrelid = 'notifications'::regclass AND cardinality(c.conkey) = 1 AND r.relname <> 'organizations'
  LOOP
    chk := chk || format(' AND (notifications.%1$I IS NULL OR EXISTS (SELECT 1 FROM %2$I p WHERE p.%3$I = notifications.%1$I))', fk.col, fk.parent, fk.parent_col);
  END LOOP;
  EXECUTE format('CREATE POLICY company_isolation ON notifications TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (%s)', chk);
END $$;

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
