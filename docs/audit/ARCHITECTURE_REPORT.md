# Architecture report (production-readiness audit, phase 1)

Audit date: 29 Nov 2026. Branch `au-disc` from `prod-audit` @ `4d0816e`. Everything below was generated from the
source in this worktree or observed by running it here, not copied from earlier documents. Where an earlier document
disagrees with the code, the code wins and the difference is noted.

How it was produced:

| What | How | Reproduce |
|---|---|---|
| Route table | Imported `createApp()` with `NODE_ENV=test DEMO_MODE=true` and dumped `lib/http.ts` `registry` (method, path, `access`, `allowedRoles()`, `ownerOnly`, `scope`, extra middleware) | small tsx script importing `src/app.ts` + `src/lib/http.ts` |
| Routes outside the registry | `grep` for `Router.get/put/use` outside `mount()` | `apps/api/src/modules/attendance/attendance.routes.ts`, `modules/ops/ops.routes.ts`, `src/app.ts` |
| Data model | Ran all 39 migrations on a throw-away embedded PostgreSQL (D:\au-tmp, deleted afterwards), queried `pg_class`, `pg_constraint`, `pg_index`, `pg_policy`, `information_schema.role_table_grants` | same queries as `scripts/schema-doc.ts` plus RLS/grant columns |
| Tests | `npm test` at the root (shared, admin, api); `npm test` in `apps/mobile` after `npm ci` there | logs kept outside the repo |
| Test coverage per route | Heuristic: a route counts as referenced when a test file contains its path literal (params matched as `${…}` or any segment). Calls built by helper functions are missed, so "none found" means "check", not "untested" | — |

## 1. Components

| Part | Tech (verified in package.json) | Runs as | Notes |
|---|---|---|---|
| `apps/api` | Node 24, Express 5.3, raw SQL via `pg` 8, zod 4, jose 6 (HS256 JWT), helmet 8, express-rate-limit 8, pino 10, pdfkit, exceljs, AWS SDK v3 S3, web-push, nodemailer 10, @vladmandic/human + tfjs-wasm (local face match), embedded-postgres (dev) | `tsx src/server.ts` (no compile step; Dockerfile runs `node --import tsx`), separate `src/worker.ts` for jobs | REST under `/api/v1`. OpenAPI + Swagger UI only when `NODE_ENV !== 'production'` (`src/app.ts`) |
| `apps/admin` | Next.js 16.4 App Router, React 19.3, TanStack Query, @vis.gl/react-google-maps | `next start --port 3400` | Browser talks only to its own origin; `/api/*` and `/health` are rewritten to `API_INTERNAL_URL` (`next.config.ts`). SSE stream has a route handler |
| `apps/web` | Next.js 16.4 marketing site | `next start --port 3500` | Static pages; no server secrets |
| `apps/mobile` | Expo / React Native, expo-router, expo-location (background), expo-camera, expo-secure-store, react-native-maps | EAS build (APK preview / AAB production) | Not an npm workspace; own `package-lock.json` |
| `packages/shared` | TypeScript | imported by api and admin | Geodesy, geofence classification, enums |
| Database | PostgreSQL 17 (+ PostGIS optional). Dev: embedded server under `data/pg`. Vercel demo: Neon | — | Row-level security for company isolation (migration 025 onward), two logins (owner + restricted tenant) |
| Hosting artefacts in git | `docker-compose.yml`, three Dockerfiles, `deploy/` (Caddyfile, staging scripts, backup systemd timer), `.github/workflows/ci.yml` | — | **Never built or run** (docs/EXTERNAL-DEPENDENCIES.md, re-confirmed: no CI run evidence). The Vercel deployment is from branch `vercel-hosting` (`bf7cb60`), whose serverless entry / `vercel.json` are **not in git** |

Branches that matter for deployment: `prod-audit`/`ts-landing` (`4d0816e`, this audit), `vercel-hosting` (`bf7cb60`
= `ac8ee77` + 3 commits: `STORAGE_DRIVER=db` with migration 040 `stored_objects`, `GET /health/sweep` behind
`CRON_SECRET`, app id `com.dhishaai.timesync`). Those three commits are **not** in `prod-audit`, so the code on the
Vercel demo is not the code under audit. Git remote `origin` = a GitHub repository; branches up to
`production-remediation` have been pushed there (remote-tracking refs exist), so the git history is already off the
machine.

## 2. API surface

### 2.1 Totals (from the registry)

269 routes registered through `mount()` + 11 hand-written endpoints.

| `access` | Count | Guard |
|---|---|---|
| `public` | 12 | none (auth: login, refresh, logout, signup, forgot/reset password, invitation, accept-invitation; platform: login, login/verify, refresh, logout) |
| `authenticated` | 7 | `requireAuth()` any role; admin roles then filtered by `allow` |
| `employee` | 48 | `requireAuth('EMPLOYEE')` |
| `admin` | 180 | `requireAuth('ADMIN')` + `assertRoleAllowed` + optional plan feature (`FEATURE_BY_BASE`) + optional `scope` (`assertInOrg`, 404 for other companies' ids) |
| `platform` | 22 | `requirePlatform()` (separate table, key, audience, cookies) |

Admin/authenticated role sets (from `allowedRoles()`):

| Allowed admin roles | Routes |
|---|---|
| OWNER only | 55 |
| OWNER, ACCOUNTANT (`PAY_ADMINS`) | 35 |
| OWNER, SUPERVISOR, MANAGER (default) | 73 |
| OWNER, SUPERVISOR, MANAGER, ACCOUNTANT (`ALL_ADMINS`) | 24 |

Confirmed in `apps/api/src/lib/http.ts`: `allow` is a per-route list; without it the default is OWNER only when
`ownerOnly`, else OWNER + SUPERVISOR + MANAGER; ACCOUNTANT is refused unless named. `mount()` throws at start-up if an
`ownerOnly` route also allows SUPERVISOR or MANAGER. Every signed-in request runs inside `withOrg(orgId, …)` (RLS
`app.org_id` setting; supervisors also get a team filter); public routes run `asSystem`; platform routes run
`asSystem` by design (cross-company).

### 2.2 Endpoints outside the registry

| Method | Path | Auth | Notes / file |
|---|---|---|---|
| GET | `/health` | none | DB ping only. `src/app.ts` |
| GET | `/health/jobs` | `OPS_TOKEN` bearer (timing-safe), else 404 | `src/app.ts`, `modules/ops/ops.routes.ts hasOpsToken` |
| GET | `/health/sweep` | `CRON_SECRET` bearer (timing-safe), else 404 | **`vercel-hosting` branch only** |
| PUT | `/api/v1/storage/upload?token=` | signed upload token (`verifyToken(...,'put')`), local driver only, 404 otherwise; type + magic bytes + size checked, write-once | `modules/attendance/attendance.routes.ts` |
| GET | `/api/v1/storage/object?token=` | signed download token, local driver only | same file; `Cache-Control: private, no-store`, `nosniff` |
| GET | `/api/v1/ops/health`, `/jobs`, `/runs`, `/failures`, `/companies`, `/alerts`, `/backups` | `OPS_TOKEN`; 404 without it; 20 failed tries/min/address then 404 | `modules/ops/ops.routes.ts` |
| GET | `/api/v1/openapi.json`, `/api/docs`, `/api/docs/init.js`, `/api/docs/assets/*` | none | only when `NODE_ENV !== 'production'`. **Live on the Vercel API** (see SECRETS_AND_DEPENDENCIES.md F-H1) |
| — | `/api/v1/demo/*` | admin OWNER | mounted only when `DEMO_MODE` is true (refused in production). 404 on the Vercel API (observed) |

### 2.3 Rate limits (in memory, per process)

| Where | Limit | File |
|---|---|---|
| all `/api/` | 1200/min/address | `src/app.ts` |
| `/api/v1/storage` | 600/min/address | `src/app.ts` |
| login | per account and per address limiters + DB lockout after 8 failures | `modules/auth/auth.routes.ts` |
| signup, password change, forgot/reset, invitation links | dedicated limiters | same |
| platform login | dedicated limiter | `modules/platform/platform.routes.ts` |
| location batches | 240/min | `modules/tracking/tracking.routes.ts` |
| exports, statements | dedicated limiters | `modules/reports/report-files.ts`, `statement.ts` |
| refresh (company and platform) | only the global 1200/min | — |

All of these live in process memory. On Vercel (many short-lived function instances) they are per instance and
largely ineffective; only the database lockout holds. See F-M2.

### 2.4 Full route table

Generated from the registry. "Scope" = the `:id` must belong to the caller's company (and site for supervisors /
managers), else 404. "Extra mw" = number of extra middleware (`pre` + `afterAuth`, mostly rate limiters).
"Test ref" = heuristic described above.

