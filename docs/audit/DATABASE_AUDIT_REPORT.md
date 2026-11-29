# Database audit (Phase 6)

Branch `au-db`, from `prod-audit` @ 4d0816e. Date: 29 November 2026. Scope: schema and role model, foreign keys and
company consistency, constraints and indexes, concurrency, transactions, pool and timeouts, query speed on a
realistic dataset, migrations 030–039 (and the two added here), sensitive data storage, logging.

Every number below was measured on throw-away PostgreSQL 18.4 clusters in `D:\au-db-scratch` (ports 5460–5462) or
on the per-run test servers of `apps/api/test/global-setup.ts`. No real database (`geoattend`, `geoattend_demo`,
Neon, production) was opened. Machine: the Windows 11 development PC, shared with other work, so timings are
indicative, not a benchmark.

## Summary

| Severity | Finding | Status |
|---|---|---|
| HIGH | Two shift starts of different shifts arriving together created **two open sessions** for one employee (C2) | **Fixed**: migration 041 (unique partial index) |
| HIGH | Retention job's "photo still in use?" check scanned `attendance_records` once per photo: **778.8 s** for one company with 12,848 old photos; the job fails hourly past the 30 s timeout | **Fixed**: migration 042 (0.93 s) |
| HIGH | Backups not encrypted at rest; `FIELD_ENCRYPTION_KEY` in no backup (BACKUP_AND_RECOVERY_PLAN.md) | **Fixed** (branch au-bak, ec2485e, 6fa1c14): AES-256-GCM envelope + SSE; key fingerprint in manifest, restore refuses the wrong key |
| MEDIUM | Restore proof by row counts only; restore check failed on `pg_stat_statements` | **Fixed** (branch au-bak, 803a81e, 5e1149a) |
| MEDIUM | Only a client-side 30 s query timeout: the server kept running a statement after the request gave up; no limit on idle transactions | **Fixed**: `statement_timeout` / `idle_in_transaction_session_timeout` on both logins |
| MEDIUM | PostgreSQL error `detail` (full row values: e-mail, password hash, coordinates) written to the production log on unhandled errors | **Fixed**: `lib/logger.ts` |
| MEDIUM | Restore check failed on every run when the verify login could not create roles (`permission denied to create role`); docs did not say the role was needed | **Fixed**: checked first with a clear message, documented (see BACKUP_AND_RECOVERY_PLAN.md) |
| MEDIUM | No database constraint keeps a child row in its parent's company; the owner login can write cross-company references (demonstrated) | Open, by design (RLS checks the restricted login); check query below |
| LOW | An administrator's `site_ids` could name another company's workplace on any login the API did not guard (tenant finding T-06) | **Fixed**: migration 043 (trigger, 23514) |
| MEDIUM | Location coordinates outlive location retention: `tracking_sessions.last_latitude/longitude`, `attendance_records.evidence_*`, `absence_intervals.last_known_*`, audit `before/after` data | Open (privacy policy decision) |
| MEDIUM | Photos are never deleted unless `PHOTO_AUTO_DELETE_ENABLED` is set (off by default, pending legal review) | Open (policy) |
| MEDIUM | The owner login (held by the API process) can `TRUNCATE` or disable the trigger of `audit_logs`; immutability holds only against the restricted login | Open, documented limit |
| LOW | Retention deletes are single statements: 742,163 location rows took 4.70 s; a backlog of a few million rows for one company exceeds the 30 s statement limit and the job would never catch up | **Fixed** (branch au-bak, 5d077ac): batches of 10,000 rows per statement, 120 s budget per run, rest on the next run (`test/retention-batches.test.ts`) |
| LOW | Restricted login may `UPDATE` approved `payslips` / `payroll_runs` rows (only `DELETE` is refused by trigger), and holds `UPDATE, DELETE` on `audit_logs` (refused by trigger, but granted) | Open |
| LOW | Reports run parallel queries on one transaction client (`reports.routes.ts` roster via `mapLimit` inside payroll approval): node-postgres deprecation, breaks on pg 9 | Open (modules owner) |
| LOW | `FIELD_ENCRYPTION_KEY` has one version (`v1`) and no re-encryption path: a key rotation would make every stored account number unreadable | Open |
| LOW | Migration 031 pattern: `ADD COLUMN … CHECK` scans the table under an exclusive lock: 2.77 s at 3.59 M location rows | Note for future migrations (`NOT VALID` + `VALIDATE`) |
| INFO | 67 of 74 foreign keys without an index are left alone on purpose (parents never deleted); 7 indexed by 042 | See table |
| INFO | Report queries are index-driven; their cost is per-row RLS checks: monthly report 0.74–2.4 s for 500 employees | Acceptable now; scales linearly |
| INFO | Restricted login may create TEMP tables (PUBLIC default) | Harmless; revoke if wanted |

