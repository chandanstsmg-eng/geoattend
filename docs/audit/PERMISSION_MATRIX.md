# Permission matrix (API, every route × role)

Audit of 29 Nov 2026 on branch `au-api` (from `prod-audit` @ 4d0816e). 269 registered routes then; 330 on `billing` after the billing, payments and e-mail routes (last section).

**Source of truth.** `MATRIX` in `apps/api/test/audit-permission-matrix.test.ts` is written by hand from
[ROLES.md](../ROLES.md) and the product rules. It is not derived from the code, so a changed `allow` list or a new route
fails the test until this matrix is updated on purpose.

**Product rules checked independently of the code** (test "follows the product rules"):

- Owners reach every company route an administrator can use.
- Workers reach only their own routes: `/me/*`, `/auth/*`, `*/mine`, their own sessions and attendance.
- Accountants are pay-only: payroll, pay identity, loans, monthly totals, and employees read-only. They also keep
  their own account, inbox and away flag.
- Supervisors and managers have the same routes and never get pay, settings, team, audit, digest, demo or
  owner-only reports. They differ only in whom they see: a supervisor sees their team at their sites, a manager
  sees everyone at their sites.
- Platform routes are reachable only by platform administrators. Company routes are not reachable by them.

## Legend

| Value | Meaning |
|---|---|
| yes | allowed (never 401/403 from the guard) |
| team | allowed; records limited to the supervisor's own team at their sites (404 otherwise) |
| sites | allowed; records limited to the manager's sites (404 otherwise), no team rule |
| 403 | refused by the role guard (`FORBIDDEN`, `OWNER_ONLY` or `ACCESS_DENIED`) |
| 401 | refused: no token, or a token of the wrong kind (company token on platform routes and the reverse) |
| yes (public) | no sign-in needed (sign-in, refresh, sign-out, sign-up, reset, invitation) |

Columns: **Unauth** = no token, **Worker** = EMPLOYEE (mobile), **Sup** = SUPERVISOR, **Mgr** = MANAGER,
**Acct** = ACCOUNTANT, **Owner** = OWNER (ADMIN), **Platform** = platform administrator.

## Test evidence

`npx vitest run test/audit-permission-matrix.test.ts`: **15/15 passed**, about 49 s, on a throw-away database.

| ID | Check | Expected | Actual | Result |
|---|---|---|---|---|
| PM-01 | Every registered route is in the matrix exactly once, and no matrix row lacks a route | 269 = 269 | 269 = 269 | PASS |
| PM-02 | The matrix follows the product rules above | no violation | none | PASS |
| PM-03 | No token: every non-public route | 401 | 401 on all 257 | PASS |
| PM-04 | Platform token on every company route; worker, supervisor, manager, accountant and owner tokens on every platform route | 401 | 401 | PASS |
| PM-05 | Worker token on every route | allowed where E, else 403 | as expected | PASS |
| PM-06 | Supervisor token on every route | allowed where S, else 403 | as expected | PASS |
| PM-07 | Manager token on every route | allowed where M, else 403 | as expected | PASS |
| PM-08 | Accountant token on every route | allowed where A, else 403 | as expected | PASS |
| PM-09 | Owner token on every route | allowed where O, else 403 (worker routes) | as expected | PASS |
| PM-10 | Worker A with worker B's payslip (JSON and PDF), loan, leave, task, message and session ids, on 19 routes | 403/404; B's rows unchanged | as expected | PASS |
| PM-11 | Worker's own lists contain nothing of worker B | none | none | PASS |
| PM-12 | Supervisor with a NON-team worker's ids at their OWN site, on every scoped route (employee, attendance, session, review, leave, device, notification, payslip, adjustment, task, sos, overtime, loan) | 404, or 403 where the role is refused | as expected | PASS |
| PM-13 | Every GET page a supervisor may open (lists, plus details of their own site, shift and team records) omits the non-team worker | not shown | **FAIL before the fix**: `GET /workplaces/:id` listed every employee of the site. Fixed | PASS (after fix) |
| PM-14 | A manager of the same site sees that worker (no team rule) | 200 | 200 | PASS |
| PM-15 | Existing tokens follow changes: manager changed to accountant gets ACCESS_DENIED on attendance at once; a deactivated admin gets 401; a deactivated worker's phone gets 401; company suspension (platform API) gives 403 to every role, and the sign-ins stay ended after reactivation | as stated | as stated | PASS |

