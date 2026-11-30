# Platform Admin redesign — report

API READY 2026-11-30 10:14 IST: `/api/v1/platform/insights/{revenue,growth,subscriptions,payments,activity,health}` answer on http://localhost:4741 with sample data (docs/platform-dash/sample-data/seed.mjs, disposable D:\pd stack only). Platform admin `platform@timesync.test` (created with `npm run platform:admin -- create`); password only in D:\pd\data\platform-admin.txt (gitignored). Shapes as shipped: BRIEF.md. Sample history is one day long (invoices/payments are stamped with the current time), so earlier chart buckets are null/0. Tests: platform-insights 11, permission matrix 15, isolation 33.

API2 READY 10:14: search, notifications, preferences, exports

## Notifications and search (shell2)

Refined the shell's `components/platform-shell/notifications.tsx` and `command-palette.tsx` (both mounted in the
header); pure helpers in `apps/admin/lib/platform-shell-search.ts` with node:test tests (`platform-shell-search.test.ts`).

- **Notification centre** (bell): unread badge (animated on change) from `GET /notifications`, polled every 60 s;
  panel grouped Today / Yesterday / Earlier (IST), newest first, icon per kind (failed payment, renewal, expired,
  suspended, overdue invoice, job/e-mail), tone by severity, company, relative time, unread dot, action link;
  All/Unread filter; click or "Mark read" marks one, "Mark all as read" marks all (`POST /notifications/read`),
  both **optimistic** on the cached answer and rolled back if the API refuses. Loading skeleton, empty, error + retry.
- **Command palette**: trigger "Search companies, invoices… Ctrl K"; opens with Ctrl/⌘+K or "/" (not while typing in a
  field); debounced 250 ms `GET /search` from 2 letters, grouped Companies / Administrators / Subscriptions / Invoices
  with matched text highlighted (case/accent-insensitive); quick actions (create company, view companies, manage
  subscriptions, ending soon, expired, overdue invoices, audit log) + every section (Overview … Account); recent
  searches per platform admin in localStorage (try/catch, saved when a record is opened, clearable); arrows /
  PageUp/Down / Enter / Esc, Radix focus trap, combobox + listbox + groups, polite status line; full screen with
  Cancel at < 640 px.
- **Data**: only the API's answers — nothing invented. A 404 from an older API shows "not available yet".
- **Verified** (headless Edge, 1440 and 390 px, real API): 7 real notifications grouped, mark-one 7 → 6, "pinn"
  → 3 records in 3 groups with highlights, Enter opened the company and saved the recent search, palette full screen
  on 390 px, no horizontal overflow, no 4xx/5xx. Screens: `screens/shell2-*.png`.
- **For the shell agent** (not my files): React warns "Cannot update a component while rendering a different
  component" from `LastRefresh` in header.tsx (its query-cache subscription calls setState during other components'
  renders — defer it, e.g. `queueMicrotask`); `npm test` has 1 failing a11y test, "the platform console logo link
  is named by its visible text" (sidebar).

## Dashboard widgets (dash2)

Built (each a default export with no props, reading `usePlatformRange()` and fetching with react-query; mounted by `overview.tsx`):
- `components/platform-dash/finance/` — Financial command centre from `GET /insights/payments?range=`: status distribution (successful / pending / failed / refunded, each with its own icon **and** bar texture), the 10 latest payments (company → billing tab, method, invoice no., relative + IST time, refunded part, status chip), outstanding balance + overdue link (`/platform/billing?view=overdue`), invoices issued / paid / overdue with the paid share, renewal forecast for 3 months (`scheduledPaise`, `instalments`), and the API's notes. The status counts are not summed into a total or shares, because a partly refunded payment counts as both successful and refunded (API note).
- `components/platform-dash/health/` — `GET /insights/health`, refetched every 60 s: API (with uptime), database round trip, background jobs (ones needing attention always listed, the rest behind a toggle), e-mail (dev outbox shows as informational "Not sending (outbox)"), payments gateway (anything other than live shows as informational "<mode> mode"), last backup. Null or missing values read "Not checked" in grey. A line is green only when the API reported it ok.
- `components/platform-dash/activity/` — vertical timeline from `GET /insights/activity`: the first page is polled every 30 s and older pages load with "Load more" by cursor. Events are grouped by IST day, with an icon per kind family, company link, actor, relative + absolute time, and a status chip (no chip for info / muted). Items that arrive with a poll fade in. Nothing is simulated.
- `components/platform-dash/renewals/` — `renewals` from the same payments query (same key, so one request): quick filters All / ≤ 7 days / Grace / Expired / Suspended with counts, a coloured attention bar plus an icon and words per row, edition, console status chip, renewal date, days remaining, payment state (Overdue / Due + amount / Nothing due / No plan), auto-renew, and Manage → `/platform/companies/:id?tab=billing`. Shown as a table from 768 px and as stacked rows below that.

