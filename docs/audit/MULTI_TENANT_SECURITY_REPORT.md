# Multi-tenant security report

Phase 2 of the production-readiness audit, company isolation. Branch `au-tenant`, from `prod-audit` @ 4d0816e, 29 Nov 2026.
Every result here comes from tests run on throw-away databases (`test/global-setup.ts`). No production system, live server or existing database was touched.

## Verdict

**No company can read or change another company's data through any route, job, stream, export or photo link that was tested.**
That covers 269 routes, swept automatically from the router and attacked by each of six roles of a second company, and 65 tables.

Inside a company, two role-scope bugs were found and fixed, both caused by the same SQL helper mistake (T-01 and T-02). A latent settings-cache issue was also fixed (T-05).
One defence-in-depth gap in the pooled connections (T-04, reachable only through SQL injection) was fixed in the fix round (branch `au-fix`, 476ea28) without an extra database round trip.

| Severity | Count | Fixed | Open |
|---|---|---|---|
| CRITICAL | 0 | – | – |
| HIGH | 0 | – | – |
| MEDIUM | 2 | 2 (T-01, T-04) | 0 |
| LOW | 3 | 2 (T-02, T-05) | 1 (T-06, migration handoff) |
| INFO | 7 | 1 (T-03 guard) | 6 (by design, or handed off) |

## Findings by severity

### MEDIUM

**T-01: the `notification` scope check used a random workplace. Fixed.**
- Where: `apps/api/src/lib/tenancy.ts` (`OWNERSHIP.notification`).
- Cause: `employeeSite('employee_id')` builds `... FROM workplace_assignments wa WHERE wa.employee_id = employee_id ...`. Inside that subquery the bare `employee_id` binds to `wa.employee_id`, so the condition is always true and returns the first active assignment of any employee in the company.
- Impact: a manager, who has no team rule, passed the site check of `POST /api/v1/notifications/:id/read` for notifications about workers at other sites. The response also told them that the id exists. Supervisors were still stopped by the team check. Nothing crossed companies: the lookup runs under row-level security and filters `org_id`.
- Fix: qualify the column (`n.employee_id`).
- Evidence: `audit-tenant-roles.test.ts › R6` failed (`post /api/v1/notifications/:id/read → 200`). `audit-tenant-fixes.test.ts › T-01` failed before the fix (`expected 200 to be 404`) and passes after.

**T-04: a company setting changed outside a transaction survived on the pooled connection. Fixed (476ea28, branch `au-fix`).**
- Where: `apps/api/src/db/pool.ts` `applyCompany()` / `withClient()`.
- Cause: the setting is set at session level (`set_config(..., false)`) and was only re-sent when the process's own record (`applied` WeakMap) said it changed. If SQL running on a company-A connection set `app.org_id` to company B outside a transaction, the next company-A request that got the same pooled connection ran as B.
- Reachability: only through SQL injection. Every query is parameterised, and `penetration.test.ts` found no injection in any query parameter.
- Fix: the restricted pool runs in node-postgres pipeline mode (pg 8.23, `pipeline: true`; each query keeps its own Sync, so an error affects only that query). The setting is written on **every** checkout, not awaited, directly ahead of the first query, so both travel in one round trip. Its outcome is checked before any result is returned; a failed setting fails the call and destroys the connection. A restricted connection released while still inside a transaction (stray `BEGIN`) is also destroyed. The owner pool is unchanged. No migration.
- Evidence: `audit-tenant-cross.test.ts › C5d` (un-skipped; 20 rounds of "set B outside a transaction, then an A request") failed before (`expected {org: <B>…} to deeply equal {org: <A>…}`) and passes after; new `C5e` (stray `BEGIN`) failed before (`own: false`, the next request ran inside the open transaction) and passes after. C5a–C5c still pass; the file is 19/19.
- Cost, micro-benchmark on the local throw-away PostgreSQL (Windows 11, pool of 15, an RLS-filtered `count(*)` on `workplaces`, median of 5 rounds; script kept out of the repository):

  | Strategy | ms per query, one at a time | queries/s, 40 concurrent | ms per query, ~22 ms emulated round trip |
  |---|---|---|---|
  | Before: set only when changed (cached) | 0.773 | 2106 | 23.09 |
  | (a) set on every checkout, awaited | 1.337 | 1700 | 45.71 |
  | **Chosen: set on every checkout, pipelined** | 1.078 | 1951 | 23.42 |
  | Cached + check the setting on release | 0.863 | 1818 | 24.86 |

  The emulated remote run used a TCP proxy holding each chunk `setTimeout(1)` each way; on Windows that is ~11 ms per direction, so it shows round trips counted, not Neon's real figure. Against a remote database (Neon: about 1–5 ms per round trip) option (a) would add one full round trip per `q()`; the chosen fix adds none, only the server time of one `set_config` (about 0.3 ms locally).
- Already safe before: a change inside a transaction that is rolled back does not survive (`C5b`), and the supervisor setting never carries into an owner request (`C5c`).

### LOW

**T-02: a manager's overview counted pending leave and open reviews of every site. Fixed.**
- Where: `apps/api/src/modules/reports/reports.routes.ts`, `GET /reports/overview`, `inOrg()`.
- Cause: the same bare `employee_id` inside `employeeSite()`.
- Impact: a manager's `pendingLeave` and `openReviews` cards counted the whole company, or nothing, depending on which assignment row was read first. Counts only, no names, same company.
- Fix: the table-qualified column.
- Evidence: `audit-tenant-fixes.test.ts › T-02` failed before (`pendingLeave: 3` for a one-site manager) and passes after.

