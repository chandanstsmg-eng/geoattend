# TimeSync security audit: summary report

29 Nov 2026. Audited code: branch `prod-audit` (from `ts-landing` @ `4d0816e`, with every audit fix merged).
Nothing was pushed, deployed or changed on the live Vercel/Neon setup or the production `geoattend` database. All
tests used synthetic companies and people.

This report summarises. The detail, evidence and test names are in the area reports:

| Area | Report |
|---|---|
| Architecture, routes, data flows | [ARCHITECTURE_REPORT.md](ARCHITECTURE_REPORT.md) |
| Company isolation (highest priority) | [MULTI_TENANT_SECURITY_REPORT.md](MULTI_TENANT_SECURITY_REPORT.md) |
| Sign-in, roles, API | [API_SECURITY_REPORT.md](API_SECURITY_REPORT.md), [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md) |
| Secrets, dependencies, infrastructure | [SECRETS_AND_DEPENDENCIES.md](SECRETS_AND_DEPENDENCIES.md) |
| Dashboard, website, phone app | [FRONTEND_AND_MOBILE_SECURITY.md](FRONTEND_AND_MOBILE_SECURITY.md) |
| Database | [DATABASE_AUDIT_REPORT.md](DATABASE_AUDIT_REPORT.md) |
| Backups and recovery | [BACKUP_AND_RECOVERY_PLAN.md](BACKUP_AND_RECOVERY_PLAN.md) |
| Workflows and two-company end-to-end tests | [END_TO_END_TEST_REPORT.md](END_TO_END_TEST_REPORT.md) |
| Performance | [PERFORMANCE_TEST_REPORT.md](PERFORMANCE_TEST_REPORT.md) |
| Vercel hosting | [VERCEL_PRODUCTION_READINESS.md](VERCEL_PRODUCTION_READINESS.md) |
| Go-live steps | [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md) |
| What is still open | [REMAINING_ISSUES.md](REMAINING_ISSUES.md) |
| Release decision | [PRODUCTION_RELEASE_APPROVAL.md](PRODUCTION_RELEASE_APPROVAL.md) |

## 1. Result in one paragraph

No company can read or change another company's data: this was tested, not inferred, on all 269 routes for six roles
and end to end with two companies. No CRITICAL issue was found. Every HIGH issue found in the code is fixed and
proved by a test (one, sign-in bursts, is reduced rather than removed). What stands between the code and customers is
operational: the fixed code is not yet deployed, the production database and key custody are not set up, backups
have not been run on Neon, and phone behaviour has not been tested on a real device.

## 2. Findings by severity

| Severity | Found | Fixed and tested | Open |
|---|---|---|---|
| CRITICAL | 0 | — | 0 |
| HIGH | 9 | 8 fixed, 1 mitigated (P3) | 0 in code; F-H1 stays open on the live site until the switch-over |
| MEDIUM | 29 | 14 (MB-16 partly) | 15: go-live steps, decisions, accepted limits, post-launch work (REMAINING_ISSUES) |
| LOW | 36 | 16 (incl. two settled on review: parallel roster reads on the approval transaction are pipelined by design; Vercel photos are inside database backups) | 20: decisions and post-launch work |

Counts are of distinct issues after merging duplicates reported by more than one area. INFO items and the
architecture test gaps (T1–T7) are not counted; the ones that need action are in REMAINING_ISSUES.

## 3. Fixed issues (with proof)

**HIGH**

| ID | Issue | Fix | Proof |
|---|---|---|---|
| F-H1 | Vercel API ran without production mode (production checks off, API map public) | `2298dd6`, `0eae2af`: the Vercel entry forces production; database photo storage allowed in production | `vercel-production.test.ts` (live site only after the switch-over) |
| FE-05 | Open redirect through `next=` after dashboard sign-in | `8e03745` | `safe-next.test.ts` |
| DB-C2 | Two shifts started at the same moment could open two sessions for one employee | migration 041 | `db-concurrency.test.ts`, `migration-041.test.ts` |
| DB-retention | Retention's photo-in-use check took 778 s, so the hourly job always failed | migration 042 (0.93 s) | `migration-042.test.ts` |
| BAK-1 | Backups not encrypted | `ec2485e`: AES-256-GCM per backup, streamed, no plain copy; production refuses to back up without the key | `backup-encryption.test.ts`, drill |
| BAK-2 | `FIELD_ENCRYPTION_KEY` not tied to any backup | `6fa1c14`, `ca57220`: fingerprint in each backup; restore refuses the wrong key and test-decrypts an account | `backup-keys.test.ts`, drill |
| P1 | Dashboard limited by per-row isolation sub-queries | migration 044 (company on the row, company-first indexes, one-comparison policy, isolation unchanged), 5 s dashboard cache keyed by company and scope | `migration-044.test.ts`, `dashboard-cache.test.ts`, before/after load test |
| P2 | One big export froze the API for everyone | `83084e5`, `f9b55b3`: two export slots per process, writers yield | `busy.test.ts`, `busy-routes.test.ts`, before/after |
| P3 | Sign-in bursts queued behind password hashing (mitigated) | `409e87b`, `548c35b`, `5229d9c`: bounded hashing queue, one pool thread kept free, `UV_THREADPOOL_SIZE` from the start environment; a busy refusal never counts as a failed login | `threadpool.test.ts`, `busy-routes.test.ts`, before/after |

