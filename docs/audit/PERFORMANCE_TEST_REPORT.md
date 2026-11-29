# Performance test report (audit Phase 11)

## Final measurement on the fully merged code (29 Nov 2026, 22:50–23:00 IST)

`prod-audit` with every fix merged, fresh isolated stack, 5 companies × 300 employees, same laptop. **Paced**
(`AU_PERF_PACED=1`): each dashboard step starts in a fresh rate-limit minute and sends 1,000 requests, under the
production allowance of 600 a minute per user. The unpaced run (the earlier method) hit that limit within seconds
once the dashboard cache made answers fast. All the live-map requests in that run were refused with 429, so it
measured the limiter, not the server.

| Scenario | 5 at once | 20 at once | 50 at once | Errors |
|---|---|---|---|---|
| Dashboard overview (p50 / p99) | 10 / 28 ms | 32 / 706 ms | 87 / 828 ms | 0 of 3,000 |
| Live map (p50 / p99) | 32 / 172 ms | 90 / 374 ms | 209 / 604 ms | 0 of 3,000 |
| Today overview (p50 / p99) | 31 / 124 ms | 92 / 581 ms | 240 / 1,340 ms | 0 of 3,000 |

| Scenario | Result |
|---|---|
| Phone check-in waves of 10 / 50 / 100 (sign-in, session, readings, photo, submit) | all signed in and recorded: 10/10, 50/50, 100/100 |
| Monthly report, 300 employees, 5 at once | p50 1.4 s |
| Attendance Excel 90 days, 1 / 5 at once | p50 3.5 s / 12.6 s (exports queue in two slots) |
| Hours report 90 days, 5 at once | p50 0.77 s |
| API log during the run | no error-level line |

From the full final run earlier the same evening:
- **Restart under load:** 13.2 s downtime, and 1,548 location readings sent and 1,548 stored, with no loss and no duplicates.
- **Other users while one heavy job runs:** `/health` stayed at p50 under 80 ms, max 0.69 s, whether behind a 90-day Excel export, 30 phone sign-ins, all-employee statements or payroll compute.

In one paced run, 25 of 100 check-in phones were refused at sign-in. That stack had just served the whole browser
suite from the same address, so the per-address sign-in limit (200 per 15 minutes) is the likely cause. The script
did not yet record the sign-in answers, so this is inferred, not shown. With answers recorded, on a fresh stack, all
100 signed in. Real phones sign in from many addresses.

Production-readiness audit of TimeSync, 29 November 2026. Branch `au-e2e` (from `prod-audit` @ `4d0816e`), isolated stack only (API 4660, dashboard 3660, PostgreSQL 54660, database `au_demo`). Synthetic data only. No product code was changed for performance in Phase 11; proposed fixes are under "Handoff". **P1–P4 were then fixed on branch `au-perf`: see "After fixes".**

## Read this first: what these numbers are and are not

- **Hardware:** this Windows 11 Pro development laptop — Intel i7-1185G7 (4 cores / 8 threads), 15.4 GB RAM, Node 24.11. The API (one process, `tsx src/server.ts`, `NODE_ENV=development`), the embedded PostgreSQL 18 (`shared_buffers = 64 MB`, the development default) and the load generator all ran **on the same machine**.
- **The machine was shared.** During every run the user's own development servers (API, two Next.js dev servers, PostgreSQL) and other audit agents (three more PostgreSQL clusters, vitest runs, TypeScript builds) were running. That is why the same scenario differs by up to 5× between runs (see "Run-to-run variance"). Run 4 (the reference table) had the least contention.
- **These are not production capacity figures.** They show relative cost, where time goes, and what breaks first. Production (compiled build, dedicated database, more cores, a proxy) will differ.
- Every number below was measured; none is estimated. Where a measurement is unreliable it says so.

## Dataset and method

- **Dataset** (`D:\au-e2e-run\perf-seed.mjs`): 5 synthetic companies (PRF1–PRF5) made through the platform API (owner, 3 workplaces, 10 shifts, 6 supervisors each), then 300 employees per company and 60 days of history bulk-inserted in SQL in the shape the app writes (sessions, attendance, 4 location readings per shift, pay setup): run 4 database = 72,688 attendance records, 72,675 sessions, 291,800 location readings, 1,555 users. Phone binding and face enrolment off in these companies (Settings), so 300 phones need no approval.
- **Load** (`D:\au-e2e-run\perf.mjs`, plain Node `fetch`, no autocannon): load rises within each scenario (10 → 50 → 100 sign-ins and check-ins; 5 → 20 → 50 concurrent dashboard / live-map / overview clients for 20 s each across the 5 companies; reports at 1 then 5 at once). Each simulated person uses its own `X-Forwarded-For` address (the API trusts the loopback proxy), as people on separate networks would. Report exports stay under the API's own limit of 60 files per user per minute.
- **Latency** is measured at the client, per request (p50 / p95 / p99 / max). Errors are any non-2xx/3xx answer or no answer (`status 0`).
- **CPU**: per process from Windows (API process; PostgreSQL postmaster and its children), as the difference between snapshots. PostgreSQL backends that exit during a scenario (the API closes idle connections after 30 s) are **undercounted**, so DB CPU is a lower bound. **DB time** per statement comes from `pg_stat_statements` (enabled in this throw-away cluster only, reset per scenario) and is reliable.
- **Event-loop stall probe**: `GET /health` every 100 ms while one heavy request runs; the max shows how long every other user of the process waited.
- **Restart**: 10 clients (phones sending readings with their own retry queue, live map, dashboard) for 75 s; the API process is killed at 20 s and started again (`stack.mjs api-restart`).

