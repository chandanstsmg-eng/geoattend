# End-to-end browser tests

A repeatable browser suite for the dashboard, the platform console and the API behind them. It runs against a stack it creates and deletes itself, so it never uses your `.env`, your databases or your dev servers.

## Run it

You need Node 20.19+, `npm ci` at the repo root, and Microsoft Edge or Google Chrome installed.

```
npm run e2e
```

That command (`node e2e/run.mjs --up --down`) does the following:

1. Starts a throw-away stack:
   - creates a new PostgreSQL cluster in `<drive>:\geoattend-e2e-tmp\stack-<time>`, on a random free port, with the database `e2e_demo`;
   - runs every migration and seeds the 90-day sample company (`DEMO_PRESENT_AT` is set a few minutes ahead);
   - creates a platform administrator;
   - starts the API on **4460** and the dashboard on **3460**, using `next build` and then `next start`.
2. Runs every flow in Edge. If Edge is not available it uses Chrome.
3. Writes the results to `e2e/results/<timestamp>/`:
   - `report.md`
   - `report.json`
   - `screenshots/`
   - `downloads/` (every exported file)
4. Stops the stack and deletes the temp folder.

The command exits with 0 when nothing failed. Skipped flows don't count as failures.

### Other commands

| Command | What it does |
|---|---|
| `npm run e2e:up` | Start the stack and leave it running (`node e2e/stack.mjs up`) |
| `npm run e2e:run` | Run the suite against the running stack |
| `npm run e2e:run -- --only "payroll\|platform"` | Run only the flows whose name or role matches the pattern |
| `npm run e2e:down` | Stop the stack and delete its folder. Set `E2E_KEEP=1` to keep the logs. |
| `node e2e/stack.mjs status` | Show whether the API and dashboard answer |
| `node e2e/tools/explore.mjs owner /reports /payroll` | Debugging: print the headings, buttons, labels and `/api` links each page shows |

While the stack is up, you can sign in at http://localhost:3460 with:

- owner: `owner@sample.test`
- supervisor: `sup1@sample.test`

The password is `demoPassword` in `e2e/.stack/state.json`, which is git-ignored. The logs are in the stack folder:

- `api.log`
- `admin-*.log`
- `admin-build.log`
- `scripts.log`
- `data/logs/postgres-pg.log`

### Options (environment variables)

| Variable | Meaning |
|---|---|
| `E2E_REPO` | Checkout to test (default: the folder above `e2e/`) |
| `E2E_TMP` | Parent folder for the throw-away cluster |
| `E2E_ADMIN_MODE=dev` | Use `next dev` instead of a production build. Faster to start, slower pages. |
| `E2E_CHANNEL` | `msedge` or `chrome` |
| `E2E_HEADED=1` | Show the browser |

## Run it against another branch or worktree

The `e2e/` folder can test any checkout of the repo:

```
git worktree add D:\ga-release client-release
cd D:\ga-release && npm ci
cd D:\ga-e2e
$env:E2E_REPO='D:\ga-release'; npm run e2e
```

You can also copy or merge the `e2e/` folder into that branch and run `npm run e2e` there.

`next build` writes `apps/admin/.next` in the target checkout. Don't point `E2E_REPO` at a checkout whose dev server is running.

## Safety

The suite stays clear of your own setup:

- **The API never reads `.env`.** It gets every variable explicitly, and `GEOATTEND_ENV_FILE` points at a file that doesn't exist.
- **The dashboard can only fill gaps from `.env`.** Its `next.config.ts` reads `<repo>/.env` only for keys the script does not set. All the keys that matter are set explicitly, and the stack prints a note if a `.env` exists.
- **Your databases are never touched.** The database is always `e2e_demo`, on a new cluster in its own folder. `geoattend` and `geoattend_demo` are never opened.
- **Only ports 4460 and 3460 are used.** 3400, 4400 and 3500 are refused, and `up` stops if 4460 or 3460 is already in use.
- **Only one stack runs at a time.** `up` first stops any stack already recorded in `e2e/.stack/state.json`.

## What it covers

Each signed-in session is reused across flows, because sign-in is rate-limited (repeated sign-ins return 429). Every page records uncaught errors and server errors. An uncaught error or a 5xx API response fails the flow. Console errors are listed in the report, with the URL of each failed resource. The API, dashboard and seed logs are copied into the results folder as `server-*.log`.