**MEDIUM**: AUTH-05 lockout as password oracle (`45b3bb9`); AUTHZ-01 supervisor saw other teams on a workplace
(`38993af`); AUTHZ-02 owner could demote a co-owner and reset their password (`e37add8`); HTTP-02 no `Cache-Control`
on signed-in answers (`6d640d8`); T-01 notification scope used a random workplace (`c4a1629`); **T-04 a company setting
changed outside a transaction could survive on a pooled connection** (`476ea28`: company sent on every checkout in the
same round trip; a connection left in a transaction is discarded); FE-08 previous company's data after sign-out
(`87b64b6`); F-M1 deployed code not in git (merged); statement timeouts (`3702b5b`); row values in error logs
(`c1975da`); restore check needing role creation (`03ce252`); count-only restore proof (`803a81e`);
`pg_stat_statements` breaking the restore check (`5e1149a`); P4 one roster query per day (`8e7fe04`). Found during
the backup drill and fixed: the restore check could report a good backup as failed (`fa2918e`).

**LOW**: AUTH-02/03, AUTH-10, AUTH-11, AUTH-12, AUTH-16, AUTH-18, T-02, T-05, T-06 (migration 043), FE-10, F-L5, F-L6,
retention in one statement (`5d077ac`), E2E F1. Each is listed with its commit and test in the area report.

## 4. Company isolation (Phase 2)

- **Database:** row-level security on every company table, enforced on a restricted login that cannot bypass it.
  The company is set on every connection checkout (T-04). Since migration 044, attendance and sessions carry their
  company on the row, filled by a trigger from the employee, never from the writer.
- **API:** every route is behind a per-route role list, and accountants are denied by default.
- **Tested:** 269 routes × 6 roles from company A against company B's IDs. A two-company end-to-end run covered 38
  lists and reports, CSV/Excel exports, 13 direct-ID attempts, the phone API, and 15 dashboard pages per owner, in a
  real browser. Result: no access to the other company's data anywhere.
- **Not covered by the database:** supervisor team limits are enforced in the API, not by a database policy. This
  was the case before the audit too and is tested in `audit-permission-matrix.test.ts`.

## 5. Test evidence on the final merged code

| Suite | Result |
|---|---|
| API (vitest, its own throw-away PostgreSQL; backup script tests with real pg_dump; Vercel build packages installed) | 86 files: 85 passed, 1 skipped; **1,218 passed, 0 failed**, 10 skipped, 1 todo |
| Dashboard unit tests | 104/104 |
| Phone app unit tests | 73/73 |
| Type checks (API, dashboard, phone app) | clean |
| Production builds (dashboard, website) | succeed |
| Backup drill (1.6 GB synthetic, 66 tables) | restore proven by content checksum; wrong keys and a tampered file refused before anything was created |
| Workflows through the API, two companies | 83 passed, 0 failed, 9 blocked (need a phone) |
| Browser (Edge): the full existing suite plus the two-company flows | 86 passed, 1 failed (needs a running sample shift; clock-dependent), 1 skipped (month not yet ended) |
| Load, paced, 5 companies × 300 | 0 errors in 9,000 dashboard / live map / overview requests; check-in waves 100/100 |

The 10 skipped tests: 9 in `s3-storage.test.ts`, which needs a real S3 bucket (`S3_TEST_*`), and 1 in
`payroll-reports.test.ts` that only writes sample files when `REPORT_SAMPLES_DIR` is set.

**Found by the final reruns and fixed:** `a454160` (Payroll → Deduction settings switches unreadable, squeezed beside
the section heading) and `ebc627d` (intermittent 500 on dashboard pages: the API closed idle keep-alive connections
sooner than the proxy in front of it). Both were there before the audit; see END_TO_END_TEST_REPORT.md "Final rerun". No isolation, permission or sign-in test is skipped. The one todo is
the stale T-06 placeholder (fixed by migration 043, tested in `migration-043.test.ts`).

## 6. What was not verified

Listed in REMAINING_ISSUES §C: the live Vercel/Neon setup, Neon backups, real mail/push/S3 providers, Google Maps key
restrictions, phones, Docker images and GitHub CI. None of these is reported as passed.