#### devices

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/devices/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | **none found** | Registered phones (filter by status or employee) |
| POST | `/api/v1/devices/:id/approve` | ADMIN token | OWNER, SUPERVISOR, MANAGER | device |  | yes | Approve a phone (the employee's previous phone is removed and signed out) |
| GET | `/api/v1/devices/:id/history` | ADMIN token | OWNER, SUPERVISOR, MANAGER | device |  | yes | Every status change of a phone, oldest first |
| POST | `/api/v1/devices/:id/revoke` | ADMIN token | OWNER, SUPERVISOR, MANAGER | device |  | yes | Reject a pending phone or remove an approved one (signs it out) |

#### auth

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/auth/login` | none (public) | - |  | 2 | yes | Sign in (web: sets httpOnly cookies; mobile: returns tokens) |
| POST | `/api/v1/auth/refresh` | none (public) | - |  |  | yes | Rotate refresh token (mobile: body; web: cookie) |
| POST | `/api/v1/auth/logout` | none (public) | - |  |  | yes | Sign out and revoke the refresh token family |
| GET | `/api/v1/auth/me` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Current user |
| POST | `/api/v1/auth/signup` | none (public) | - |  | 1 | yes | Create a new company and its first administrator, and sign in |
| POST | `/api/v1/auth/change-password` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  | 1 | yes | Change own password (revokes other sessions) |
| POST | `/api/v1/auth/forgot-password` | none (public) | - |  | 2 | yes | E-mail a one-time password-reset link (the answer is the same whether or not the account exists) |
| POST | `/api/v1/auth/reset-password` | none (public) | - |  | 1 | yes | Choose a new password with a reset link (ends every existing sign-in) |
| POST | `/api/v1/auth/invitation` | none (public) | - |  | 1 | yes | Who an invitation link is for (name, company, role), before choosing a password |
| POST | `/api/v1/auth/accept-invitation` | none (public) | - |  | 1 | yes | Accept an invitation by choosing a password; then sign in as usual |
| GET | `/api/v1/auth/sessions` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Your active sign-ins: browsers and phones |
| POST | `/api/v1/auth/sessions/:id/revoke` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Sign out one of your sign-ins (that browser or phone must sign in again) |
| POST | `/api/v1/auth/sessions/revoke-others` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Sign out everywhere except here |

#### leave

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/leave/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Own leave requests (newest first) |
| POST | `/api/v1/leave/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Apply for leave |
| POST | `/api/v1/leave/mine/:id/cancel` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Withdraw a pending request, or cancel approved leave that has not started |
| GET | `/api/v1/leave/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Leave requests (filter by status, employee or dates) |
| POST | `/api/v1/leave/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Record leave for an employee (approved immediately) |
| POST | `/api/v1/leave/:id/decide` | ADMIN token | OWNER, SUPERVISOR, MANAGER | leave |  | yes | Approve or reject a pending request |

#### holidays

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/holidays/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Holidays in a date range (default: this year) |
| POST | `/api/v1/holidays/` | ADMIN token | OWNER |  |  | yes | Add a holiday (for one workplace, or all when workplaceId is omitted) |
| POST | `/api/v1/holidays/national` | ADMIN token | OWNER |  |  | yes | Add the fixed-date national holidays for a year (all workplaces) |
| DELETE | `/api/v1/holidays/:id` | ADMIN token | OWNER | holiday |  | yes | Remove a holiday |

#### reports

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/reports/hours` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  | 1 | yes | Days worked, total hours and overtime per employee for a date range (preview of the CSV exports) |
| GET | `/api/v1/reports/hours.csv` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  | 1 | yes | Attendance summary CSV: Employee Name, Total Days Worked, Total Hours Worked |
| GET | `/api/v1/reports/overtime.csv` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  | 1 | yes | Overtime CSV: Employee Name, Total Overtime Hours (overtime is part of total hours, not extra) |
| GET | `/api/v1/reports/overview` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Overview cards and roster for a date |
| GET | `/api/v1/reports/monthly` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Per-employee month totals: present, late, leave, holidays, absent, hours, overtime |
| GET | `/api/v1/reports/monthly.csv` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Monthly totals per employee (CSV) |
| GET | `/api/v1/reports/daily-summary` | ADMIN token | OWNER |  |  | yes | Attendance counts per day and workplace for a date range |
| GET | `/api/v1/reports/attendance.csv` | ADMIN token | OWNER |  | 1 | yes | Attendance export (CSV) |
| GET | `/api/v1/reports/absences.csv` | ADMIN token | OWNER |  | 1 | yes | Absence intervals export (CSV) |
| GET | `/api/v1/reports/workforce-split` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | In-house vs contract staff for a date range (headcount, rostered days, attendance, lateness, absences, hours, overtime), and contract staff per agency |
| GET | `/api/v1/reports/shift.csv` | ADMIN token | OWNER |  | 1 | yes | Shift roster for a date, including absentees (CSV) |

#### insights

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/insights/day` | ADMIN token | OWNER |  |  | yes | A day at a glance, what still needs a decision, and whether it is confirmed |
| POST | `/api/v1/insights/day/close` | ADMIN token | OWNER |  |  | yes | Confirm a day's attendance (keeps a snapshot of the summary) |
| POST | `/api/v1/insights/day/reopen` | ADMIN token | OWNER |  |  | yes | Undo a day confirmation (reason required) |
| GET | `/api/v1/insights/unconfirmed` | ADMIN token | OWNER |  |  | yes | Past days in a month that had shifts but were never confirmed |
| GET | `/api/v1/insights/attention` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Employees with a repeating pattern in the last N days (late, no-shows, leaving early…) |

#### payroll

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/payroll/settings` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Statutory deduction settings (PF, ESI, Professional Tax and its gross threshold, TDS mode); a new company starts with PF and PT on and TDS automatic |
| PUT | `/api/v1/payroll/settings` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Change the statutory deduction settings (applies to months not yet approved; fields left out keep their value) |
| GET | `/api/v1/payroll/payslip-details` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Company details printed on payslips (legal name, address, PF / ESI codes, TAN, PAN, whether bank details show) |
| PUT | `/api/v1/payroll/payslip-details` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Change the company details printed on payslips (fields left out keep their value, null clears; audited) |
| GET | `/api/v1/payroll/pay/:id` | ADMIN token | OWNER, ACCOUNTANT | employee |  | yes | An employee's pay setup (null if not set) |
| PUT | `/api/v1/payroll/pay/:id` | ADMIN token | OWNER, ACCOUNTANT | employee |  | yes | Set how an employee is paid, their statutory opt-outs and monthly TDS (tdsManual: in automatic TDS mode, deduct tdsMonthly instead) |
| POST | `/api/v1/payroll/adjustments` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Add an advance, bonus, allowance, deduction or reimbursement for a month |
| DELETE | `/api/v1/payroll/adjustments/:id` | ADMIN token | OWNER, ACCOUNTANT | adjustment |  | yes | Remove an adjustment (only while the month is open; carried-forward amounts go when their source month is reopened) |
| GET | `/api/v1/payroll/payslips/:id` | ADMIN token | OWNER, ACCOUNTANT | payslip | 1 | yes | One payslip (frozen at approval) with its lines and `basis` (how each statutory deduction was worked out); format=pdf: the payslip as an A4 PDF |
| GET | `/api/v1/payroll/approvals` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Months and their approval state, newest first: the owner's inbox (status=PENDING) and the accountant's overview |
| GET | `/api/v1/payroll/:month` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Payroll for a month: frozen payslips if approved, otherwise live numbers (a draft); with its approval workflow |
| GET | `/api/v1/payroll/:month/register` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Payroll register: one row per paid employee (earnings, deductions, net pay) with totals; format=xlsx/pdf: as a file, only once the month is approved (409 NOT_APPROVED before; the JSON draft stays available) |
| POST | `/api/v1/payroll/:month/request-approval` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Send the month for approval: keeps its totals and a fingerprint of the calculation, and tells the owners |
| POST | `/api/v1/payroll/:month/approve` | ADMIN token | OWNER |  |  | yes | Approve the month (owner): needs a request waiting unless the company has no active accountant; freezes a payslip per employee, locks the month and carries any shortfall into the next month |
| POST | `/api/v1/payroll/:month/reject` | ADMIN token | OWNER |  |  | yes | Send a month waiting for approval back (owner; reason required): it returns to draft and the requester is told |
| POST | `/api/v1/payroll/:month/process` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Process an approved month: publishes the payslips to employees (idempotent) |
| POST | `/api/v1/payroll/:month/paid` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Mark a processed month as paid |
| POST | `/api/v1/payroll/:month/reopen` | ADMIN token | OWNER |  |  | yes | Unlock an approved month: the run and its payslips stay as history, its carried-forward amounts and loan instalments are voided (reason required). Refused while a loan it collected was collected or closed by a later month (LATER_MONTH_COLLECTED: reopen those first, latest first) or closed by hand (LOAN_CLOSED_SINCE) |
| GET | `/api/v1/payroll/:month/history` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Every revision of a month, newest first, including superseded runs; view=steps: every workflow step (request, approve / reject, process, paid, reopen), oldest first |
| GET | `/api/v1/payroll/:month/salary.csv` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Salary sheet for the month (CSV; format=xlsx/pdf) — only once the month is approved (409 NOT_APPROVED before); not a bank transfer file |

#### me

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/me/assignment` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Assigned workplace, shifts with current/next windows, and the open session |
| GET | `/api/v1/me/attendance` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Own attendance history |
| GET | `/api/v1/me/earnings` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | This month so far (estimate) and published payslips (a month appears once it is processed) |
| GET | `/api/v1/me/pay-identity` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | My statutory numbers and bank details as the company holds them (masked: the account shows its last 4 digits) |
| GET | `/api/v1/me/payslips/:id` | EMPLOYEE token | EMPLOYEE (own data) |  | 1 | yes | One of my payslips (published: its month processed); format=pdf: as an A4 PDF |
| GET | `/api/v1/me/privacy-notice` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Tracking and photo notice with retention periods |
| POST | `/api/v1/me/privacy-notice/ack` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Acknowledge the current notice version |
| GET | `/api/v1/me/preferences` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | What this employee has chosen to be told |
| PUT | `/api/v1/me/preferences` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Turn shift reminders on or off for this employee |
| POST | `/api/v1/me/devices` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Register / refresh this device (push token, app version) |
| POST | `/api/v1/me/issues` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Report a technical issue or dispute an attendance record |
| GET | `/api/v1/me/reviews` | EMPLOYEE token | EMPLOYEE (own data) |  |  | **none found** | Own review requests, issues and disputes |

#### roster

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/roster/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Roster entries overlapping a date range (who works where, under whom) |
| GET | `/api/v1/roster/staffing` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | People rostered per workplace and day against the workplace target, plus active workers with no roster entry |
| POST | `/api/v1/roster/bulk` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Roster several workers on one shift and date range; each worker succeeds or fails on its own (clashes, scope) |
| GET | `/api/v1/roster/managers` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | **none found** | Administrators who can manage a workplace (owners and its supervisors) |

#### employees

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/employees/pay-identity/status` | ADMIN token | OWNER, ACCOUNTANT |  |  | yes | Which statutory and bank details each employee is missing (masked, paged); for owners and accountants |
| GET | `/api/v1/employees/:id/pay-identity` | ADMIN token | OWNER, ACCOUNTANT | employee |  | yes | An employee's statutory numbers and bank details, masked (owners and accountants) |
| PUT | `/api/v1/employees/:id/pay-identity` | ADMIN token | OWNER, ACCOUNTANT | employee |  | yes | Change an employee's statutory numbers and bank details (fields left out are kept, null clears; audited) |
| POST | `/api/v1/employees/:id/pay-identity/reveal` | ADMIN token | OWNER, ACCOUNTANT | employee |  | yes (via helper, pay-identity.test.ts) | Show an employee's full bank account number (audited every time) |
| GET | `/api/v1/employees/` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | List employees |
| GET | `/api/v1/employees/agencies` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Contractors / agencies of the company’s contract staff, with how many employees each has (for pickers) |
| POST | `/api/v1/employees/` | ADMIN token | OWNER |  |  | yes | Create an employee: a one-time temporary password (default), or an invitation link to choose their own |
| POST | `/api/v1/employees/import` | ADMIN token | OWNER |  |  | yes | Bulk-create employees (each row succeeds or fails on its own; temporary passwords are returned once) |
| GET | `/api/v1/employees/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | employee |  | yes | Employee details |
| PATCH | `/api/v1/employees/:id` | ADMIN token | OWNER | employee |  | yes | Update employee profile |
| POST | `/api/v1/employees/:id/deactivate` | ADMIN token | OWNER | employee |  | yes | Deactivate (ends any open session, revokes sign-ins; history kept) |
| POST | `/api/v1/employees/:id/reactivate` | ADMIN token | OWNER | employee |  | yes | Reactivate employee |
| POST | `/api/v1/employees/:id/reset-password` | ADMIN token | OWNER | employee |  | yes | Issue a new temporary password (revokes existing sign-ins) |
| POST | `/api/v1/employees/:id/invitation` | ADMIN token | OWNER | employee |  | yes | Send a new invitation link to an employee who has not signed in yet (the previous link stops working) |
| PUT | `/api/v1/employees/:id/workplace` | ADMIN token | OWNER | employee |  | yes | Set the employee’s home workplace (roster entries at other workplaces are kept) |
| PUT | `/api/v1/employees/:id/supervisor` | ADMIN token | OWNER | employee |  | yes | Set the supervisor the worker reports to (a supervisor of their home workplace), or none |
| POST | `/api/v1/employees/:id/shifts` | ADMIN token | OWNER, SUPERVISOR, MANAGER | employee |  | yes | Add a roster entry: shift (any workplace), manager, dates and what to work on (supervisors: their workplaces only) |
| DELETE | `/api/v1/employees/:id/shifts/:assignmentId` | ADMIN token | OWNER, SUPERVISOR, MANAGER | employee |  | yes | End a roster entry (history kept; supervisors: entries at their workplaces only) |
| GET | `/api/v1/employees/:id/location-history` | ADMIN token | OWNER, SUPERVISOR, MANAGER | employee |  | yes | Location history in a time range (access is audited) |

#### workplaces

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/workplaces/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | List workplaces |
| POST | `/api/v1/workplaces/` | ADMIN token | OWNER |  |  | yes | Create a workplace and geofence |
| GET | `/api/v1/workplaces/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | workplace |  | yes | Workplace with shifts and assigned employees |
| PATCH | `/api/v1/workplaces/:id` | ADMIN token | OWNER | workplace |  | yes | Edit workplace / geofence (versioned, audited; on-shift employees are re-evaluated on their next reading) |
| PUT | `/api/v1/workplaces/:id/supervisors` | ADMIN token | OWNER | workplace |  | yes | Choose which supervisors manage this workplace (adds or removes it from their sites) |
| POST | `/api/v1/workplaces/:id/status` | ADMIN token | OWNER | workplace |  | **none found** | Enable or disable a workplace (history kept) |

#### shifts

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/shifts/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | List shifts |
| POST | `/api/v1/shifts/` | ADMIN token | OWNER |  |  | yes | Create a shift |
| PATCH | `/api/v1/shifts/:id` | ADMIN token | OWNER | shift |  | yes | Edit a shift (open sessions keep their scheduled window) |

#### tracking

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/tracking/sessions` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Start an authorised shift session (employee action) |
| GET | `/api/v1/tracking/sessions/current` | EMPLOYEE token | EMPLOYEE (own data) |  |  | **none found** | The employee's open session status, or null |
| GET | `/api/v1/tracking/sessions/:id` | any signed-in user | EMPLOYEE, OWNER, SUPERVISOR, MANAGER |  |  | yes | Session status (owner or admin) |
| POST | `/api/v1/tracking/sessions/:id/permissions` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Report device permission / location-services status |
| POST | `/api/v1/tracking/locations` | EMPLOYEE token | EMPLOYEE (own data) |  | 1 | yes | Upload location readings (single or offline batch, idempotent by clientEventId) |
| POST | `/api/v1/tracking/sessions/:id/end-photo` | EMPLOYEE token | EMPLOYEE (own data) |  |  | **none found** | Reserve a private upload for the end-of-shift selfie |
| POST | `/api/v1/tracking/sessions/:id/end` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | End shift — stops location collection (optionally with the end-of-shift selfie; endedAt when it was ended without a connection) |
| POST | `/api/v1/tracking/sessions/:id/terminate` | ADMIN token | OWNER, SUPERVISOR, MANAGER | session |  | **none found** | Administrator terminates a tracking session |
| POST | `/api/v1/tracking/sessions/:id/review-request` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Employee requests manual review (e.g. persistently weak GPS) |
| DELETE | `/api/v1/tracking/sessions/:id/review-request` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Employee cancels an open manual review request |
| POST | `/api/v1/tracking/sessions/:id/breaks/photo` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Reserve a private upload for the break selfie (only while present) |
| POST | `/api/v1/tracking/sessions/:id/breaks` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Start a break from inside the workplace area (type, selfie, fresh GPS fix) |
| POST | `/api/v1/tracking/sessions/:id/breaks/current/end` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | End the current break |
| POST | `/api/v1/tracking/sessions/:id/overtime/photo` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Reserve a private upload for the overtime selfie (only after the shift has ended) |
| POST | `/api/v1/tracking/sessions/:id/overtime` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Start overtime after the shift has ended (selfie, optional note, fresh GPS fix — any place). End it with POST /sessions/:id/end. |
| GET | `/api/v1/tracking/live` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Live workforce: open sessions plus employees assigned today |
| GET | `/api/v1/tracking/sessions` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Sessions by date / workplace / employee |
| GET | `/api/v1/tracking/sessions/:id/timeline` | ADMIN token | OWNER, SUPERVISOR, MANAGER | session |  | yes | State transitions, geofence events and absences of a session |
| POST | `/api/v1/tracking/sessions/:id/breaks/:breakId/photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | session |  | yes | Short-lived link to a break selfie (audited) |
| GET | `/api/v1/tracking/sessions/:id/locations` | ADMIN token | OWNER, SUPERVISOR, MANAGER | session |  | **none found** | Raw location history of a session (access is audited) |

#### attendance

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/attendance/intents` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Reserve a private photo upload (only when attendance is ready) |
| POST | `/api/v1/attendance/` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Submit attendance (server re-verifies eligibility; idempotent by idempotencyKey) |
| GET | `/api/v1/attendance/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Attendance records with filters |
| GET | `/api/v1/attendance/reviews` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Review requests, disputes, technical issues and corrections |
| POST | `/api/v1/attendance/reviews/:id/resolve` | ADMIN token | OWNER, SUPERVISOR, MANAGER | review |  | yes | Approve / reject / acknowledge a review request |
| POST | `/api/v1/attendance/manual` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Create an attendance record without device evidence (audited, MANUAL_APPROVED) |
| GET | `/api/v1/attendance/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Attendance record with review history |
| POST | `/api/v1/attendance/photo-thumbnails` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Short-lived signed URLs for the photos of up to 50 attendance records on screen (one audit entry) |
| POST | `/api/v1/attendance/:id/photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Short-lived signed URL for the attendance photo (access is audited) |
| POST | `/api/v1/attendance/:id/reference-photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | **none found** | Short-lived URL of the employee's enrolled front photo, to compare side by side (audited) |
| POST | `/api/v1/attendance/:id/end-photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | **none found** | Short-lived signed URL for the end-of-shift photo (access is audited) |
| POST | `/api/v1/attendance/:id/photo/delete` | ADMIN token | OWNER | attendance |  | yes | Delete an attendance photo before its retention date (company owner only, reason required, audited) |
| POST | `/api/v1/attendance/:id/verification` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Decide a record sent late from the phone: approve it, or reject it with a reason (audited) |
| POST | `/api/v1/attendance/:id/corrections` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Correct an attendance record (mandatory reason, audited). An owner's correction applies at once; a supervisor's waits for an owner (202). |

#### geofence-events

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/geofence-events/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | **none found** | Geofence events (entries, exits, returns, accuracy problems) |

#### absence

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/absence-intervals/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Absence intervals (workplace exits during shifts) |

#### audit

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/audit-logs/` | ADMIN token | OWNER |  |  | yes | Audit log (append-only) |

#### notifications

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/notifications/` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Notification history with filters and read state |
| GET | `/api/v1/notifications/unread-count` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Unread count for the bell |
| POST | `/api/v1/notifications/:id/read` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | notification |  | **none found** | Mark one notification read |
| POST | `/api/v1/notifications/read-all` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Mark all notifications read |
| GET | `/api/v1/notifications/stream` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | **none found** | Server-Sent Events: live session, attendance and notification events |
| GET | `/api/v1/notifications/web-push/key` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | **none found** | VAPID public key (null when web push is not configured) |
| POST | `/api/v1/notifications/web-push/subscriptions` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Register this browser for web push |
| POST | `/api/v1/notifications/web-push/unsubscribe` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | **none found** | Remove this browser from web push |

#### settings

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/settings/` | ADMIN token | OWNER |  |  | yes | All settings plus which optional integrations are configured |
| PUT | `/api/v1/settings/:section` | ADMIN token | OWNER |  |  | yes | Replace one settings section (tracking / alerts / retention / geofence / privacy / workforce / digest / breaks) |
| POST | `/api/v1/settings/retention/run` | ADMIN token | OWNER |  |  | **none found** | Run this company's retention policy now |

#### demo

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/demo/status` | ADMIN token | OWNER |  |  | **none found** | Demo employees, their simulated sessions and recent simulated events |
| POST | `/api/v1/demo/employees/:id/start-shift` | ADMIN token | OWNER | employee |  | yes | Start the demo employee’s shift (permissions reported as granted) |
| POST | `/api/v1/demo/employees/:id/move` | ADMIN token | OWNER | employee |  | **none found** | Send simulated location reading(s) through the live engine |
| POST | `/api/v1/demo/employees/:id/attendance` | ADMIN token | OWNER | employee |  | **none found** | Simulate a successful camera capture + attendance submission (synthetic image, flagged SIMULATED) |
| POST | `/api/v1/demo/employees/:id/advance` | ADMIN token | OWNER | employee |  | **none found** | Advance the simulated session clock (e.g. to pass the absence threshold) and run the sweeper |
| POST | `/api/v1/demo/employees/:id/interrupt` | ADMIN token | OWNER | employee |  | **none found** | Simulate the device going silent beyond the stale timeout |
| POST | `/api/v1/demo/employees/:id/revoke-permission` | ADMIN token | OWNER | employee |  | **none found** | Simulate the employee revoking location permission |
| POST | `/api/v1/demo/employees/:id/restore-permission` | ADMIN token | OWNER | employee |  | **none found** | Simulate the employee granting location permission again |
| POST | `/api/v1/demo/employees/:id/end-shift` | ADMIN token | OWNER | employee |  | **none found** | End the simulated shift (stops simulated tracking) |
| POST | `/api/v1/demo/reset` | ADMIN token | OWNER |  |  | yes | Delete all data generated for demo employees so the demo can be replayed |

#### approvals

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/approvals/count` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | How many items are waiting (for the navigation badge) |
| GET | `/api/v1/approvals/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Everything waiting for an administrator, oldest first |

#### organization

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/organization/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Own company, with counts used by the getting-started checklist |
| PATCH | `/api/v1/organization/` | ADMIN token | OWNER |  |  | yes | Rename the company or change its contact phone |

#### payroll

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/payroll/reports/payslips/:file` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Every payslip of an approved month: YYYY-MM.pdf (one PDF, a payslip per page) or YYYY-MM.zip (a PDF per employee) |
| GET | `/api/v1/payroll/reports/ytd` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Year-to-date pay statement (approved months): month by month gross, each earning and deduction, reimbursements, net, totals; `month` ends it at that month of the FY |
| GET | `/api/v1/payroll/reports/reimbursements` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Reimbursements paid with salary (approved months) by period and employee, with totals by employee and by month |
| GET | `/api/v1/payroll/reports/pf-statement` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | PF statement for a financial year (approved months): PF wages, employee share, employer EPF and EPS (worked out for the statement), UAN and PF number; not an ECR or challan |
| GET | `/api/v1/payroll/reports/it-statement` | ADMIN token | OWNER, ACCOUNTANT |  | 1 | yes | Income tax statement for a financial year (approved months): PAN, taxable gross (reimbursements excluded), TDS by month; not Form 16 |

#### me

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/me/reports/ytd` | EMPLOYEE token | EMPLOYEE (own data) |  | 1 | yes | My year-to-date pay statement (processed months: those whose payslips are published) |
| GET | `/api/v1/me/reports/it-statement` | EMPLOYEE token | EMPLOYEE (own data) |  | 1 | yes | My income tax statement (salary and TDS, processed months); not Form 16 |

#### loans

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/loans/emi-preview` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | EMI and repayment schedule for an amount, rate and number of instalments (nothing is saved) |
| GET | `/api/v1/loans/settings` | ADMIN token | OWNER, ACCOUNTANT |  |  | **none found** | The company's default interest rate for loans (% a year; advances carry none) |
| PUT | `/api/v1/loans/settings` | ADMIN token | OWNER, ACCOUNTANT |  |  | **none found** | Change the company's default loan interest rate (used when the accountant does not set one; audited) |
| POST | `/api/v1/loans/` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Raise an advance or loan request for an employee (supervisors: their team; managers: their sites); it starts above the raiser's step (an accountant's goes to the owner), and the raiser never approves it |
| GET | `/api/v1/loans/` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Advance and loan requests at every stage: owners and accountants the company, managers their sites, supervisors their team (atMyStep=true: those the caller can act on now) |
| GET | `/api/v1/loans/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | yes | One advance or loan: terms, timeline of every step, schedule, repayments and skipped months |
| POST | `/api/v1/loans/:id/approve` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | yes | Approve at your step (optionally lowering the amount or instalments). The accountant's approval is final and sets the rate, disbursement date and first deduction month. 403 SELF_APPROVAL for a request you raised or an earlier step of which you approved (owners excepted) |
| POST | `/api/v1/loans/:id/reject` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | yes | Reject at your step (reason required); the request ends and the worker and earlier approvers are told |
| POST | `/api/v1/loans/:id/skip` | ADMIN token | OWNER, ACCOUNTANT | loan |  | yes | Skip a month: nothing is collected and no interest is charged for it; later instalments move a month on |
| POST | `/api/v1/loans/:id/unskip` | ADMIN token | OWNER, ACCOUNTANT | loan |  | yes | Collect in a month that was skipped after all (open months only) |
| POST | `/api/v1/loans/:id/repayment` | ADMIN token | OWNER, ACCOUNTANT | loan |  | yes | Record a lump-sum repayment outside payroll (all to principal; the EMI stays, so the schedule gets shorter) |
| POST | `/api/v1/loans/:id/close` | ADMIN token | OWNER, ACCOUNTANT | loan |  | yes | Close a loan early: records the final repayment (default: everything outstanding); anything left is written off |
| POST | `/api/v1/loans/:id/cancel` | ADMIN token | OWNER, ACCOUNTANT | loan |  | yes | Cancel a request, or an approved loan before anything was collected |

#### me

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/me/loans/emi-preview` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | EMI and repayment schedule for an amount and number of instalments (nothing is saved; the rate is set at approval) |
| POST | `/api/v1/me/loans` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Ask for a salary advance or a loan; it goes to your supervisor, manager and accountant in turn |
| GET | `/api/v1/me/loans` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Your advances and loans, newest first, with status and next instalment |
| GET | `/api/v1/me/loans/:id` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | One of your advances or loans: every step, the schedule and repayments |
| POST | `/api/v1/me/loans/:id/withdraw` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Withdraw a request that is still waiting for approval |