## Reference results (run 4, 08:39–08:54 UTC, `D:\au-e2e-run\results\perf-run4.json`)

| Scenario | Load | Conc. | Requests | Errors (%) | Statuses | req/s | p50 ms | p95 ms | p99 ms | max ms | API CPU s | DB CPU s | Wall s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Phone sign-in (scrypt) | 10 different employees at once | 10 | 10 | 0 (0) | {"200":10} | 9.6 | 735.8 | 1041 | 1041 | 1041 | 3.1 | 0.3 | 1 |
| Phone sign-in (scrypt) | 50 different employees at once | 50 | 50 | 0 (0) | {"200":50} | 11.5 | 4172 | 4294.9 | 4316.3 | 4316.3 | 15.1 | 0.1 | 4.3 |
| Phone sign-in (scrypt) | 100 different employees at once | 100 | 100 | 0 (0) | {"200":100} | 10.5 | 9228.5 | 9249.5 | 9514.1 | 9516.9 | 35.9 | 0.7 | 9.5 |
| Concurrent check-in (full phone flow, 7 calls each) | 10 employees at once — submit step | 10 | 70 | 0 (0) | all 2xx | | 108.1 | 112.5 | 112.5 | | 2.5 | 3.1 | 21.8 |
| Concurrent check-in (full phone flow) | 50 employees at once — submit step | 50 | 350 | 0 (0) | all 2xx | | 521.7 | 769.1 | 787.1 | | 4.4 | 9 | 24.3 |
| Concurrent check-in (full phone flow) | 100 employees at once — submit step | 100 | 700 | 0 (0) | all 2xx | | 760.8 | 1082.3 | 1103.2 | | 5.5 | 16.9 | 26.6 |
| Dashboard overview (5 companies) | GET /analytics/dashboard (default 14 days) | 5 | 122 | 0 (0) | {"200":122} | 5.9 | 773.8 | 1392.7 | 1456.1 | 1703.3 | 19 | 59.3 | 20.6 |
| Live map (5 companies) | GET /tracking/live | 5 | 1986 | 0 (0) | {"200":1986} | 99 | 45.3 | 78.7 | 183.5 | 290.7 | 11.1 | 51.4 | 20.1 |
| Today overview (5 companies) | GET /reports/overview | 5 | 2038 | 0 (0) | {"200":2038} | 101.8 | 41.9 | 71.4 | 221.9 | 386.7 | 11.3 | 56.3 | 20 |
| Dashboard overview (5 companies) | GET /analytics/dashboard | 20 | 198 | 0 (0) | {"200":198} | 9.1 | 2136.1 | 2601.7 | 2940.6 | 3035.3 | 20.3 | 78.7 | 21.9 |
| Live map (5 companies) | GET /tracking/live | 20 | 2797 | 0 (0) | {"200":2797} | 138.3 | 133.8 | 229.8 | 284.5 | 332 | 12.6 | 70.6 | 20.2 |
| Today overview (5 companies) | GET /reports/overview | 20 | 2695 | 0 (0) | {"200":2695} | 134.2 | 142.1 | 208.1 | 303.1 | 469.9 | 14.3 | 79.6 | 20.1 |
| Dashboard overview (5 companies) | GET /analytics/dashboard | 50 | 200 | 0 (0) | {"200":200} | 8.8 | 5598.9 | 6280.3 | 6948 | 7224.3 | 20 | 77.1 | 22.6 |
| Live map (5 companies) | GET /tracking/live | 50 | 2965 | 0 (0) | {"200":2965} | 146.3 | 329.8 | 474.8 | 531.5 | 596.9 | 13.4 | 73.5 | 20.3 |
| Today overview (5 companies) | GET /reports/overview | 50 | 2801 | 0 (0) | {"200":2801} | 138.3 | 343.1 | 463 | 565.7 | 688.9 | 14.9 | 82.5 | 20.3 |
| Hours report 30 d | GET /reports/hours | 1 | 10 | 0 (0) | {"200":10} | 3.1 | 311.2 | 415.3 | 415.3 | 415.3 | 0.7 | 3 | 3.2 |
| Attendance CSV 30 d | GET /reports/attendance.csv | 1 | 10 | 0 (0) | {"200":10} | 1.3 | 677.3 | 1133.9 | 1133.9 | 1133.9 | 4 | 4.2 | 7.4 |
| Attendance XLSX 30 d | format=xlsx | 1 | 5 | 0 (0) | {"200":5} | 0.7 | 1231.9 | 1915.9 | 1915.9 | 1915.9 | 5.6 | 1.9 | 7.1 |
| Dashboard 30 d | GET /analytics/dashboard 30 days | 1 | 10 | 0 (0) | {"200":10} | 3.5 | 272.6 | 327.2 | 327.2 | 327.2 | 1.2 | 3.4 | 2.9 |
| Hours report 30 d | | 5 | 10 | 0 (0) | {"200":10} | 7.6 | 621.3 | 728.7 | 728.7 | 728.7 | 1 | 5.3 | 1.3 |
| Attendance CSV 30 d | | 5 | 10 | 0 (0) | {"200":10} | 2.5 | 1918.1 | 2050.6 | 2050.6 | 2050.6 | 3.7 | 5 | 4 |
| Attendance XLSX 30 d | | 5 | 5 | 0 (0) | {"200":5} | 1 | 5113.2 | 5143 | 5143 | 5143 | 5.1 | 2.1 | 5.2 |
| Dashboard 30 d | | 5 | 10 | 0 (0) | {"200":10} | 4.8 | 743.8 | 1567.1 | 1567.1 | 1567.1 | 2.2 | 6.5 | 2.1 |
| Hours report 90 d | GET /reports/hours 90 days | 1 | 10 | 0 (0) | {"200":10} | 1.7 | 590.8 | 743.7 | 743.7 | 743.7 | 0.9 | 5.4 | 5.7 |
| Attendance CSV 90 d | 2.9 MB, 14.5k lines per company | 1 | 10 | 0 (0) | {"200":10} | 0.7 | 1345.7 | 2223.9 | 2223.9 | 2223.9 | 7.6 | 9.2 | 15.4 |
| Attendance XLSX 90 d | format=xlsx | 1 | 5 | 0 (0) | {"200":5} | 0.3 | 3212.4 | 3506.1 | 3506.1 | 3506.1 | 12.1 | 4.5 | 15.4 |
| Dashboard 90 d | | 1 | 10 | 0 (0) | {"200":10} | 1.4 | 696.5 | 1033.4 | 1033.4 | 1033.4 | 3.3 | 8.7 | 7.4 |
| Hours report 90 d | | 5 | 10 | 0 (0) | {"200":10} | 3.6 | 1287.6 | 1472.8 | 1472.8 | 1472.8 | 1.8 | 10 | 2.8 |
| Attendance CSV 90 d | | 5 | 10 | 0 (0) | {"200":10} | 0.8 | 5116 | 8123.1 | 8123.1 | 8123.1 | 11.5 | 14.9 | 13.2 |
| Attendance XLSX 90 d | | 5 | 5 | 0 (0) | {"200":5} | 0.2 | 27734.4 | 27879.7 | 27879.7 | 27879.7 | 20.6 | 7.5 | 27.9 |
| Dashboard 90 d | | 5 | 10 | 0 (0) | {"200":10} | 0.7 | 5928.8 | 7614.3 | 7614.3 | 7614.3 | 5.8 | 15.1 | 13.5 |
| Monthly report | GET /reports/monthly (300 employees) | 5 | 10 | 0 (0) | {"200":10} | 1 | 4760.9 | 5475.1 | 5475.1 | 5475.1 | 5.7 | 20.3 | 9.7 |
| Monthly CSV | GET /reports/monthly.csv | 5 | 10 | 0 (0) | {"200":10} | 1.1 | 4308 | 4625.6 | 4625.6 | 4625.6 | 5.7 | 19.9 | 9.1 |
| Employee list | GET /employees (all 300) | 1 | 20 | 0 (0) | {"200":20} | 16.8 | 51.9 | 80.6 | 109.8 | 109.8 | 0.3 | 0.8 | 1.2 |
| Employee list paged | limit=50 | 1 | 20 | 0 (0) | {"200":20} | 26.6 | 36 | 52 | 56.3 | 56.3 | 0.1 | 0.5 | 0.8 |
| Attendance list 30 d | GET /attendance | 1 | 20 | 0 (0) | {"200":20} | 3.9 | 218.4 | 402.1 | 563.9 | 563.9 | 0.1 | 3.6 | 5.1 |
| Monthly statements, all employees | GET /reports/employee-month/all (XLSX, 300 sheets) | 1 | 10 | 0 (0) | {"200":10} | 0.1 | 9732.3 | 11570.4 | 11570.4 | 11570.4 | 44.8 | 42 | 94.8 |
| Employee list | | 10 | 20 | 0 (0) | {"200":20} | 35.3 | 112.3 | 470.5 | 474.3 | 474.3 | 0.3 | 1.1 | 0.6 |
| Employee list paged | | 10 | 20 | 0 (0) | {"200":20} | 73.7 | 52.9 | 265 | 268.1 | 268.1 | 0.2 | 0.6 | 0.3 |
| Attendance list 30 d | | 10 | 20 | 0 (0) | {"200":20} | 27.5 | 310.1 | 652.5 | 657 | 657 | 0.3 | 3.4 | 0.7 |
| Monthly statements, all employees | | 10 | 10 | 0 (0) | {"200":10} | 0.2 | 56006.9 | 56395.1 | 56395.1 | 56395.1 | 44.6 | 0.7 (undercounted; pgss: 76 s) | 56.4 |
| Payroll compute | GET /payroll/2026-10 (300 employees, live draft) | 1 | 5 | 0 (0) | {"200":5} | 0.5 | 2082.8 | 2793.1 | 2793.1 | 2793.1 | 4.4 | 12.6 | 10.9 |
| Payroll compute | 5 companies at once | 5 | 10 | 0 (0) | {"200":10} | 1.4 | 2869.1 | 4427.8 | 4427.8 | 4427.8 | 5.8 | 20.5 | 7.2 |
| Payroll register | GET /payroll/2026-10/register | 5 | 10 | 0 (0) | {"200":10} | 1.8 | 2791.9 | 3076.8 | 3076.8 | 3076.8 | 4.9 | 18.9 | 5.7 |

