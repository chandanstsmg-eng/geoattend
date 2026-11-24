-- Payroll approval workflow: an accountant (or owner) sends a month for approval, an owner approves or rejects it,
-- then the approved month is processed (payslips published to employees) and marked paid.
-- Rollback: docs/migrations/037_rollback.sql. Additive: no pay figure changes.

-- ── One row per request to approve a month ──
--   status     PENDING until an owner decides; APPROVED (run_id = the run it created), REJECTED (decision_reason kept),
--              REPLACED (the calculation changed and a new request took its place; replaced_by points at it)
--   snapshot   totals at request time {employees, gross, deductions, net, reimbursements}
--   lines      per employee at request time [{employeeId, fullName, net, hash}] — to show what changed
--   fingerprint SHA-256 (hex) of the calculation inputs and results at request time (payroll.service.ts payrollFingerprint)
--   direct     the owner approved without a request because the company had no active accountant: the request is
--              recorded as made and approved by the owner in the same step
CREATE TABLE payroll_approval_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES organizations(id),
  month           TEXT NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'REPLACED')),
  requested_by    UUID NOT NULL REFERENCES users(id),
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  note            TEXT CHECK (length(note) <= 500),
  snapshot        JSONB NOT NULL,
  lines           JSONB NOT NULL DEFAULT '[]',
  fingerprint     TEXT NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  direct          BOOLEAN NOT NULL DEFAULT false,
  decided_by      UUID REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT CHECK (length(decision_reason) <= 500),
  run_id          UUID REFERENCES payroll_runs(id),
  replaced_by     UUID REFERENCES payroll_approval_requests(id),
  CONSTRAINT payroll_approval_requests_decided_check CHECK ((status = 'PENDING') = (decided_at IS NULL)),
  CONSTRAINT payroll_approval_requests_reason_check CHECK (status <> 'REJECTED' OR decision_reason IS NOT NULL),
  CONSTRAINT payroll_approval_requests_run_check CHECK ((status = 'APPROVED') = (run_id IS NOT NULL)),
  CONSTRAINT payroll_approval_requests_direct_check CHECK (NOT direct OR status = 'APPROVED')
);
-- At most one request waiting per company and month.
CREATE UNIQUE INDEX payroll_approval_requests_pending_key ON payroll_approval_requests (org_id, month) WHERE status = 'PENDING';
CREATE INDEX payroll_approval_requests_month_idx ON payroll_approval_requests (org_id, month, requested_at DESC);
-- History is kept, as for runs and payslips (migration 021).
CREATE TRIGGER payroll_approval_requests_keep BEFORE DELETE ON payroll_approval_requests FOR EACH ROW EXECUTE FUNCTION payroll_history_is_kept();

GRANT SELECT, INSERT, UPDATE ON payroll_approval_requests TO geoattend_tenant;
ALTER TABLE payroll_approval_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON payroll_approval_requests TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_approval_requests.requested_by)
              AND (payroll_approval_requests.decided_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_approval_requests.decided_by))
              AND (payroll_approval_requests.run_id IS NULL OR EXISTS (SELECT 1 FROM payroll_runs p WHERE p.id = payroll_approval_requests.run_id AND p.org_id = payroll_approval_requests.org_id AND p.month = payroll_approval_requests.month)));
-- replaced_by (a request of the same table) is not checked here: a policy reading its own table recurses. Only the
-- API sets it, to the request it creates in the same company and month.

-- ── Processing and payment on the run ──
-- processed_at: payslips published to employees (GET /me/earnings, /me/payslips/:id show only processed runs).
-- Runs approved before this migration were already visible to employees, so they count as processed at approval.
ALTER TABLE payroll_runs
  ADD COLUMN processed_at TIMESTAMPTZ,
  ADD COLUMN processed_by UUID REFERENCES users(id),
  ADD COLUMN paid_by      UUID REFERENCES users(id);
UPDATE payroll_runs SET processed_at = approved_at, processed_by = approved_by;

-- The write check also covers the new references (as migration 025 built it, plus processed_by and paid_by).
DROP POLICY company_isolation ON payroll_runs;
CREATE POLICY company_isolation ON payroll_runs TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payroll_runs.approved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.approved_by))
              AND (payroll_runs.superseded_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.superseded_by))
              AND (payroll_runs.processed_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.processed_by))
              AND (payroll_runs.paid_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payroll_runs.paid_by)));

-- ── Notifications for one administrator ──
-- recipient_id set: only that administrator sees it (inbox, count, live stream, push, e-mail), whatever their sites.
-- Used for payroll decisions sent to the accountant who asked (accountants see no other alerts) and, from migration 038,
-- for loan requests sent to the next approver. The one place this column is created (IF NOT EXISTS only for development
-- databases that ran an earlier draft of 038, which added the same column).
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS recipient_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient_id, created_at DESC) WHERE recipient_id IS NOT NULL;
DROP POLICY company_isolation ON notifications;
CREATE POLICY company_isolation ON notifications TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (notifications.employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = notifications.employee_id))
              AND (notifications.workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = notifications.workplace_id))
              AND (notifications.session_id IS NULL OR EXISTS (SELECT 1 FROM tracking_sessions p WHERE p.id = notifications.session_id))
              AND (notifications.recipient_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = notifications.recipient_id AND p.role = 'ADMIN')));