Each call uses ids nobody has, and the calls run in one sweep per identity. Allowed routes therefore answer
200/400/404/409, and the test checks only that the role guard did not refuse them. Business 403s that are not
role refusals are allowed, for example `SELF_APPROVAL`. The open live stream (`/notifications/stream`) is checked
only for identities that are refused. `/auth/sessions/*` runs last in each sweep.

## Code vs docs

No disagreement was found between `allow`/`ownerOnly` in the code and ROLES.md. One same-company leak was found in
the data a route returns. `GET /workplaces/:id` is open to supervisors by design, but it returned the full list of
the site's employees, so it broke the "supervisor strictly team-only" rule. It now applies `teamFilter`. See
API_SECURITY_REPORT.md, AUTHZ-01.

## Matrix

| Method | Path | Unauth | Worker | Sup | Mgr | Acct | Owner | Platform |
|---|---|---|---|---|---|---|---|---|
| GET | `/api/v1/devices/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/devices/:id/approve` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/devices/:id/history` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/devices/:id/revoke` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/auth/login` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/refresh` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/logout` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| GET | `/api/v1/auth/me` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/signup` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/change-password` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/forgot-password` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/reset-password` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/invitation` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/accept-invitation` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| GET | `/api/v1/auth/sessions` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/sessions/:id/revoke` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/sessions/revoke-others` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/sessions/revoke-all` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/login/verify-otp` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/otp/resend` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/signup/request-otp` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| GET | `/api/v1/auth/options` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/password-reset/request-otp` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/auth/password-reset/confirm-otp` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| GET | `/api/v1/auth/account` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/email/request-verify` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/email/verify` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/email/request-change` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/email/confirm-change` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/phone/request-change` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/phone/confirm-change` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/phone/remove` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/deletion-request` | 401 | yes | team | sites | yes | yes | 401 |
| GET | `/api/v1/auth/account/deletion-request` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/auth/account/deletion-request/cancel` | 401 | yes | team | sites | yes | yes | 401 |
| GET | `/api/v1/auth/deletion-requests` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/auth/deletion-requests/resolve` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/leave/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/leave/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/leave/mine/:id/cancel` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/leave/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/leave/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/leave/:id/decide` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/holidays/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/holidays/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/holidays/national` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| DELETE | `/api/v1/holidays/:id` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/reports/hours` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/hours.csv` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/overtime.csv` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/overview` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/monthly` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/reports/monthly.csv` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/reports/daily-summary` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/reports/attendance.csv` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/reports/absences.csv` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/reports/workforce-split` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/shift.csv` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/insights/day` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/insights/day/close` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/insights/day/reopen` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/insights/unconfirmed` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/insights/attention` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/payroll/settings` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/payroll/settings` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/payslip-details` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/payroll/payslip-details` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/pay/:id` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/payroll/pay/:id` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/payroll/adjustments` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| DELETE | `/api/v1/payroll/adjustments/:id` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/payslips/:id` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/approvals` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/:month` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/:month/register` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/payroll/:month/request-approval` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/payroll/:month/approve` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/payroll/:month/reject` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/payroll/:month/process` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/payroll/:month/paid` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/payroll/:month/reopen` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/payroll/:month/history` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/:month/salary.csv` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/me/assignment` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/attendance` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/earnings` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/pay-identity` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/payslips/:id` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/privacy-notice` | 401 | yes | team | sites | yes | yes | 401 |
| POST | `/api/v1/me/privacy-notice/ack` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/preferences` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| PUT | `/api/v1/me/preferences` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/me/devices` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/me/issues` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/reviews` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/roster/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/roster/staffing` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/roster/bulk` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/roster/managers` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/employees/pay-identity/status` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/employees/:id/pay-identity` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/employees/:id/pay-identity` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/employees/:id/pay-identity/reveal` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/employees/` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/employees/agencies` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/employees/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/import` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/employees/:id` | 401 | 403 | team | sites | yes | yes | 401 |
| PATCH | `/api/v1/employees/:id` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/:id/deactivate` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/:id/reactivate` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/:id/reset-password` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/:id/invitation` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PUT | `/api/v1/employees/:id/workplace` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PUT | `/api/v1/employees/:id/supervisor` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/employees/:id/shifts` | 401 | 403 | team | sites | 403 | yes | 401 |
| DELETE | `/api/v1/employees/:id/shifts/:assignmentId` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/employees/:id/location-history` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/workplaces/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/workplaces/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/workplaces/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| PATCH | `/api/v1/workplaces/:id` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PUT | `/api/v1/workplaces/:id/supervisors` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/workplaces/:id/status` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/shifts/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/shifts/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PATCH | `/api/v1/shifts/:id` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/tracking/sessions` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/tracking/sessions/current` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/tracking/sessions/:id` | 401 | yes | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tracking/sessions/:id/permissions` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/locations` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/end-photo` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/end` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/terminate` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tracking/sessions/:id/review-request` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| DELETE | `/api/v1/tracking/sessions/:id/review-request` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/breaks/photo` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/breaks` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/breaks/current/end` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/overtime/photo` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tracking/sessions/:id/overtime` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/tracking/live` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/tracking/sessions` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/tracking/sessions/:id/timeline` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tracking/sessions/:id/breaks/:breakId/photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/tracking/sessions/:id/locations` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/intents` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/attendance/` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/attendance/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/attendance/reviews` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/reviews/:id/resolve` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/manual` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/attendance/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/photo-thumbnails` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/reference-photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/end-photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/photo/delete` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/verification` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/attendance/:id/corrections` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/geofence-events/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/absence-intervals/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/audit-logs/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/notifications/` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/notifications/unread-count` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/notifications/:id/read` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/notifications/read-all` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/notifications/stream` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/notifications/web-push/key` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/notifications/web-push/subscriptions` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/notifications/web-push/unsubscribe` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/settings/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PUT | `/api/v1/settings/:section` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/settings/retention/run` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/demo/status` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/start-shift` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/move` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/attendance` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/advance` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/interrupt` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/revoke-permission` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/restore-permission` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/employees/:id/end-shift` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/demo/reset` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/approvals/count` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/approvals/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/organization/` | 401 | 403 | team | sites | 403 | yes | 401 |
| PATCH | `/api/v1/organization/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/payroll/reports/payslips/:file` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/reports/ytd` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/reports/reimbursements` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/reports/pf-statement` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/payroll/reports/it-statement` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/me/reports/ytd` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/reports/it-statement` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/loans/emi-preview` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/loans/settings` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/loans/settings` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/loans/` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/loans/` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/loans/:id` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/loans/:id/approve` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/loans/:id/reject` | 401 | 403 | team | sites | yes | yes | 401 |
| POST | `/api/v1/loans/:id/skip` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/loans/:id/unskip` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/loans/:id/repayment` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/loans/:id/close` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/loans/:id/cancel` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/me/loans/emi-preview` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/me/loans` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/loans` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/me/loans/:id` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/me/loans/:id/withdraw` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/team/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/team/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/team/:id/invitation` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PATCH | `/api/v1/team/:id` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/team/:id/reset-password` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/team/:id/status` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| PUT | `/api/v1/team/me/away` | 401 | 403 | team | sites | yes | yes | 401 |
| GET | `/api/v1/faces/me` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/faces/me/photos` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/faces/me/enroll` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/faces/employees/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/faces/employees/:id/reset` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/faces/reviews` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/faces/reviews/:id/photos` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/faces/reviews/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/faces/reviews/:id/override` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/digest/` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/digest/test` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/tasks/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tasks/mine/:id/photo` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/tasks/mine/:id/done` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/tasks/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tasks/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/tasks/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tasks/:id/photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tasks/:id/review` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/tasks/:id/cancel` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/sos/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/sos/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/sos/` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/sos/:id/acknowledge` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/sos/:id/resolve` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/broadcasts/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/broadcasts/` | 401 | 403 | team | sites | 403 | yes | 401 |
| PATCH | `/api/v1/broadcasts/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/broadcasts/:id/archive` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/broadcasts/:id/reads` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/broadcasts/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/broadcasts/mine/:id/read` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/overtime/` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/overtime/summary` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/overtime/:id/decision` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/overtime/decisions` | 401 | 403 | team | sites | 403 | yes | 401 |
| POST | `/api/v1/overtime/:id/photo-url` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/overtime/mine` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| GET | `/api/v1/analytics/dashboard` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/employee-month/all` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/reports/employee-month/:id` | 401 | 403 | team | sites | 403 | yes | 401 |
| GET | `/api/v1/me/month-statement` | 401 | yes | 403 | 403 | 403 | 403 | 401 |
| POST | `/api/v1/platform/auth/login` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/platform/auth/login/verify` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/platform/auth/refresh` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| POST | `/api/v1/platform/auth/logout` | yes | yes (public) | yes (public) | yes (public) | yes (public) | yes (public) | - |
| GET | `/api/v1/platform/auth/me` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/auth/two-factor/setup` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/auth/two-factor/enable` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/auth/two-factor/recovery-codes` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/auth/two-factor/disable` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/auth/change-password` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/overview` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/companies` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/companies/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PATCH | `/api/v1/platform/companies/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies/:id/status` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/companies/:id/subscription` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies/:id/renew` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies/:id/owners` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies/:id/owners/:userId/invitation` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/companies/:id/owners/:userId/password-reset` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/editions` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PATCH | `/api/v1/platform/editions/:code` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/settings` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/settings` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/audit` | 401 | 401 | 401 | 401 | 401 | 401 | yes |

