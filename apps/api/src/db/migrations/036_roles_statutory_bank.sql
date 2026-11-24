-- Payroll release foundation: two more administrator roles, each employee's statutory and bank details,
-- the company details printed on payslips, and reimbursements. Rollback: docs/migrations/036_rollback.sql.
-- Additive only: no existing row changes meaning and no pay figure changes.

-- ── Administrator roles (lib/auth.ts, lib/http.ts, docs/ROLES.md) ──
--  MANAGER     like a supervisor for the workplaces in site_ids, but sees every employee there (no team rule).
--  ACCOUNTANT  company-wide, pay matters only; site_ids always empty. Every route refuses an accountant unless it allows one.
ALTER TABLE administrator_profiles DROP CONSTRAINT IF EXISTS administrator_profiles_access_check;
ALTER TABLE administrator_profiles
  ADD CONSTRAINT administrator_profiles_access_check CHECK (access IN ('OWNER', 'SUPERVISOR', 'MANAGER', 'ACCOUNTANT')),
  ADD CONSTRAINT administrator_profiles_accountant_sites_check CHECK (access <> 'ACCOUNTANT' OR cardinality(site_ids) = 0);

-- ── Reimbursements: paid with salary, added to net pay only (not wages for PF, ESI, PT or TDS) ──
ALTER TABLE pay_adjustments DROP CONSTRAINT IF EXISTS pay_adjustments_kind_check;
ALTER TABLE pay_adjustments ADD CONSTRAINT pay_adjustments_kind_check CHECK (kind IN ('ADVANCE', 'BONUS', 'ALLOWANCE', 'DEDUCTION', 'REIMBURSEMENT'));

-- ── Company details printed on payslips (one row per company in payroll_settings; all optional) ──
ALTER TABLE payroll_settings
  ADD COLUMN legal_name            TEXT CHECK (length(legal_name) <= 200),
  ADD COLUMN registered_address    TEXT CHECK (length(registered_address) <= 500),
  ADD COLUMN pf_establishment_code TEXT CHECK (pf_establishment_code ~ '^[A-Z]{5}[0-9]{7}([0-9]{3})?$'),
  ADD COLUMN esi_employer_code     TEXT CHECK (esi_employer_code ~ '^[0-9]{17}$'),
  ADD COLUMN tan                   TEXT CHECK (tan ~ '^[A-Z]{4}[0-9]{5}[A-Z]$'),
  ADD COLUMN company_pan           TEXT CHECK (company_pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  ADD COLUMN show_bank_on_payslip  BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN payslip_updated_by    UUID REFERENCES users(id),
  ADD COLUMN payslip_updated_at    TIMESTAMPTZ;

-- The write check also covers the new reference.
DROP POLICY company_isolation ON payroll_settings;
CREATE POLICY company_isolation ON payroll_settings TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payroll_settings.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.updated_by))
              AND (payroll_settings.payslip_updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.payslip_updated_by)));

-- ── Each employee's statutory numbers and bank details (one row per employee) ──
--   aadhaar_last4     only ever the last four digits: a full Aadhaar number is never stored (the API keeps the last 4)
--   bank_account_enc  the full account number, AES-256-GCM encrypted by the API (lib/field-crypto.ts, FIELD_ENCRYPTION_KEY);
--                     the database never sees it in clear. Reads show bank_account_last4; the full number only via an audited reveal.
CREATE TABLE employee_pay_identity (
  employee_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  org_id              UUID NOT NULL REFERENCES organizations(id),
  pf_number           TEXT CHECK (length(pf_number) BETWEEN 1 AND 30),
  uan                 TEXT CHECK (uan ~ '^[0-9]{12}$'),
  esi_number          TEXT CHECK (esi_number ~ '^([0-9]{10}|[0-9]{17})$'),
  pan                 TEXT CHECK (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  aadhaar_last4       TEXT CHECK (aadhaar_last4 ~ '^[0-9]{4}$'),
  payment_mode        TEXT NOT NULL DEFAULT 'BANK' CHECK (payment_mode IN ('BANK', 'CASH', 'CHEQUE')),
  bank_account_holder TEXT CHECK (length(bank_account_holder) <= 200),
  bank_name           TEXT CHECK (length(bank_name) <= 200),
  bank_branch         TEXT CHECK (length(bank_branch) <= 200),
  bank_ifsc           TEXT CHECK (bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_account_enc    TEXT CHECK (length(bank_account_enc) <= 500),
  bank_account_last4  TEXT CHECK (bank_account_last4 ~ '^[0-9]{4}$'),
  updated_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT employee_pay_identity_account_check CHECK ((bank_account_enc IS NULL) = (bank_account_last4 IS NULL))
);
CREATE INDEX employee_pay_identity_org_idx ON employee_pay_identity (org_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON employee_pay_identity TO geoattend_tenant;
ALTER TABLE employee_pay_identity ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON employee_pay_identity TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM users o WHERE o.id = employee_pay_identity.employee_id AND o.org_id = employee_pay_identity.org_id AND o.role = 'EMPLOYEE')
              AND (employee_pay_identity.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = employee_pay_identity.updated_by)));