**T-05: the settings cache could store defaults for the wrong company. Fixed.**
- Where: `apps/api/src/modules/settings/settings.service.ts` `getSettings()`.
- Cause: inside company A, `getSettings(B)` reads no rows (row-level security), so the merged result is all defaults, and that result was cached under B.
- Impact: B would then be served defaults (tracking windows, alerts, retention, privacy notice version) until its next settings write. Latent: all 47 callers pass the current company's id.
- Fix: cache only when the read ran as that company or as system work.
- Evidence: `T-05` failed before (`expected 20 to be 77`) and passes after.

**T-06: the database does not tie `administrator_profiles.site_ids` to the administrator's company. Open, migration handoff.**
- The row-level write check verifies single-column foreign keys, and `site_ids` is a `uuid[]`.
- Only `checkSites()` in `team.routes.ts` keeps another company's workplace ids out. C3a confirms it does (`400 BAD_SITES`).
- Defence in depth, because sites drive what a supervisor or manager sees.
- SQL under "Handoff: migrations". Test placeholder: `it.todo('T-06 ...')`.

### INFO

- **T-03 (hardening, done):** `employeeSite()` now refuses a bare column name when the query is built, so the T-01/T-02 mistake cannot come back. Test `T-03`.
- **FORCE ROW LEVEL SECURITY is off on all 53 protected tables.** By design: the owner login (`DATABASE_URL`) is the documented bypass for sign-in, platform, ops and migrations (`docs/COMPANY-ISOLATION.md`). Every owner-login path is listed in the inventory below with its explicit filter.
- **Photo links are bearer links.** The HMAC token is bound to one object key and operation, lasts 120 s for downloads and 300 s for uploads, and carries no company. It is only issued after the scoped record check (C7, R4, C2), and keys cannot leave the photo folder (`penetration.test.ts`).
- **Refresh-token replay inside the 60-second grace period** (`lib/auth.ts`, `REFRESH_GRACE_MS`) returns a new token while the earlier successor stays live, so for up to 60 s one family has two live tokens. Same user and company, and after the grace period a replay ends the whole family (C4c). Handoff H-2.
- **An access token without `sid` is not tied to a sign-in** (`session_alive` is true when `sid` is null). All issued tokens carry `sid`, so only someone holding the JWT secret could make one. Handoff H-3.
- **The SSE live hub** sends full events only to owners, accountants get nothing, and supervisors and managers get the event type only. Delivery is keyed on `orgId` (C6). The in-memory `orgOf` cache is keyed by employee or workplace id, and the lookup runs under row-level security.
- **`emailTaken()`** answers yes or no across companies, by design (unique sign-in addresses).

## Handoff

### Handoff: migrations (database agent, 040+)

T-06. Refuse administrator sites outside the administrator's company:

```sql
CREATE FUNCTION admin_sites_in_company() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF cardinality(COALESCE(NEW.site_ids, '{}')) > 0 AND EXISTS (
       SELECT 1 FROM unnest(NEW.site_ids) AS s(id)
       WHERE NOT EXISTS (SELECT 1 FROM workplaces w JOIN users u ON u.id = NEW.user_id
                         WHERE w.id = s.id AND w.org_id = u.org_id)) THEN
    RAISE EXCEPTION 'site_ids must be workplaces of the administrator''s company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER admin_sites_in_company BEFORE INSERT OR UPDATE OF site_ids ON administrator_profiles
  FOR EACH ROW EXECUTE FUNCTION admin_sites_in_company();
```

The function is SECURITY INVOKER (the default). On the restricted login another company's workplaces are invisible, and on the owner login the join to `users.org_id` decides; both refuse.
When it lands, turn `it.todo('T-06 ...')` in `audit-tenant-fixes.test.ts` into a test:
- an owner-login `UPDATE administrator_profiles SET site_ids = ARRAY[<other company's workplace>]` fails with 23514;
- the same through `withOrg` fails.

### Handoff: API security agent (`lib/auth.ts`, `modules/auth/**`)

- **H-2.** In `rotateRefreshToken`, on the grace-period retry (`retry === true`), revoke the earlier successor (`row.replaced_by`) when issuing the new token, so a family never has two live tokens. Or return 401 on a retry without a matching `requestId`.
- **H-3.** In `resolveUser`, refuse an access token with no `sid` (`sessionId === null`) instead of treating it as alive. Tests sign tokens without `sid` through `signAccessToken({ id, role })`, so those would need a session.

### Decision for the owner

- None left: T-04 was fixed (see above).

## Test results

Each attack test file creates two companies, A and B, by signing up through the real API (`test/audit-tenant-fixture.ts`). Each company has:

| Account | Sites | Team | Expected reach |
|---|---|---|---|
| owner | all | – | whole company |
| manager | X | – | W1, W2 (site X); never W3 |
| accountant | none | – | pay routes, company-wide; refused everything else |
| sup1 | X | W1 | W1 only |
| sup2 | X | none (no team rights) | no worker |
| W1 | site X | reports to sup1 | own data |
| W2 | site X | no supervisor | own data |
| W3 | site Y | no supervisor | own data |

Every worker has a record of each kind: session, attendance, photo (file on disk), absence, review, phone, leave, admin and employee notifications, pay, adjustment, task, SOS, overtime, loan and payslip. Site Y also has a holiday and an announcement.
Each worker and site carries a unique tag in its text, so a response "carries" a worker when it contains that worker's tag, e-mail or id.

The audit files have 40 tests: 39 run and pass and 1 is `.todo` (T-06). They are `audit-tenant-inventory.test.ts` (3), `audit-tenant-roles.test.ts` (11), `audit-tenant-fixes.test.ts` (6 + 1 todo) and `audit-tenant-cross.test.ts` (19; C5d un-skipped and C5e added with the T-04 fix).