#### team

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/team/` | ADMIN token | OWNER |  |  | yes | The company's administrators |
| POST | `/api/v1/team/` | ADMIN token | OWNER |  |  | yes | Add an owner, supervisor, manager or accountant: a one-time temporary password (default), or an invitation link to choose their own |
| POST | `/api/v1/team/:id/invitation` | ADMIN token | OWNER | admin |  | yes | Send a new invitation link to an administrator who has not signed in yet (the previous link stops working) |
| PATCH | `/api/v1/team/:id` | ADMIN token | OWNER | admin |  | yes | Change an administrator's role, sites or away date |
| POST | `/api/v1/team/:id/reset-password` | ADMIN token | OWNER | admin |  | yes | Issue another administrator a new temporary password (signs them out; audited) |
| POST | `/api/v1/team/:id/status` | ADMIN token | OWNER | admin |  | yes | Deactivate or reactivate an administrator (signs them out) |
| PUT | `/api/v1/team/me/away` | ADMIN token | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | yes | Mark yourself away until a date (no push / e-mail alerts meanwhile), or back (null) |

#### faces

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/faces/me` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Whether my face is enrolled, and the poses to capture |
| POST | `/api/v1/faces/me/photos` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Reserve a private upload slot for one enrollment photo |
| POST | `/api/v1/faces/me/enroll` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Submit the five enrollment photos; they become my primary face |
| GET | `/api/v1/faces/employees/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | employee |  | yes | An employee's enrollment, with short-lived links to the photos (audited) |
| POST | `/api/v1/faces/employees/:id/reset` | ADMIN token | OWNER | employee |  | yes | Reset an enrollment so the employee takes the five photos again (reason required) |
| GET | `/api/v1/faces/reviews` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Attendance held because a start or end photo did not match the enrolled face |
| POST | `/api/v1/faces/reviews/:id/photos` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Short-lived links to compare: enrolled front photo, start and end photos (audited) |
| POST | `/api/v1/faces/reviews/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | attendance |  | yes | Decide a held record: approve keeps the attendance, reject marks the employee absent |
| POST | `/api/v1/faces/reviews/:id/override` | ADMIN token | OWNER | attendance |  | yes | Owner overrides a rejected face check or offline record: the attendance counts again (reason required, audited) |

