-- Rollback of 036_roles_statutory_bank. Take a backup first, and deploy the earlier code too (this release's
-- code reads the new table and columns).
-- Lost: every employee's statutory numbers and bank details (employee_pay_identity), the company payslip details.
-- Managers and accountants become SUPERVISORS (managers keep their sites; accountants have none and are
-- deactivated, because a supervisor without a site cannot be signed in safely by the earlier code). Their sign-ins end.
-- Reimbursement adjustments are removed (the earlier code does not know the kind and would fail on them); approved
-- payslips keep them in their frozen data and the run totals are unchanged, but reopening such a month after the
-- rollback recomputes it without them.
BEGIN;
UPDATE refresh_tokens SET revoked_at = now()
  WHERE revoked_at IS NULL AND user_id IN (SELECT user_id FROM administrator_profiles WHERE access IN ('MANAGER', 'ACCOUNTANT'));
UPDATE users SET is_active = false, updated_at = now()
  WHERE id IN (SELECT user_id FROM administrator_profiles WHERE access = 'ACCOUNTANT');
ALTER TABLE administrator_profiles DROP CONSTRAINT IF EXISTS administrator_profiles_accountant_sites_check;
UPDATE administrator_profiles SET access = 'SUPERVISOR' WHERE access IN ('MANAGER', 'ACCOUNTANT');
ALTER TABLE administrator_profiles DROP CONSTRAINT IF EXISTS administrator_profiles_access_check;
ALTER TABLE administrator_profiles ADD CONSTRAINT administrator_profiles_access_check CHECK (access IN ('OWNER', 'SUPERVISOR'));

DELETE FROM pay_adjustments WHERE kind = 'REIMBURSEMENT';
ALTER TABLE pay_adjustments DROP CONSTRAINT IF EXISTS pay_adjustments_kind_check;
ALTER TABLE pay_adjustments ADD CONSTRAINT pay_adjustments_kind_check CHECK (kind IN ('ADVANCE', 'BONUS', 'ALLOWANCE', 'DEDUCTION'));

DROP TABLE IF EXISTS employee_pay_identity;

-- Back to the policy migration 034 created.
DROP POLICY IF EXISTS company_isolation ON payroll_settings;
CREATE POLICY company_isolation ON payroll_settings TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org() AND (payroll_settings.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.updated_by)));
ALTER TABLE payroll_settings
  DROP COLUMN IF EXISTS payslip_updated_at,
  DROP COLUMN IF EXISTS payslip_updated_by,
  DROP COLUMN IF EXISTS show_bank_on_payslip,
  DROP COLUMN IF EXISTS company_pan,
  DROP COLUMN IF EXISTS tan,
  DROP COLUMN IF EXISTS esi_employer_code,
  DROP COLUMN IF EXISTS pf_establishment_code,
  DROP COLUMN IF EXISTS registered_address,
  DROP COLUMN IF EXISTS legal_name;

DELETE FROM schema_migrations WHERE version = '036_roles_statutory_bank';
COMMIT;
