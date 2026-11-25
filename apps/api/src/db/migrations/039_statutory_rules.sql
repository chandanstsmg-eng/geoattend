-- The client's statutory rules (calc.ts, tax.ts): Professional Tax only above a gross threshold, and income tax (TDS)
-- worked out automatically under the new regime. Rollback: docs/migrations/039_rollback.sql.
-- Additive, and no saved setting changes meaning: companies that already saved their payroll settings keep PT on
-- everyone with earnings (threshold 0) and TDS typed per employee (MANUAL), exactly as before. A company created from
-- this release on gets its settings written at creation (payroll/defaults.ts: PF and PT on, threshold ₹25,000, TDS AUTO).

ALTER TABLE payroll_settings
  ADD COLUMN pt_gross_threshold     NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (pt_gross_threshold >= 0),
  ADD COLUMN tds_mode               TEXT NOT NULL DEFAULT 'MANUAL' CHECK (tds_mode IN ('AUTO', 'MANUAL')),
  ADD COLUMN tds_standard_deduction NUMERIC(12,2) NOT NULL DEFAULT 75000 CHECK (tds_standard_deduction >= 0);
-- Rows written from now on (a company's first save of payslip details or the loan rate also creates its row) have the
-- client's PT threshold; PT itself stays off there until the owner turns it on. tds_mode stays MANUAL by default: only
-- a new company is written with AUTO.
ALTER TABLE payroll_settings ALTER COLUMN pt_gross_threshold SET DEFAULT 25000;

-- Per employee: in AUTO mode, deduct the typed tds_monthly instead of the computed TDS (a manual override).
-- Employees with a typed amount today keep it as their override, should their company switch to AUTO.
ALTER TABLE employee_pay ADD COLUMN tds_manual BOOLEAN NOT NULL DEFAULT false;
UPDATE employee_pay SET tds_manual = true WHERE tds_monthly > 0;