| ID | Description | Expected | Actual | Result | Evidence | Files | Fix |
|---|---|---|---|---|---|---|---|
| I1 | No route takes a company id from body, query or path | none outside `/platform` | none | PASS | inventory › "no route accepts a company id…" | lib/http.ts registry | – |
| I2 | Every admin `:id` route declares a scope | all | all | PASS | inventory › "every company route with an :id is scoped…" | lib/tenancy.ts | – |
| I3 | Every table the restricted login can read has RLS and a policy keyed on `app_org()`; own `org_id` used where present | 0 exceptions | 0 | PASS | inventory › "every table holding company data…" | migrations 025, 032-039 | – |
| R1 | sup1: every list, report and export (every GET route without a path id), plain and filtered by W2/W3 ids, site Y and other supervisors, never carries W2, W3 or site Y | nothing | nothing | PASS | roles › R1 | all modules | – |
| R1b | Control: sup1 sees W1, the manager sees W2 | seen | seen | PASS | roles › R1b | – | – |
| R2 | sup2 (no team) sees no worker in any list | nothing | nothing | PASS | roles › R2 | – | – |
| R3 | Manager (X) sees nothing of W3 or site Y in lists | nothing | nothing | PASS | roles › R3 | – | – |
| R4 | sup1: every `:id` route, every method, W2/W3/site-Y ids → 4xx, nothing carried, nothing changed | all refused | all refused (>150 attempts) | PASS | roles › R4 | – | – |
| R5 | sup2: every `:id` route with W1's ids | refused | refused | PASS | roles › R5 | – | – |
| R6 | Manager: every `:id` route with W3 / site-Y ids | refused | **200 on POST /notifications/:id/read** before the fix; refused after | FAIL → PASS | roles › R6 | lib/tenancy.ts | T-01 |
| R7 | W1: every employee route with W2's ids | refused | refused | PASS | roles › R7 | me.routes, tasks, sos, leave, tracking | – |
| R8 | W1's own lists, also with `employeeId`/`userId`/`id` = W2, never carry another worker | nothing | nothing | PASS | roles › R8 | – | – |
| R9 | Worker on every admin route | 403 | 403 | PASS | roles › R9 | – | – |
| R10 | Accountant refused live map, attendance, SOS, leave, tasks, photos, audit log, team; reaches monthly pay report | 403 / 200 | 403 / 200 | PASS | roles › R10 | – | – |
| F1 | T-01: manager on another site's notification | 404, no read row | 200 before, 404 after | FAIL → PASS | fixes › T-01 (3 tests) | lib/tenancy.ts | T-01 |
| F2 | T-02: overview counts by role | owner 3, manager 2, sup1 1, sup2 0 | manager 3 before, 2 after | FAIL → PASS | fixes › T-02 | reports.routes.ts | T-02 |
| F3 | T-03: `employeeSite` refuses a bare column | throws | did not throw before, throws after | FAIL → PASS | fixes › T-03 | lib/tenancy.ts | T-03 |
| F4 | T-05: another company's settings looked up inside a company are not cached | 77 | 20 before, 77 after | FAIL → PASS | fixes › T-05 | settings.service.ts | T-05 |
| F5 | T-06: database refuses foreign admin sites | 23514 | not implemented | BLOCKED (todo) | fixes › T-06 `.todo` | migration 040+ | handoff |
| C1 | Six roles of B (owner, manager, accountant, sup, sup without team, worker) × every list, report and export, plain, filtered by A's ids, and with `orgId`/`org_id`/`companyId`/`organizationId` = A | nothing of A | nothing (>1,000 requests) | PASS | cross › C1 | all modules | – |
| C1b | Control: A's owner and accountant see A's data in the same routes | seen | seen | PASS | cross › C1b | – | – |
| C2 | Six roles of B × every `:id` route × every method × every A id (workers, sites, shifts, payslips, loans, admins…) → 4xx, nothing carried, A fingerprint (26 tables) unchanged | all refused | all refused (>3,000 requests), A unchanged | PASS | cross › C2 | all modules | – |
| C2b | Another company's record answers exactly like a missing one | identical | identical | PASS | cross › C2b | lib/tenancy.ts | – |
| C3a | B owner, manager and supervisor point B records at A's workplace, shift, supervisor, manager, sites, workers, overtime and loans (21 attempts) | refused; bulk routes 200 with every item refused | 404/400/409; roster bulk `created: 0` (items `NOT_FOUND`), overtime bulk `approved: 0`; A unchanged | PASS | cross › C3a | employees, team, workplaces, roster, tasks, payroll, leave, attendance, overtime, sos, holidays, shifts, loans | – |
| C3b | B worker uses A's session, shift and attendance in locations, photo intents, session start, issues | 4xx, nothing stored | 4xx, nothing stored | PASS | cross › C3b | tracking, attendance, me | – |
| C3c | Mass assignment: `orgId`, `org_id`, `companyId`, `organizationId`, `role`, `access`, `supervisorId`, `isDemo` in bodies of employee create/update, workplace create, every `/me` write and settings | ignored; record stays in B as EMPLOYEE | ignored (zod strips unknown keys; no `.passthrough()`) | PASS | cross › C3c | employees, workplaces, me, settings | – |
| C4a | Every non-public route (asserted > 240) with no credentials, a garbage cookie or a garbage bearer | 401 | 401 | PASS | cross › C4a | lib/http.ts, lib/auth.ts | – |
| C4b | After sign-out: access token, refresh token and web cookies replayed | 401 | 401 | PASS | cross › C4b | lib/auth.ts | – |
| C4c | Rotated refresh token replayed: inside the grace period stays in the same user and company; after it, refused and family ended | as stated | as stated (see H-2) | PASS | cross › C4c | lib/auth.ts | handoff H-2 |
| C4d | Deactivated administrator's valid token | 401 | 401 | PASS | cross › C4d | lib/auth.ts | – |
| C4e | Company token on platform routes | 401, nothing of A | 401 | PASS | cross › C4e | lib/platform-auth.ts | – |
| C5a | 400 interleaved parallel requests of A and B owners and managers, every fifth preceded by a DB error inside a transaction | no response carries the other company | none | PASS | cross › C5a | db/pool.ts | – |
| C5b | `set_config` to B inside a failing transaction on an A connection, then 30 A requests | all A | all A | PASS | cross › C5b | db/pool.ts | – |
| C5c | Supervisor setting never carries into a later owner request on the same connection | never | never | PASS | cross › C5c | db/pool.ts | – |
| C5d | `set_config` to B outside a transaction on an A connection, then an A request (×20) | A | A (was **B**) | FAIL → PASS (T-04) | cross › C5d | db/pool.ts | 476ea28 |
| C5e | Stray `BEGIN` left on an A connection, then an A request (×20) | own transaction | own transaction (was: inside the stray one) | FAIL → PASS (T-04) | cross › C5e | db/pool.ts | 476ea28 |
| C6 | Live stream: an SOS by A's W1 reaches A's owner in full, A's sup2 as a bare event, B's owner and manager nothing | as stated | as stated | PASS | cross › C6 | live-hub.ts, notify.ts | – |
| C7 | Photo link only for visible records; thumbnails drop A's ids; token bound to one key, ≤ 300 s | as stated | as stated | PASS | cross › C7 | attendance.routes.ts, lib/storage.ts | – |

