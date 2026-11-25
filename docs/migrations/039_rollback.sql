-- Rollback of 039_statutory_rules. Take a backup first, and deploy the earlier code too (this release's code reads the
-- new columns).
-- Lost: the PT gross threshold, the TDS mode and standard deduction, and each employee's manual-TDS override flag
-- (their typed monthly TDS stays). The earlier code deducts PT from everyone with earnings and TDS as typed, so a company
-- on AUTO TDS deducts only what is typed per employee after the rollback.
-- Approved payslips keep their frozen figures and their deduction basis; nothing else changes.
BEGIN;
ALTER TABLE payroll_settings
  DROP COLUMN IF EXISTS pt_gross_threshold,
  DROP COLUMN IF EXISTS tds_mode,
  DROP COLUMN IF EXISTS tds_standard_deduction;
ALTER TABLE employee_pay DROP COLUMN IF EXISTS tds_manual;
DELETE FROM schema_migrations WHERE version = '039_statutory_rules';
COMMIT;
