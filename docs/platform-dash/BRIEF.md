# Platform Admin redesign — shared brief (30 Nov 2026)

Worktree `D:\pd`, branch `platform-dash` (from ts-landing @ 64cadab). Three agents work in this ONE worktree at the
same time, each owning different files. Commit only your own paths: `git add <paths> && git commit -m ... -- <paths>`.
Never `git add -A`, never `git stash`, never reset/checkout files you do not own. If `index.lock` exists, wait and retry.

The user's full brief (22 sections) is in docs/platform-dash/USER-BRIEF.md. Non-negotiables from it:
- No fabricated numbers, trends, percentages or events. Every figure comes from the database. Not enough history →
  an informative empty state. A green "healthy" only after a real check.
- Keep every existing route, feature, API contract, auth and access rule. Platform admins have one role (all platform
  admins see everything platform-wide); company admins and anonymous users must get 401/403 on every new endpoint.
- No new heavy dependencies. Charts stay hand-written SVG (extend `apps/admin/components/charts.tsx` style or new
  files). Animations with CSS (+ tiny hooks), honouring `prefers-reduced-motion`. lucide-react icons are available.
- Next.js 16 in apps/admin: read `apps/admin/AGENTS.md` and node_modules/next/dist/docs before using unfamiliar APIs.
  node_modules are junctions → run admin with `next dev --webpack`.

## Machine limits (the PC crashed from memory before — obey)
- ONE shared dev stack: API http://localhost:4741 (D:\pd\.env, own Postgres on 54741, data in D:\pd\data),
  dashboard http://localhost:3741. Only the `api` agent starts/restarts the API; only the `shell` agent starts the
  dashboard (`cd apps/admin && npx next dev --webpack --port 3741`). Others reuse them; never start a second copy.
- vitest: only the `api` agent, only targeted files (`npx vitest run test/<file> --maxWorkers=2`), never the full suite.
- Headless browser checks: playwright-core with `channel: 'msedge'`, one browser at a time, close it after.
- Sign in as the platform admin from D:\pd\.env (the API seeds it; see apps/api for PLATFORM_ADMIN_* or the seed) —
  find the credentials in .env / seed code, never print passwords in reports.

## API contract (owner: `api` agent) — all under `/api/v1/platform`, platform-admin access only
Money is integer paise; dates ISO; times IST for bucketing. `range` = `7d|30d|90d|6m|12m` or `from`+`to` (YYYY-MM-DD,
max 3 years). Each answer has `generatedAt`.

- `GET /insights/revenue?range=` → `{ bucket: 'day'|'week'|'month', series: [{ period, collectedPaise,
  invoicedPaise, mrrPaise, outstandingPaise }], totals: {...}, hasHistory: boolean }` — collected = verified
  payments minus refunds in the bucket; invoiced = invoices issued; mrr = MRR at bucket end from subscriptions as
  they were then (if not reconstructible honestly, return null for that field and say so in `notes`);
  outstanding = unpaid issued invoice balance at bucket end.
- `GET /insights/growth?range=` → series of `{ period, newCompanies, activeCompanies, employees, supervisors,
  activeUsers }` from created_at / deactivation / last_login data that really exists; fields that cannot be
  reconstructed historically are null + `notes`.
- `GET /insights/subscriptions` → counts `{ active, trial, endingSoon, grace, expired, suspended, total }` using the
  SAME rules as lib/platform-status (admin) / the companies list API, plus `byEdition: [{ code, name, count }]`.
- `GET /insights/payments?range=` → status distribution `{ successful, pending, failed, refunded }` (count + paise),
  `recent: [...]` (last 10 payments: company, amount, status, method, at), `invoices: { issued, paid, overdue,
  outstandingPaise }`, `renewals: [{ orgId, name, edition, status, endsOn, daysLeft, paymentStatus, autoRenew }]`
  (next 60 days + those in grace/expired), forecast = sum of instalments/renewals actually scheduled per month for
  the next 3 months.
- `GET /insights/activity?cursor=&limit=` → timeline from platform_audit_logs + company sign-up / payment / billing
  events that are really recorded (`{ id, at, kind, title, companyId, companyName, actor, status }`), keyset
  pagination, newest first. Polled by the UI every 30 s (no fake real-time).
- `GET /insights/health` → `{ api: ok, database: { ok, latencyMs }, jobs: [{ name, lastRunAt, lastStatus,
  overdue }], email: { provider, configured, lastSentAt, failures24h }, payments: { gateway, mode }, backup:
  { lastAt, ageHours } | null }` — every value from a real check or record; unknown = null, never "ok".

**As shipped by `api` (30 Nov, commit after ecb8030) — additions only, nothing above removed:**
- Range answers (revenue, growth, payments) also carry `range, from, to, bucket, generatedAt, notes: string[]`.
  Default range 30d; custom `to` is clamped to today; buckets: 7d/30d day, 90d week, 6m/12m month; custom ≤ 62 days
  day, ≤ 200 week, else month. Bad input → 400 (`BAD_RANGE` / `VALIDATION_FAILED`).