**Concurrent check-in, per step at 100 phones (run 4, p50 / p95 ms):** start session 1,030 / 1,042; permissions 868 / 889; reading 1 921 / 941; reading 2 (ready) 663 / 682; photo slot 333 / 429; photo upload 308 / 321; submit 761 / 1,082. All 700 calls succeeded and the database held exactly 100 attendance records (50 and 10 at the lower levels). At 10 phones every step was ≤ 236 ms p95.

**Event-loop stall probe (`/health` every 100 ms; baseline p50 ~2 ms, max < 5 ms):**

| Heavy request running | It took | `/health` max during it, run 4 | run 2 |
|---|---|---|---|
| One attendance XLSX, 90 days, 300 employees | 3.2 s (run 2: 13.3 s) | **553 ms** | **2,340 ms** |
| Monthly statements of all 300 employees (XLSX) | 5.3 s | **1,297 ms** | not measured |
| One attendance CSV, 90 days | 2.0 s (run 2: 5.9 s) | 162 ms | 607 ms |
| One attendance PDF, 30 days (refused 422, over 2,000 rows) | 0.7 s | 307 ms | 496 ms |
| 30 phone sign-ins at once | 3.5 s (run 2: 6.7 s) | 10 ms | 266 ms (and one sign-in answered **503 DATABASE_UNAVAILABLE**) |
| Payroll compute, 300 employees | 0.8 s | 30 ms | 62 ms |

