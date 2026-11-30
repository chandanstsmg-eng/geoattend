# Platform Admin redesign — report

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