Existing suites that already cover this area, run again unchanged in the full run: `isolation.test.ts` (RLS on every table, careless queries, hostile writes, pooled connections), `penetration.test.ts` (B owner, supervisor and employee against A on every route, SQL injection, forged tokens, photos, exports), `tenancy.test.ts`, `roles.test.ts`, `jobs.test.ts` and `pay-identity.test.ts`. The new tests extend these to managers, accountants, supervisors without a team, within-company workers, mass assignment, the live stream, concurrency and the settings cache. No existing test or assertion was changed.

### Full suite

`npx vitest run` in `apps/api`, once, on all 62 files:

- **Test Files:** 3 failed, 58 passed, 1 skipped (62).
- **Tests:** 1 failed, 1041 passed, 11 skipped, 1 todo (1054). Duration 354 s.

None of the three failures was a leak. All three passed when rerun alone:

| File | In the full run | Alone |
|---|---|---|
| `pending-not-counted.test.ts` | file error: `permission denied to terminate process` (test database teardown under parallel load) | 11 passed |
| `roles.test.ts` | the same file error | 16 passed |
| `audit-tenant-cross.test.ts` | C5a: 4 of 400 requests got `503 DATABASE_UNAVAILABLE`, connections exhausted while 62 files ran at once. No response carried the other company. | 17 passed, 1 skipped |

## Query-path inventory

How company scope is enforced:
- **(a)** Inside `withOrg(company, …, supervisor)`, on the restricted login `geoattend_tenant`: row-level security applies whatever the query says, and queries also filter `org_id`, sites (`siteFilter`) and team (`teamFilter`).
- **(b)** On the owner login (`asSystem`, or code outside any scope): row-level security does not apply, so each such path needs an explicit filter, justified below.
- **(c)** Platform administration.

Company id: `mount()` takes it only from the signed-in user (`user.orgId`, read again from the database on every request by `resolveUser`). No route schema has a company field (I1). Unknown body keys are stripped by zod (C3c).

### By module (apps/api/src/modules)

| Module | Class | Scope and filters | Notes |
|---|---|---|---|
| approvals, attendance, devices, employees (incl. me, pay-identity), events, faces, holidays, leave, loans, notifications, organization, overtime, payroll (+ reports, approval, files), reports (reports, analytics, insights, statement, hours, files), roster, settings, shifts, sos, tasks, team, tracking, workplaces | a | `mount()` → `withOrg(user.orgId, …, supervisor id for supervisors)`; `:id` → `assertInOrg(scope, id, orgId, sites)` (404); lists filter `org_id` + `siteFilter`/`teamFilter`; exports reuse the list queries | T-01, T-02 fixed. The owner's "as this supervisor" filter only narrows: `asSupervisor` is used only where the caller is an owner, manager or pay admin; a supervisor is forced to their own id (`supervisorOf`, `reports.routes` 749) |
| `getPool()` passed as the `db` argument (`notify(getPool(), …)` in devices, digest, faces, escalation, no-show, shift-reminders, overtime, sos, tracking; `unlinkStaleSupervisors(getPool(), …)` in team) | a | `q()` ignores a `pg.Pool` argument and uses the current scope's connection (`db && !(db instanceof pg.Pool)`), so these run on the restricted login | Misleading but safe; renaming would remove the doubt |
| auth (login, refresh, logout, signup, forgot, reset, invitation, accept-invitation) | b | Nobody known yet: by email or token hash; signup creates its own company; the edition lookup reads platform data | Owned by the API security agent |
| `lib/auth.ts` `resolveUser`, `requireAuth` | b | `WHERE u.id = $sub` from a verified JWT; checks the session is alive | – |
| `lib/tenancy.ts` `emailTaken` | b | Yes or no only, across companies by design | – |
| `lib/company.ts` platform settings and edition | b | Platform data, which the restricted login cannot read | – |
| attendance `storageRouter` (`/api/v1/storage/upload`, `/object`) | b | HMAC token bound to object key and operation, expiring (120 s / 300 s); upload must match an open `PENDING_UPLOAD` row by key | Bearer link (INFO) |
| notifications `live-hub.ts` `recheckClients` (60 s timer) | b | By user id only; ends streams of inactive users or users who changed company or sites | – |
| ops (`/api/v1/ops/*`, `/health/jobs`, alerts, health) | b | Behind `OPS_TOKEN` (404 without it); job records, counts, company names only | – |
| platform (`/api/v1/platform/*`) | c | Separate accounts, sessions and two-factor; reads registration, status, plan, counts and owners only | 22 routes, all `access: 'platform'` (C4e) |
| demo (`/api/v1/demo/*`) | a | Mounted only when `DEMO_MODE`; signed-in routes run inside `withOrg` | Excluded from the sweeps |