**API restart under load:**

| | Run 4 | Run 2 |
|---|---|---|
| Time from kill to the first successful answer | **13.3 s** | **30.3 s** |
| of which the API's own start (`stack.mjs api-restart`) | 12.5 s | 28.8 s (start-up under load) |
| Client errors | 10 of 3,360 (the requests in flight at the kill) | 10 of 989 |
| Errors after recovery | 0 of 1,770 | 0 of 439 |
| Location readings sent by the phones' queues / acknowledged / stored / distinct | 1,259 / 1,255 / 1,259 / 1,259 | 383 / 379 / 383 / 383 |

No reading was lost or stored twice; the 4 stored but not acknowledged are answers lost at the kill, deduplicated on re-send by `clientEventId`. Idle start-up was measured separately at 11.8–12.2 s (first start of the day: 4.2 s); `import('./src/app.ts')` alone takes 8.3 s under `tsx`, and `import('exceljs')` alone 2.9 s.

## Run-to-run variance (same scripts, same dataset size; p50 / p95 ms)

| Scenario | Run 1 (06:46) | Run 2 (07:06) | Run 3 (07:51, ended early) | Run 4 (08:39, reference) |
|---|---|---|---|---|
| 100 sign-ins at once | 15,648 / 15,673 (1 no-answer) | — | 11,727 / 11,744 | 9,229 / 9,250 |
| 100 check-ins, submit | 1,339 / 2,002 | — | n/a | 761 / 1,082 |
| Dashboard, c=5 | 1,479 / 2,088 | — | 647 / 959 | 774 / 1,393 |
| Dashboard, c=20 | 3,646 / 6,806 | — | 3,664 / 8,923 (6 no-answer) | 2,136 / 2,602 |
| Dashboard, c=50 | 7,343 / 7,620 | — | 6,861 / 8,800 | 5,599 / 6,280 |
| Live map, c=50 | 444 / 677 | — | 467 / 1,090 | 330 / 475 |
| Attendance CSV 90 d, c=1 | 6,124 / 13,326 | 1,759 / 2,106 | — | 1,346 / 2,224 |
| Attendance XLSX 90 d, c=1 | 16,576 / 16,774 | 11,190 / 11,846 | — | 3,212 / 3,506 |
| Attendance XLSX 90 d, c=5 | 37,082 (2 no-answer) | 40,371 / 40,537 | — | 27,734 / 27,880 |
| Monthly statements all, c=10 | — | 72,441 / 73,028 | — | 56,007 / 56,395 |
| Payroll compute, c=5 | — | 5,910 / 8,756 | — | 2,869 / 4,428 |

Notes: run 1's scenarios after ~15 minutes and its restart test are invalid (the test client did not renew expired access tokens: 401s) and are not used. Run 3 stopped after the 30-day reports when a test-client timeout escaped its error handling. The "no-answer" errors of runs 1 and 3 came from the test client itself: it took its CPU samples with a synchronous PowerShell call (once 13.8 s), during which it reused keep-alive sockets the API had already closed; run 4 takes the samples asynchronously and had **no errors in any scenario**. Raw files: `results/perf-run1.json`, `perf-run2.json`, `perf-run4.json`, `logs/run-all-1.log` (run 3).

## Bottlenecks and handoff (proposed fixes; owners: the agents that own the code)

