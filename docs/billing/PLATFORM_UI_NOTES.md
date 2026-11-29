# Platform console — billing screens (phase 17, platform-ui)

Branch `bl-ui` (D:\bl-ui). Owner: platform-ui. Built against `API-CONTRACT-CORE.md` (bl-core), `API-CONTRACT-PAYMENTS.md`
(bl-pay) and `API-CONTRACT-MAIL.md` (bl-mail), first versions of 2026-11-29. Every path and response shape the screens use
is in one file, `apps/admin/lib/platform-billing-api.ts`, so a contract change is a change there.

## Screens

| Where | What |
|---|---|
| `/platform` (Overview) | 14 KPI tiles from `GET /billing/dashboard`: total / active / trial / suspended companies, expired subscriptions, total and active users, MRR, ARR (compact ₹ with exact value on hover; excl. GST), payments received (this month + all time), outstanding (₹ + unpaid invoices), overdue invoices (₹, companies), upcoming renewals, failed payments (30 days). Tiles link to the filtered lists. Plans renewing in 30 days listed below. Existing overview cards kept. |
| `/platform/plans` | List (sorted by order, then name; deactivated hidden behind a toggle) with price for the term, instalment split (“12 × ₹2,000”), per-month value, edition + limits, GST % + SAC (“SAC not set”), grace (or platform default), companies on it. Create / edit dialog with every `PlanInput` field (code fixed after creation, trial days for TRIAL plans, own modules vs the edition’s, renewal advance days, sort order). Deactivate with a confirm dialog; offer again. No prices are built in. |
| `/platform/companies` | New columns “Plan and billing” (plan, subscription status, read-only, next due) and “Outstanding” (with overdue ₹ and since when) from `GET /billing/companies`; new “Any billing” filter: paid up, payment due, overdue, read-only (unpaid), no plan (also `?billing=overdue` in the URL). |
| `/platform/companies/:id` → **Billing** tab (`?tab=billing`) | Subscription card: status, plan, start/end, frequency, grace days, list price, discount + reason, value (excl. GST), paid so far (n of m instalments), remaining, pending on invoices, overdue, next payment, credit held, employees against limit, account status, buyer details. Actions: **Assign / change plan** (plan, start, end from term, billing frequency limited to ones that divide the term, grace days, discount + reason, apply edition/limits toggle, over-limit warning) — a discount always goes through a **confirm step**; **Renew** (plan for next term, optional discount with confirm); **Extend** (days or until a date, reason); **Suspend / Reactivate** (reason); **Cancel subscription** (reason, optional end); **Recalculate** (sync). Instalment schedule table (**Month, Amount, Status**, due text, reminders sent, invoice number/unpaid) with **Invoice now** (confirm) and **Waive…** (reason). Invoices table with GST breakdown or “No GST”, outstanding, status/overdue, **PDF** download, **Void…** (credit note, optional re-issue). Receipts with PDF. **Record bank transfer** (invoice, method, amount ≤ outstanding, UTR/cheque no., received on ≤ today, proof note). Payments (gateway + manual, refunds per payment) with **Refund…** (amount ≤ refundable, reason, confirm). Money history (ledger) and billing audit trail. |
| `/platform/settings` → Billing | **Payment reminders**: on/off, offsets editor (“-7, -3, -1, 0, +1, +3, +7”, parsed/sorted/deduplicated, shown as chips “7 days before … 7 days after”), notify platform admins. **Seller billing profile**: all 13 fields, empty by default, with the warning “No GSTIN is set: invoices will not show GST until a GSTIN is set here”, the list of missing fields from the API, and GSTIN checks (format, check character, state code and PAN must match). **Invoice numbers**: invoice / credit note / receipt prefixes with a live preview (`TS/2627/000001`), the API’s rules (≤ 4 chars, distinct), issue-advance days. |
| `/platform/billing` | Tabs **Outstanding** and **Overdue** (`GET /billing/invoices?status=…`) with **CSV / Excel / PDF** downloads (server files) and per-invoice PDF; **Reconciliation** (`GET /payments/reconciliation`, ≤ 31 days) listing mismatches with **Fetch and apply** for `MISSING_LOCALLY` / `NOT_APPLIED`. “Run billing job now” (`POST /billing/run`). |
| `/platform/emails` | Provider status card (outbox / not-ready warnings, last 24 h counts). **Delivery log** with filters (exact address, status, kind, from/until), detail drawer (attempts, errors, bounce, attachments, sandboxed preview iframe when a body is stored, “never stored” note for code/link mails) and **Send again** (reason) for failed ones. **Suppressed addresses**: search, **Remove…** (reason; shows Postmark’s provider note), **Suppress an address…**. |

Navigation gains Billing, Plans and E-mails. Each screen shows a neutral “will appear once this server runs the billing
API” notice on 404 instead of an error, so the console still works against an older API.

Shared pieces: `apps/admin/components/billing/platform-billing-ui.tsx` (KPI tile, status badge, `Money`, `RupeeInput`
with ₹ prefix and read-back, `PlatformDownloadButton` using the platform session, `usePlans`, `useBillingRefresh`).