### Billing, payments and e-mail delivery (added on `billing`, Nov 2026)

Company billing reads: owner and accountant (the accountant read-only). Billing changes and payments: owner only.
Supervisors, managers and workers are refused. Platform routes: platform administrators only, and every change
writes the platform audit log. Webhooks are public but refuse anything without a valid signature (or, for Postmark,
the webhook's HTTP Basic credentials). `POST /api/v1/payments/webhooks/razorpay` is a raw-body router mounted before
the JSON parser, so it is not in the route registry (and not in `MATRIX`); it is listed here for completeness.

| Method | Path | Unauth | Worker | Sup | Mgr | Acct | Owner | Platform |
|---|---|---|---|---|---|---|---|---|
| POST | `/api/v1/email-events/ses` | yes | yes (public, SNS signature verified) | yes (public, SNS signature verified) | yes (public, SNS signature verified) | yes (public, SNS signature verified) | yes (public, SNS signature verified) | - |
| POST | `/api/v1/email-events/postmark` | yes | yes (public, HTTP Basic webhook credentials) | yes (public, HTTP Basic webhook credentials) | yes (public, HTTP Basic webhook credentials) | yes (public, HTTP Basic webhook credentials) | yes (public, HTTP Basic webhook credentials) | - |
| GET | `/api/v1/platform/email/messages` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/email/messages/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/email/messages/:id/preview` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/email/messages/:id/retry` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/email/suppressions` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/email/suppressions` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/email/suppressions/remove` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/email/status` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/billing/summary` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/schedule` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/invoices` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/invoices/:id` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/invoices/:id/pdf` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/receipts` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/receipts/:id/pdf` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/payments` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| GET | `/api/v1/billing/profile` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| PUT | `/api/v1/billing/profile` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/billing/payment-instructions` | 401 | 403 | 403 | 403 | yes | yes | 401 |
| POST | `/api/v1/billing/invoices/:id/pay` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/billing/invoices/:id/payment-link` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/billing/payments/verify` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/billing/payments/cancel` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| POST | `/api/v1/billing/payments/mock/complete` | 401 | 403 | 403 | 403 | 403 | yes | 401 |
| GET | `/api/v1/platform/payments/` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/payments/reconciliation` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/payments/webhook-events` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/payments/manual` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/payments/links` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/payments/sync` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/payments/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/payments/:id/refund` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/dashboard` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/plans` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/plans` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/plans/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PATCH | `/api/v1/platform/billing/plans/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/companies` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/companies/:id` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscriptions` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscription/extend` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscription/renew` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscription/suspend` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscription/reactivate` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/subscription/cancel` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/billing/companies/:id/billing-profile` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PATCH | `/api/v1/platform/billing/companies/:id/instalments/:instalmentId` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/instalments/:instalmentId/waive` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/instalments/:instalmentId/invoice` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/invoices/:invoiceId/void` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/companies/:id/sync` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/invoices` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/invoices/:id/pdf` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/receipts/:id/pdf` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| GET | `/api/v1/platform/billing/settings` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/billing/settings/seller` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/billing/settings/reminders` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| PUT | `/api/v1/platform/billing/settings/invoicing` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/platform/billing/run` | 401 | 401 | 401 | 401 | 401 | 401 | yes |
| POST | `/api/v1/payments/webhooks/razorpay` | yes (public, HMAC-SHA256 signature verified) | - | - | - | - | - | - |