| # | Severity for launch | Bottleneck | Evidence | Proposed fix |
|---|---|---|---|---|
| P1 | HIGH → **fixed for the tested load, open above ~20 uncached at once** (After fixes) | **Dashboard analytics is database-bound and scales with the whole platform's data.** 5 companies × 300 employees saturate at ~6–9 dashboards/s; p50 0.8 s at 5 users, 2.1 s at 20, 5.6 s at 50 (run 4), up to 7.3 s in a busy run | pg_stat_statements, run 4 c=50: `loadWorkRecords` (attendance + `attendance_work` view, `reports/hours.ts`) 200 calls, mean 313 ms; `rosterDayCounts` (`reports/reports.routes.ts`) mean 228 ms. `explain.mjs` (`results/explain-dashboard-work.txt`) on one company, 14 days: **737 ms as the tenant login with row-level security, 340 ms without**; the plan scans `attendance_records_date_idx` for every company's rows in the range (25,337 rows) and filters by company afterwards, estimates 212 rows for 5,011 actual and turns every join into a nested loop with per-row `EXISTS` sub-plans from the RLS policies (108k buffer hits) | (a) an index that starts with the company: e.g. `attendance_records (employee_id, shift_date)` or an `org_id` column with `(org_id, shift_date)` on attendance/sessions; (b) RLS policies as a plain column comparison (`org_id = current_setting('app.org_id')::uuid`) instead of `EXISTS` joins through `users`; (c) short per-company cache (30–60 s) of the dashboard answer; (d) pre-aggregated daily totals for closed days |
| P2 | HIGH → **fixed** (After fixes) | **Heavy exports run on the API's single event loop and stall every other user.** XLSX of 90 days for 300 employees: 3.2–16.6 s alone, 28–40 s each when 5 run at once; all-employee monthly statements (XLSX, 300 sheets): 9.7 s alone, **56–72 s each at 10 at once**, API CPU-bound (44.6 s API CPU for 10) | Stall probe: `/health` waits up to **1.3 s** (statements) and **0.55–2.3 s** (one XLSX) behind a single export; c=10 statements: 10 requests serialized | Generate XLSX/PDF/statements in `worker_threads` or a background job that returns a download link; cap concurrent file exports per process (e.g. 2) with a queue; `lib/export.ts`, `reports/statement.ts`, `reports/report-files.ts` |
| P3 | HIGH (shift change) → **mitigated** (After fixes) | **Sign-in throughput ~7–11 per second per API process.** scrypt N=2¹⁵, r=8, p=3 runs on libuv's 4 threads: 100 phones signing in together wait 9.2–15.6 s (p50). The same pool serves file I/O, so photo storage starved | `lib/password.ts`; run 4: 100 sign-ins 10.5/s, p50 9.2 s, API CPU 35.9 s; API log twice (runs 1 and 4, during the 100-phone sign-in before the check-in wave): `ERROR: Photo storage check failed: Photo storage did not answer within 5 seconds`; run 2: one sign-in answered `503 DATABASE_UNAVAILABLE` during 30 simultaneous sign-ins | `UV_THREADPOOL_SIZE` set to the core count (or more) in production; run more than one API process behind the proxy; a small semaphore around `verifyPassword` so hashing cannot take every pool thread from file I/O; keep tokens long-lived on phones so a shift change is not a sign-in storm (it already refreshes) |
| P4 | MEDIUM → **fixed** (After fixes) | **Monthly report and payroll run one roster query per day.** Monthly report 4.8 s at 5 at once; payroll draft 2.1 s alone, 2.9 s at 5 | pg_stat_statements: monthly report 310 roster calls for 10 requests (= 31 per request, one per day of October), mean 53 ms, plus one work-records query of 1.1 s; payroll 310 roster calls, mean 60 ms, plus 650 ms work query; statements all: 620 roster calls + 2.3 s work query per request | Use the existing range lookup (`rosterDayCounts`, as the dashboard does for past days) in `periodSummary` / `monthlySummary` / `computeMonth` / `buildStatements`; cache a month's result until its data changes |
| P5 | MEDIUM | **Slow cold start.** The API needs 11.8–12.2 s to answer after a start when idle, 28.8 s under load; downtime on restart 13–30 s | `import('./src/app.ts')` 8.3 s under `tsx` (TypeScript compiled at start-up), `exceljs` import 2.9 s, `pdfkit` 0.6 s; restart test above | Ship compiled JavaScript (tsc / esbuild) instead of `tsx`; import `exceljs`, `pdfkit` and the face engine lazily; run two instances for rolling restarts |
| P6 | LOW | Attendance CSV builds every row with sub-queries and converts times per row | `/attendance.csv` 90 days: 1.3–6.1 s for 14.5k rows; its main statement mean 903 ms (c=5); API CPU 0.76 s per export | Join `absence_intervals` and `shift_revisions` once per export instead of per row; reuse one `Intl.DateTimeFormat` per time zone in `wallClock` |
| P7 | LOW | Tenant connection pool is a fixed 15 per process (`db/pool.ts`) | At 50 concurrent dashboards the DB used ~3.4 cores for 15 connections; on this machine the DB CPU was the limit first, so the pool was not shown to be the bottleneck | Make the pool size configurable and size it with the database's cores when P1 is fixed |

**Fine at this scale:** the phone check-in path (100 phones at once: 0 errors, exactly 100 records, every step p95 ≤ 1.1 s), the live map (146 req/s, p95 475 ms at 50 clients), today's overview (138 req/s, p95 463 ms at 50), employee lists of 300 (p50 52 ms; paged 36 ms), restart without data loss or duplicates.

## After fixes (branch `au-perf`, 29 November 2026)