## 1. Role and permission model

Checked on a scratch cluster set up exactly as `docs/COMPANY-ISOLATION.md` prescribes (owner and tenant created by an
administrator, `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`), then migrated 001→039 by the owner.

| ID | Check | Expected | Actual | Result | Evidence |
|---|---|---|---|---|---|
| R1 | Fresh migration 001→039 as a non-superuser owner | Succeeds | Succeeds (22.4 s wall, including tsx start) | PASS | `scripts/migrate.ts` on cluster A |
| R2 | Role attributes of `geoattend_tenant` | No super, createrole, createdb, replication, bypassrls; member of nothing | As expected | PASS | `pg_roles`, `pg_auth_members` |
| R3 | Tables owned by the tenant | 0 | 0 (all 65 owned by `geoattend_owner`) | PASS | `pg_class.relowner` |
| R4 | RLS on company tables | All | 53 of 65 tables have RLS and one policy; the other 12 are platform/job tables the tenant has **no** grant on | PASS | catalog query |
| R5 | Tenant DDL | Refused | `CREATE TABLE` → permission denied for schema public; `ALTER TABLE … DISABLE TRIGGER` → must be owner | PASS | psql as tenant |
| R6 | Tenant on platform/job tables | Refused | `platform_admins`, `job_runs` → permission denied | PASS | psql |
| R7 | `SET ROLE geoattend_owner` from tenant | Refused | permission denied | PASS | psql |
| R8 | Tenant `UPDATE`/`DELETE` on `audit_logs` | Refused | Both raise `audit_logs is append-only` (trigger); `TRUNCATE` → permission denied | PASS | psql; grant still exists (LOW) |
| R9 | Tenant may change `app.org_id` itself | Known limit | Yes (`set_config` works) — documented in COMPANY-ISOLATION.md | INFO | psql |
| R10 | `SECURITY DEFINER` functions | None | None of 9 public functions | PASS | `pg_proc.prosecdef` |
| R11 | Tenant `TEMP` on the database | — | Allowed (PUBLIC default) | INFO | `has_database_privilege` |

## 2. Foreign keys and company consistency

- 161 foreign keys, all validated; **no composite `(org_id, …)` foreign keys**. Company consistency of references is
  enforced for the restricted login by each table's policy `WITH CHECK` (every reference must be visible, i.e. in the
  same company), and by `employee_profiles_set_org`. Existing tests cover hostile writes (`isolation.test.ts`
  "cannot link its own record to another company's", `penetration.test.ts`).
