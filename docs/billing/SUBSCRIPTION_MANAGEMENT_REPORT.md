# Subscription management — billing-core report (phases 17, 18, 20)

Branch `bl-core`. Code: `apps/api/src/modules/billing/{schedule,subscriptions,platform-billing.routes,billing.routes,profile}.ts`,
migration `051_billing_core.sql` (+ `docs/migrations/051_rollback.sql`). Contract: `API-CONTRACT-CORE.md`.

## Data model (migration 051)

| Table | Owner | Company login |
|---|---|---|
| `billing_plans` | platform | no access |
| `invoice_sequences` | platform | no access |
| `subscriptions`, `subscription_instalments`, `invoices`, `payment_receipts`, `billing_ledger_entries`, `billing_reminders` | company (org_id, RLS `org_id = app_org()`) | **SELECT only** |
| `company_billing_profiles` | company (RLS) | SELECT, INSERT, UPDATE (its own billing contact) |
| `organizations.billing_due_paise / billing_next_due_on / billing_past_due_since / billing_read_only` | platform-managed standing | read; a trigger refuses changes (like the 032 fields) |

No prices are seeded. Companies without a subscription keep running on their 032 edition exactly as before (sync never
touches them). Platform settings added: `billing` (seller, all null), `billing_reminders`, `billing_invoicing`.

## Plans (platform)

`/api/v1/platform/billing/plans` CRUD (no delete; `isActive: false` retires one): name, code, billing type (MONTHLY,
QUARTERLY, ANNUAL, ANNUAL_MONTHLY_INSTALMENTS, CUSTOM, TRIAL), term months / trial days, price (paise, **excluding GST**),
instalments, edition + optional module override, employee / supervisor limits, GST rate (bp), SAC (nullable), grace days
(null → platform default), auto-renew + renewal advance days, sort order. Editing a plan never changes what subscribed
companies agreed (snapshot), except SAC/GST rate which apply to invoices issued afterwards (tax classification).

## Subscriptions and schedules

Assign (`POST /companies/:id/subscriptions`): plan, start date, frequency override, discount (platform admin only,
**reason required**, recorded with the admin id; audited in platform + company logs), grace days, custom schedule,
`replaceCurrent` to replace an existing one (its un-invoiced instalments are cancelled; invoiced ones stay collectible).
The plan's edition, modules and limits are copied onto the company (`applyPlanEntitlements`, default true).

Schedule rules (`schedule.ts`, pure, unit-tested): billed in advance on the first day of each period; periods counted
from the start date (no month-end drift); commitment = price − discount split evenly with the remainder on the last
instalment, so instalments always add up exactly. **Annual ₹24,000 paid monthly → 12 × ₹2,000** (test). Quarterly,
half-yearly, monthly, annual, custom amounts/dates (must add up and fall in the term), trial (no charge, no instalments).

Lifecycle: extend (no charge, reason), renew (next term from the day after the end, or today; same or another plan;
auto-renew by the job `renewalAdvanceDays` before the end), suspend (→ read-only, data kept) / reactivate, cancel (from a
last day; later un-invoiced instalments cancelled), move an instalment's due date, waive an un-invoiced instalment.
Every change: platform audit + company audit, inside one transaction holding the company's billing lock.

## Figures — one derivation (`subscriptions.ts figures()`)

Commitment (list − discount), amount paid (excl. GST: an instalment's paid share is exact only once its invoice is fully
settled and rounded **down** before, so **amount paid never equals the commitment until every instalment is paid** —
test: after one ₹2,000 payment, paid ₹2,000 / remaining ₹22,000; a ₹1 short payment keeps the instalment
PARTIALLY_PAID), credited, waived, remaining, invoiced / received / outstanding / overdue (incl. GST), credit balance,
instalments total/paid/remaining, next payment, past-due date, read-only date, days to expiry. The platform company
page, the companies list and the company's own summary all use it.

## Standing sync — one function (`syncStanding`)

Re-derives instalment statuses, then the subscription status (SUSPENDED / CANCELLED as set; EXPIRED after the end;
PAST_DUE while an invoiced instalment is unpaid after its due date; TRIAL; ACTIVE) and writes the company row:
032 `subscription_status/starts_on/ends_on` (so `lib/company.ts` expiry, grace and read-only keep working) and the
billing columns. `lib/company.ts` now ORs `billing_read_only` into `subscription.readOnly` and exposes
`subscription.billing { paymentPending, amountDuePaise, nextDueOn, pastDueSince, readOnly }` — which `/api/v1/auth/me`
already returns in its `plan` block (banner data with no change to the auth route).

## Company billing API (`/api/v1/billing`, owner; accountant read-only)

summary (+ banner: PAYMENT_DUE / OVERDUE / READ_ONLY / SUSPENDED), schedule, invoices (+ PDF), receipts (+ PDF),
payments (ledger; plus the payments table when migration 052 exists), profile GET/PUT, payment instructions. Read-only
companies can still use every `/api/v1/billing/*` route (lib/auth.ts). Billing e-mail change: owner only, audited
(`billing.profile.update`), and an `account_security_notice` goes to the **previous** address.

## Platform dashboard and lists

`GET /platform/billing/dashboard`: companies total / active / trial / suspended / read-only / with plan; subscriptions
by status (expired includes 032 companies past their end date); users total and active in 30 days; MRR (Σ commitment ÷
term months over current ACTIVE/PAST_DUE) and ARR = 12 × MRR; payments received this month / all time (net of
refunds); outstanding and overdue invoices (count, amount, companies); renewals within 30 days; failed payments 30 days.
`GET /platform/billing/companies` (billing columns, filters ok / due / overdue / read_only / no_plan),
`GET /platform/billing/companies/:id` (subscription, history, schedule, invoices, receipts, ledger, pending, reminders, audit).

## Tests

See `AUTOMATED_BILLING_REPORT.md` › Test results for the numbers of this run.

## Handoff

- **platform-ui / billing-ui**: build from `API-CONTRACT-CORE.md`; banner from `/auth/me` `plan.subscription.billing` or
  `/billing/summary.banner`.
- **Integrator**: for companies with a billing subscription, use the billing endpoints, not
  `PUT /platform/companies/:id/subscription` / `renew` (032 routes) — the next sync rewrites the subscription status and
  dates from the billing subscription (edition, limits and modules set there are kept).