| # | Status | What changed (commits) |
|---|---|---|
| P1 | **Fixed for the load tested** (DB cost per dashboard roughly halved at low load; the cache removes repeated work); open above ~20 concurrent uncached dashboards | Migration 044: `org_id` on `attendance_records` and `tracking_sessions` (copied from the employee by a trigger), `(org_id, shift_date)` indexes, isolation policy `org_id = app_org()` instead of a per-row `EXISTS` into `users`; 5 s per-company/scope/filter cache with shared in-flight computation for the overview (`edc9946`, `3e7beaf`: both tables locked first with a 15 s lock timeout) |
| P2 | **Fixed** (other users wait ≤ 0.1–0.45 s instead of 1–2 s behind one export; at most 2 heavy exports per process) | Export gate (2 at once, 8 queued, `503 EXPORTS_BUSY` + `Retry-After: 30` beyond), Excel/PDF/CSV writers yield every 200/500 rows, statements built 20 people at a time, quadratic statement grouping removed (`83084e5`, `f9b55b3`) |
| P3 | **Mitigated** (one pool thread always free for files and database connections; at a 100-phone burst most phones wait half as long; total sign-ins per second is CPU-bound: unchanged with libuv's default pool, ~1.2–1.7× with `UV_THREADPOOL_SIZE=10` on this laptop) | Hashes limited to thread pool − 1 (3 of libuv's default 4) with a 100-deep, 18 s queue (`503 SIGN_IN_BUSY` + `Retry-After: 5`, never counted as a failed attempt); `UV_THREADPOOL_SIZE` read as the process started (it cannot be set from code: measured), set to 8 by docker-compose, documented for Vercel and systemd; hash parameters unchanged (`409e87b`, `548c35b`, `5229d9c`) |
| P4 | **Fixed** | `rosterRange`: a month's roster in 4 queries (8-day pieces, 4 at once) instead of 31, the same rows (`8e7fe04`, `e6e84ab`) |
| P5–P7 | Not changed | — |

### How it was measured

Same machine as above (Intel i7-1185G7, 15.4 GB, Node 24.11, API under `tsx`, embedded PostgreSQL 18, load generator on
the same laptop), the same harness (`D:\au-e2e-run`, `AU_REPO=D:\au-perf`), on one fresh stack built for this work:
6 synthetic 300-employee companies (one more than run 4: a seed run stopped half-way on a `503 DATABASE_UNAVAILABLE`
during company creation and was re-run) plus the two small workflow companies: **87,161 attendance records, 87,161
sessions, 348,644 location readings, 1,862 users**. The laptop was busy throughout (an Android emulator, browsers,
other agents), so absolute numbers moved by up to 2× between runs. **Every before/after pair below was therefore
measured back-to-back in the same session on the same data**: "before" is the code of `eb200f8` (a temporary checkout)
and, for P1, the database with migration 044 rolled back (`docs/migrations/044_rollback.sql`); "after" is this
branch. Check-in and restart scenarios were not re-run (not touched by these fixes; the check-in wave also cannot be
repeated on the same day's data).

### P1 — dashboard

`EXPLAIN (ANALYZE, BUFFERS)` of the dashboard's slowest statement (`explain.mjs`, `loadWorkRecords`, one company,
the default range + its first week = 21 days, 5,068 rows) as the restricted login, 9 runs each, alternating
rollback / apply on the same database:

| | Before (025 policy) | After (044) |
|---|---|---|
| Plan | users → `attendance_records_employee_date_idx` per employee, the view's second read of each record checked by a per-row `EXISTS` sub-plan | `Bitmap Index Scan on attendance_records_org_date_idx`, `Index Cond: org_id = … AND shift_date …`, 5,068 rows for 5,065 estimated; no sub-plan on attendance or sessions |
| Buffers (shared hit) | 114,303 / 117,319 / 140,392 | 71,208 / 92,289 / 81,734 (74,850 right after the first apply) |
| Execution, median of 9 (three paired rounds) | 328 / 158 / 182 ms | 241 / 111 / 112 ms (78 ms right after the first apply) |

Load test, same session (`perf.mjs dash,reports,lists,payroll`; A = old code on the database without 044, B = this
branch with the cache switched off (`DASHBOARD_CACHE_MS=0`), C = this branch as shipped):

| Dashboard overview, 20 s, 5 companies | A req/s | A p50 / p95 ms | B req/s | B p50 / p95 ms | C (cache on) |
|---|---|---|---|---|---|
| 5 clients | 5.6 | 802 / 1,551 | 11.2 | 411 / 649 | 5,995 answers 200 in 20 s (p50 1.4 ms); the rest were refused 429 by the API's own per-user rate limit |
| 20 clients | 5.7 | 3,425 / 4,061 | 7.1 | 2,931 / 4,277 | 3,952 answers 200 (p50 6.5 ms), rest 429 |
| 50 clients | 6.7 | 6,801 / 8,791 | 6.0 | 9,605 / 10,071 | 1,898 answers 200 (p50 27.5 ms), rest 429 |
| Dashboard 30 d, 1 / 5 at once (p50) | | 894 / 1,175 | | 426 / 708 | |
| Dashboard 90 d, 1 / 5 at once (p50) | | 1,273 / 4,846 | | 694 / 1,668 | |

Reading: uncached, the database work per dashboard is about half (2× throughput and half the latency at 5 clients;
30/90-day dashboards 1.7–2.9× faster), but at 20–50 concurrent uncached dashboards the embedded database on this
laptop is still saturated (B's tables also still held the dead rows of the migration's backfill: the apply before B
ran inside the API start, without the `VACUUM FULL` given to A). The cache answers repeated identical requests (an
open overview refreshes every minute) from memory for 5 s; with it the load test is limited by the per-user rate
limiter, not the database. The cache key holds company, role, supervisor, sites and every filter; it is per process
and never shared between companies (`test/dashboard-cache.test.ts`). Isolation suites green (below).

