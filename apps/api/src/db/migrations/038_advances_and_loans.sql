-- Salary advances and loans: a request, its approval chain (supervisor → manager → accountant), its EMI terms,
-- what payroll collected each month, skipped months and lump-sum repayments (modules/loans, docs/LOANS.md).
-- Also: the company's default loan interest rate, and notifications addressed to one administrator.
-- Additive only: no existing row changes meaning and no pay figure changes. Rollback: docs/migrations/038_rollback.sql.

-- ── The company's default interest rate for loans (% a year; advances never carry interest) ──
ALTER TABLE payroll_settings
  ADD COLUMN loan_default_rate       NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (loan_default_rate BETWEEN 0 AND 60),
  ADD COLUMN loan_settings_updated_by UUID REFERENCES users(id),
  ADD COLUMN loan_settings_updated_at TIMESTAMPTZ;

DROP POLICY company_isolation ON payroll_settings;
CREATE POLICY company_isolation ON payroll_settings TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payroll_settings.updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.updated_by))
              AND (payroll_settings.payslip_updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.payslip_updated_by))
              AND (payroll_settings.loan_settings_updated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_settings.loan_settings_updated_by)));

-- ── Notifications for one administrator (the next approver of a request): only that person sees them ──
ALTER TABLE notifications ADD COLUMN recipient_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX notifications_recipient_idx ON notifications (recipient_id, created_at DESC) WHERE recipient_id IS NOT NULL;
DO $$
DECLARE chk TEXT;
BEGIN
  SELECT with_check INTO chk FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifications' AND policyname = 'company_isolation';
  EXECUTE 'DROP POLICY company_isolation ON notifications';
  EXECUTE format('CREATE POLICY company_isolation ON notifications TO geoattend_tenant USING (org_id = app_org()) WITH CHECK ((%s) AND (notifications.recipient_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = notifications.recipient_id AND p.role = ''ADMIN'')))', chk);
END $$;

