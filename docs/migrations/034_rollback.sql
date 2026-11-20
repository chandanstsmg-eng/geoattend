-- Rollback of 034_payroll_statutory_and_carry_forward. Runs, payslips (with the statutory lines frozen in their
-- data), adjustments, attendance and every other record stay.
-- Lost: each company's PF / ESI / Professional Tax settings, each employee's PF / ESI / PT opt-outs, monthly TDS
-- and separate basic, and the carry-forward bookkeeping. Carried-forward deductions still live (not voided) stay
-- as ordinary DEDUCTION adjustments with their "Carried forward from <Mon YYYY>" note; voided ones are removed,
-- because the earlier code has no notion of a voided adjustment and would deduct them again.
-- Take a backup first. The code from this release reads these tables and columns, so deploy the earlier code too.
BEGIN;
DROP TRIGGER IF EXISTS pay_adjustments_carry_keep ON pay_adjustments;
DROP FUNCTION IF EXISTS pay_carry_is_kept();
DELETE FROM pay_adjustments WHERE voided_at IS NOT NULL;

-- Back to the policy migration 025 created.
DROP POLICY IF EXISTS company_isolation ON pay_adjustments;
CREATE POLICY company_isolation ON pay_adjustments TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM users o WHERE o.id = pay_adjustments.employee_id))
  WITH CHECK (EXISTS (SELECT 1 FROM users o WHERE o.id = pay_adjustments.employee_id)
              AND (pay_adjustments.employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = pay_adjustments.employee_id))
              AND (pay_adjustments.created_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = pay_adjustments.created_by)));

DROP INDEX IF EXISTS pay_adjustments_carried_from_run_idx;
DROP INDEX IF EXISTS pay_adjustments_carry_key;
ALTER TABLE pay_adjustments
  DROP CONSTRAINT IF EXISTS pay_adjustments_carry_check,
  DROP COLUMN IF EXISTS void_reason,
  DROP COLUMN IF EXISTS voided_by,
  DROP COLUMN IF EXISTS voided_at,
  DROP COLUMN IF EXISTS carried_from_run,
  DROP COLUMN IF EXISTS carried_from_month,
  DROP COLUMN IF EXISTS source;

ALTER TABLE employee_pay
  DROP COLUMN IF EXISTS basic_monthly,
  DROP COLUMN IF EXISTS tds_monthly,
  DROP COLUMN IF EXISTS pt_opt_out,
  DROP COLUMN IF EXISTS esi_opt_out,
  DROP COLUMN IF EXISTS pf_opt_out;

DROP TABLE IF EXISTS payroll_settings;
DELETE FROM schema_migrations WHERE version = '034_payroll_statutory_and_carry_forward';
COMMIT;
