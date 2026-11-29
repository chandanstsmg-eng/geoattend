# Production release approval

| | |
|---|---|
| Product | TimeSync (dashboard, website, API, Android app) |
| Audited code | branch `prod-audit`, code @ `ebc627d` (from `ts-landing` @ `4d0816e` plus every audit fix) |
| Audit dates | 29 Nov 2026 |
| Target launch | about 6 Dec 2026, on Vercel + Neon; company server later |
| Recommendation | **READY AFTER SPECIFIED FIXES** |

## 1. Recommendation

**READY AFTER SPECIFIED FIXES.** The code is ready: no company can reach another company's data, no CRITICAL
issue was found, every HIGH issue in the code is fixed and proved by a test, and the test suites pass on the final
merged code. It is **not** ready to give to customers until the go-live steps in §3 are done, because the live
Vercel/Neon setup still runs the old demo build, and backups, key custody and phone behaviour have not been proved
on the real setup.

Against the brief's "not production-ready if" list:

| Condition | Status on the audited code | Evidence |
|---|---|---|
| Cross-company data access is possible | **No** | 269 routes × 6 roles; two-company API and browser runs (MULTI_TENANT, END_TO_END) |
| Critical authentication or authorization vulnerabilities remain | **No** | API_SECURITY_REPORT, PERMISSION_MATRIX, `audit-*` tests |
| Production secrets are exposed | **No** in the repository or its history (SECRETS F-I1: test fixtures only). Live demo secrets must not be reused (A2) | SECRETS_AND_DEPENDENCIES |
| Database integrity is compromised | **No**; two integrity gaps found and fixed (migrations 041, 043) | DATABASE_AUDIT_REPORT |
| Critical business workflows fail | **No** on the API and dashboard; **phone behaviour on a device not yet tested** (A8) | END_TO_END_TEST_REPORT |
| Backups cannot be restored | Restores proven locally by content checksum; **not yet run on Neon** (A4) | BACKUP_AND_RECOVERY_PLAN |
| Critical tests are failing | **No** | §2 |

## 2. Test evidence on the final code

All on the final code, 29 Nov 2026 (details: SECURITY_AUDIT_REPORT §5, END_TO_END_TEST_REPORT "Final rerun",
PERFORMANCE_TEST_REPORT "Final measurement").

| Suite | Result |
|---|---|
| API tests | **1,218 passed, 0 failed** (10 skipped: real S3 bucket, sample-file writer) |
| Company isolation | 269 routes × 6 roles from company A at company B's records: no access; two-company API and browser flows: no leak |
| Dashboard / phone app unit tests | 104/104, 73/73; type checks clean; dashboard and website production builds succeed |
| Workflows through the API | 83 passed, 0 failed, 9 blocked (need a phone) |
| Browser suite (Edge) | 86 passed, 1 failed (clock-dependent: needs a running sample shift), 1 skipped (month not ended) |
| Load (paced, 5 companies × 300) | 0 errors in 9,000 dashboard, live-map and overview requests; 100/100 phone check-ins; restart lost no readings |
| Backup and restore | encrypted backup restored with every table equal by content; wrong keys and a tampered file refused |

## 3. Conditions before customers use it

All are in [REMAINING_ISSUES.md](REMAINING_ISSUES.md) §A with who does what. In short:

1. Approve and run the Vercel switch-over (VERCEL_PRODUCTION_READINESS.md); smoke checks afterwards.
2. New Neon database for customers, restricted login made with SQL, direct host, new keys.
3. Key custody for `FIELD_ENCRYPTION_KEY` and the new `BACKUP_ENCRYPTION_KEY` (two people + sealed offline copy).
4. Neon paid plan with ≥ 7 days of history; nightly encrypted backup off Neon; one timed restore on the real setup.
5. Background jobs every 5 minutes (Vercel Pro cron or an external caller).
6. `UV_THREADPOOL_SIZE` and Firewall rate-limit rules on Vercel.
7. Phone tests on real Android devices (ANDROID-DEVICE-TEST-PLAN.md) and a release app built from the release commit.
8. Migration 044 applied at a quiet hour.

## 4. Decisions needed from the product owner

REMAINING_ISSUES.md §B: where the demo lives, the API domain, the lockout policy (AUTH-07), coordinate and photo
retention, Play Integrity, repository access, payroll and providers at launch.

## 5. What this approval does not cover

Live hosting behaviour, Neon, real mail/push/S3 providers, Google Maps key restrictions, phones, Docker images and
GitHub CI were not available to the audit (REMAINING_ISSUES §C). Performance figures were measured on a shared laptop
and show relative improvement, not production capacity.

## 6. Sign-off

| Role | Name | Decision | Date |
|---|---|---|---|
| Product owner | | | |
| Technical lead | | | |
| Operations (hosting, backups, keys) | | | |

Nothing in this audit was pushed, merged into `live`, or deployed. Merging `prod-audit` and the switch-over need the
product owner's approval.
