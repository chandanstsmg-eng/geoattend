-- Full payroll for the client release. Rollback: docs/migrations/034_rollback.sql.
-- Purely additive: existing rows keep their meaning and every new setting starts OFF, so no company's
-- numbers change until its owner turns a deduction on.

-- Company statutory settings (one row per company; no row = everything off, defaults below).
-- These are configurable deductions taken from pay, not filed returns or challans.
CREATE TABLE payroll_settings (
  org_id                 UUID PRIMARY KEY REFERENCES organizations(id),
  pf_enabled             BOOLEAN NOT NULL DEFAULT false,
  pf_employee_rate       NUMERIC(5,2) NOT NULL DEFAULT 12 CHECK (pf_employee_rate BETWEEN 0 AND 100),
  pf_apply_wage_ceiling  BOOLEAN NOT NULL DEFAULT true,
  pf_wage_ceiling        NUMERIC(12,2) NOT NULL DEFAULT 15000 CHECK (pf_wage_ceiling >= 0),
  pf_basic_share_percent NUMERIC(5,2) NOT NULL DEFAULT 50 CHECK (pf_basic_share_percent > 0 AND pf_basic_share_percent <= 100),
  esi_enabled            BOOLEAN NOT NULL DEFAULT false,
  esi_employee_rate      NUMERIC(5,2) NOT NULL DEFAULT 0.75 CHECK (esi_employee_rate BETWEEN 0 AND 100),
  esi_gross_threshold    NUMERIC(12,2) NOT NULL DEFAULT 21000 CHECK (esi_gross_threshold >= 0),
  pt_enabled             BOOLEAN NOT NULL DEFAULT false,
  pt_monthly_amount      NUMERIC(10,2) NOT NULL DEFAULT 200 CHECK (pt_monthly_amount >= 0),
  updated_by             UUID REFERENCES users(id),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_settings TO geoattend_tenant;
ALTER TABLE payroll_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON payroll_settings TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org() AND (payroll_settings.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.updated_by)));

-- Per employee: opt-outs, a manual monthly TDS amount and an optional separate basic for PF wages.
ALTER TABLE employee_pay
  ADD COLUMN pf_opt_out    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN esi_opt_out   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN pt_opt_out    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN tds_monthly   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tds_monthly >= 0),
  ADD COLUMN basic_monthly NUMERIC(12,2) CHECK (basic_monthly IS NULL OR basic_monthly >= 0);

-- Carry-forward: what a month could not recover becomes an automatic DEDUCTION in the next month.
-- A carry is never deleted: reopening its source month voids it, and the next approval posts a new one.
ALTER TABLE pay_adjustments
  ADD COLUMN source             TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'CARRY_FORWARD')),
  ADD COLUMN carried_from_month TEXT CHECK (carried_from_month ~ '^\d{4}-\d{2}$'),
  ADD COLUMN carried_from_run   UUID REFERENCES payroll_runs(id),
  ADD COLUMN voided_at          TIMESTAMPTZ,
  ADD COLUMN voided_by          UUID REFERENCES users(id),
  ADD COLUMN void_reason        TEXT CHECK (length(void_reason) <= 500),
  ADD CONSTRAINT pay_adjustments_carry_check CHECK (
    (source = 'MANUAL' AND carried_from_month IS NULL AND carried_from_run IS NULL)
    OR (source = 'CARRY_FORWARD' AND kind = 'DEDUCTION' AND carried_from_month IS NOT NULL AND carried_from_run IS NOT NULL));
-- At most one live carry per employee from a given month, so approving again cannot post it twice.
CREATE UNIQUE INDEX pay_adjustments_carry_key ON pay_adjustments (employee_id, carried_from_month) WHERE source = 'CARRY_FORWARD' AND voided_at IS NULL;
CREATE INDEX pay_adjustments_carried_from_run_idx ON pay_adjustments (carried_from_run) WHERE carried_from_run IS NOT NULL;

CREATE FUNCTION pay_carry_is_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.source = 'CARRY_FORWARD' THEN
    RAISE EXCEPTION 'A carried-forward deduction cannot be deleted. Reopen % instead.', OLD.carried_from_month;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER pay_adjustments_carry_keep BEFORE DELETE ON pay_adjustments FOR EACH ROW EXECUTE FUNCTION pay_carry_is_kept();

-- The write check of pay_adjustments also covers its new references (as migration 025 does for every reference).
DROP POLICY company_isolation ON pay_adjustments;
CREATE POLICY company_isolation ON pay_adjustments TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM users o WHERE o.id = pay_adjustments.employee_id))
  WITH CHECK (EXISTS (SELECT 1 FROM users o WHERE o.id = pay_adjustments.employee_id)
              AND (pay_adjustments.created_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = pay_adjustments.created_by))
              AND (pay_adjustments.voided_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = pay_adjustments.voided_by))
              AND (pay_adjustments.carried_from_run IS NULL OR EXISTS (SELECT 1 FROM payroll_runs p WHERE p.id = pay_adjustments.carried_from_run)));