Verified in headless Edge at 1440 / 1024 / 768 / 390 px (screens `screens/dash2-*.png`): no horizontal overflow, no console errors, no 4xx/5xx. Every figure on screen matched the API answers captured in the same run: 4 / 0 / 2 / 1 payments, outstanding ₹7,497, 1 overdue invoice ₹2,499, invoices 7 / 4 / 1, forecast ₹4,998 / ₹24,998 / ₹24,998, and 6 renewals. `tsc -p apps/admin` is clean.
Notes for `api`: `/insights/payments` returned a 500 once around 10:10 and was fine from the next run on. The health answer sends `api: { ok, uptimeSeconds }`, and the payments answer sends `company` as a string and forecast as `{ month, instalments, scheduledPaise }`. The widgets handle these shapes; the shared type in lib/platform-insights.ts does not yet describe them.

## Dashboard (dash)

**Built.** `/platform` is now a command centre (`components/platform-dash/overview.tsx`, page.tsx only composes it) in the brief's §22 order, with dash2's finance, health, activity and renewals widgets mounted in it.
- **Executive overview** (`kpis.tsx`). A dark MRR panel with ARR, payments received this month and all time, and money collected in the selected range. Beside it, a compact companies-and-people block: total, active, trial, suspended (with the read-only count), expired, total users, active users and need attention. Below are four financial alerts (outstanding, overdue invoices, failed payments, upcoming renewals), each with an icon and a word for its level, so colour is not the only signal. Upcoming renewals lists names, dates and an auto-renew / by-hand badge. Numbers count up only on the first load. Everything the old overview showed is still here: the "figures as of" line with the GST note, the need-attention count and list, the grace-days note, active employees and supervisors, and the per-edition counts.
- **Revenue** (`revenue.tsx`). A smooth area chart for received money, plus lines for invoiced, MRR (dashed) and outstanding, all on one INR axis. Lines draw in progressively, and the drawing replays when the range changes. A crosshair tooltip shows each value in full INR and also works with the arrow keys. Legend buttons toggle series, but at least one always stays on. A table view is available. When there is no history, an empty state explains why. When only one period has records, a note says when records start. The API's notes are shown under the chart.
- **Subscription health** (`subscriptions.tsx`). An animated donut of Active / Trial / Ending soon / Grace / Expired / Suspended. Hovering or focusing a legend row highlights its segment; clicking a row opens `/platform/companies?status=…`. Percentages always add up to 100. A health summary is computed only from the counts, and the needs-attention list sits beside it.
- **Growth** (`growth.tsx`). Four small charts: new companies (bars), active companies, employees and supervisors (toggleable), and active users. Nulls are drawn as gaps and the API's notes are shown.
- **Editions** (`editions.tsx`). Horizontal bars with count and % for each edition, linking to `/platform/companies?edition=CODE`. The companies page now reads `?edition=` (minimal change).
- **Customise**: drag a section by its handle, or focus the handle and use ↑/↓; up/down buttons and show/hide are also available. Reset, Save and Cancel are provided. The layout is saved through `GET/PUT /preferences/dashboard`, and `normalisePrefs` restores widgets that are missing or unknown.
- **Export menu**: the 4 `/exports/*.csv` downloads with the current range, using the platform session (it refreshes the session once on a 401).
- Shared code: `lib/platform-insights.ts` holds the typed client and pure helpers, with tests in `lib/platform-insights.test.ts` (20 tests: INR ticks, bucket labels, monotone paths with gaps, donut arcs and percentages, preference ordering, renewal filters, payment tones, health tri-state, query keys). Chart primitives are in `charts/trend-chart.tsx` and `charts/small.tsx` (hand-written SVG). Motion is in `dash.module.css`: staggered entrance, line drawing, donut sweep, bar growth and shimmer skeletons, all switched off under `prefers-reduced-motion`. Widgets below the first two mount on IntersectionObserver. There is one react-query key per endpoint and range, with a 60 s staleTime.
- Chart colours (blue, cyan-500, violet, amber-600) passed the dataviz palette validator: lightness, chroma, CVD ΔE and ≥3:1 on white.

**Data honesty.** No deltas or "vs last period" figures are shown, because the API sends no comparison period. Sparklines appear only when the range's real series has at least two points. A field the API returns as null is drawn as a gap or "not known", never as 0.

**Checks (30 Nov, dev stack, Edge headless, one session).**
- `tsc` is clean and admin `npm test` passes (193 tests).
- 1440/1024/768/390 px: no horizontal overflow, and no 4xx/5xx or page errors from the overview (`screens/dash-*.png`).
- On-screen numbers match the API: MRR ₹39,995, 12 companies, and the donut counts 5/1/2/1/2/1.
- Switching to 12M sends `range=12m` and shows monthly buckets.
- Series toggle, tooltip and table view (one row per bucket) all work.
- Clicking a donut legend row goes to `?status=EXPIRED`, and clicking an edition goes to `?edition=STARTER` with the filter applied.
- All 4 CSV exports downloaded.
- Customise: saving round-trips to the API and survives a reload (hidden widget gone, new order applied), and reset restores the default.
- Activity "load more" went from 15 to 30 items.
- A custom range with no data (Jan–Mar 2024) shows the revenue and growth empty states.