Migration 044 on this data: 11.6–20.1 s (four applies). **Applied once while the old API was serving, it deadlocked
with a running request and rolled back cleanly**; the migration now locks both tables first with a 15 s lock timeout
(fails cleanly instead of deadlocking; run again). Run it in a quiet hour; at launch the production tables are small.

### P2 — exports and the event loop

`/health` probed every 100 ms while one heavy request runs (`perf.mjs stall`), alternating old and new API, two rounds
each (max wait of `/health`):

| Heavy request | Before (old code) | After |
|---|---|---|
| Attendance XLSX, 90 days, 300 employees | **1,543 / 1,082 ms** (export 8.0 / 6.3 s) | **390 / 441 ms** (export 4.4 / 5.0 s) |
| Monthly statements of all 300 (XLSX, 300 sheets) | **1,066 / 1,176 ms** (4.6 / 4.3 s) | **139 / 299 ms** (3.6 / 5.2 s) |
| Attendance CSV, 90 days | 351 / 471 ms | 207 / 178 ms |
| Attendance PDF, 30 days (refused 422) | 263 / 219 ms | 116 / 110 ms |
| Payroll compute, 300 employees | 83 / 23 ms | 156 / 143 ms (P4's larger result sets; still well under the export stalls) |

In-process measurement (`D:\au-e2e-run\perf-xlsx.mts`, `perf-statements.mts`: longest gap between 10 ms timer ticks,
old vs new code, same session):

| Work | Before | After |
|---|---|---|
| `sendReport` Excel, 14,504 rows × 27 columns, to a stream that never pushes back | 1,163–3,293 ms (6 runs) | 30–227 ms |
| `sendReport` PDF, 2,000 rows | 700–2,675 ms (4 runs) | 206–435 ms |
| 300 statements: build / write the workbook | 595–990 ms / 1,014–2,010 ms | 147–294 ms / 31–187 ms |

Concurrency (A vs B above): 5 attendance XLSX of 90 days at once took p50 40.1 s each before, 16.0 s after (2 run, 3
wait); 10 all-employee statement files at once 58.4 s → 14.2 s (p50; database time 55 → 16 s). Queued exports can wait
longer than before where they used to share the CPU: 10 attendance CSVs of 90 days, 5 at once, p50 8.4 → 12.0 s. Above
2 running + 8 waiting per process, or after 90 s of waiting, an export gets `503 EXPORTS_BUSY` with `Retry-After: 30`
(`test/busy-routes.test.ts`); JSON report screens are never queued.

### P3 — sign-in bursts

**Setting `UV_THREADPOOL_SIZE` from code does not work** (measured on this Node 24, Windows): with six long hashes
running, a file `stat` (also a pool task) waited 393–589 ms when the first line of the program set the variable to 10,
and 0 ms when it was in the environment before start. Node creates the pool while loading the code. So it must be set
where the process starts: docker-compose (now `UV_THREADPOOL_SIZE: ${UV_THREADPOOL_SIZE:-8}`), a systemd `Environment=`,
or the Vercel project's variables; `.env` loaded by the API itself is too late. `lib/threadpool.ts` (first import of
every entry point) records the value the process really started with, and the hashing limit is that pool − 1 (one
thread always free for file I/O and the DNS look-ups of new database connections — the likely cause of run 2's
`503 DATABASE_UNAVAILABLE`, a connection that waited past its 5 s limit; during the dataset seed of this session one
more such 503 happened on the old code, cause not isolated).

A second fresh stack (5 × 300 employees, 72,499 records, the run-4 shape), old code vs this branch, alternating:

| 100 phones signing in at once | sign-ins/s | p50 ms | p99 ms | errors |
|---|---|---|---|---|
| Old code, libuv default 4 threads (4 hashes at once), 4 rounds | 11.6 / 17.0 / 10.0 / 16.0 | 8,505 / 5,682 / 9,675 / 6,108 | 8,518 / 5,731 / 10,019 / 6,171 | 0 |
| This branch, default 4 threads → 3 hashes at once (as shipped), 2 rounds | 12.4 / 11.8 | 4,418 / 4,094 | 8,050 / 8,434 | 0 |
| This branch, `UV_THREADPOOL_SIZE=10` → 8 hashes at once (measured with pool − 2, before the default became pool − 1), 2 rounds | 20.1 / 11.0 | 2,643 / 5,565 | 4,919 / 9,083 | 0 |
| (pool − 2 = 2 hashes on the default pool, rejected: 2 rounds) | 8.4 / 6.4 | 6,880 / 8,945 | 11,829 / 15,510 | 0 |

