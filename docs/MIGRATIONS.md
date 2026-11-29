# Database migrations

Migrations are the numbered files in `apps/api/src/db/migrations`. Each runs once, in its own transaction, and the API applies pending ones at start-up. **Restarting an API that has a new migration file applies it**, so a merge changes any database that server uses.

Before applying one to a database that matters, follow "Before any risky migration" in [RUNBOOK.md](RUNBOOK.md).

## 054_manual_payment_reference_platform_unique

A bank reference (UTR, cheque number) recorded as a manual payment is unique on the **whole platform**, compared without
white space and case (`"utr 1234"` = `"UTR1234"`), the same rule as `normalizeReference` in
`modules/payments/service.ts`. The per-company index of 052 (`org_id, upper(reference)`) is replaced by a unique index on
`upper(regexp_replace(reference, '[[:space:]]', '', 'g'))`.

- **Not purely additive:** if existing rows already share a reference, the migration stops with a message naming it
  (nothing changes); correct the duplicate (it is two records of one transfer) and restart the API.
- Rollback: [migrations/054_rollback.sql](migrations/054_rollback.sql) (back to one reference per company; no data
  changes). Covered by `apps/api/test/migration-rollback-chain.test.ts`; the rule by `test/payments-flows.test.ts`.

## 053_email_delivery

E-mail outbox and delivery history (`email_messages`, `email_attachments`, company data under row-level security) and
`email_suppressions` (platform data). See [billing/EMAIL_DELIVERY_REPORT.md](billing/EMAIL_DELIVERY_REPORT.md).
Additive. Rollback: [migrations/053_rollback.sql](migrations/053_rollback.sql).

## 052_payments

Payment orders, payments, refunds, manual payments and webhook events (company data under row-level security;
`webhook_events` visible to a company only once matched to it). See
[billing/PAYMENT_GATEWAY_REPORT.md](billing/PAYMENT_GATEWAY_REPORT.md). Additive. Rollback:
[migrations/052_rollback.sql](migrations/052_rollback.sql).

## 051_billing_core

Plans, subscriptions, instalments, invoices and credit notes, receipts, billing profiles, the ledger and the reminder
log; `billing_plans` and `invoice_sequences` are platform data. Billing standing columns on `organizations`. See
[billing/DESIGN.md](billing/DESIGN.md) and [billing/AUTOMATED_BILLING_REPORT.md](billing/AUTOMATED_BILLING_REPORT.md).
Additive. Rollback: [migrations/051_rollback.sql](migrations/051_rollback.sql).

## 050_otp_and_account_security

One-time codes and account security (phase 16; [billing/DESIGN.md](billing/DESIGN.md) › OTP,
[billing/API-CONTRACT-AUTH.md](billing/API-CONTRACT-AUTH.md)). 044–049 are reserved for the prod-audit session.

- `otp_challenges`: purpose, channel, HMAC hashes of the code and destination (never the code), the destination
  encrypted for "resend", expiry, attempts/max, resend time, consumed/superseded, decoy flag, ip, device id. Security
  data with no company: only the owner login reaches it; the restricted login has no rights (listed as non-company data
  in `test/isolation.test.ts`, like `platform_login_challenges`).
- `users.email_verified_at`; `users.phone` + `users.phone_verified_at` — the **verified** sign-in/recovery mobile
  (E.164, unique, set together). Profile contact phones are untouched and not copied (they were never verified).
  Backfill: `email_verified_at` for people who already used a one-time link sent to their address.
- `account_contact_changes` (pending e-mail/mobile change until its code is entered; company through the user, RLS like
  `account_tokens`) and `account_deletion_requests` (`org_id`, RLS; one open request per person; never executed by the API).
- `refresh_tokens.user_agent` (shown in the sessions list).
- The company setting `security.loginOtp` (OFF | ADMINS | ALL) is an ordinary `application_settings` section; no row = OFF.
- Rollback: [migrations/050_rollback.sql](migrations/050_rollback.sql) (loses open codes, verified mobiles and the
  deletion-request history). Covered by `apps/api/test/migration-rollback-chain.test.ts`.

## 043_admin_sites_in_company

A trigger on `administrator_profiles`: every entry of `site_ids` must be a workplace of the administrator's own company,
on every login (multi-tenant audit finding T-06; `site_ids` is an array, so no foreign key could say it). Refused with
23514, which the API answers 400 `INVALID_VALUE`. No row changes.