**For other owners (not changed by dash).**
- (a) `healthLevel()` in `lib/platform-shell.ts` only accepts `api === 'ok' | true`. The API sends `{ ok: true, uptimeSeconds }`, so the header always says "Status not verified".
- (b) Opening `/platform?range=custom&from=…&to=…` directly loaded the 30D range in my test; the URL range was not applied. Choosing the range in the picker works.
- (c) React logs "Cannot update a component while rendering a different component" from the shell's `LastRefresh` on every page.

## Shell (agent `shell`)

**Built.**
- **Design tokens** (`app/globals.css`). These are the `ps-*` utilities: ink #0B1929/#10243A, blue #2563EB, cyan #22B8CF, canvas #F5F7FA, hairlines #E4E9F0, and muted #637389, which replaces #718096 because that one is only 4.0:1 on white. There are also layered shadows, an `ease-ps` easing, and the motion classes `ps-rise`, `ps-drop`, `ps-drawer`, `ps-pulse` and `ps-badge`. The layout sets `<html data-surface="platform">`, and the existing theme variables (navy, primary, accent, gray, teal, canvas, card shadow) are redefined only under that attribute. As a result the other platform pages, including their portalled dialogs and menus, take on the new palette without markup changes, and the company dashboard is unchanged. The other pages also get a light visual pass through scoped CSS: page titles, panel hairlines and radius. No page files were edited.
- **Frame** (`components/platform-shell/shell.tsx`). A dark ink sidebar beside a light content sheet with rounded corners, a skip link, and a short page entrance on every navigation.
- **Sidebar** (`sidebar.tsx`, `nav.ts`).
  - Logo with a PLATFORM tag. The link is named by its visible text, as the a11y test requires.
  - All 9 routes, grouped as Operate, Configure and You, with lucide icons.
  - One active marker that slides between items (measured), with a cyan edge.
  - Collapse to 72 px, remembered in localStorage. Tooltips show on hover or focus while collapsed.
  - Admin avatar, name, e-mail and sign out at the bottom.
  - Below 1024 px the sidebar becomes a Radix drawer, which traps focus.
- **Header** (`header.tsx`).
  - Greeting by the hour in India plus the admin's first name, and the full IST date.
  - Health dot and popover (`health.tsx`). It reads `GET /insights/health` (api.ok, the overall `status`, database, jobs, e-mail incl. `sendsMail`, backup) every 60 s. It is green only when the API's own verdict is ok. Unverified is grey, warn is amber, fail is red. On the dev stack it correctly shows amber "Needs attention", because the outbox is not sending and there is no proven backup.
  - "Updated x min ago" is the newest `dataUpdatedAt` of the platform queries on screen; clicking it refetches them all.
  - The range selector shows only on the overview: inline from 1536 px, in a second header row below that. Presets are 7D/30D/90D/6M/12M plus a custom from/to popover, validated to real dates, start ≤ end and at most 3 years.
  - Search/palette trigger and bell (both now refined by shell2), the "New company" button, and a profile menu (account, audit log, sign out).
- **Range contract** (`range-context.tsx`). `usePlatformRange()` returns `{ range, from, to, setRange, query, label }`. The first state reads the URL first, then localStorage, then the 30d default. On `/platform` the choice is mirrored into the URL with replaceState.
- Pure helpers are in `lib/platform-shell.ts`, with tests in `lib/platform-shell.test.ts`: range parsing and URL round-trip, IST greeting, relative time, the health level, notification and search normalisers, and console-only links.
- The must-change-password and required two-step flows in the layout are unchanged.

**Data.** Nothing in the shell is invented. The health dot, notification count, search results and refresh time all come from the API. Missing values show as "not verified" or "not reported", never as ok.

**Checks (30 Nov).**
- `tsc` is clean for apps/admin, and `npm test -w @geoattend/admin` passes (193 tests).
- Edge headless across all 10 platform routes at 1440, 1024, 768 and 390 px: no horizontal overflow, no console errors and no 4xx/5xx.
- Also exercised: Ctrl+K palette, notifications, health popover, collapsed sidebar with a tooltip, profile menu and the 390 px drawer.
- `/platform?range=custom&from=2026-01-01&to=2026-03-31` loads that range, and revenue is requested with `from=…&to=…`.
- Screenshots are in `screens/shell-*.png`.

**Credentials.** The first sign-in used up the temporary password. The current one is in `D:\pd\data\platform-admin.txt`.

**Left.** The Next dev-tools "N" badge overlaps the sidebar's sign-out button in dev only; production builds do not show it.