### Background jobs (apps/api/src/modules/jobs, notifications/delivery.ts, digest, faces, tracking)

| Job | Company list (b) | Per-company work (a) |
|---|---|---|
| sweepStale, sweepAbsences, sweepExpiredWindows (sweeper.ts) | `orgsWithOpenSessions` (ids only) | `eachCompany` → `withOrg`; queries also filter `org_id = $orgId` |
| sweepNoShows, sweepOverdueApprovals, sweepShiftReminders, sweepDigests | `allCompanies`, `companiesWith*` (ids only) | `eachCompany` ('messaging': suspended or read-only companies skipped) |
| sweepOvertime, sweepOverdueBreaks, sweepFaceChecks | `allCompanies` | `eachCompany` |
| runRetention | `allCompanies` ('upkeep') | `eachCompany`; every delete filtered `org_id = $orgId`. Afterwards, on the owner login: deletes expired refresh tokens, platform sessions, challenges and job records (not company data) |
| delivery (push and e-mail) | distinct `org_id` of due deliveries | `eachCompany`; `n.org_id = $1`; recipients filtered `u.org_id` (notify.ts) |
| sample-heartbeat | – | Runs only when `sampleData` (demo mode, not production, `_demo` database) |
| recoverInterruptedJobs, job bookkeeping | b | `job_state`, `job_runs`, `job_failures`: not company data, unreadable to the restricted login |

Inside a request (the demo simulator), `eachCompany` runs for that request's company only.

### Caches and in-process state

| Cache | Keyed by | Risk |
|---|---|---|
| `settings.service.ts` `cache` | org id | T-05, fixed |
| `lib/company.ts` platform settings | none (platform-wide data) | none |
| `live-hub.ts` `clients` | Response → `{orgId, sites, userId}` | broadcast filtered on `orgId` (C6) |
| `live-hub.ts` `orgOf` | employee or workplace id → org | lookup under RLS; ids never change company |
| `db/pool.ts` `applied` | removed (T-04 fix): the setting is sent on every checkout | T-04 fixed |
| `field-crypto.ts` key | none (one key) | not tenant data |

## RLS table list

Generated from `pg_class` and `pg_policy` on a migrated test database (`audit-tenant-inventory.test.ts`, `AUDIT_DUMP`).
- 65 tables: 53 with RLS and exactly one `company_isolation` policy, 12 without.
- The 12 without RLS are all unreadable by the restricted login (`has_table_privilege` false; `isolation.test.ts` checks for error 42501).
- FORCE is off everywhere, by design (owner-login bypass).

| Table | RLS | FORCE | Restricted login can read | Policies | Keyed on | Justification |
|---|---|---|---|---|---|---|
| `absence_intervals` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `account_tokens` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `administrator_profiles` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `application_settings` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `attendance_photos` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `attendance_records` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `audit_logs` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `broadcast_recipients` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `broadcasts` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `day_closes` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `device_registrations` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `device_status_history` | True | False | True | 1 | parent row (device_registrations) | FORCE off by design: owner login is the documented bypass |
| `digest_runs` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `editions` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `employee_face_profiles` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `employee_faces` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `employee_pay` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `employee_pay_identity` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `employee_profiles` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `employee_shift_assignments` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `geofence_events` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `holidays` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `job_failures` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `job_runs` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `job_state` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `leave_requests` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `loan_repayments` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `loan_skips` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `loan_steps` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `loans` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `location_updates` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `notice_acknowledgements` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `notification_deliveries` | True | False | True | 1 | parent row (notifications) | FORCE off by design: owner login is the documented bypass |
| `notification_reads` | True | False | True | 1 | parent row (notifications) | FORCE off by design: owner login is the documented bypass |
| `notifications` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `ops_alerts` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `organizations` | True | False | True | 1 | id = app_org() | FORCE off by design: owner login is the documented bypass |
| `overtime_entries` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `pay_adjustments` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `payroll_approval_requests` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `payroll_runs` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `payroll_settings` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `payslips` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `permission_status_events` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `platform_admin_recovery_codes` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `platform_admins` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `platform_audit_logs` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `platform_login_challenges` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `platform_sessions` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `platform_settings` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `refresh_tokens` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `review_requests` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `schema_migrations` | False | False | False | 0 | - | Not company data: restricted login has no grant (42501), checked by isolation.test.ts |
| `session_breaks` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `session_state_transitions` | True | False | True | 1 | parent row (tracking_sessions) | FORCE off by design: owner login is the documented bypass |
| `shift_revisions` | True | False | True | 1 | parent row (shifts) | FORCE off by design: owner login is the documented bypass |
| `shifts` | True | False | True | 1 | parent row (workplaces) | FORCE off by design: owner login is the documented bypass |
| `sos_alerts` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `task_photos` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `tasks` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `tracking_sessions` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `users` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |
| `web_push_subscriptions` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `workplace_assignments` | True | False | True | 1 | parent row (users) | FORCE off by design: owner login is the documented bypass |
| `workplaces` | True | False | True | 1 | own org_id = app_org() | FORCE off by design: owner login is the documented bypass |