- revenue: series items `{ period, periodEnd, collectedPaise, invoicedPaise, mrrPaise, outstandingPaise }` — every
  field **null before the first billing record** (not 0). `totals: { collectedPaise, invoicedPaise, mrrPaise,
  arrPaise, outstandingPaise }` (mrr/arr = today, the billing dashboard's rule), `hasHistory`, `historyStartsAt`.
- growth: items add `periodEnd`; `supervisors` null except the current bucket; `activeUsers` null for buckets that
  start before the session-retention horizon (~37 days). `totals: { newCompanies }`, `hasHistory`.
- subscriptions: `byEdition: [{ code, name, count, isActive }]`, `notes`.
- payments: `status: { successful|pending|failed|refunded: { count, paise } }`; `recent: [{ id, companyId, company,
  invoiceNumber, amountPaise, refundedPaise, status, method, gateway, at, href }]`; `invoices: { issued, paid, overdue,
  overduePaise, outstandingPaise }`; `renewals: [{ orgId, name, edition: { code, name }, status (ConsoleStatus),
  endsOn, daysLeft, paymentStatus: 'OVERDUE'|'DUE'|'CLEAR'|'NO_PLAN', amountDuePaise, autoRenew: boolean|null, href }]`;
  `forecast: [{ month: 'YYYY-MM', instalments, scheduledPaise }]` (3 months, scheduled instalments excl. GST).
- activity: `?cursor=&limit=` (1–100, default 30) → `{ items: [{ id, at, kind, title, companyId, companyName, actor,
  status, action }], nextCursor: string|null }`. kind ∈ company_created, company_signup, subscription_activated,
  renewed, suspended, reactivated, cancelled, expired, payment_received, payment_failed, refund, invoice_issued,
  credit_note, admin_action, security. status ∈ info, success, warning, danger, pending, muted.
- health: `{ status: 'ok'|'warn'|'fail'|'unknown', api: { ok, uptimeSeconds }, database: { ok, latencyMs },
  jobs: [{ name, lastRunAt, lastOkAt, lastStatus, consecutiveFailures, overdue, lastError }], email: { provider,
  configured, sendsMail, lastSentAt, failures24h, queued }, payments: { gateway: 'MOCK'|'RAZORPAY'|null, mode:
  'mock'|'test'|'live'|'unconfigured'|'off' }, backup: { lastAt, ageHours, name, result, monitored, maxAgeHours } | null,
  checkedAt, generatedAt, notes }`. `status` is `warn` while e-mail only goes to the dev outbox (`sendsMail: false`).
- A 500/502 seen once from the dashboard proxy = the API restarting (tsx watch reloads on every apps/api edit, ~7 s
  down); no 500 is in D:\pd-api.log. The UI should treat a failed poll as "unknown", not red.
- `GET /search?q=` (min 2 chars, max 20 results, rate-limited) → `{ companies, admins (company owners/admins: name,
  email masked? no — platform admins may see them, as the companies page already shows owners), invoices (by
  number), subscriptions }`, each with an `href` to the existing console page.
- `GET /notifications` → derived from real data: failed payments (7d), renewals ≤7 days, expired, suspended,
  overdue invoices, failing jobs/email. Stable ids (e.g. `failed_payment:<id>`), `readAt` per admin.
  `POST /notifications/read` `{ ids: string[] }` and `{ all: true }`.
- `GET/PUT /preferences/dashboard` → `{ order: string[], hidden: string[] }` per platform admin (validated
  against the known widget ids: kpis, revenue, subscriptions, growth, finance, health, activity, renewals,
  editions).
- `GET /exports/{companies|subscriptions|payments|overdue}.csv?range=` — CSV, IST dates, INR with 2 decimals,
  formula-injection safe (reuse the existing CSV helper), audited in platform_audit_logs.

Migration **055** (`apps/api/src/db/migrations/055_platform_admin_prefs.sql`, owner `api`): one table for
dashboard prefs + notification read marks per platform admin (no other tables). Follow 032/051 conventions.

## UI ownership
- `shell` agent: `apps/admin/app/platform/(console)/layout.tsx`, `apps/admin/components/platform-shell/**`,
  design tokens (add platform tokens to the global CSS without changing the company dashboard's look), sidebar,
  header (greeting, date, health dot, last refresh, date-range selector stored in a context the overview reads,
  notification centre, search / command palette Ctrl+K, quick "New company", profile menu + sign out), mobile nav.
  Also a light visual pass on the other platform pages' headers so they fit the new shell (no behaviour changes).
- `dash` agent: `apps/admin/app/platform/(console)/page.tsx`, `apps/admin/components/platform-dash/**`,
  `apps/admin/lib/platform-insights.ts` (typed client for the contract above). Widgets: executive KPIs (varied
  treatments, count-up), revenue centrepiece (area/line, series toggles, tooltips, ranges + custom), subscription
  donut + health summary, growth, financial command centre, platform health, activity timeline, renewals,
  editions (click → /platform/companies?edition=CODE — add that filter to the companies page if missing, minimal),
  customise (reorder/hide/reset via preferences API), CSV export menu.
- Shared contract between shell and dash: `apps/admin/components/platform-shell/range-context.tsx` exports
  `usePlatformRange(): { range, from, to, setRange }` — shell owns it, write it FIRST so dash can import it.

## Done means
tsc clean (api + admin), admin `npm test` passes, api tests for every new endpoint (access 401/403, empty DB,
populated DB, CSV injection), browser check at 1440, 1024, 768 and 390 px with no console errors and no 4xx/5xx,
screenshots in docs/platform-dash/screens/. Each agent writes a short section in docs/platform-dash/REPORT.md
(what was built, what data is real, what is empty and why, anything left).