- The owner login is not checked. Demonstrated on scratch: as owner, a `workplace_assignments` row tying a company-1
  employee to a company-2 workplace was accepted (rolled back); the same insert as the tenant was refused (the other
  company's workplace is invisible). The owner login is used only for sign-in, sign-up, platform administration,
  migrations and scripts (COMPANY-ISOLATION.md), so the exposure is code on that list or a hand-run script.
- Composite FKs would need `org_id` on ~25 more tables; not proposed a week before launch. Instead, run this check after
  any manual data fix or import (all 0 on the 3.6 M-row synthetic set, 12.6 s):

```sql
SELECT 'attendance_records.workplace', count(*) FROM attendance_records a JOIN users u ON u.id=a.employee_id JOIN workplaces w ON w.id=a.workplace_id WHERE u.org_id<>w.org_id
UNION ALL SELECT 'tracking_sessions.shift', count(*) FROM tracking_sessions s JOIN users u ON u.id=s.employee_id JOIN shifts sh ON sh.id=s.shift_id JOIN workplaces w ON w.id=sh.workplace_id WHERE u.org_id<>w.org_id
UNION ALL SELECT 'location_updates.session', count(*) FROM location_updates l JOIN tracking_sessions s ON s.id=l.session_id WHERE l.employee_id<>s.employee_id
UNION ALL SELECT 'employee_profiles.supervisor', count(*) FROM employee_profiles p JOIN users s ON s.id=p.supervisor_id WHERE p.org_id<>s.org_id
UNION ALL SELECT 'workplace_assignments', count(*) FROM workplace_assignments a JOIN users u ON u.id=a.employee_id JOIN workplaces w ON w.id=a.workplace_id WHERE u.org_id<>w.org_id
UNION ALL SELECT 'payslips.run', count(*) FROM payslips p JOIN payroll_runs r ON r.id=p.run_id JOIN users u ON u.id=p.employee_id WHERE r.org_id<>u.org_id
UNION ALL SELECT 'loan_repayments.loan', count(*) FROM loan_repayments r JOIN loans l ON l.id=r.loan_id WHERE r.org_id<>l.org_id
UNION ALL SELECT 'employee_pay_identity', count(*) FROM employee_pay_identity i JOIN users u ON u.id=i.employee_id WHERE i.org_id<>u.org_id;
```

(The full 15-check version used here is `D:\au-db-scratch\sql\org-consistency.sql`; same pattern for notifications,
audit logs, loans, leave deciders, approval requests.)

### Foreign keys without an index (74 found; the discovery agent's list is the same catalog query)

An unindexed FK costs a scan of the child table when a parent row is deleted (or its key updated), and when code looks
children up by that column. The application never deletes users, workplaces, shifts, organizations, editions, platform
administrators, payroll runs, approval requests or loans (grep of every `DELETE FROM` in `src` and `scripts`); it does
delete `tracking_sessions` and `attendance_photos` (demo reset, `modules/demo/demo.routes.ts`) and looks photos up
in reverse (retention).

| Decision | Foreign keys |
|---|---|
| **Indexed by 042** (reverse look-up on growing tables) | `attendance_records.photo_id`, `.end_photo_id`; `overtime_entries.start_photo_id`, `.end_photo_id`; `employee_faces.photo_id`; `notifications.session_id` (ON DELETE SET NULL); `session_breaks.photo_id` |
| Skipped: actor columns → `users` (never deleted; joins go child→parent via `users_pkey`) | `*.created_by`, `*.updated_by`, `*.decided_by`, `*.approved_by`, `*.requested_by`, `*.resolved_by`, `*.reviewed_by`, `*.acknowledged_by`, `*.voided_by`, `*.cancelled_by`, `*.closed_by`, `*.rejected_by`, `*.terminated_by`, `*.paid_by`, `*.processed_by`, `*.superseded_by`, `*.set_by`, `*.changed_by`, `*.face_reviewed_by`, `audit_logs.actor_id`, `loans.requested_by`, `payroll_settings.*_updated_by` (≈50 keys over 30 tables) |
| Skipped: → `workplaces` / `shifts` (deactivated, never deleted) | `tracking_sessions.shift_id`, `attendance_records.shift_id`, `geofence_events.workplace_id`, `absence_intervals.workplace_id`, `notifications.workplace_id`, `holidays.workplace_id`, `tasks.workplace_id`, `sos_alerts.workplace_id`, `broadcasts.workplace_id`, `session_breaks.workplace_id`, `overtime_entries.workplace_id` |
| Skipped: → `organizations`, `editions`, `platform_admins`, `payroll_runs`, `payroll_approval_requests` (never deleted; small) | `loan_steps.org_id`, `loan_skips.org_id`, `loan_repayments.org_id`, `organizations.edition_code`, `platform_settings.updated_by`, `platform_audit_logs.admin_id`, `loans.closed_by_run`, `payroll_approval_requests.run_id`, `.replaced_by` |

Candidate for later (LOW): `attendance_records.shift_id` is a filter of the attendance list (`?shiftId=`); today it
rides on the employee/date index. No duplicate indexes found.

## 3. Constraints

Business uniqueness that the database itself guarantees (checked by C3/C9 below with the owner login, i.e. with no
API checks): one session per employee, shift and day; **one open session per employee (new, 041)**; one attendance
record per employee, shift and day; unique idempotency keys; one current payroll run per company and month; one
`PENDING` approval request per company and month; one live payroll instalment per loan and month; one live carry-forward
per employee and month; one open dispute per record; one open absence per session; one open break per session.
Payroll history (`payroll_runs`, `payslips`, `payroll_approval_requests`) and carried deductions refuse `DELETE`;
voids are final (022/023); audit logs are append-only for the tenant. Format CHECKs on PAN, IFSC, UAN, Aadhaar last 4.

## 4. Concurrency (apps/api/test/db-concurrency.test.ts, through the HTTP layer, 6 parallel copies)

| ID | Description | Expected | Actual | Result | Fix |
|---|---|---|---|---|---|
| C1 | Same shift started 6× at once | 1 session, no 5xx | 1 session, all answers about it | PASS | — |
| C2 | Two different shifts started at once (3 rounds) | ≤ 1 open session | **2 open sessions** on round 0 (`201,201,409,409,409,409`) | FAIL → **PASS** after 041 | migration 041 |
| C3 | Second open session inserted by the owner login | 23505 | accepted before 041; 23505 after | FAIL → **PASS** | migration 041 |
| C4 | 6 attendance submissions, different photos and keys | 1 record | 1 | PASS | — |
| C5 | Same submission replayed 6× (same key) | 1 record, same answer | 1 | PASS | — |
| C6 | Same session ended 6× | ended once, one `SHIFT_COMPLETED` transition | as expected | PASS | — |
| C7 | Owner approves a month 6× | one 200, one run, one APPROVED request, no duplicate payslip | as expected | PASS | (advisory month lock in `payroll/guard.ts`) |
| C8 | Approval 6× with an ACTIVE loan due that month | one instalment | 1 live repayment of 2,000 | PASS | — |
| C9 | Second live instalment inserted by the owner login | 23505 | 23505 (`loan_repayments_month_uniq`) | PASS | — |
| C10 | Reopen racing two approvals | ≤ 1 current run; live instalments = current runs | as expected | PASS | — |
| C11 | Same leave approved 6× | one 200, one audit entry | as expected | PASS | `FOR UPDATE` |
| C12 | Same loan step approved 6× | one 200, one APPROVED step | as expected | PASS | `FOR UPDATE` |

The second request of C2 is now answered `409 CONFLICT` (the generic unique-violation answer in `app.ts`), not
`ANOTHER_SESSION_OPEN`; no client code switches on that code (grep of `apps/`). No service change was needed.

## 5. Transactions, pool, timeouts

- Multi-statement writes go through `tx()` (BEGIN/COMMIT, ROLLBACK on throw; a connection whose ROLLBACK fails is
  destroyed). Checked: session start, attendance, end, payroll approve/reopen, loans, leave, retention photo delete.
  The retention photo delete calls storage `deleteObject` inside its transaction (holds one row lock during the call);
  acceptable, now bounded by the idle-in-transaction limit.
- Pools per process: restricted 15, owner 8 (23 connections). `connectionTimeoutMillis` 5 s, idle 30 s. Size
  PostgreSQL `max_connections` ≥ 23 × (API + worker processes) + backup/admin headroom. On Vercel each warm function
  instance opens its own pools: check the Neon connection limit against the instance count. A transaction-mode pooler
  cannot be used (COMPANY-ISOLATION.md); PgBouncer refuses the `options` startup parameter, so that misconfiguration
  fails to connect rather than mixing companies.
- **Fixed:** both logins now start with `statement_timeout = 30 s` and `idle_in_transaction_session_timeout = 120 s`
  (`DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`); the client timeout is 35 s as a backstop.
  Migrations and the wait for the migration lock run without the statement limit. Test: `test/db-timeouts.test.ts`
  (server cancels with 57014 and the connection stays usable; an idle transaction is ended; migrations wait past the limit).

## 6. Query speed on a realistic dataset

Synthetic data (scratch cluster A, generator `D:\au-db-scratch\sql\synthetic.sql`): 3 companies × 500 employees,
5 workplaces each, 90 calendar days (77 working days, ~95 % attendance), plus today's 1,500 open sessions:
112,555 sessions and attendance records, 3,586,415 location readings, 444,220 state transitions, 222,110 geofence
events, 44,453 notifications, 44,320 audit entries, 112,555 photos; 1.57 GB. Loading took 12 min 54 s.
API (`src/server.ts`) on that database, signed in as company 1's owner, 4 calls each (`D:\au-db-scratch\drive.mjs`):

| Screen | Response | Run 1 first / warm median | Run 2 (with live sessions) first / warm median |
|---|---|---|---|
| Dashboard overview (yesterday) | 604 KB | 597 / 85 ms | 101 / 57 ms |
| Daily summary (30 days) | 15 KB | 55 / 26 ms | 23 / 13 ms |
| Live map (500 open sessions in run 2) | 793 KB | 148 / 26 ms | 69 / 39 ms |
| Attendance list (90 days, page 1) | 76 KB | 585 / 361 ms | 198 / 228 ms |
| Monthly report (last month, 500 people) | 238 KB | 2,622 / 2,429 ms | 961 / 742 ms |
| Hours report (30 days) | 167 KB | 905 / 959 ms | 388 / 351 ms |
| Attendance CSV (30 days) | 2.2 MB | 2,010 / 1,406 ms | 721 / 693 ms |
| Location history (1 day, 1 employee) | 24 KB | 20 / 7 ms | 11 / 4 ms |
| Payroll month (compute 500 employees) | 1.0 MB | 1,641 / 1,656 ms | 770 / 818 ms |
| Notifications | 28 KB | 38 / 17 ms | 25 / 12 ms |

Run 1 shared the machine with the API's start-up retention job. `pg_stat_statements` + `auto_explain` (≥ 200 ms):
**no sequential scan of any large table** in a logged plan. The slowest statement, the monthly hours query
(mean 869 ms, max 1,377 ms, 14,185 rows), is nested-loop index access (`attendance_records_employee_date_idx`); its
time is the per-row policy checks (≈ 0.09 ms per row: one `users` lookup per referenced table). It grows linearly with
headcount: expect ~3 s at 2,000 employees and the 30 s limit near 15,000–20,000 employee-months per request.

Job queries: retention location delete 1.66 s for 5,145 rows (cold); a 742,163-row delete as the tenant 4.70 s;
photo check 778.8 s → 0.93 s with 042 (`D:\au-db-scratch\explain-photo*.txt`).

## 7. Migrations 030–043

| ID | Test | Expected | Actual | Result | Evidence |
|---|---|---|---|---|---|
| M1 | Fresh 001→039 (and →043) | applies | applies | PASS | R1; test runs |
| M2 | Every rollback 043→030 in order on a migrated database with data, compared with a database migrated only to 029 (columns, constraints, indexes, RLS, policies, triggers, functions, views, tenant grants) | identical | identical; users/employees/sessions/workplaces counts unchanged | PASS | `test/migration-rollback-chain.test.ts` |
| M3 | Re-apply after M2, compared with a fresh database | identical | identical | PASS | same |
| M4 | Every migration ≥ 030 has `docs/migrations/0NN_rollback.sql` | yes | yes (030–043) | PASS | same |
| M5 | 041 refuses a database with two open sessions for one employee, changing nothing; applies once fixed | yes | yes | PASS | `test/migration-041.test.ts` |
| M6 | 042 indexes used by the photo check; rollback/apply | yes | yes | PASS | `test/migration-042.test.ts` |
| M6b | 043 refuses a foreign or missing site on the owner and the restricted login, accepts own sites; stops on existing bad data changing nothing; rollback/apply | yes | yes | PASS | `test/migration-043.test.ts` |
| M7 | Lock cost 031 on 3.59 M location rows | — | rollback 21 ms; apply 2.77 s exclusive (CHECK scan) | INFO | psql timing |
| M8 | Lock cost 041 / 042 at audit size | — | 041: 0.11 s (+ 42 ms pre-check); 042: 0.56 s, 0.31 s, 0.29 s, rest < 0.06 s | INFO | `pg_stat_statements`, psql |

Review notes, 030–039: all additive; new NOT NULL columns have constant defaults (no rewrite); 037 backfills
`payroll_runs` (small); 034/036/037/038 rollbacks delete only rows the earlier code cannot read (documented in
MIGRATIONS.md). Each migration runs in one transaction, so a failure leaves nothing half-applied; the runner takes an
advisory lock so parallel starts wait. `CREATE INDEX CONCURRENTLY` cannot run inside that transaction: on a large live
database build big indexes by hand first (027 and 042 use `IF NOT EXISTS` for this). There is no `lock_timeout`: a
migration waiting behind a long report queues every later query on that table; recommend running migrations at a quiet
time, or adding `SET LOCAL lock_timeout` once a retry exists.

**Integrator note:** the hosting branch's migration 040 must ship `docs/migrations/040_rollback.sql`, or M4 fails.

## 8. Sensitive data

| ID | Data | Storage | Result | Note |
|---|---|---|---|---|
| D1 | Passwords | scrypt N=2^15, r=8, p=3, 16-byte salt, 64-byte hash, constant-time compare; rehash on sign-in | PASS | `lib/password.ts` |
| D2 | Refresh / reset / recovery tokens | SHA-256 hashes only | PASS | 001, 030, 032, 035 |
| D3 | Bank account number | AES-256-GCM, random 96-bit IV, AAD = `bank_account:<employee>`; only last 4 in clear; production refuses to start without `FIELD_ENCRYPTION_KEY` | PASS | `lib/field-crypto.ts`, `test/field-crypto.test.ts`; LOW: single key version, no rotation |
| D4 | Aadhaar | last 4 only, CHECK `^[0-9]{4}$` | PASS | 036 |
| D5 | PAN, UAN, PF, ESI numbers | plain text with format CHECKs | INFO | consider encrypting PAN like the account number |
| D6 | Location history | `location_updates`, `geofence_events`, `permission_status_events` deleted after `retention.locationDays` (default 90) for ended sessions; observed: the job deleted 15,235 readings older than 90 days on start-up | PASS | `modules/jobs/retention.ts` |
| D7 | Coordinates elsewhere | kept forever in sessions, attendance evidence, absences, SOS, audit data | MEDIUM | policy decision |
| D8 | Photos | deleted only when `PHOTO_AUTO_DELETE_ENABLED` and the company opts in | MEDIUM | default keeps photos indefinitely |
| D9 | Audit log immutability | tenant cannot update/delete/truncate (R8); owner can | MEDIUM | owner login in API process |

## 9. Logging and monitoring

- HTTP log lines carry method, path without query string, status. Authorization/cookie headers and `*.password`,
  `*.refreshToken`, `*.accessToken` are redacted; error messages and stacks pass `redact()` (URLs with credentials,
  tokens, e-mail addresses, phone numbers).
- **Fixed:** `err.detail` of PostgreSQL errors was copied verbatim (shown before the fix with `NODE_ENV=production`:
  `"detail":"Failing row contains (…, someone@example.com, scrypt$…, 12.9716, 77.5946)"`); now
  `Failing row contains ([row values redacted])` / `Key (…)=([redacted])`. Test: `test/log-db-detail.test.ts`.
- Account e-mails (with links) are logged only when `NODE_ENV` is not production and SMTP is missing.
- Health: `/health` (owner pool `SELECT 1`, 503 when down), `/health/jobs` and `/api/v1/ops/health` behind `OPS_TOKEN`;
  job failures recorded in `job_runs`/`job_failures`, alerts in `ops_alerts`, sent to `ALERT_WEBHOOK_URL` or
  `OPS_ALERT_EMAILS` (BACKGROUND-JOBS.md). Not verified here that an alert reaches a person (no channel configured).

## 10. Changes made (branch au-db)

| Commit | Change | Files |
|---|---|---|
| be6bc82, 7bf51af | Migration 041 one open session; concurrency and rollback-chain tests | `migrations/041_one_open_session.sql`, `docs/migrations/041_rollback.sql`, `test/db-concurrency.test.ts`, `test/migration-041.test.ts`, `test/migration-rollback-chain.test.ts` |
| 7bf51af, 1ae7ae4 | Migration 042 photo/session reference indexes | `migrations/042_photo_reference_indexes.sql`, `docs/migrations/042_rollback.sql`, `test/migration-042.test.ts` |
| c1975da | Database error detail redacted in logs | `src/lib/logger.ts`, `test/log-db-detail.test.ts` |
| 3702b5b | Server-side statement / idle-in-transaction timeouts | `src/config.ts`, `src/db/pool.ts`, `src/db/migrate.ts`, `test/db-timeouts.test.ts` |
| b7cffcb | Migration 043 administrator sites in company (T-06) | `migrations/043_admin_sites_in_company.sql`, `docs/migrations/043_rollback.sql`, `test/migration-043.test.ts` |
| 03ce252 | Tenant role checked before a restore target is created | `src/db/restore-target.ts`, `scripts/restore.ts`, `scripts/backup-production.ts` |

| ec2485e | Backups encrypted at rest (AES-256-GCM envelope, `BACKUP_ENCRYPTION_KEY`), SSE on uploads, owner-only files (branch au-bak) | `src/lib/backup-crypto.ts`, `src/lib/backup-io.ts`, `src/lib/backup-offsite.ts`, `scripts/backup*.ts`, `scripts/restore.ts`, `test/backup-encryption.test.ts` |
| 6fa1c14 | `FIELD_ENCRYPTION_KEY` fingerprint in every backup; restore refuses the wrong key, probes one account (au-bak) | `src/lib/backup-keys.ts`, `scripts/key-fingerprint.ts`, `test/backup-keys.test.ts` |
| 803a81e | Per-table content checksums in the manifest and in both restore checks (au-bak) | `src/lib/table-checksums.ts`, `test/table-checksums.test.ts` |
| 5e1149a | Monitoring extensions left out of restores (au-bak) | `src/lib/restore-extensions.ts`, `test/restore-extensions.test.ts` |
| 5d077ac | Retention deletes in batches with a time budget (au-bak) | `src/modules/jobs/retention.ts`, `test/retention-batches.test.ts` |
| fa2918e | Scratch database drop without FORCE first; drop failure no longer hides the check result (drill finding, au-bak) | `src/db/restore-target.ts`, `scripts/backup-production.ts`, `test/restore-target.test.ts` |
| ca57220 | Wrong keys refused from the header before hashing/decrypting (au-bak) | `src/lib/backup-io.ts`, `scripts/restore.ts` |

No file under `apps/api/src/modules/**` was changed on branch au-db; on au-bak only `modules/jobs/retention.ts` and
`modules/employees/pay-identity.ts` (shared `bankAccountContext`).

## 11. Recommendations for other owners

1. `modules/jobs/retention.ts`: ~~delete in batches and count with `count(*)` instead of `RETURNING id`~~ (done,
   5d077ac: 10,000 rows per statement, 120 s budget); still open: rewrite `p.id = ANY(fp.photo_ids)` as `fp.photo_ids @> ARRAY[p.id]` and add a GIN index
   if face profiles grow.
2. `modules/reports/reports.routes.ts`: do not run `mapLimit` queries on a bound transaction client (pg 9).
3. Revoke `UPDATE, DELETE` on `audit_logs` and `UPDATE` on `payslips` from the tenant, or add an update trigger to
   approved payslips, once the code paths are confirmed not to need them.
4. Decide the retention of coordinates outside `location_updates`, and of photos.

## 12. Test results (29 November 2026, `npx vitest run` in apps/api)

| Run | Files | Tests | Duration | Note |
|---|---|---|---|---|
| Full suite, 1st | 62 passed, 2 failed, 1 skipped (65) | **1,034 passed, 10 skipped, 0 failed** (1,044) | 589.6 s | The 2 failed files (`db-timeouts`, `platform`) failed only in `afterAll`: `DROP DATABASE … WITH (FORCE)` got 42501 "permission denied to terminate process" while a just-closed restricted-login connection was still exiting under load. Both passed alone (31 tests) |
| Teardown fix | — | — | — | `test/helpers.ts` `drop()` retries on 42501 (up to 5 s); no assertion changed |
| Full suite, 2nd | **64 passed, 1 skipped (65)** | **1,034 passed, 10 skipped, 0 failed** (1,044) | 372.2 s | exit 0 |
| `tsc --noEmit` | — | — | — | exit 0 |

New test files from this audit: `db-concurrency` (12), `migration-rollback-chain` (3), `migration-041` (2),
`migration-042` (3), `migration-043` (3), `db-timeouts` (4), `log-db-detail` (2): 29 tests.
