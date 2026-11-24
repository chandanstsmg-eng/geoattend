# Administrator roles

Every administrator has one role (`administrator_profiles.access`, migrations 009 and 036). The API enforces it on
every route; the dashboard's menus follow `GET /api/v1/auth/me` → `access.role` and `permissions`.

| Role | Workplaces | Employees seen | Does |
|---|---|---|---|
| **OWNER** | all | everyone | everything |
| **SUPERVISOR** | `site_ids` | only their own team (`employee_profiles.supervisor_id`) at those sites | day-to-day work at their sites: live map, attendance, leave, approvals, roster, tasks, devices |
| **MANAGER** | `site_ids` | **everyone** at those sites (no team rule) | what a supervisor does, at their sites; never owner-only routes |
| **ACCOUNTANT** | none (company-wide for pay) | everyone, read only | pay matters only: payroll (send for approval, process, mark paid — not approve / reject / reopen), pay setup, adjustments, payslips, register, salary sheet, payroll reports (bulk payslips, YTD, reimbursements, PF and IT statements; docs/PAYROLL-REPORTS.md), payroll and payslip settings, employees' statutory and bank details, monthly attendance totals, advances and loans (final approval, skip / repay / close / cancel) |

## How routes decide

Each route in `lib/http.ts` lists the roles it serves (`allow`), or takes the default:

- `ownerOnly: true` without `allow`: owners only. Supervisors and managers get **403 `OWNER_ONLY`**.
- neither: owners, supervisors and managers.
- **Accountants are refused by default** with **403 `ACCESS_DENIED`**: a route serves them only when its `allow` names `ACCOUNTANT` (`PAY_ADMINS` = owner + accountant, `ALL_ADMINS` = every role).

`test/roles.test.ts` calls every registered admin and signed-in route as an accountant and checks this, so a new route
is closed to accountants until someone decides otherwise. Approving, rejecting and reopening a payroll month stay
owner-only; sending a month for approval, processing it and marking it paid are open to accountants.

## Payroll approval (migration 037)

| Step | Route | Who |
|---|---|---|
| Send for approval | `POST /payroll/:month/request-approval` | owner, accountant |
| Approve / reject | `POST /payroll/:month/approve`, `/reject` | owner only (accountant: 403 `ACCESS_DENIED`) |
| Process (publish payslips) | `POST /payroll/:month/process` | owner, accountant |
| Mark paid | `POST /payroll/:month/paid` | owner, accountant |
| Reopen | `POST /payroll/:month/reopen` | owner only |
| Inbox / overview | `GET /payroll/approvals` | owner, accountant |

Supervisors and managers have no payroll access (403 `OWNER_ONLY`). While the company has an **active accountant**, an
owner approves only a month that was sent for approval (by the accountant or by an owner); without one, the owner
approves directly and the request is recorded as made and approved by the owner (`direct`). The dashboard flags are
`permissions.requestPayrollApproval`, `processPayroll` (owner, accountant) and `approvePayroll` (owner: approve, reject,
reopen).

Accountants still receive no attendance alerts, but notifications addressed to them (`notifications.recipient_id`:
their payroll request approved or sent back) reach them in the inbox, the count, the stream, push and e-mail.

## Sites and the team rule

- `AuthUser.sites` is the site list for supervisors and managers, `null` for owners and accountants (`lib/auth.ts sitesFor`).
  `null` does **not** mean owner: an accountant has it too, and reaches only routes that allow accountants. Owner-only
  sections that test `!user.sites` (the dashboard's supervisors section) are on routes accountants cannot reach.
- The team rule (`app.supervisor_id` on the database connection, `CALLER_SUPERVISOR`, `teamFilter`) is set for
  supervisors only, never for managers.
- Reports that filter by a supervisor (statements, workforce split, monthly summaries) also take the caller's own
  sites (`SummaryScope.sites`), so a manager's reports cover their sites and nothing else.
- Accountants receive no attendance alerts: notification lists, the unread count and the live stream use an empty site
  list for them (`alertSites`), so the bell works and shows nothing. Push and e-mail alerts go to owners, and to
  supervisors and managers of the site (managers for anyone there, supervisors for their own team).

## Every decision about MANAGER (and ACCOUNTANT) in the code

| Where | Rule for managers | Accountants |
|---|---|---|
| `lib/auth.ts` `sites` | their `site_ids`, as supervisors | `null` (company-wide) |
| `lib/http.ts` team GUC | not set (no team rule) | not set |
| `lib/http.ts` `ownerOnly` / `allow` | as supervisors | refused unless allowed |
| `lib/tenancy.ts` `assertInOrg` (route `scope`) | sites checked, no team check | company-wide (allowed routes only) |
| `lib/company.ts` plan limits, `companyUsage`, platform counts | count as supervisors | count as nothing |
| `team.routes.ts` add / change | need at least one site; take a supervisor place | sites always empty (DB check) |
| `employees.routes.ts` supervisor of a worker (`assertSupervisorFor`, `unlinkStaleSupervisors`) | supervisors only: a manager is not a worker's supervisor | n/a |
| `workplaces.routes.ts` "supervisors of this workplace" | supervisors only; a manager's sites are changed under Team | n/a |
| `roster.ts` shift manager (`assertManager`, admin list) | eligible at their sites | never listed or eligible |
| `attendance` corrections, roster of past days, announcements (`access === 'OWNER'` checks) | as supervisors (requests, not owner powers) | routes not allowed |
| `notify.ts` push / e-mail recipients | everyone at their sites | none, except notifications addressed to them (`recipientId`) |
| `digest.ts` weekly site summaries | everyone at their sites | none |
| `live-hub.ts` stream re-check | sites as `auth.ts` | empty list (event types only) |
| `analytics.routes.ts` dashboard "filter by supervisor" | narrows to that supervisor's sites; no team view | route not allowed |
| `reports.routes.ts` workforce split | their sites, optional supervisor filter | route not allowed |
| `statement.ts` employee statements | their sites, optional supervisor filter | routes not allowed |
| `auth.routes.ts /me` `demoMode` | false (owners only) | false |
| `loans.service.ts` advance / loan chain ([LOANS.md](LOANS.md)) | the MANAGER step for everyone at their sites; see and act on requests at that step; terms and timeline only, never what payroll collected (`payHidden`, as supervisors) | the ACCOUNTANT step (final: rate, first deduction month), except requests they raised (those go to the owner); every approved loan; skip / repay / close / cancel (also owners) |
| `notify.ts` notifications for one person (`recipient_id`) | receive loan requests at their step | receive loan requests at their step (no attendance alerts) |
| `pay-identity.ts` bank details | none | change them; each change of bank account, IFSC or payment mode notifies every owner (`PAY_BANK_CHANGED`, addressed to each owner, last 4 digits only) |

## Changing roles

Owners add, change, deactivate, reset and re-invite managers and accountants exactly like supervisors
(`/api/v1/team`). Changing a supervisor to another role drops their team links. The company must keep one active owner.

## Advances and loans

The chain is SUPERVISOR (the employee's own) → MANAGER (of the employee's workplace) → ACCOUNTANT; a level with nobody is
skipped, and with no accountant the owner's step is last. Owners act at any step. Nobody but an owner approves a request
they raised or two steps of one request (403 `SELF_APPROVAL`); an accountant's own request goes to the owner. Supervisors see their team's requests,
managers their sites', accountants and owners the company's, at every stage; each acts only at their own step. Routes: `/api/v1/loans` (every role; the accountant controls owner + accountant only), `/api/v1/me/loans` (employees).
Details in [LOANS.md](LOANS.md).