#### digest

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/digest/` | ADMIN token | OWNER |  |  | yes | Preview of the summary as it would be sent now, which channels are set up, and recent sends |
| POST | `/api/v1/digest/test` | ADMIN token | OWNER |  |  | yes | Send the summary now to everyone configured |

#### tasks

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/tasks/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | My tasks: to do, waiting for review, and recently finished |
| POST | `/api/v1/tasks/mine/:id/photo` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Reserve a private upload for the proof photo |
| POST | `/api/v1/tasks/mine/:id/done` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Mark a task done, with the uploaded photo, a note and the current location |
| GET | `/api/v1/tasks/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Tasks (filter by status, employee, due date) |
| POST | `/api/v1/tasks/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Assign a task to one or more employees |
| GET | `/api/v1/tasks/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | task |  | yes | One task |
| POST | `/api/v1/tasks/:id/photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | task |  | yes | Short-lived link to the proof photo (audited) |
| POST | `/api/v1/tasks/:id/review` | ADMIN token | OWNER, SUPERVISOR, MANAGER | task |  | yes | Approve a finished task, or send it back with a note |
| POST | `/api/v1/tasks/:id/cancel` | ADMIN token | OWNER, SUPERVISOR, MANAGER | task |  | **none found** | Cancel a task |

#### sos

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/sos/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Send an SOS with my location (or update the location of my open SOS) |
| GET | `/api/v1/sos/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | My open SOS, if any (so the app can show "help is on the way") |
| GET | `/api/v1/sos/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | SOS alerts: open first, then the last 30 days |
| POST | `/api/v1/sos/:id/acknowledge` | ADMIN token | OWNER, SUPERVISOR, MANAGER | sos |  | yes | "I am handling it" — the employee sees that help is coming |
| POST | `/api/v1/sos/:id/resolve` | ADMIN token | OWNER, SUPERVISOR, MANAGER | sos |  | yes | Close an SOS with what happened |

#### broadcasts

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/broadcasts/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Publish an announcement to everyone (owners), or to one workplace |
| GET | `/api/v1/broadcasts/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Announcements (pinned first) with read counts; supervisors see their workplaces’ only |
| PATCH | `/api/v1/broadcasts/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | broadcast |  | yes | Edit or pin an announcement (owners: any; supervisors: their own) |
| POST | `/api/v1/broadcasts/:id/archive` | ADMIN token | OWNER, SUPERVISOR, MANAGER | broadcast |  | yes | Archive (hide from workers) or restore an announcement; it is never deleted |
| GET | `/api/v1/broadcasts/:id/reads` | ADMIN token | OWNER, SUPERVISOR, MANAGER | broadcast |  | yes | Who has and has not read a message (supervisors: the people in their team only) |
| GET | `/api/v1/broadcasts/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Announcements addressed to me (pinned first, then newest; archived ones are hidden) |
| POST | `/api/v1/broadcasts/mine/:id/read` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | Mark a message as read |