| Role | Flows |
|---|---|
| Owner | <ul><li>Sign in.</li><li>Overview tiles show numbers; both Export-menu downloads work; every date range renders.</li><li>Live map: the page, list and status filters work even without Google Maps.</li><li>Employees: list, search and status filters; create (with employment type and agency when present), edit, deactivate; import from CSV, including the sign-in details download.</li><li>Workplaces: list, detail, create.</li><li>Shift create.</li><li>Roster: week navigation and adding an entry.</li><li>Attendance: a correction and the attendance CSV.</li><li>Leave: approve and reject.</li><li>Approvals inbox: "Mark present" on every GPS-problem request; approve a phone; reject an item.</li><li>Overtime: approve.</li><li>Reports: every date range and every filter, plus the employment-type and agency filters when present.</li><li>Exports: every report export downloads a non-empty file of the right type (CSV, XLSX or PDF, checked by its bytes); absences CSV; payroll salary sheet.</li><li>Payroll: month view, Set pay, an adjustment; approve last month (confirming open days first); open a payslip.</li><li>Announcements: create.</li><li>Settings: every tab, and one change saved.</li><li>Audit log, team, notifications and tasks pages load.</li><li>The API answers the owner on owner-only reports.</li></ul> |
| Supervisor | <ul><li>Sign in.</li><li>Sees only their own team: fewer employees than the owner, none belonging to other supervisors, and no Create or Import buttons.</li><li>Owner-only pages show "This page is for company owners", including a payslip URL.</li><li>Owner-only exports are absent from the UI, and their APIs answer 403.</li><li>Allowed exports and pages work.</li></ul> |
| Platform admin | <ul><li>First sign-in with the temporary password and a forced password change.</li><li>Overview, companies, editions and settings pages.</li><li>Create a company and its first owner; that owner signs in and changes the password.</li><li>Invite a second owner; the invitation link opens the accept page.</li><li>Change edition and modules.</li><li>Suspend the company: the owner's open session gets `403 COMPANY_SUSPENDED` and a new sign-in shows the message. Reactivate: the owner can sign in again.</li><li>Renew the subscription.</li><li>The audit log records each change.</li><li>2FA enrolment, then sign-in with a TOTP code.</li></ul> |
| Manager | <ul><li>First sign-in with the temporary password the owner got on Team & roles.</li><li>Sees every employee of their one workplace (also other supervisors' teams) and nobody else.</li><li>No pay details: no pay card in the drawer, pay-identity and payroll APIs answer 403, pay pages show "Not available for your role".</li><li>Advances & loans: approves at the manager step; requests of other workplaces are 404; accountant controls 403.</li></ul> |
| Accountant | <ul><li>First sign-in lands on the accountant dashboard; the menu has pay pages only.</li><li>Payroll, Employees (read only) and Payroll reports open; rosters, attendance, map, approvals, team and settings show "Not available for your role"; approve / reject / reopen answer 403 `ACCESS_DENIED`.</li><li>Payroll approval: sends last month, sees the owner's reason, sends again, processes, marks paid.</li><li>Payroll reports: every button on /payroll/reports (payslips as one PDF and ZIP; YTD, reimbursement, PF and IT statements as PDF, Excel and CSV): HTTP 200, file type and size; PDF, CSV and Excel text checked so no full Aadhaar or bank account number appears.</li><li>Advances & loans: final approval with 12% interest, disbursement date and first deduction month; the EMI schedule; the instalment in that month's payroll; rejecting a request that skipped the manager level.</li></ul> |
| Release 2 (owner, supervisor, employee) | <ul><li>Team & roles: add a manager for one workplace and an accountant.</li><li>Pay identity in the employee drawer: PF, UAN, ESI, PAN, Aadhaar (typing 12 digits keeps the last 4; the full number is never sent), bank; Reveal shows the full account and is in the audit log. Supervisors and managers never see any of it.</li><li>Company payslip details; the payslip JSON and PDF show them with Aadhaar and account masked.</li><li>Approval: the owner reopens last month, rejects with a reason, approves; salary sheet and register are 409 `NOT_APPROVED` before approval and download after; the employee's `/me` payslip is 404 until processed.</li><li>Loans: the employee asks through `/me/loans` (with an EMI preview), the supervisor approves lowering the amount, the employee sees the decisions.</li></ul> |
| Quality | <ul><li>axe-core on 18 dashboard pages, 6 platform pages and 2 sign-in pages. Violations are recorded, not failed.</li><li>An uncaught-error sweep of every main page.</li><li>Phone width (390×844): no sideways scroll on key owner, supervisor and platform pages, and the phone menu opens and closes.</li><li>Release pages (/accountant, /payroll, /payroll/reports, /loans, /team; as owner, accountant and manager): axe serious / critical rules, console errors and sideways scroll at 390 px <b>fail</b> the flow.</li></ul> |

### Client-release flows

These flows check features that arrive with the client release. When the UI isn't there yet they **skip** with `feature not present: …`, and they run once it is:

- the employment type field and agency (In-house / Contract) on the employee form, with the report filters;
- the In-house vs Contract section on Reports;
- PDF and Excel exports on the reports;
- the Employee monthly report page and its exports;
- payroll settings for PF, ESI, PT and TDS, and the payroll register;
- platform 2FA.

The payroll register and the payslip PDF are checked when present and noted when absent. The loan flows skip with `feature not present: advances & loans` when `/me/loans` answers 404. The current month cannot be approved before it ends, so the loan instalment is checked on the draft payroll and "the instalment on the approved payslip" skips until then.

PDF text is read with `pdfjs-dist` (an e2e dev dependency); ZIP and Excel contents with `e2e/lib/files.mjs`.