## Tests and checks

- `apps/admin/lib/platform-billing.test.ts` — 22 tests, all pass: Indian grouping (`1,23,45,678`), `fmtINR`
  (`₹24,000`, `₹1,47,412.90`, `−₹500`), compact K / L / Cr, typed rupees ↔ paise round trip, GST basis points, status
  labels and tones, overdue-before-the-nightly-job instalment status, month labels, due text, schedule totals, term end
  dates (month-end clamping, leap year), 12 × ₹2,000 split and remainders, plan / discount / bank transfer / refund
  validation, reminder offsets parsing, GSTIN check character and seller profile rules, seller payload (blanks → null),
  billing frequencies per term, invoice prefixes and number preview, CSV quoting and formula neutralising.
- `npm test -w @geoattend/admin`: **144 pass, 0 fail** (whole admin suite, including billing-ui’s tests).
- `npx tsc --noEmit` in apps/admin: **clean**.

## Browser check (Edge via playwright-core)

Stack: API :4711, dashboard :3711, Postgres :54711 (`geoattend_demo`, `.env` created by billing-ui with
`PAYMENT_GATEWAY=mock`, `EMAIL_PROVIDER=outbox`, `SMS_PROVIDER=log`, `DEMO_MODE=true`). A platform admin was added with a
random password like the API tests do (script and password kept outside the repo). `bl-core` and `bl-pay` were merged into
`bl-ui` (fe0c9d0, 6b3d43f).

Flow that ran against the real API: sign in → create plan *Standard annual* (₹24,000, annual paid monthly) in the dialog →
second plan through the API → company *Default organisation* → **Assign plan** with ₹2,400 discount → confirm step →
subscription ACTIVE, value ₹21,600, 12 instalments of ₹1,800 → invoices issued (`TS/2627/000001…3`) → bank transfer
recorded (receipt `TSRC/2627/000001`, ledger PAYMENT) → overview MRR ₹1,800, ARR ₹21.6K → outstanding report shows the
unpaid invoice → companies list shows plan, status, outstanding. Phone width (390 px): no horizontal scroll.

Screenshots in `docs/billing/screens/`: `platform-overview`, `platform-plans`, `platform-plan-dialog`,
`platform-companies`, `platform-company-billing-empty`, `platform-assign-dialog`, `platform-discount-confirm`,
`platform-company-billing`, `platform-manual-payment`, `platform-refund-dialog`, `platform-settings`,
`platform-billing-outstanding`, `platform-billing-reconciliation`, `platform-emails`, `platform-email-detail`,
`platform-suppressions`, `platform-company-billing-phone`.

**The e-mail screenshots use fixtures** in the exact shape of `API-CONTRACT-MAIL.md`, served by Playwright route
interception: the platform e-mail API (`bl-mail` 237f3af) is not on this server (see Gaps). They show the UI, not a working
mail integration.

Fixed after the browser check: invoice-number preview and prefix rules now match the API (`PREFIX/YYZZ/NNNNNN`, ≤ 4
characters — the earlier preview wrongly flagged the server defaults `TSCN` / `TSRC`); the report reads the API’s
`company` field; the schedule table no longer wraps the due column.

## Gaps

1. **Platform e-mail API not merged here.** bl-mail’s commits after d512dc6 (templates, providers, sender, webhooks,
   `/platform/email/*`) conflict with bl-core in `apps/api/src/app.ts` and `apps/api/src/modules/jobs/sweeper.ts`. My brief
   allows resolving conflicts only in docs, so the merge was aborted. The e-mail log and suppressions screens are built to the
   contract and checked only against fixtures.
2. **No “change the discount” on a running subscription.** The core API takes a discount only when assigning or renewing
   (`POST …/subscriptions`, `…/subscription/renew`), so the discount (with reason and confirm step) lives in those dialogs.
3. **Employee limit per subscription.** `AssignInput` has no employee-limit override: the limit comes from the plan
   (“apply edition, modules and limits”) or from the existing Overview-tab subscription card.
4. Instalment edit (`PATCH …/instalments/:id`: due date / amount) and custom schedules (`customSchedule`) are not in the UI.
5. Refund and reconciliation were only exercised up to the dialog / an empty mismatch list (mock gateway, no gateway-side
   payments). Webhook events list (`GET /payments/webhook-events`) and payment links are not shown.
6. Dates in plan/companies are shown by `fmtDate` (browser locale) like the rest of the console.

## Handoff

- **Integrator / mail + core agents:** merge `bl-mail` (237f3af and later) with `bl-core` — conflicts in `app.ts` (route
  mounts) and `jobs/sweeper.ts` (job registration). After that, re-run the e-mail screens against the real
  `/api/v1/platform/email/*` (no UI change expected).
- **billing-core:** consider `PUT /billing/companies/:id/subscription/discount` (amount + reason) if a discount must change
  mid-term without a re-assign; the UI already has the confirm dialog pattern.
- **billing-ui:** the stack on 4711/3711/54711 was (re)started from the platform-ui session at the end of this work; reuse it.
