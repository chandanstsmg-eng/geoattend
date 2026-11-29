-- One open tracking session per employee, enforced by the database. Rollback: docs/migrations/040_rollback.sql.
--
-- The API refuses to start a second shift while another session is open (ANOTHER_SESSION_OPEN), but it checks with a
-- plain SELECT, so two starts arriving together for two different shifts both saw "nothing open" and both inserted
-- (test/db-concurrency.test.ts C2 reproduced two open sessions on the first try). The existing UNIQUE
-- (employee_id, shift_id, shift_date) only covers the same shift. With this index the second insert fails with a
-- unique violation, which the API already answers with 409 CONFLICT, and nothing is written.
--
-- Additive: no row changes. Overtime from an earlier shift is ended in the same transaction before the next shift's
-- session is inserted (tracking.service.ts startSession), so that path is unaffected.
--
-- An existing database that already holds two open sessions for one employee cannot take the index. Rather than
-- choosing which session to close, the migration stops and says so; end the extra sessions (normally the older one,
-- which the sweeper would end at its window's end anyway) and start the API again. To see them:
--   SELECT employee_id, array_agg(id ORDER BY started_at) FROM tracking_sessions WHERE ended_at IS NULL
--   GROUP BY employee_id HAVING count(*) > 1;
-- Lock: CREATE INDEX blocks writes to tracking_sessions while it builds (measured in docs/audit/DATABASE_AUDIT_REPORT.md:
-- well under a second at 135,000 sessions); reads continue.
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM (SELECT 1 FROM tracking_sessions WHERE ended_at IS NULL GROUP BY employee_id HAVING count(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION '% employee(s) have more than one open tracking session. End the extra sessions first (see the comment at the top of 040_one_open_session.sql).', n;
  END IF;
END $$;
CREATE UNIQUE INDEX tracking_sessions_one_open_per_employee ON tracking_sessions (employee_id) WHERE ended_at IS NULL;
