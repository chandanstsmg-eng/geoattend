# Administrator roles

Every administrator has one role (`administrator_profiles.access`, migrations 009 and 036). The API enforces it on
every route; the dashboard's menus follow `GET /api/v1/auth/me` → `access.role` and `permissions`.

| Role | Workplaces | Employees seen | Does |
|---|---|---|---|
| **OWNER** | all | everyone | everything |
| **SUPERVISOR** | `site_ids` | only their own team (`employee_profiles.supervisor_id`) at those sites | day-to-day work at their sites: live map, attendance, leave, approvals, roster, tasks, devices |
| **MANAGER** | `site_ids` | **everyone** at those sites (no team rule) | what a supervisor does, at their sites; never owner-only routes |
| **ACCOUNTANT** | none (company-wide for pay) | everyone, read only | pay matters only: payroll (not approve / reopen), pay setup, adjustments, payslips, register, salary sheet, payroll and payslip settings, employees' statutory and bank details, monthly attendance totals, advances and loans (final approval, skip / repay / close / cancel) |

## How routes decide

Each route in `lib/http.ts` lists the roles it serves (`allow`), or takes the default:

- `ownerOnly: true` without `allow`: owners only. Supervisors and managers get **403 `OWNER_ONLY`**.
- neither: owners, supervisors and managers.
- **Accountants are refused by default** with **403 `ACCESS_DENIED`**: a route serves them only when its `allow` names `ACCOUNTANT` (`PAY_ADMINS` = owner + accountant, `ALL_ADMINS` = every role).

`test/roles.test.ts` calls every registered admin and signed-in route as an accountant and checks this, so a new route
is closed to accountants until someone decides otherwise. Approving and reopening a payroll month stay owner-only;
marking a month paid is open to accountants.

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
| `notify.ts` push / e-mail recipients | everyone at their sites | none |
| `digest.ts` weekly site summaries | everyone at their sites | none |
| `live-hub.ts` stream re-check | sites as `auth.ts` | empty list (event types only) |
| `analytics.routes.ts` dashboard "filter by supervisor" | narrows to that supervisor's sites; no team view | route not allowed |
| `reports.routes.ts` workforce split | their sites, optional supervisor filter | route not allowed |
| `statement.ts` employee statements | their sites, optional supervisor filter | routes not allowed |
| `auth.routes.ts /me` `demoMode` | false (owners only) | false |
| `loans.service.ts` advance / loan chain ([LOANS.md](LOANS.md)) | the MANAGER step for everyone at their sites; see and act on requests at that step | the ACCOUNTANT step (final: rate, first deduction month); every approved loan; skip / repay / close / cancel (also owners) |
| `notify.ts` notifications for one person (`recipient_id`) | receive loan requests at their step | receive loan requests at their step (no attendance alerts) |

## Changing roles

Owners add, change, deactivate, reset and re-invite managers and accountants exactly like supervisors
(`/api/v1/team`). Changing a supervisor to another role drops their team links. The company must keep one active owner.

## Advances and loans

The chain is SUPERVISOR (the employee's own) → MANAGER (of the employee's workplace) → ACCOUNTANT; a level with nobody is
skipped, and with no accountant the owner's step is last. Owners act at any step. Supervisors see their team's requests,
managers their sites', each only at their step or once they acted; accountants see the company except requests still below
them. Routes: `/api/v1/loans` (every role; the accountant controls owner + accountant only), `/api/v1/me/loans` (employees).
Details in [LOANS.md](LOANS.md).