#### overtime

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/overtime/` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Overtime entries (filter by dates, status, workplace, employee), newest first |
| GET | `/api/v1/overtime/summary` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Overtime totals for a date (default today), waiting approvals, and the month's approved hours |
| POST | `/api/v1/overtime/:id/decision` | ADMIN token | OWNER, SUPERVISOR, MANAGER | overtime |  | yes | Approve (optionally fewer minutes) or reject one overtime entry |
| POST | `/api/v1/overtime/decisions` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Approve several finished overtime entries in full |
| POST | `/api/v1/overtime/:id/photo-url` | ADMIN token | OWNER, SUPERVISOR, MANAGER | overtime |  | **none found** | Short-lived link to an overtime start or end selfie (audited) |
| GET | `/api/v1/overtime/mine` | EMPLOYEE token | EMPLOYEE (own data) |  |  | yes | The employee's own overtime for a month (default: this month) with the approval status |

#### analytics

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/analytics/dashboard` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  |  | yes | Owner / supervisor dashboard: KPIs, attendance trend, hours, overtime, workspaces, supervisors, attention items, activity |

#### reports

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/reports/employee-month/all` | ADMIN token | OWNER, SUPERVISOR, MANAGER |  | 1 | yes | Monthly statements of every employee in scope (optionally in-house or contract staff, or one agency): one XLSX sheet or one PDF section per employee (at most 300) |
| GET | `/api/v1/reports/employee-month/:id` | ADMIN token | OWNER, SUPERVISOR, MANAGER | employee | 1 | yes | One employee's monthly statement: a row per day (shift, status, check-in/out, hours, late, early leave, overtime, notes) and the month's totals |

#### me

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| GET | `/api/v1/me/month-statement` | EMPLOYEE token | EMPLOYEE (own data) |  | 1 | yes | My monthly attendance statement (JSON or PDF) |

#### platform

| Method | Path | Auth | Roles | Scope | Extra mw | Test ref | Summary |
|---|---|---|---|---|---|---|---|
| POST | `/api/v1/platform/auth/login` | none (public) | - |  | 1 | yes | Platform administrator sign-in (sets httpOnly cookies scoped to the platform API) |
| POST | `/api/v1/platform/auth/login/verify` | none (public) | - |  | 1 | yes | Second sign-in step: the code from the authenticator app, or a recovery code (sets the session cookies) |
| POST | `/api/v1/platform/auth/refresh` | none (public) | - |  |  | yes | Rotate the platform session (cookie). Two tabs refreshing at once both keep the sign-in. |
| POST | `/api/v1/platform/auth/logout` | none (public) | - |  |  | yes | Sign out of the platform console |
| GET | `/api/v1/platform/auth/me` | platform admin session | PLATFORM |  |  | yes | The signed-in platform administrator |
| POST | `/api/v1/platform/auth/two-factor/setup` | platform admin session | PLATFORM |  | 1 | yes | Start setting up (or replacing) your authenticator app: returns a QR code and the secret, shown once. Replacing one needs a current code or a recovery code too |
| POST | `/api/v1/platform/auth/two-factor/enable` | platform admin session | PLATFORM |  | 1 | yes | Confirm the authenticator with a code from it: two-step sign-in is on; returns recovery codes once and ends your other sign-ins |
| POST | `/api/v1/platform/auth/two-factor/recovery-codes` | platform admin session | PLATFORM |  | 1 | yes | Replace your recovery codes (the old ones stop working); needs your password and a current code |
| POST | `/api/v1/platform/auth/two-factor/disable` | platform admin session | PLATFORM |  | 1 | yes | Turn two-step sign-in off; needs your password and a current code (refused while the platform requires it). Ends your other sign-ins |
| POST | `/api/v1/platform/auth/change-password` | platform admin session | PLATFORM |  | 1 | yes | Change your own platform password (ends your other platform sign-ins) |
| GET | `/api/v1/platform/overview` | platform admin session | PLATFORM |  |  | yes | Platform totals and the subscriptions that need attention |
| GET | `/api/v1/platform/companies` | platform admin session | PLATFORM |  |  | yes | Companies, with status, edition, usage against limits and subscription |
| POST | `/api/v1/platform/companies` | platform admin session | PLATFORM |  |  | yes | Create a company with its edition, subscription and first owner (invited by default) |
| GET | `/api/v1/platform/companies/:id` | platform admin session | PLATFORM |  |  | yes | One company: registration, status, subscription, usage, owners and recent platform changes |
| PATCH | `/api/v1/platform/companies/:id` | platform admin session | PLATFORM |  |  | yes | Edit a company’s name, phone and registration details |
| POST | `/api/v1/platform/companies/:id/status` | platform admin session | PLATFORM |  |  | yes | Suspend or reactivate a company (suspension signs out every account of it; nothing is deleted) |
| PUT | `/api/v1/platform/companies/:id/subscription` | platform admin session | PLATFORM |  |  | yes | Change a company’s edition, limits, modules and subscription dates (existing data is never removed) |
| POST | `/api/v1/platform/companies/:id/renew` | platform admin session | PLATFORM |  |  | yes | Renew a subscription: extend it from its renewal date (or today, if already ended) by the edition’s term or a given number of days |
| POST | `/api/v1/platform/companies/:id/owners` | platform admin session | PLATFORM |  |  | yes | Add an owner to a company (invited by default), for example when the first owner has left |
| POST | `/api/v1/platform/companies/:id/owners/:userId/invitation` | platform admin session | PLATFORM |  |  | yes | Send an owner who has not signed in yet a new invitation link (the previous one stops working) |
| POST | `/api/v1/platform/companies/:id/owners/:userId/password-reset` | platform admin session | PLATFORM |  | 1 | yes | E-mail an owner a one-time link to choose a new password (the platform never sees or sets the password) |
| GET | `/api/v1/platform/editions` | platform admin session | PLATFORM |  |  | **none found** | Editions: the limits and modules a company gets when assigned one |
| PATCH | `/api/v1/platform/editions/:code` | platform admin session | PLATFORM |  |  | yes | Change an edition’s name, limits, modules or term (companies that already have it keep their own values) |
| GET | `/api/v1/platform/settings` | platform admin session | PLATFORM |  |  | yes | Platform-level settings: self sign-up, subscription grace and warning periods, support contact |
| PUT | `/api/v1/platform/settings` | platform admin session | PLATFORM |  |  | yes | Change platform-level settings (each section given replaces that section) |
| GET | `/api/v1/platform/audit` | platform admin session | PLATFORM |  |  | yes | The platform audit log (newest first) |

## 3. Data model

39 migrations (`apps/api/src/db/migrations/001…039`, applied in order by `src/db/migrate.ts` under an advisory lock,
each in its own transaction). Result on a fresh database: **65 tables, 2 views** (`attendance_work`,
`attendance_work_all`, both `security_invoker=true` so RLS applies through them), **161 foreign keys, 20 unique
constraints (plus unique indexes), 222 check constraints, 199 indexes**. `vercel-hosting` adds migration 040
(`stored_objects`, photo bytes in the database, `REVOKE ALL … FROM PUBLIC`, owner login only).

Isolation (verified on the catalog):

| Check | Expected | Actual | Result |
|---|---|---|---|
| Company tables have RLS on | every table with company data | 53 tables have RLS enabled with one `company_isolation` policy for role `geoattend_tenant` | PASS |
| Tables without RLS | only platform/global tables | `editions`, `job_failures`, `job_runs`, `job_state`, `ops_alerts`, `platform_admin_recovery_codes`, `platform_admins`, `platform_audit_logs`, `platform_login_challenges`, `platform_sessions`, `platform_settings`, `schema_migrations` | PASS (see next row) |
| Restricted login cannot read non-RLS tables | no grants | `geoattend_tenant` has grants on 55 relations (53 RLS tables + 2 views), **none** of the 12 above | PASS |
| `FORCE ROW LEVEL SECURITY` | not needed when the owner login is separate | not forced: the owner login (`DATABASE_URL`) bypasses RLS as table owner. This is by design (`asSystem`, migrations, sign-in, platform) | INFO |
| `SECURITY DEFINER` functions | none | none | PASS |
| Restricted login attributes | not superuser, no BYPASSRLS | `rolsuper=false`, `rolbypassrls=false`; server refuses to start in production otherwise (`databaseRoleProblems`, `src/server.ts`) — **only when `NODE_ENV=production`** | PASS (code) |

Per-table summary (RLS "on (1 policy)" = `company_isolation`):

| Table | Cols | org_id | RLS | FKs → targets | Unique | Check | Indexes | Triggers |
|---|---|---|---|---|---|---|---|---|
| `absence_intervals` | 16 |  | on (1 policy) | 3 → tracking_sessions, users, workplaces | 0 | 2 | 5 | 0 |
| `account_tokens` | 9 |  | on (1 policy) | 2 → users | 1 | 1 | 3 | 0 |
| `administrator_profiles` | 9 |  | on (1 policy) | 1 → users | 0 | 2 | 1 | 0 |
| `application_settings` | 5 | yes | on (1 policy) | 2 → organizations, users | 0 | 0 | 1 | 0 |
| `attendance_photos` | 18 |  | on (1 policy) | 2 → tracking_sessions, users | 1 | 5 | 4 | 0 |
| `attendance_records` | 39 |  | on (1 policy) | 8 → attendance_photos, shifts, tracking_sessions, users, workplaces | 2 | 6 | 11 | 1 |
| `audit_logs` | 13 | yes | on (1 policy) | 2 → organizations, users | 0 | 0 | 4 | 1 |
| `broadcast_recipients` | 3 |  | on (1 policy) | 2 → broadcasts, users | 0 | 0 | 2 | 0 |
| `broadcasts` | 12 | yes | on (1 policy) | 4 → organizations, users, workplaces | 0 | 2 | 3 | 0 |
| `day_closes` | 6 | yes | on (1 policy) | 2 → organizations, users | 0 | 1 | 1 | 0 |
| `device_registrations` | 15 |  | on (1 policy) | 2 → users | 1 | 3 | 4 | 1 |
| `device_status_history` | 7 |  | on (1 policy) | 2 → device_registrations, users | 0 | 0 | 2 | 0 |
| `digest_runs` | 6 | yes | on (1 policy) | 1 → organizations | 0 | 0 | 1 | 0 |
| `editions` | 11 |  | **off** | 0 | 0 | 7 | 1 | 0 |
| `employee_face_profiles` | 7 |  | on (1 policy) | 1 → users | 0 | 0 | 1 | 0 |
| `employee_faces` | 4 |  | on (1 policy) | 3 → attendance_photos, users | 0 | 0 | 1 | 0 |
| `employee_pay` | 13 |  | on (1 policy) | 2 → users | 0 | 6 | 1 | 0 |
| `employee_pay_identity` | 17 | yes | on (1 policy) | 3 → organizations, users | 0 | 13 | 2 | 0 |
| `employee_profiles` | 13 | yes | on (1 policy) | 3 → organizations, users | 0 | 4 | 4 | 1 |
| `employee_shift_assignments` | 9 |  | on (1 policy) | 4 → shifts, users | 0 | 2 | 4 | 0 |
| `geofence_events` | 13 |  | on (1 policy) | 3 → tracking_sessions, users, workplaces | 0 | 1 | 4 | 0 |
| `holidays` | 7 | yes | on (1 policy) | 3 → organizations, users, workplaces | 0 | 1 | 3 | 0 |
| `job_failures` | 6 | yes | **off** | 0 | 0 | 0 | 4 | 0 |
| `job_runs` | 11 |  | **off** | 0 | 0 | 1 | 3 | 0 |
| `job_state` | 13 |  | **off** | 0 | 0 | 0 | 1 | 0 |
| `leave_requests` | 14 |  | on (1 policy) | 3 → users | 0 | 6 | 3 | 0 |
| `loan_repayments` | 20 | yes | on (1 policy) | 5 → loans, organizations, payroll_runs, users | 0 | 13 | 4 | 0 |
| `loan_skips` | 7 | yes | on (1 policy) | 3 → loans, organizations, users | 1 | 2 | 2 | 0 |
| `loan_steps` | 13 | yes | on (1 policy) | 3 → loans, organizations, users | 0 | 4 | 3 | 0 |
| `loans` | 32 | yes | on (1 policy) | 8 → organizations, payroll_runs, users | 0 | 19 | 3 | 0 |
| `location_updates` | 21 |  | on (1 policy) | 2 → tracking_sessions, users | 1 | 7 | 5 | 0 |
| `notice_acknowledgements` | 4 |  | on (1 policy) | 1 → users | 1 | 0 | 2 | 0 |
| `notification_deliveries` | 10 |  | on (1 policy) | 1 → notifications | 0 | 2 | 3 | 0 |
| `notification_reads` | 3 |  | on (1 policy) | 2 → notifications, users | 0 | 0 | 2 | 0 |
| `notifications` | 15 | yes | on (1 policy) | 5 → organizations, tracking_sessions, users, workplaces | 1 | 2 | 6 | 0 |
| `ops_alerts` | 10 |  | **off** | 0 | 0 | 1 | 3 | 0 |
| `organizations` | 17 |  | on (1 policy) | 1 → editions | 0 | 10 | 2 | 1 |
| `overtime_entries` | 27 |  | on (1 policy) | 7 → attendance_photos, attendance_records, tracking_sessions, users, workplaces | 1 | 12 | 7 | 0 |
| `pay_adjustments` | 14 |  | on (1 policy) | 4 → payroll_runs, users | 0 | 8 | 5 | 1 |
| `payroll_approval_requests` | 16 | yes | on (1 policy) | 5 → organizations, payroll_approval_requests, payroll_runs, users | 0 | 9 | 3 | 1 |
| `payroll_runs` | 16 | yes | on (1 policy) | 5 → organizations, users | 1 | 3 | 3 | 1 |
| `payroll_settings` | 28 | yes | on (1 policy) | 4 → organizations, users | 0 | 16 | 1 | 0 |
| `payslips` | 7 |  | on (1 policy) | 2 → payroll_runs, users | 1 | 0 | 3 | 1 |
| `permission_status_events` | 11 |  | on (1 policy) | 2 → tracking_sessions, users | 0 | 2 | 3 | 0 |
| `platform_admin_recovery_codes` | 5 |  | **off** | 1 → platform_admins | 1 | 0 | 3 | 0 |
| `platform_admins` | 16 |  | **off** | 0 | 0 | 3 | 2 | 0 |
| `platform_audit_logs` | 12 | yes | **off** | 2 → organizations, platform_admins | 0 | 0 | 3 | 1 |
| `platform_login_challenges` | 9 |  | **off** | 1 → platform_admins | 1 | 0 | 3 | 0 |
| `platform_sessions` | 13 |  | **off** | 1 → platform_admins | 1 | 0 | 5 | 0 |
| `platform_settings` | 4 |  | **off** | 1 → platform_admins | 0 | 0 | 1 | 0 |
| `refresh_tokens` | 12 |  | on (1 policy) | 1 → users | 1 | 1 | 5 | 0 |
| `review_requests` | 15 |  | on (1 policy) | 5 → attendance_records, tracking_sessions, users | 0 | 3 | 5 | 0 |
| `schema_migrations` | 2 |  | **off** | 0 | 0 | 0 | 1 | 0 |
| `session_breaks` | 21 |  | on (1 policy) | 4 → attendance_photos, tracking_sessions, users, workplaces | 0 | 7 | 4 | 0 |
| `session_state_transitions` | 9 |  | on (1 policy) | 1 → tracking_sessions | 0 | 1 | 2 | 0 |
| `shift_revisions` | 12 |  | on (1 policy) | 2 → shifts, users | 1 | 1 | 2 | 0 |
| `shifts` | 13 |  | on (1 policy) | 1 → workplaces | 0 | 5 | 2 | 0 |
| `sos_alerts` | 16 | yes | on (1 policy) | 5 → organizations, users, workplaces | 0 | 3 | 3 | 0 |
| `task_photos` | 8 |  | on (1 policy) | 2 → tasks, users | 1 | 3 | 4 | 0 |
| `tasks` | 20 | yes | on (1 policy) | 5 → organizations, users, workplaces | 0 | 5 | 3 | 0 |
| `tracking_sessions` | 40 |  | on (1 policy) | 4 → shifts, users, workplaces | 1 | 6 | 6 | 0 |
| `users` | 14 | yes | on (1 policy) | 1 → organizations | 0 | 2 | 3 | 0 |
| `web_push_subscriptions` | 6 |  | on (1 policy) | 1 → users | 1 | 0 | 3 | 0 |
| `workplace_assignments` | 7 |  | on (1 policy) | 3 → users, workplaces | 0 | 1 | 3 | 0 |
| `workplaces` | 19 | yes | on (1 policy) | 2 → organizations, users | 0 | 8 | 2 | 0 |

Foreign keys without a supporting index (74; mostly `*_by` audit columns, which are rarely joined; the hot paths were
indexed in 027). Listed for the database agent; not a security issue:

- `absence_intervals`: workplace_id→workplaces
- `account_tokens`: created_by→users
- `application_settings`: updated_by→users
- `attendance_records`: approved_by→users, shift_id→shifts, photo_id→attendance_photos, face_reviewed_by→users, end_photo_id→attendance_photos
- `audit_logs`: actor_id→users
- `broadcasts`: created_by→users, workplace_id→workplaces, updated_by→users
- `day_closes`: closed_by→users
- `device_registrations`: decided_by→users
- `device_status_history`: changed_by→users
- `employee_faces`: photo_id→attendance_photos, set_by→users
- `employee_pay`: updated_by→users
- `employee_pay_identity`: updated_by→users
- `employee_shift_assignments`: created_by→users
- `geofence_events`: workplace_id→workplaces
- `holidays`: workplace_id→workplaces, created_by→users
- `leave_requests`: requested_by→users, decided_by→users
- `loan_repayments`: voided_by→users, created_by→users, org_id→organizations
- `loan_skips`: created_by→users, org_id→organizations
- `loan_steps`: org_id→organizations
- `loans`: approved_by→users, closed_by_run→payroll_runs, closed_by→users, cancelled_by→users, rejected_by→users, requested_by→users
- `notifications`: workplace_id→workplaces, session_id→tracking_sessions
- `organizations`: edition_code→editions
- `overtime_entries`: start_photo_id→attendance_photos, end_photo_id→attendance_photos, decided_by→users, workplace_id→workplaces
- `pay_adjustments`: voided_by→users, created_by→users
- `payroll_approval_requests`: decided_by→users, replaced_by→payroll_approval_requests, requested_by→users, run_id→payroll_runs
- `payroll_runs`: superseded_by→users, paid_by→users, approved_by→users, processed_by→users
- `payroll_settings`: payslip_updated_by→users, updated_by→users, loan_settings_updated_by→users
- `platform_audit_logs`: admin_id→platform_admins
- `platform_settings`: updated_by→platform_admins
- `review_requests`: requested_by→users, resolved_by→users
- `session_breaks`: workplace_id→workplaces, photo_id→attendance_photos
- `shift_revisions`: created_by→users
- `sos_alerts`: resolved_by→users, workplace_id→workplaces, acknowledged_by→users
- `tasks`: created_by→users, reviewed_by→users, workplace_id→workplaces
- `tracking_sessions`: shift_id→shifts, terminated_by→users
- `workplace_assignments`: created_by→users
- `workplaces`: created_by→users

Protections in triggers: `audit_logs` and `platform_audit_logs` refuse UPDATE/DELETE; `payroll_runs`, `payslips`, `payroll_approval_requests` and carry-forward `pay_adjustments` refuse DELETE; voided `attendance_records` stay voided; `organizations` guards platform-owned fields; `employee_profiles` sets `org_id`; `device_registrations` records status history. Sensitive columns: `employee_pay_identity` bank account
numbers encrypted with `FIELD_ENCRYPTION_KEY` (AES-GCM, `lib/field-crypto.ts`); refresh tokens, account tokens and
platform sessions stored as SHA-256 hashes; passwords scrypt (`lib/password.ts`).

## 4. Third-party integrations

| Integration | Used for | Library / endpoint | Config | Verified here |
|---|---|---|---|---|
| PostgreSQL | everything | `pg`; embedded-postgres in dev; Neon on the Vercel demo | `DATABASE_URL`, `APP_DATABASE_URL`, `PG_*` | migrations + 1,005 API tests on embedded PG 18 |
| S3-compatible storage | attendance/task photos | `@aws-sdk/client-s3`, `s3-request-presigner` | `STORAGE_DRIVER=s3`, `S3_*` | not against a cloud bucket (`s3-storage.test.ts` skipped without `S3_TEST_*`) |
| Local signed storage | dev photos | `lib/storage.ts` + `/api/v1/storage/*` | `STORAGE_SIGNING_KEY`, `STORAGE_LOCAL_DIR` | tests |
| Database storage | photos on Vercel | `vercel-hosting` only (migration 040) | `STORAGE_DRIVER=db` | not in this branch |
| SMTP e-mail | alerts, password reset, invitations | nodemailer | `SMTP_URL`, `EMAIL_FROM`, `ALERT_EMAIL_RECIPIENTS`, `OPS_ALERT_EMAILS` | no real server |
| Web Push | admin browser notifications | web-push (VAPID) | `VAPID_*` | no real delivery |
| Expo push | employee phone notifications | `https://exp.host/--/api/v2/push/send` (`modules/notifications/delivery.ts`) | `EXPO_PUSH_ENABLED`, `EXPO_ACCESS_TOKEN` | no |
| WhatsApp Cloud API | daily summaries | `https://graph.facebook.com/v21.0/` (`modules/digest/digest.ts`) | `WHATSAPP_*` | no |
| Ops webhook | operational alerts | generic HTTPS POST | `ALERT_WEBHOOK_URL` | local only |
| Google Maps JS + Places | dashboard maps, address search | browser key, `@vis.gl/react-google-maps` | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` | key never exercised on a real domain |
| Google Maps SDK for Android | phone map screen | `react-native-maps` | `GOOGLE_MAPS_ANDROID_API_KEY` (build time, embedded in APK) | `expo config` here: `googleMapsConfigured: false` |
| Face match | selfie vs enrolled face | `@vladmandic/human` + `@tfjs-backend-wasm`, models and wasm loaded from local files (`modules/faces/engine.ts`) | `FACE_MATCH_PROVIDER`, `FACE_MATCH_THRESHOLD` | tests; no photo leaves the server |
| Swagger UI | API map (dev) | `swagger-ui-dist` (pulls `@scarf/scarf`, an install-time analytics script) | — | — |
| Vercel (+ Vercel Cron) | demo hosting | prebuilt deploy, config not in git | `CRON_SECRET` (branch) | headers/TLS only (read-only GETs) |
| GitHub | source + CI | `.github/workflows/ci.yml` | — | remote exists; no CI run evidence |
| EAS (Expo) | phone builds | `apps/mobile/eas.json` | `EAS_PROJECT_ID` | not run |

## 5. Environment variables (names only)

API (`apps/api/src/config.ts`): `NODE_ENV`, `API_PORT`, `PUBLIC_API_URL`, `CORS_ORIGINS`, `TRUST_PROXY`,
`DATABASE_URL`, `APP_DATABASE_URL`, `PG_PORT`, `PG_PASSWORD`, `PG_USER`, `PG_DATA_SUBDIR`, `PG_MAX_CONNECTIONS`,
`PG_DATABASE`, `DATA_DIR`, `JWT_SECRET`, `FIELD_ENCRYPTION_KEY`, `ACCESS_TOKEN_TTL_SEC`, `REFRESH_TOKEN_TTL_DAYS`,
`COOKIE_SECURE`, `DEMO_MODE`, `DEMO_PASSWORD`, `PAYROLL_ENABLED`, `PHOTO_AUTO_DELETE_ENABLED`, `STORAGE_DRIVER`,
`STORAGE_SIGNING_KEY`, `STORAGE_LOCAL_DIR`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `MAX_PHOTO_BYTES`, `UPLOAD_URL_TTL_SEC`,
`DOWNLOAD_URL_TTL_SEC`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `EXPO_ACCESS_TOKEN`,
`EXPO_PUSH_ENABLED`, `SMTP_URL`, `EMAIL_FROM`, `ALERT_EMAIL_RECIPIENTS`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_SUMMARY_TEMPLATE`, `WHATSAPP_TEMPLATE_LANGUAGE`, `FACE_MATCH_PROVIDER`, `FACE_MATCH_THRESHOLD`,
`DASHBOARD_URL`, `SWEEPER_INTERVAL_MS`, `JOBS_ENABLED`, `JOB_LEASE_SECONDS`, `JOB_TIMEOUT_MS`, `BACKUP_DIR`,
`BACKUP_MAX_AGE_HOURS`, `BACKUP_KEEP`, `ALERT_WEBHOOK_URL`, `OPS_ALERT_EMAILS`, `OPS_TOKEN`, `LOG_LEVEL`,
`GEOATTEND_ENV_FILE`; `vercel-hosting` adds `CRON_SECRET`.

API scripts: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` (seed), `PG_BIN`, `RESTORE_CONFIRM` (backup/restore),
`DEMO_PRESENT_AT`, `ALLOW_DEMO_ON_EXTERNAL_DB` (sample data), `S3_TEST_ENDPOINT`, `S3_TEST_BUCKET`,
`S3_TEST_ACCESS_KEY`, `S3_TEST_SECRET_KEY` (optional test).

Dashboard (`apps/admin/next.config.ts`, build time): `API_INTERNAL_URL`, `PHOTO_ORIGIN`, `GEOATTEND_RELEASE`,
`NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID`. Website: `NEXT_PUBLIC_SITE_URL`,
`NEXT_PUBLIC_DASHBOARD_URL`, `NEXT_PUBLIC_CONTACT_PHONE`, `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_CONTACT_WHATSAPP`,
`GEOATTEND_RELEASE`. Both pass only these `NEXT_PUBLIC_*` values to the browser through `env:`.

Mobile (`apps/mobile/app.config.ts`, build time): `APP_VARIANT`, `EXPO_PUBLIC_API_URL`, `GOOGLE_MAPS_ANDROID_API_KEY`,
`EAS_PROJECT_ID`, `ALLOW_CLEARTEXT`.

Docker Compose / deploy: `PG_OWNER_PASSWORD`, `PG_TENANT_PASSWORD`, `GEOATTEND_TAG`, `BACKUP_HOST_DIR`,
`BACKUP_ENV_FILE` (+ the API names). `.env.example` now lists every name above except the test-only `S3_TEST_*`, the
mobile ones (in `apps/mobile/.env.example`) and `CRON_SECRET` (not in this branch).

## 6. Authentication and session design (from `lib/auth.ts`, `lib/platform-auth.ts`, `lib/http.ts`)

| Aspect | Company users (admin + employee) | Platform administrators |
|---|---|---|
| Credentials | email + scrypt password; account lock after 8 failures; login limited per address and per account | separate `platform_admins` table; password + TOTP second step (`lib/totp.ts`), recovery codes |
| Access token | HS256 JWT (`jose`), `iss=aud=geoattend`, `sub`, `role`, `sid` (refresh family), optional `did` (device); TTL `ACCESS_TOKEN_TTL_SEC` (900 s). Verify pins HS256 and requires `exp`,`sub` | HS256 with a key derived by HMAC from `JWT_SECRET`, audience `geoattend-platform`, TTL 10 min |
| Revocation | every request re-reads the user (active, role, sites, company standing) and checks the `sid` family still has a live refresh token | `sid` checked per request |
| Refresh token | 32 random bytes, stored as SHA-256, rotated on every use, family revoked on re-use (60 s retry grace; 24 h encrypted redelivery for lost answers on phones); TTL `REFRESH_TOKEN_TTL_DAYS` (30) | rotated; 2 h idle, 12 h absolute |
| Web transport | cookies `ga_at` (path `/`), `ga_rt` (path `/api/v1/auth`), both httpOnly, `SameSite=Strict`, `Secure` = `COOKIE_SECURE` (defaults to true only when `NODE_ENV=production`); double-submit CSRF cookie `ga_csrf` + `X-CSRF-Token` header, timing-safe compare, on every non-GET cookie request | `ga_pat` / `ga_prt` scoped to `/api/v1/platform`, own CSRF cookie `ga_pcsrf` |
| Mobile transport | `Authorization: Bearer`; tokens in `expo-secure-store` (`apps/mobile/src/lib/secure.ts`); no cookies so no CSRF | n/a |
| Authorisation | `access` (public/authenticated/admin/employee/platform) → `allow` roles → plan feature → `scope` (company + sites) → RLS in the database (`withOrg`) | `asSystem`, cross-company by design |
| Other gates | temporary password (`must_change_password`) blocks writes except auth/devices; suspended company refused; expired subscription read-only for admins | — |
| Signed links | photo upload/download tokens signed with `STORAGE_SIGNING_KEY`, 300 s / 120 s | — |
| Secrets the design depends on | `JWT_SECRET` (company **and** platform tokens), `STORAGE_SIGNING_KEY`, `FIELD_ENCRYPTION_KEY`, `OPS_TOKEN`, (`CRON_SECRET`) | |

Observation: one `JWT_SECRET` signs both company tokens and (via HMAC derivation) platform tokens. Leaking it gives
platform-wide access. Rotation logs everyone out (no key id / overlap support). See DEPLOYMENT_CHECKLIST.md.

## 7. Tests: inventory and gaps

| Suite | Runner | Files | Result in this worktree (29 Nov 2026) |
|---|---|---|---|
| `packages/shared` | vitest | 2 | 11 passed |
| `apps/admin` (lib only) | `node --test` | 14 (`lib/**/*.test.ts`) | 99 passed |
| `apps/api` | vitest, own embedded PostgreSQL per run, non-superuser owner + restricted tenant login | 58 | **1,005 passed, 10 skipped** (the real-S3 file), 220 s |
| `apps/mobile` | `node --test` (9 files listed in `package.json`) | 9 | 73 passed (after `npm ci` in `apps/mobile`) |
| `apps/web` | none | 0 | — |
| E2E browser suite | Puppeteer harness | on branch `cr-e2e` (`71d6766`, 21 files) | **not merged into `prod-audit`, not run** |

Notable security-relevant API test files: `security.test.ts`, `penetration.test.ts`, `isolation.test.ts`,
`tenancy.test.ts`, `roles.test.ts` (every route as accountant), `platform*.test.ts`, `totp.test.ts`,
`field-crypto.test.ts`, `deploy-config.test.ts` (config check never prints secrets), `export-headers.test.ts`.

Gaps:

| ID | Gap | Impact | Suggested owner |
|---|---|---|---|
| T1 | 29 registered routes (30 by the heuristic, minus one false positive) have no literal path reference in any API test (heuristic; list in the route table, "none found"). Includes `POST /tracking/sessions/:id/terminate`, `GET /tracking/sessions/:id/locations`, `POST /attendance/:id/reference-photo-url`, `/end-photo-url`, `POST /overtime/:id/photo-url` (photo/location access that is audited), `GET/PUT /loans/settings`, `POST /settings/retention/run`, `POST /workplaces/:id/status`, `GET /notifications/stream`, the web-push routes, `GET /platform/editions`, all demo simulator routes. `pay-identity/reveal` is a false positive (called through a helper). `roles.test.ts` still calls every route as an accountant, so the role gate itself is covered | role/scope regressions on these routes would only be caught by the generic role test | API agent |
| T2 | No tests for `apps/web`; dashboard tests cover `lib/` only (no component or page tests) | UI regressions | frontend agent |
| T3 | E2E suite not on the audited branch and not in CI | no end-to-end check before launch | e2e agent |
| T4 | CI has never run on GitHub (no evidence); it builds/tests on `main` and `production-remediation` pushes and on PRs only | the audited branch is not gated | release owner |
| T5 | Real S3, SMTP, Web Push, Expo push, WhatsApp, Google Maps keys, Docker images, a real PostgreSQL server and real phones: never exercised (docs/EXTERNAL-DEPENDENCIES.md, unchanged) | launch dependencies unproven | release owner |
| T6 | The code actually deployed on Vercel (`vercel-hosting`) differs from `prod-audit` (DB photo storage, `/health/sweep`); `db-storage.test.ts` exists only there | audited code ≠ deployed code | release owner |
| T7 | No automated check that `NODE_ENV=production` is set on a deployment (the Vercel API runs without it, F-H1) | production guards silently off | release owner |