`/health` during 30 simultaneous sign-ins stayed short in every configuration (old 14.2 / 45.2 ms; with 10 threads
6.9 / 8.5 ms). A standalone scrypt benchmark (`N=2^15, r=8, p=3`, 24 hashes) gave 4.4–4.7 hashes/s at 2 at once,
6.6–8.1 at 3–4 and 10.1–12.3 at 6–8 on this 4-core / 8-thread CPU: hashing is CPU-bound, more threads help only up to
the CPUs the process gets. The queue serves sign-ins in arrival order, so at a burst most phones are answered about
twice as early as before; the last ones about as late as before. On the first stack (busier machine), a run with the
earlier 18 s limit and 8 hashes on what was in fact a 4-thread pool answered 4 of 100 with `503 SIGN_IN_BUSY`
(the phone's own timeout is 20 s); none of the runs above had errors.

**Vercel:** each function instance has its own pool and its own limits, and Vercel adds instances under load, so a
shift change is spread over several instances, each hashing about as fast as its CPU share allows (on a 1-vCPU
instance, more than 2–3 hashes at once do not add throughput, so the default pool is right there). Each instance
also has its own database pools, so connections multiply with instances (P7).
### P4 — monthly report, payroll, statements

A vs B above (same session, database time from Windows CPU of PostgreSQL; roster statements from
`pg_stat_statements`):

| | Before | After |
|---|---|---|
| Roster statements per monthly report | 31 (one per day, 4 at once) | 4 (8-day pieces, 4 at once) |
| Monthly report, 5 at once: p50 / DB CPU | 5,296 ms / 35.5 s | 1,517 ms / 8.4 s |
| Monthly CSV, 5 at once | 5,185 ms / 32.9 s | 1,735 ms / 7.8 s |
| Payroll compute, 1 / 5 at once (p50) | 1,953 / 5,887 ms | 739 / 1,648 ms |
| Payroll register, 5 at once | 5,810 ms | 1,813 ms |
| All-employee statements, 1 at once | 9,932 ms (DB 69 s for 10) | 4,026 ms (DB 21 s) |

The first version (one statement per month, with worked time and absences joined in the outer query) was **slower**:
monthly report 21 s at 5 at once, because the planner paired the extra sets by nested loops over CTE scans; the
shipped version joins only two materialized sets, and splits a month into 4 pieces run 4 at once (a single
statement had made payroll compute 1.8 s instead of 0.6 s at one at a time). On real data, the range lookup gave
exactly the per-day rows (8,100 rows, a whole month, three runs), and `test/report-speed.test.ts` compares every
column for eight filter and scope cases.

### Tests

- New: `migration-044` (4: trigger on both logins, cross-company refusals with 42501, plan without sub-plans, rollback /
  apply / backfill), `dashboard-cache` (4), `busy` (5), `busy-routes` (2: 503 `SIGN_IN_BUSY` / `EXPORTS_BUSY` with
  Retry-After, no failed-attempt count, JSON not queued, queued export runs, slots returned), `threadpool` (3);
  `report-speed` extended (rosterRange: every column of every row equal to the per-day roster, eight filter/scope cases).
- Isolation, tenant and permission suites with the migration-rollback chain (`isolation`, `audit-tenant-*`,
  `audit-permission-matrix`, `migration-rollback-chain`, `penetration`, `tenancy`, `roles`): 10 files, **142 passed,
  1 todo**.
- Full API suite (`npx vitest run` in `apps/api`), final: **80 files (79 passed, 1 skipped), 1,191 tests: 1,179 passed,
  11 skipped, 1 todo, 0 failed** (278.5 s). An earlier full run on the loaded laptop had 11 failures: 10 were
  `connect EADDRINUSE` (Windows ran out of client ports) in `audit-auth-hardening`, `audit-tenant-cross` and
  `penetration`, and 1 the new cache test's 50 ms time-to-live; those four files then passed alone (74 passed) and the
  cache test was given a 1 s time-to-live.
- Harness additions (outside the repository, `D:\au-e2e-run`): `stack.mjs` passes `UV_THREADPOOL_SIZE`,
  `DASHBOARD_CACHE_MS`, `EXPORT_CONCURRENCY`, `PASSWORD_HASH_CONCURRENCY` to the API when set; `perf-xlsx.mts`,
  `perf-statements.mts(.mjs)`, `perf-roster-range.mts(.mjs)` (in-process timings and stalls, `REPO=` chooses the code).
### Remaining risks

- Uncached dashboards above ~20 at once still saturate a small database; Neon's compute size is the lever (several
  Vercel instances do not add database capacity). The 5 s cache only helps identical requests on the same instance.
- 044 rewrites both tables and holds an exclusive lock on them while it runs (11.6–20.1 s here); run in a quiet hour.
- Sign-in throughput is CPU-bound (10–20/s per process on this laptop). A queued sign-in whose phone already gave up is
  still hashed; a burst much larger than ~18 s of hashing on one instance gets `503 SIGN_IN_BUSY` for the rest.
- `UV_THREADPOOL_SIZE` is only effective in the start environment; `npm start` outside docker with it only in `.env`
  keeps libuv's 4 (the gate then hashes 3 at once, which is safe).
- Export queueing raises the wait of the 3rd and later simultaneous export (fair, but slower for them); the limits are
  per process. PDF building and the Excel workbook's final commit still block the loop for up to ~0.4 s.
- Not re-measured: phone check-in wave, live map and today's overview (their after-runs were swamped by 429s once the
  cached dashboard answered at rate-limiter speed), API restart.

## Rerun

```
node D:\au-e2e-run\run-all.mjs --phases stack,perf          # fresh stack, dataset, load tests, SUMMARY.md, stack stopped
node D:\au-e2e-run\run-all.mjs                              # the whole audit suite (API tests, Phase 9, 10, 11)
node D:\au-e2e-run\perf.mjs dash,reports                    # selected scenarios on a running stack (login, checkin, dash, reports, lists, payroll, stall, restart)
```

`PERF_COMPANIES`, `PERF_EMPLOYEES`, `PERF_DAYS` change the dataset (default 5, 300, 60). Results: `D:\au-e2e-run\results\perf-latest.json` and `SUMMARY.md`. For comparable numbers, run on an otherwise idle machine and compare with run 4.