## Appendix: every route

Generated from the app router (`registry`). Class letters as in the inventory above.

| Method | Path | Access | Roles | Scope | Ids from body/query | Enforcement |
|---|---|---|---|---|---|---|
| GET | `/api/v1/devices/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/devices/:id/approve` | admin | OWNER, SUPERVISOR, MANAGER | device |  | a: withOrg + RLS; mount() 404 via assertInOrg(device) |
| GET | `/api/v1/devices/:id/history` | admin | OWNER, SUPERVISOR, MANAGER | device |  | a: withOrg + RLS; mount() 404 via assertInOrg(device) |
| POST | `/api/v1/devices/:id/revoke` | admin | OWNER, SUPERVISOR, MANAGER | device |  | a: withOrg + RLS; mount() 404 via assertInOrg(device) |
| POST | `/api/v1/auth/login` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/refresh` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/logout` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| GET | `/api/v1/auth/me` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/auth/signup` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/change-password` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/auth/forgot-password` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/reset-password` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/invitation` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/auth/accept-invitation` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| GET | `/api/v1/auth/sessions` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/auth/sessions/:id/revoke` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/auth/sessions/revoke-others` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/leave/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/leave/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/leave/mine/:id/cancel` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/leave/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/leave/` | admin | OWNER, SUPERVISOR, MANAGER |  | body.employeeId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/leave/:id/decide` | admin | OWNER, SUPERVISOR, MANAGER | leave |  | a: withOrg + RLS; mount() 404 via assertInOrg(leave) |
| GET | `/api/v1/holidays/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/holidays/` | admin | OWNER |  | body.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/holidays/national` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| DELETE | `/api/v1/holidays/:id` | admin | OWNER | holiday |  | a: withOrg + RLS; mount() 404 via assertInOrg(holiday) |
| GET | `/api/v1/reports/hours` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/hours.csv` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/overtime.csv` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/overview` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/monthly` | admin | OWNER, ACCOUNTANT |  | query.workplaceId, query.supervisorId, query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/monthly.csv` | admin | OWNER, ACCOUNTANT |  | query.workplaceId, query.supervisorId, query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/daily-summary` | admin | OWNER |  | query.workplaceId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/attendance.csv` | admin | OWNER |  | query.workplaceId, query.employeeId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/absences.csv` | admin | OWNER |  | query.workplaceId, query.employeeId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/workforce-split` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/shift.csv` | admin | OWNER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/insights/day` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/insights/day/close` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/insights/day/reopen` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/insights/unconfirmed` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/insights/attention` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/settings` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| PUT | `/api/v1/payroll/settings` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/payslip-details` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| PUT | `/api/v1/payroll/payslip-details` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/pay/:id` | admin | OWNER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| PUT | `/api/v1/payroll/pay/:id` | admin | OWNER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/payroll/adjustments` | admin | OWNER, ACCOUNTANT |  | body.employeeId | a: withOrg + RLS; query filters org/sites/team |
| DELETE | `/api/v1/payroll/adjustments/:id` | admin | OWNER, ACCOUNTANT | adjustment |  | a: withOrg + RLS; mount() 404 via assertInOrg(adjustment) |
| GET | `/api/v1/payroll/payslips/:id` | admin | OWNER, ACCOUNTANT | payslip |  | a: withOrg + RLS; mount() 404 via assertInOrg(payslip) |
| GET | `/api/v1/payroll/approvals` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/:month` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/:month/register` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/request-approval` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/approve` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/reject` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/process` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/paid` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/payroll/:month/reopen` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/:month/history` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/:month/salary.csv` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/assignment` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/attendance` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/earnings` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/pay-identity` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/payslips/:id` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/privacy-notice` | authenticated | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/me/privacy-notice/ack` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/preferences` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| PUT | `/api/v1/me/preferences` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/me/devices` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/me/issues` | employee |  |  | body.sessionId, body.attendanceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/reviews` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/roster/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.managerId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/roster/staffing` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/roster/bulk` | admin | OWNER, SUPERVISOR, MANAGER |  | body.shiftId, body.managerId, body.employeeIds | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/roster/managers` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/employees/pay-identity/status` | admin | OWNER, ACCOUNTANT |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/employees/:id/pay-identity` | admin | OWNER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| PUT | `/api/v1/employees/:id/pay-identity` | admin | OWNER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/pay-identity/reveal` | admin | OWNER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| GET | `/api/v1/employees/` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  | query.workplaceId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/employees/agencies` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/employees/` | admin | OWNER |  | body.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/employees/import` | admin | OWNER |  | body.workplaceId, body.shiftId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/employees/:id` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| PATCH | `/api/v1/employees/:id` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/deactivate` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/reactivate` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/reset-password` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/invitation` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| PUT | `/api/v1/employees/:id/workplace` | admin | OWNER | employee | body.workplaceId | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| PUT | `/api/v1/employees/:id/supervisor` | admin | OWNER | employee | body.supervisorId | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/employees/:id/shifts` | admin | OWNER, SUPERVISOR, MANAGER | employee | body.shiftId, body.managerId | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| DELETE | `/api/v1/employees/:id/shifts/:assignmentId` | admin | OWNER, SUPERVISOR, MANAGER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| GET | `/api/v1/employees/:id/location-history` | admin | OWNER, SUPERVISOR, MANAGER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| GET | `/api/v1/workplaces/` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/workplaces/` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/workplaces/:id` | admin | OWNER, SUPERVISOR, MANAGER | workplace |  | a: withOrg + RLS; mount() 404 via assertInOrg(workplace) |
| PATCH | `/api/v1/workplaces/:id` | admin | OWNER | workplace |  | a: withOrg + RLS; mount() 404 via assertInOrg(workplace) |
| PUT | `/api/v1/workplaces/:id/supervisors` | admin | OWNER | workplace | body.supervisorIds | a: withOrg + RLS; mount() 404 via assertInOrg(workplace) |
| POST | `/api/v1/workplaces/:id/status` | admin | OWNER | workplace |  | a: withOrg + RLS; mount() 404 via assertInOrg(workplace) |
| GET | `/api/v1/shifts/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/shifts/` | admin | OWNER |  | body.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| PATCH | `/api/v1/shifts/:id` | admin | OWNER | shift |  | a: withOrg + RLS; mount() 404 via assertInOrg(shift) |
| POST | `/api/v1/tracking/sessions` | employee |  |  | body.shiftId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tracking/sessions/current` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tracking/sessions/:id` | authenticated | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/permissions` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/locations` | employee |  |  | body.sessionId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/end-photo` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/end` | employee |  |  | body.photoId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/terminate` | admin | OWNER, SUPERVISOR, MANAGER | session |  | a: withOrg + RLS; mount() 404 via assertInOrg(session) |
| POST | `/api/v1/tracking/sessions/:id/review-request` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| DELETE | `/api/v1/tracking/sessions/:id/review-request` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/breaks/photo` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/breaks` | employee |  |  | body.photoId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/breaks/current/end` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/overtime/photo` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tracking/sessions/:id/overtime` | employee |  |  | body.photoId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tracking/live` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tracking/sessions` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tracking/sessions/:id/timeline` | admin | OWNER, SUPERVISOR, MANAGER | session |  | a: withOrg + RLS; mount() 404 via assertInOrg(session) |
| POST | `/api/v1/tracking/sessions/:id/breaks/:breakId/photo-url` | admin | OWNER, SUPERVISOR, MANAGER | session |  | a: withOrg + RLS; mount() 404 via assertInOrg(session) |
| GET | `/api/v1/tracking/sessions/:id/locations` | admin | OWNER, SUPERVISOR, MANAGER | session |  | a: withOrg + RLS; mount() 404 via assertInOrg(session) |
| POST | `/api/v1/attendance/intents` | employee |  |  | body.sessionId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/attendance/` | employee |  |  | body.sessionId, body.photoId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/attendance/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId, query.shiftId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/attendance/reviews` | admin | OWNER, SUPERVISOR, MANAGER |  | query.attendanceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/attendance/reviews/:id/resolve` | admin | OWNER, SUPERVISOR, MANAGER | review |  | a: withOrg + RLS; mount() 404 via assertInOrg(review) |
| POST | `/api/v1/attendance/manual` | admin | OWNER, SUPERVISOR, MANAGER |  | body.employeeId, body.shiftId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/attendance/:id` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/photo-thumbnails` | admin | OWNER, SUPERVISOR, MANAGER |  | body.ids | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/attendance/:id/photo-url` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/:id/reference-photo-url` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/:id/end-photo-url` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/:id/photo/delete` | admin | OWNER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/:id/verification` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/attendance/:id/corrections` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| GET | `/api/v1/geofence-events/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.employeeId, query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/absence-intervals/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.employeeId, query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/audit-logs/` | admin | OWNER |  | query.actorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/notifications/` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  | query.employeeId, query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/notifications/unread-count` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/notifications/:id/read` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | notification |  | a: withOrg + RLS; mount() 404 via assertInOrg(notification) |
| POST | `/api/v1/notifications/read-all` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/notifications/stream` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/notifications/web-push/key` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/notifications/web-push/subscriptions` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/notifications/web-push/unsubscribe` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/settings/` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| PUT | `/api/v1/settings/:section` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/settings/retention/run` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/demo/status` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/demo/employees/:id/start-shift` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/move` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/attendance` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/advance` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/interrupt` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/revoke-permission` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/restore-permission` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/employees/:id/end-shift` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/demo/reset` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/approvals/count` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/approvals/` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/organization/` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| PATCH | `/api/v1/organization/` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/reports/payslips/:file` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/reports/ytd` | admin | OWNER, ACCOUNTANT |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/reports/reimbursements` | admin | OWNER, ACCOUNTANT |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/reports/pf-statement` | admin | OWNER, ACCOUNTANT |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/payroll/reports/it-statement` | admin | OWNER, ACCOUNTANT |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/reports/ytd` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/reports/it-statement` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/loans/emi-preview` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/loans/settings` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| PUT | `/api/v1/loans/settings` | admin | OWNER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/loans/` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/loans/` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  | query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/loans/:id` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/approve` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/reject` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/skip` | admin | OWNER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/unskip` | admin | OWNER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/repayment` | admin | OWNER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/close` | admin | OWNER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/loans/:id/cancel` | admin | OWNER, ACCOUNTANT | loan |  | a: withOrg + RLS; mount() 404 via assertInOrg(loan) |
| POST | `/api/v1/me/loans/emi-preview` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/me/loans` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/loans` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/me/loans/:id` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/me/loans/:id/withdraw` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/team/` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/team/` | admin | OWNER |  | body.siteIds | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/team/:id/invitation` | admin | OWNER | admin |  | a: withOrg + RLS; mount() 404 via assertInOrg(admin) |
| PATCH | `/api/v1/team/:id` | admin | OWNER | admin | body.siteIds | a: withOrg + RLS; mount() 404 via assertInOrg(admin) |
| POST | `/api/v1/team/:id/reset-password` | admin | OWNER | admin |  | a: withOrg + RLS; mount() 404 via assertInOrg(admin) |
| POST | `/api/v1/team/:id/status` | admin | OWNER | admin |  | a: withOrg + RLS; mount() 404 via assertInOrg(admin) |
| PUT | `/api/v1/team/me/away` | admin | OWNER, SUPERVISOR, MANAGER, ACCOUNTANT |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/faces/me` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/faces/me/photos` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/faces/me/enroll` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/faces/employees/:id` | admin | OWNER, SUPERVISOR, MANAGER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| POST | `/api/v1/faces/employees/:id/reset` | admin | OWNER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| GET | `/api/v1/faces/reviews` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/faces/reviews/:id/photos` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/faces/reviews/:id` | admin | OWNER, SUPERVISOR, MANAGER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| POST | `/api/v1/faces/reviews/:id/override` | admin | OWNER | attendance |  | a: withOrg + RLS; mount() 404 via assertInOrg(attendance) |
| GET | `/api/v1/digest/` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/digest/test` | admin | OWNER |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tasks/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tasks/mine/:id/photo` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tasks/mine/:id/done` | employee |  |  | body.photoId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tasks/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.assigneeId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/tasks/` | admin | OWNER, SUPERVISOR, MANAGER |  | body.assigneeIds | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/tasks/:id` | admin | OWNER, SUPERVISOR, MANAGER | task |  | a: withOrg + RLS; mount() 404 via assertInOrg(task) |
| POST | `/api/v1/tasks/:id/photo-url` | admin | OWNER, SUPERVISOR, MANAGER | task |  | a: withOrg + RLS; mount() 404 via assertInOrg(task) |
| POST | `/api/v1/tasks/:id/review` | admin | OWNER, SUPERVISOR, MANAGER | task |  | a: withOrg + RLS; mount() 404 via assertInOrg(task) |
| POST | `/api/v1/tasks/:id/cancel` | admin | OWNER, SUPERVISOR, MANAGER | task |  | a: withOrg + RLS; mount() 404 via assertInOrg(task) |
| POST | `/api/v1/sos/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/sos/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/sos/` | admin | OWNER, SUPERVISOR, MANAGER |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/sos/:id/acknowledge` | admin | OWNER, SUPERVISOR, MANAGER | sos |  | a: withOrg + RLS; mount() 404 via assertInOrg(sos) |
| POST | `/api/v1/sos/:id/resolve` | admin | OWNER, SUPERVISOR, MANAGER | sos |  | a: withOrg + RLS; mount() 404 via assertInOrg(sos) |
| POST | `/api/v1/broadcasts/` | admin | OWNER, SUPERVISOR, MANAGER |  | body.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/broadcasts/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| PATCH | `/api/v1/broadcasts/:id` | admin | OWNER, SUPERVISOR, MANAGER | broadcast |  | a: withOrg + RLS; mount() 404 via assertInOrg(broadcast) |
| POST | `/api/v1/broadcasts/:id/archive` | admin | OWNER, SUPERVISOR, MANAGER | broadcast |  | a: withOrg + RLS; mount() 404 via assertInOrg(broadcast) |
| GET | `/api/v1/broadcasts/:id/reads` | admin | OWNER, SUPERVISOR, MANAGER | broadcast |  | a: withOrg + RLS; mount() 404 via assertInOrg(broadcast) |
| GET | `/api/v1/broadcasts/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/broadcasts/mine/:id/read` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/overtime/` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/overtime/summary` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/overtime/:id/decision` | admin | OWNER, SUPERVISOR, MANAGER | overtime |  | a: withOrg + RLS; mount() 404 via assertInOrg(overtime) |
| POST | `/api/v1/overtime/decisions` | admin | OWNER, SUPERVISOR, MANAGER |  | body.ids | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/overtime/:id/photo-url` | admin | OWNER, SUPERVISOR, MANAGER | overtime |  | a: withOrg + RLS; mount() 404 via assertInOrg(overtime) |
| GET | `/api/v1/overtime/mine` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/analytics/dashboard` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.supervisorId, query.employeeId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/employee-month/all` | admin | OWNER, SUPERVISOR, MANAGER |  | query.workplaceId, query.supervisorId | a: withOrg + RLS; query filters org/sites/team |
| GET | `/api/v1/reports/employee-month/:id` | admin | OWNER, SUPERVISOR, MANAGER | employee |  | a: withOrg + RLS; mount() 404 via assertInOrg(employee) |
| GET | `/api/v1/me/month-statement` | employee |  |  |  | a: withOrg + RLS; query filters org/sites/team |
| POST | `/api/v1/platform/auth/login` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/platform/auth/login/verify` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/platform/auth/refresh` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| POST | `/api/v1/platform/auth/logout` | public |  |  |  | c: owner login, nobody known yet (token/one-time link decides) |
| GET | `/api/v1/platform/auth/me` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/auth/two-factor/setup` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/auth/two-factor/enable` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/auth/two-factor/recovery-codes` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/auth/two-factor/disable` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/auth/change-password` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/overview` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/companies` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/companies/:id` | platform |  |  |  | c: platform console, owner login by design |
| PATCH | `/api/v1/platform/companies/:id` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies/:id/status` | platform |  |  |  | c: platform console, owner login by design |
| PUT | `/api/v1/platform/companies/:id/subscription` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies/:id/renew` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies/:id/owners` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies/:id/owners/:userId/invitation` | platform |  |  |  | c: platform console, owner login by design |
| POST | `/api/v1/platform/companies/:id/owners/:userId/password-reset` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/editions` | platform |  |  |  | c: platform console, owner login by design |
| PATCH | `/api/v1/platform/editions/:code` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/settings` | platform |  |  |  | c: platform console, owner login by design |
| PUT | `/api/v1/platform/settings` | platform |  |  |  | c: platform console, owner login by design |
| GET | `/api/v1/platform/audit` | platform |  |  | query.orgId | c: platform console, owner login by design |