- **Stops on a database that already stores such a site**, changing nothing (query in the migration's header).
- Rollback: [migrations/043_rollback.sql](migrations/043_rollback.sql). Rehearsed by `apps/api/test/migration-043.test.ts`.

## 042_photo_reference_indexes

Seven partial indexes for reverse look-ups of photos and sessions ([audit/DATABASE_AUDIT_REPORT.md](audit/DATABASE_AUDIT_REPORT.md)):
`attendance_records (photo_id)`, `(end_photo_id)`, `overtime_entries (start_photo_id)`, `(end_photo_id)`,
`employee_faces (photo_id)`, `notifications (session_id)`, `session_breaks (photo_id)`. No row changes.

- Why: the hourly retention job's "is this photo still in use?" check scanned every attendance record per photo. On the
  audit's synthetic data (112,555 records, 12,848 photos past retention in one company) it took 778.8 s; with the
  indexes 0.93 s.
- Locks: each build blocks writes to its table (reads continue): 0.56 s and 0.31 s at 112,555 attendance records,
  0.29 s at 44,453 notifications. On a much larger database build them first with `CREATE INDEX CONCURRENTLY` under the
  same names; `IF NOT EXISTS` then skips them.
- Rollback: [migrations/042_rollback.sql](migrations/042_rollback.sql). Rehearsed by `apps/api/test/migration-042.test.ts`.

## 041_one_open_session

A partial unique index, `tracking_sessions (employee_id) WHERE ended_at IS NULL`: one open session per employee. The API
already refused a second open shift, but two starts of different shifts arriving together both got in
(`apps/api/test/db-concurrency.test.ts` C2). The second insert now fails, and the API answers 409 `CONFLICT`.

- **Stops on a database that already has two open sessions for one employee**, changing nothing. End the extra session
  (query in the migration's header) and start the API again. Check before deploying:
  `SELECT employee_id FROM tracking_sessions WHERE ended_at IS NULL GROUP BY 1 HAVING count(*) > 1;`
- Lock: 0.11 s at 111,055 sessions (writes to `tracking_sessions` wait; reads continue).
- Rollback: [migrations/041_rollback.sql](migrations/041_rollback.sql). Rehearsed by `apps/api/test/migration-041.test.ts`.
- Numbered 041 because 040 belongs to the hosting branch (photo storage in the database).

`apps/api/test/migration-rollback-chain.test.ts` runs every rollback from the newest migration down to 030 on a migrated
database holding data, checks the schema equals a database migrated only to 029, applies everything again and checks it
equals a fresh database. A new migration needs its rollback file for that test to pass.

## 039_statutory_rules

- Adds `payroll_settings.pt_gross_threshold` (PT only when the month's gross is above it), `tds_mode` (`AUTO` |
  `MANUAL`) and `tds_standard_deduction` (₹75,000), and `employee_pay.tds_manual` (a manual-TDS override in AUTO mode).
- **No saved setting changes meaning**: existing rows get threshold 0 (PT on everyone with earnings, as before) and
  `MANUAL`; employees with a typed `tds_monthly` get `tds_manual = true`. Rows written later default to threshold
  ₹25,000 and `MANUAL`. New companies get PF and PT on, threshold ₹25,000 and `AUTO` written at creation
  (`payroll/defaults.ts`), not by the migration. A company that wants the client's ₹25,000 PT rule sets it in Deduction
  settings.
- Approval fingerprints now include the new settings and the TDS basis, so a request sent before the upgrade shows
  "changed since request" once and is simply sent again.
- Rollback: [migrations/039_rollback.sql](migrations/039_rollback.sql) (drops the four columns; typed TDS stays).
  Rehearsed by `apps/api/test/migration-039.test.ts` (roll back, write settings as the earlier release did, apply, roll back, apply).

## 038_advances_and_loans

Salary advances and loans with an approval chain and EMI ([LOANS.md](LOANS.md)). Additive: no existing row or pay figure changes.

- New tables (each with `org_id`, row-level security and a `company_isolation` policy that also checks every reference):
  `loans` (request, chain step, current terms, EMI, first deduction month, outcome), `loan_steps` (timeline of every step),
  `loan_skips` (months nothing is collected), `loan_repayments` (PAYROLL: posted when a month is approved, voided on reopen;
  MANUAL: lump sums). Checks in the database too: advances at most 3 instalments and no interest; terms only lowered;
  `amount = principal + interest` on every repayment; one live payroll repayment per loan and month.
- `payroll_settings`: `loan_default_rate` (0), `loan_settings_updated_by`, `loan_settings_updated_at`; the write policy also checks the new reference.
- Loan notifications addressed to one administrator (the next approver; decisions to the employee's approvers) use
  `notifications.recipient_id` from **037** (one column, one policy check, one delivery rule for payroll and loans):
  038 does not touch `notifications`. Apply after 037.
- Rollback: [migrations/038_rollback.sql](migrations/038_rollback.sql). Loses every advance / loan request, its timeline,
  skipped months and repayment records, the default loan rate, and the loan notifications (`LOAN_REQUESTED`,
  `LOAN_DECIDED`); `notifications.recipient_id` stays (037's). Approved payslips keep loan instalments in their frozen
  data. Deploy the earlier code with it. To roll back both, run 038's rollback, then 037's.
- **Rehearsed** by `apps/api/test/migration-038.test.ts` on a throw-away database: apply, roll back (037's recipient
  column and policy kept), apply again. Not applied to `geoattend` or `geoattend_demo`.
- A development database that ran an earlier draft of 038 (which also added `recipient_id`) still takes 037: 037 adds
  the column and its index only if missing.
## 037_payroll_approval

Payroll approval workflow ([STATUS.md](STATUS.md#payroll-approval-workflow-nov-2026)): a month is sent for approval, an owner approves or rejects it, then it is processed (payslips published to employees) and paid. Additive: no pay figure changes.

- New table `payroll_approval_requests` (`org_id`, row-level security, no delete: the payroll history trigger of 021): `month`, `status` (`PENDING` | `APPROVED` | `REJECTED` | `REPLACED`), `requested_by` / `requested_at`, `note`, `snapshot` (totals), `lines` (per employee: net and a hash), `fingerprint` (SHA-256 of the calculation), `direct` (owner approved without a request: no active accountant), `decided_by` / `decided_at`, `decision_reason` (required for REJECTED), `run_id` (required for APPROVED, same company and month), `replaced_by`. At most one `PENDING` per company and month (partial unique index). The write policy checks the requester, decider and run; `replaced_by` is set only by the API (a policy reading its own table would recurse).
- `payroll_runs`: `processed_at`, `processed_by`, `paid_by`. **Every existing run is set processed at its approval** (`processed_at = approved_at`, `processed_by = approved_by`), so employees keep seeing the payslips they saw before. The write policy also checks the new references.
- `notifications.recipient_id` (an administrator; on delete cascade): a notification for that administrator only. The write policy checks it is an administrator of the company.
- Rollback: [migrations/037_rollback.sql](migrations/037_rollback.sql). Loses the requests and who processed / paid, and the payroll and addressed notifications; runs and payslips are untouched. Approved months not yet processed become visible to employees again (the earlier code shows every current run). Deploy the earlier code with it.
- **Rehearsed** by `apps/api/test/migration-037.test.ts` on a throw-away database: apply, roll back (runs, payslips and other notifications kept), apply again (existing runs processed at approval). Not applied to `geoattend` or `geoattend_demo`.

## 036_roles_statutory_bank

Foundation of the payroll release: manager and accountant roles ([ROLES.md](ROLES.md)), employees' statutory and bank details, the company details printed on payslips, and reimbursements. Additive: no existing row or figure changes.

- `administrator_profiles.access` also allows `MANAGER` and `ACCOUNTANT`; an accountant never has sites (check).
- `pay_adjustments.kind` also allows `REIMBURSEMENT` (added to net pay only; not gross, so not PF / ESI / PT / TDS wages).
- `payroll_settings`: `legal_name`, `registered_address`, `pf_establishment_code`, `esi_employer_code`, `tan`, `company_pan`, `show_bank_on_payslip` (true), `payslip_updated_by`, `payslip_updated_at`; the write policy also checks the new reference.
- New table `employee_pay_identity` (one row per employee, `org_id`, row-level security): PF number, UAN, ESI number, PAN, Aadhaar **last 4 only**, payment mode, bank holder / name / branch / IFSC, the account number **encrypted by the API** (`bank_account_enc`, FIELD_ENCRYPTION_KEY) and its last 4. Format checks in the database as well as the API.
- Needs `FIELD_ENCRYPTION_KEY` in production (DEPLOYMENT.md) before anyone saves a bank account.
- Rollback: [migrations/036_rollback.sql](migrations/036_rollback.sql). Loses the pay identity table and payslip details; managers become supervisors (keeping their sites), accountants become deactivated supervisors; reimbursement adjustments are removed (approved payslips keep them in their frozen data). Deploy the earlier code with it.
- **Rehearsed** by `apps/api/test/migration-036.test.ts` on a throw-away database: apply, roll back, apply again. Not applied to `geoattend` or `geoattend_demo`.

## 035_platform_sessions_and_two_factor

Platform console sign-in: two tabs refreshing at once no longer end the sign-in, and platform administrators get a second factor ([PLATFORM-ADMIN.md](PLATFORM-ADMIN.md#two-step-sign-in-for-platform-administrators)). Needs 032. Numbers 033 and 034 are reserved for other work in this release; the runner applies files in name order and none of the three depends on another.

- Additive only: `platform_sessions` gets `rotation_key_hash`, `successor_box` (as `refresh_tokens` did in 030); `platform_admins` gets `totp_secret_box`, `totp_enabled_at`, `totp_pending_box`, `totp_pending_at`, `totp_last_step` and a check that the secret and its date go together. New tables `platform_admin_recovery_codes` (hashes only) and `platform_login_challenges` (the step between password and code). New platform setting `security` = `{"requireTwoFactor": false}`.
- No existing row changes meaning: every administrator signs in as before until they set up a second factor or the setting is switched on. No company data is touched. Like every platform table, no rights for the restricted login (`test/isolation.test.ts`).
- Rollback: [migrations/035_rollback.sql](migrations/035_rollback.sql) (loses second factors and recovery codes; administrators sign in with the password alone again).
- **Rehearsed 20 Nov 2026** on a throw-away embedded database: apply, roll back (an existing platform administrator kept), apply again; the column list of every table was identical before and after. Not applied to `geoattend` or `geoattend_demo`.

## 034_payroll_statutory_and_carry_forward

Full payroll for the client release (statutory deductions and carry-forward). Additive: one new table and new defaulted columns; no existing number changes until an owner turns a deduction on. (033 is not used on this branch.)

- `payroll_settings`: one row per company (no row = everything off): PF rate, wage ceiling and its toggle, basic share; ESI rate and gross threshold; Professional Tax amount. Row-level security by company.
- `employee_pay`: `pf_opt_out`, `esi_opt_out`, `pt_opt_out` (false), `tds_monthly` (0), `basic_monthly` (null).
- `pay_adjustments`: `source` (`MANUAL` | `CARRY_FORWARD`), `carried_from_month`, `carried_from_run`, `voided_at`, `voided_by`, `void_reason`. Every existing row becomes `MANUAL`. At most one live carry per employee and source month (partial unique index). A trigger refuses deleting a carry: reopening voids it instead, in line with the no-delete payroll history of 021. The write policy also checks the new references.
- Rollback: [migrations/034_rollback.sql](migrations/034_rollback.sql). Live carries stay as ordinary deductions with their note; voided carries are removed (the earlier code would deduct them again).
- **Rehearsed** by `apps/api/test/payroll-migration-034.test.ts` on a throw-away database: apply, roll back (records kept, only voided carries removed), apply again. Not applied to `geoattend` or `geoattend_demo`.

## 033_employment_type

In-house and contract staff, so reports can be split by type and contract staff grouped by their contractor or agency. Additive: two columns on `employee_profiles`; no existing row changes meaning.

| Table | Change | Existing rows |
|---|---|---|
| `employee_profiles` | Adds `employment_type` (`IN_HOUSE` or `CONTRACT`, not null, default `IN_HOUSE`) | All become `IN_HOUSE` (the default; the table is not rewritten) |
| `employee_profiles` | Adds `contractor_agency` (text, optional) and a check: empty for in-house staff; when given, trimmed, not blank, at most 200 characters | Empty |
| `employee_profiles` | Index on `(org_id, employment_type)` | None |

- The agency is optional for contract staff: it may not be known when the person is added. Reports show such people under "No agency".
- Row-level security on `employee_profiles` (025) is unchanged; its policy covers the new columns.
- Code that inserts profiles without the new columns (seeds, tests, older imports) gets `IN_HOUSE`.
- Rollback: [migrations/033_rollback.sql](migrations/033_rollback.sql). It drops both columns, so the type and agency of every employee are lost.

## 032_platform_and_subscriptions

Platform administrators, editions, company status and subscriptions, invitations and password resets ([PLATFORM-ADMIN.md](PLATFORM-ADMIN.md)). Additive: new tables and new defaulted columns on `organizations`; no existing row changes meaning.

- Every existing company becomes ACTIVE, ENTERPRISE, no employee or supervisor limit, every module on, no subscription end date. Nothing it can do today is taken away.
- `editions`, `platform_admins`, `platform_sessions`, `platform_settings`, `platform_audit_logs`: no rights at all for the restricted login. `account_tokens`: row-level security through the user, like `refresh_tokens`.
- A trigger refuses any change by the restricted login to a company's status, edition, limits, modules, subscription or registration.
- Rollback: [migrations/032_rollback.sql](migrations/032_rollback.sql).
- **Rehearsed 11 Nov 2026** on the disposable 1,038-user copy (D:\gr, 69,266 attendance records, 322,032 locations): apply, roll back, apply again. Row counts of all 51 tables and checksums of companies, users, employee profiles, attendance, leave, payslips and refresh tokens were identical before and after each step. Not applied to `geoattend` (still 020) or to `geoattend_demo` (still 031).

## 021_attendance_and_payroll_history

Keeps history that later edits used to rewrite. Rollback: [migrations/021_rollback.sql](migrations/021_rollback.sql).

| Table | Change | Existing rows |
|---|---|---|
| `employee_profiles` | Adds `joined_on`, `left_on` and a check that they are in order | `left_on` filled for inactive employees, from the deactivation audit entry |
| `workplaces` | Adds `deactivated_on` | Filled for disabled workspaces from `updated_at` |
| `shift_revisions` | New table: a shift's definition before an edit | One row per disabled shift |
| `attendance_records` | Adds `original_recorded_at`, `approved_by`, `approved_at`, `manual_worked_minutes` | Unchanged; columns stay empty |
| `payroll_runs` | Adds `revision`, `superseded_at`, `superseded_by`, `supersede_reason` | All become revision 1 |
| `payroll_runs` | **Not additive:** `UNIQUE (org_id, month)` is replaced by a unique index over current runs | No data changes |
| `payroll_runs`, `payslips` | Triggers refuse `DELETE` | None |
| `attendance_work` (view) | Scheduled minutes come from the session; away time before arrival is not deducted; manual records use entered minutes | Same columns |

Limits:

- `joined_on` is not filled for existing employees, so they are not prorated until someone enters the date.
- Deactivation dates assume `Asia/Kolkata` for the backfill.
- Rollback removes anything written to the new columns, and refuses to run once a month has been reopened. In that case restore the backup.

## 022_device_history_and_final_voids

Rollback: [migrations/022_rollback.sql](migrations/022_rollback.sql).

| Table | Change | Existing rows |
|---|---|---|
| `device_registrations` | `status` now defaults to `PENDING` | Unchanged: approved phones stay approved |
| `device_status_history` | New table, written by a trigger on every status change | One row per phone recording its current status |
| `attendance_records` | Trigger refuses any change away from `VOIDED` | Unchanged |
| `review_requests` | Unique index: one open dispute per record | Unchanged. The migration stops if a record has two open disputes |

Limit: a mistaken void cannot be undone by anyone, including the owner. Migration 023 adds one exception, for rejected face checks.

## 023_face_rejection_override

Rollback: [migrations/023_rollback.sql](migrations/023_rollback.sql).

| Object | Change | Existing rows |
|---|---|---|
| `attendance_records` | `verification_status` also allows `PENDING_VERIFICATION` | Unchanged |
| `attendance_void_is_final()` | Also allows the restore when a face check or offline record was rejected and the owner's override set `geoattend.face_override` for that transaction | Unchanged |

Every other void stays final. The override is the only code that sets the value, and it records the whole record before and after in review history and the audit log. Rolling back removes the exception and refuses to run while any record is waiting for verification; records already restored stay restored.

## 024_pending_not_counted

Rollback: [migrations/024_rollback.sql](migrations/024_rollback.sql).

| Object | Change | Existing rows |
|---|---|---|
| `attendance_work_all` | New view: every record that is not voided, with its status | Unchanged |
| `attendance_work` | Same name and columns, now without records waiting for verification | Unchanged |

Views only. Reports, overtime and payroll inputs are built on `attendance_work`, so they count verified attendance only. Rolling back refuses to run while any record is waiting for verification, because it would start counting those records.

## 025_company_isolation

Rollback: [migrations/025_rollback.sql](migrations/025_rollback.sql). Details: [COMPANY-ISOLATION.md](COMPANY-ISOLATION.md).

| Object | Change | Existing rows |
|---|---|---|
| Login `geoattend_tenant` | New. Cannot bypass row-level security, owns nothing, cannot become another login. Created without a password. Belongs to the server, not one database | None |
| `app_org()` | New function: the company of the current request | None |
| 45 company tables | Row-level security on, one policy each, access granted to the role | Unchanged |
| `attendance_work`, `attendance_work_all` | `security_invoker`, so they read with the caller's rights | Unchanged |

No row is changed and no table is rewritten; each table takes a brief exclusive lock. The tables stay owned by the migration user, which is not limited by the policies, so jobs and scripts behave as before.

The login is created once per server, so applying this migration to one database creates a login the other databases can see but do not use. Rolling back leaves it in place. A logical restore needs it first: `npm run db:restore` creates it.

## 026_job_tracking

Rollback: [migrations/026_rollback.sql](migrations/026_rollback.sql). Details: [BACKGROUND-JOBS.md](BACKGROUND-JOBS.md).

| Object | Change | Existing rows |
|---|---|---|
| `job_state`, `job_failures` | New tables. No company data; the restricted login has no access | None |
| `digest_runs` | New columns `attempts` (default 1), `failed` (default false) | Unchanged |

## 027_query_indexes

Rollback: [migrations/027_rollback.sql](migrations/027_rollback.sql).

Twenty indexes on columns that reports and jobs search by. No row changes. Each blocks writes to its table while it builds, which took seconds on 810,000 records. On a large live table, build them first with `CREATE INDEX CONCURRENTLY`: the migration then skips them.

## 028_job_monitoring

Rollback: [migrations/028_rollback.sql](migrations/028_rollback.sql). Details: [BACKGROUND-JOBS.md](BACKGROUND-JOBS.md).

Adds `job_runs` and `ops_alerts`, two nullable columns on the job tables, and six indexes. No company data is touched, no existing row changes meaning, and the restricted login gets no access. The new tables start empty, so the indexes build instantly.

## 029_shift_reminders

Rollback: [migrations/029_rollback.sql](migrations/029_rollback.sql).

Adds `employee_profiles.shift_reminders`, an employee's choice, true by default. No existing row changes meaning, and nothing is sent because of it: companies turn reminders on themselves.

## Applying 028 and 029

They apply after 024 to 027, each in its own transaction, when the API or worker starts. Take a backup first, and check afterwards that `SELECT max(version) FROM schema_migrations` is `029_shift_reminders`. To roll back, stop the API, run `docs/migrations/029_rollback.sql`, then `028_rollback.sql`, then the steps below, and deploy the earlier code.

## Applying 024 to 027

Order matters in both directions. **Never run this on a production database without approval and a verified backup.**

1. Take a backup and restore it (`npm run db:backup:online` on the built-in database).
2. Set the logins (production: see [COMPANY-ISOLATION.md](COMPANY-ISOLATION.md)).
3. Deploy the code and start the API: it applies 024, 025, 026 and 027 in order, each in its own transaction, then checks the logins.
4. Check: `SELECT max(version) FROM schema_migrations` is `027_query_indexes`, and `npm run jobs:status` shows no failures.

**To roll back:** stop the API, take a backup, then run these in this order, and deploy the code from before 024:

```
psql "$DATABASE_URL" -f docs/migrations/027_rollback.sql
psql "$DATABASE_URL" -f docs/migrations/026_rollback.sql
psql "$DATABASE_URL" -f docs/migrations/025_rollback.sql
psql "$DATABASE_URL" -f docs/migrations/024_rollback.sql
```

`024_rollback.sql` stops if any record is waiting for verification: decide those first, or restore the backup. The code in this release needs all four migrations, so it must not run after a rollback.
