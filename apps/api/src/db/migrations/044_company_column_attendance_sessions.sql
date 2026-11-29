-- The company on attendance records and tracking sessions themselves, for company-first indexes and a company
-- isolation policy that is one column comparison. Rollback: docs/migrations/044_rollback.sql.
--
-- Why (docs/audit/PERFORMANCE_TEST_REPORT.md P1): both tables reached their company only through the employee, so
-- the policy of 025 was `EXISTS (SELECT 1 FROM users o WHERE o.id = employee_id)`: a look-up into users for every
-- row read, run as a sub-plan the planner cannot estimate or index. The dashboard's slowest query scanned the date
-- index for every company's rows of the range and filtered them afterwards; with row-level security it took twice as
-- long as without, with nested loops of per-row sub-plans. With the company on the row, `org_id = app_org()` is one
-- comparison against a value computed once per query, and (org_id, shift_date) reads only the caller's company.
--
-- Isolation is unchanged or stricter:
--   * reads: a row is visible only when its own org_id is the session company (before: when its employee was);
--   * org_id is never taken from the writer: a trigger copies it from the employee on every insert and on every
--     update of employee_id or org_id. On the restricted login the trigger sees only its own company's users, so a
--     row for another company's employee gets no company and is refused by the policy;
--   * writes keep every check of 025 (the employee and each referenced record must be visible) and add
--     `org_id = app_org()`.
--
-- Rewrites both tables once (backfill) inside the migration's transaction. Measured on the audit's load-test data
-- (87,161 attendance records and 87,161 sessions, a shared laptop): 11.6–20.1 s in four runs. The ALTER TABLEs take an
-- exclusive lock on each table for the rest of the transaction, so reads and writes of attendance and sessions wait
-- that long: run it in a quiet hour. The production database is far smaller at launch.
--
-- Both tables are locked first, together, and the wait for that is capped at 15 s: applied while the API was serving
-- (the audit's load-test stack), taking the locks one statement at a time deadlocked with a running request and the
-- migration was rolled back. With the cap it either gets both tables or stops with "lock timeout", changing
-- nothing; run it again.
SET LOCAL lock_timeout = '15s';
LOCK TABLE attendance_records, tracking_sessions IN ACCESS EXCLUSIVE MODE;
SET LOCAL lock_timeout = 0;

-- Copies the company of NEW.employee_id into NEW.org_id (invoker's rights: the restricted login sees only its own
-- company's users).
CREATE FUNCTION org_of_employee() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.org_id := (SELECT u.org_id FROM users u WHERE u.id = NEW.employee_id);
  RETURN NEW;
END $$;

-- ── attendance_records ──
ALTER TABLE attendance_records ADD COLUMN org_id UUID;
UPDATE attendance_records ar SET org_id = u.org_id FROM users u WHERE u.id = ar.employee_id;
ALTER TABLE attendance_records ALTER COLUMN org_id SET NOT NULL;
CREATE TRIGGER attendance_records_org BEFORE INSERT OR UPDATE OF employee_id, org_id ON attendance_records
  FOR EACH ROW EXECUTE FUNCTION org_of_employee();
CREATE INDEX attendance_records_org_date_idx ON attendance_records (org_id, shift_date);

DROP POLICY company_isolation ON attendance_records;
CREATE POLICY company_isolation ON attendance_records TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
    AND EXISTS (SELECT 1 FROM users o WHERE o.id = attendance_records.employee_id)
    AND (employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.employee_id))
    AND (workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = attendance_records.workplace_id))
    AND (shift_id IS NULL OR EXISTS (SELECT 1 FROM shifts p WHERE p.id = attendance_records.shift_id))
    AND (session_id IS NULL OR EXISTS (SELECT 1 FROM tracking_sessions p WHERE p.id = attendance_records.session_id))
    AND (photo_id IS NULL OR EXISTS (SELECT 1 FROM attendance_photos p WHERE p.id = attendance_records.photo_id))
    AND (end_photo_id IS NULL OR EXISTS (SELECT 1 FROM attendance_photos p WHERE p.id = attendance_records.end_photo_id))
    AND (face_reviewed_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.face_reviewed_by))
    AND (approved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = attendance_records.approved_by)));

-- ── tracking_sessions ──
ALTER TABLE tracking_sessions ADD COLUMN org_id UUID;
UPDATE tracking_sessions s SET org_id = u.org_id FROM users u WHERE u.id = s.employee_id;
ALTER TABLE tracking_sessions ALTER COLUMN org_id SET NOT NULL;
CREATE TRIGGER tracking_sessions_org BEFORE INSERT OR UPDATE OF employee_id, org_id ON tracking_sessions
  FOR EACH ROW EXECUTE FUNCTION org_of_employee();
CREATE INDEX tracking_sessions_org_date_idx ON tracking_sessions (org_id, shift_date);
-- The live map and the overview read a company's open sessions.
CREATE INDEX tracking_sessions_org_open_idx ON tracking_sessions (org_id) WHERE ended_at IS NULL;

DROP POLICY company_isolation ON tracking_sessions;
CREATE POLICY company_isolation ON tracking_sessions TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
    AND EXISTS (SELECT 1 FROM users o WHERE o.id = tracking_sessions.employee_id)
    AND (employee_id IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = tracking_sessions.employee_id))
    AND (shift_id IS NULL OR EXISTS (SELECT 1 FROM shifts p WHERE p.id = tracking_sessions.shift_id))
    AND (workplace_id IS NULL OR EXISTS (SELECT 1 FROM workplaces p WHERE p.id = tracking_sessions.workplace_id))
    AND (terminated_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = tracking_sessions.terminated_by)));

ANALYZE attendance_records;
ANALYZE tracking_sessions;