-- ── Requests and loans ──
--   status   PENDING (in the chain, `stage` says whose step) → ACTIVE (approved, being repaid) → CLOSED;
--            or REJECTED / WITHDRAWN (by the employee) / CANCELLED (by an accountant, before anything was collected).
--   amount, instalments  the current terms: approvers may only lower what was requested.
--   emi      fixed at the final approval (modules/loans/schedule.ts emiFor).
CREATE TABLE loans (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID NOT NULL REFERENCES organizations(id),
  employee_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type                  TEXT NOT NULL CHECK (type IN ('ADVANCE', 'LOAN')),
  status                TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'REJECTED', 'WITHDRAWN', 'ACTIVE', 'CLOSED', 'CANCELLED')),
  stage                 TEXT CHECK (stage IN ('SUPERVISOR', 'MANAGER', 'ACCOUNTANT', 'OWNER')),
  requested_amount      NUMERIC(12,2) NOT NULL CHECK (requested_amount > 0 AND requested_amount <= 10000000),
  requested_instalments INT NOT NULL CHECK (requested_instalments BETWEEN 1 AND 60),
  amount                NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  instalments           INT NOT NULL CHECK (instalments BETWEEN 1 AND 60),
  annual_rate           NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (annual_rate BETWEEN 0 AND 60),
  emi                   NUMERIC(12,2) CHECK (emi > 0),
  reason                TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  requested_by          UUID NOT NULL REFERENCES users(id),
  disbursed_on          DATE,
  first_deduction_month TEXT CHECK (first_deduction_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  approved_by           UUID REFERENCES users(id),
  approved_at           TIMESTAMPTZ,
  rejected_by           UUID REFERENCES users(id),
  rejected_at           TIMESTAMPTZ,
  rejected_stage        TEXT,
  rejection_reason      TEXT CHECK (length(rejection_reason) <= 500),
  cancelled_by          UUID REFERENCES users(id),
  cancelled_at          TIMESTAMPTZ,
  cancel_reason         TEXT CHECK (length(cancel_reason) <= 500),
  closed_by             UUID REFERENCES users(id),
  closed_at             TIMESTAMPTZ,
  close_reason          TEXT CHECK (length(close_reason) <= 500),
  -- set when approving a payroll month collected the last instalment; reopening that month makes the loan ACTIVE again
  closed_by_run         UUID REFERENCES payroll_runs(id),
  written_off           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (written_off >= 0),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT loans_advance_terms_check CHECK (type <> 'ADVANCE' OR (annual_rate = 0 AND instalments <= 3 AND requested_instalments <= 3)),
  CONSTRAINT loans_lowered_only_check CHECK (amount <= requested_amount AND instalments <= requested_instalments),
  CONSTRAINT loans_pending_stage_check CHECK ((status = 'PENDING') = (stage IS NOT NULL)),
  CONSTRAINT loans_approved_terms_check CHECK (status NOT IN ('ACTIVE', 'CLOSED') OR (emi IS NOT NULL AND first_deduction_month IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX loans_org_status_idx ON loans (org_id, status, created_at DESC);
CREATE INDEX loans_employee_idx ON loans (employee_id, created_at DESC);

-- What happened to a request, step by step (the timeline the screens show; audit_logs has the same, for audit).
CREATE TABLE loan_steps (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID NOT NULL REFERENCES organizations(id),
  loan_id      UUID NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  stage        TEXT CHECK (stage IN ('SUPERVISOR', 'MANAGER', 'ACCOUNTANT', 'OWNER')),
  action       TEXT NOT NULL CHECK (action IN ('REQUESTED', 'SKIPPED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'MONTH_SKIPPED', 'MONTH_UNSKIPPED', 'REPAYMENT', 'CLOSED', 'REOPENED')),
  actor_id     UUID REFERENCES users(id),
  actor_role   TEXT,
  amount       NUMERIC(12,2),
  instalments  INT,
  annual_rate  NUMERIC(5,2),
  month        TEXT CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  comment      TEXT CHECK (length(comment) <= 500),
  -- clock time, not the transaction's: several steps written together keep their order
  created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX loan_steps_loan_idx ON loan_steps (loan_id, created_at);
CREATE INDEX loan_steps_actor_idx ON loan_steps (actor_id) WHERE actor_id IS NOT NULL;

-- Months in which an accountant decided nothing is collected (no interest either).
CREATE TABLE loan_skips (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID NOT NULL REFERENCES organizations(id),
  loan_id     UUID NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  month       TEXT NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  reason      TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  created_by  UUID REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loan_id, month)
);

-- What was repaid. PAYROLL: posted when a payroll month is approved (one per loan and month), voided when the month is
-- reopened. MANUAL: a lump sum recorded by an accountant (all principal).
CREATE TABLE loan_repayments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES organizations(id),
  loan_id              UUID NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  source               TEXT NOT NULL CHECK (source IN ('PAYROLL', 'MANUAL')),
  month                TEXT CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  run_id               UUID REFERENCES payroll_runs(id),
  paid_on              DATE,
  instalment_no        INT CHECK (instalment_no >= 1),
  due                  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (due >= 0),
  amount               NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  principal            NUMERIC(12,2) NOT NULL CHECK (principal >= 0),
  interest             NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (interest >= 0),
  interest_capitalized NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (interest_capitalized >= 0),
  deferred             NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (deferred >= 0),
  note                 TEXT CHECK (length(note) <= 300),
  created_by           UUID REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  voided_at            TIMESTAMPTZ,
  voided_by            UUID REFERENCES users(id),
  void_reason          TEXT CHECK (length(void_reason) <= 600),
  CONSTRAINT loan_repayments_kind_check CHECK (
    (source = 'PAYROLL' AND month IS NOT NULL AND run_id IS NOT NULL AND instalment_no IS NOT NULL)
    OR (source = 'MANUAL' AND paid_on IS NOT NULL AND run_id IS NULL AND interest = 0 AND interest_capitalized = 0 AND deferred = 0)),
  CONSTRAINT loan_repayments_split_check CHECK (amount = principal + interest)
);
CREATE UNIQUE INDEX loan_repayments_month_uniq ON loan_repayments (loan_id, month) WHERE source = 'PAYROLL' AND voided_at IS NULL;
CREATE INDEX loan_repayments_loan_idx ON loan_repayments (loan_id, created_at);
CREATE INDEX loan_repayments_run_idx ON loan_repayments (run_id) WHERE run_id IS NOT NULL;

-- ── Company isolation (docs/COMPANY-ISOLATION.md): the same grants and policy pattern as every company table ──
GRANT SELECT, INSERT, UPDATE, DELETE ON loans, loan_skips, loan_repayments TO geoattend_tenant;
GRANT SELECT, INSERT ON loan_steps TO geoattend_tenant;
ALTER TABLE loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_skips ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_repayments ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_isolation ON loans TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM users o WHERE o.id = loans.employee_id AND o.org_id = loans.org_id AND o.role = 'EMPLOYEE')
              AND EXISTS (SELECT 1 FROM users p WHERE p.id = loans.requested_by)
              AND (loans.approved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loans.approved_by))
              AND (loans.rejected_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loans.rejected_by))
              AND (loans.cancelled_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loans.cancelled_by))
              AND (loans.closed_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loans.closed_by))
              AND (loans.closed_by_run IS NULL OR EXISTS (SELECT 1 FROM payroll_runs p WHERE p.id = loans.closed_by_run)));

CREATE POLICY company_isolation ON loan_steps TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM loans o WHERE o.id = loan_steps.loan_id AND o.org_id = loan_steps.org_id)
              AND (loan_steps.actor_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loan_steps.actor_id)));

CREATE POLICY company_isolation ON loan_skips TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM loans o WHERE o.id = loan_skips.loan_id AND o.org_id = loan_skips.org_id)
              AND (loan_skips.created_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loan_skips.created_by)));

CREATE POLICY company_isolation ON loan_repayments TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM loans o WHERE o.id = loan_repayments.loan_id AND o.org_id = loan_repayments.org_id)
              AND (loan_repayments.run_id IS NULL OR EXISTS (SELECT 1 FROM payroll_runs p WHERE p.id = loan_repayments.run_id))
              AND (loan_repayments.created_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loan_repayments.created_by))
              AND (loan_repayments.voided_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = loan_repayments.voided_by)));
