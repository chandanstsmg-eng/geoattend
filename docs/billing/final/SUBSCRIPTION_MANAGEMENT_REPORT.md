# Subscription management and super-admin billing — final report (phases 17, 18, 20)

Date: 29 Nov 2026. Code: `bl-core` (API) and `bl-ui` (platform console), both merged into `billing`.
Sources: `SUBSCRIPTION_MANAGEMENT_REPORT.md` and `AUTOMATED_BILLING_REPORT.md` › Test results (bl-core),
`PLATFORM_UI_NOTES.md` (bl-ui), `API-CONTRACT-CORE.md`, `DESIGN.md`.

**Status.**
- The subscription logic has no external provider. It is built and tested on throw-away embedded PostgreSQL, and in the browser against the real API with the **mock** payment gateway and the **outbox** e-mail provider.
- Changes driven by payments (a payment restoring access) are **NOT verified against the Razorpay sandbox**.
- Subscription e-mails (activated, renewed, expiring, suspended, reactivated) are **NOT verified against a real e-mail provider**.
- The run on the integrated branch is pending (report 9).

## Completed features

### Data model (migration 051, rollback in `docs/migrations/051_rollback.sql`)
- **Platform tables:** `billing_plans` and `invoice_sequences`. The company login has no access to them.
- **Company tables, under RLS and read-only for the company login:** `subscriptions`, `subscription_instalments`, `invoices`, `payment_receipts`, `billing_ledger_entries`, `billing_reminders`.
- **`company_billing_profiles`:** the company may read, insert and update its own billing contact.
- **`organizations.billing_*` standing columns:** a trigger refuses changes from the company.
- **No prices are seeded.** Companies without a subscription keep running on their 032 edition unchanged.

### Plans (platform)
- `/api/v1/platform/billing/plans` supports create, read and update, but **no delete**. `isActive:false` retires a plan.
- **Billing types:** MONTHLY, QUARTERLY, ANNUAL, ANNUAL_MONTHLY_INSTALMENTS, CUSTOM, TRIAL.
- **Plan fields:**
  - term and trial days;
  - the price in paise, **excluding GST**, and the instalments;
  - the edition and an optional module override;
  - employee and supervisor limits;
  - the GST rate in basis points and the SAC (nullable);
  - grace days;
  - auto-renew and renewal advance days;
  - sort order.
- **Editing a plan never changes what existing subscribers agreed to** (a snapshot is kept). The exception is SAC and GST rate, which apply to invoices issued afterwards.

### Subscriptions and schedules
- **Assign** (`POST /companies/:id/subscriptions`) takes:
  - the plan and start date;
  - a frequency override;
  - grace days and a custom schedule;
  - `replaceCurrent`, which cancels the old subscription's un-invoiced instalments; invoiced ones stay collectible;
  - a discount. Only platform admins can give one, a **reason is required**, the admin id is recorded, and both audit logs record it.

  Assigning copies the edition, modules and limits onto the company (`applyPlanEntitlements`).
- **Schedule rules** (pure functions, unit-tested):
  - billed in advance on the first day of each period;
  - no month-end drift;
  - commitment = price − discount, split evenly, with the remainder on the last instalment.

  **Annual ₹24,000 paid monthly = 12 × ₹2,000** (tested). Quarterly, half-yearly, custom and trial (no charge) schedules work too.
- **Lifecycle actions:**
  - extend (no charge, with a reason);
  - renew (manual, or automatic `renewalAdvanceDays` before the end);
  - suspend (read-only, data kept) and reactivate;
  - cancel from a last day;
  - move an instalment's due date;
  - waive an un-invoiced instalment.

  Each change runs in one transaction under the company billing lock, with both audit logs.
- **One derivation for the figures (`figures()`):**
  - commitment, paid, credited, waived and remaining;
  - invoiced, received, outstanding and overdue, including GST;
  - credit, instalments, the next payment, and the past-due and read-only dates;
  - days to expiry.

  **Amount paid never equals the commitment until every instalment is paid.** For example, after one payment of ₹2,000: paid ₹2,000, remaining ₹22,000. A payment ₹1 short leaves the instalment PARTIALLY_PAID.
- **One standing sync (`syncStanding`).** It re-derives the instalment and subscription status:
  - SUSPENDED or CANCELLED when set by the platform;
  - EXPIRED after the end;
  - PAST_DUE while an invoiced instalment is overdue;
  - otherwise TRIAL or ACTIVE.

  It writes both the 032 fields and the billing columns. `lib/company.ts` ORs `billing_read_only` into `readOnly`, and `/auth/me` exposes `plan.subscription.billing`.
- **Company billing API** (`/api/v1/billing`; owner, and accountant read-only): summary with banner, schedule, invoices and PDF, receipts and PDF, payments, profile GET/PUT, payment instructions. Read-only companies can still use every `/api/v1/billing/*` route. A billing e-mail change notifies the **previous** address.

### Super-admin dashboard and console (platform-ui)
- **API:** `GET /platform/billing/dashboard`, `/platform/billing/companies` (filters: ok, due, overdue, read_only, no_plan) and `/companies/:id`.
- **Metrics:** companies (total, active, trial, suspended, read-only), expired subscriptions, users (total, and active within 30 days), MRR = Σ commitment ÷ term months over ACTIVE/PAST_DUE, ARR = 12 × MRR, payments this month and all time (net of refunds), outstanding and overdue invoices, renewals within 30 days, failed payments in 30 days.
- **`/platform` overview:** 14 KPI tiles that link to filtered lists, and a list of renewals due within 30 days.
- **`/platform/plans`:** list and create/edit dialog with every plan field, the instalment split ("12 × ₹2,000"), and "SAC not set". Deactivate and offer again.
- **`/platform/companies`:** "Plan and billing" and "Outstanding" columns, and an "Any billing" filter (`?billing=overdue`).
- **Company → Billing tab:**
  - **subscription card:** plan, dates, frequency, grace, list price, discount and reason, value, paid (n of m), remaining, overdue, next payment, credit, employee limit;
  - **Assign / change plan**, where a discount always goes through a confirm step;
  - **Renew, Extend, Suspend / Reactivate, Cancel, Recalculate**;
  - **instalment schedule** (Month · Amount · Status) with Invoice now and Waive;
  - **invoices** (GST breakdown, PDF, Void…), **receipts**, **Record bank transfer**, **payments and refunds**, the **ledger** and the **audit trail**.
- **`/platform/settings` → Billing:**
  - the reminder offsets editor;
  - the seller profile (13 fields, with the GSTIN warning and the list of missing fields);
  - invoice prefixes with a live preview;
  - the issue-advance days.
- **`/platform/billing`:** Outstanding and Overdue tabs with CSV, Excel and PDF downloads, Reconciliation, and "Run billing job now".
- **Against an older API,** each screen shows a neutral "will appear once…" notice on 404.

## Tests run and results

| Suite | Result |
|---|---|
| `test/billing-schedule.test.ts`: every plan type, including 24,000 / 12, remainders, discount, custom, trial, frequency | 13 / 13 passed |
| `test/billing-core.test.ts`: see below | 17 / 17 passed |
| Files re-run together after the route fixes (audit-tenant-cross, penetration, platform-console, roles, migration-rollback-chain, billing-core) | 6 files, 104 / 104 passed |
| Full API suite on `bl-core` | **1181 passed, 1 failed, 11 skipped, 1 todo (1194)**; 74 / 76 files passed, 1 skipped |
| `npx tsc --noEmit` (apps/api) | clean |
| `apps/admin/lib/platform-billing.test.ts`: Indian grouping, `fmtINR`, rupees ↔ paise, GST bp, labels, term end dates (month-end, leap year), 12 × ₹2,000 split, discount / transfer / refund validation, offsets parsing, GSTIN check character, prefixes, CSV formula neutralising | 22 / 22 passed |
| `npm test -w @geoattend/admin` (whole admin suite on bl-ui) | 144 / 144 passed |
| `npx tsc --noEmit` (apps/admin) | clean |
| Browser flow (Edge) against the real API, mock gateway, outbox mail; see below | passed; 17 screenshots `docs/billing/screens/platform-*.png` |

`billing-core.test.ts` covers:
- plans and subscriptions;
- paid vs commitment after one payment, and a partial payment;
- trial; extend, suspend, reactivate and renew;
- overdue → read-only after grace → restored by payment;
- isolation of companies A and B through the API and RLS;
- that a company cannot change its plan, discount or balance;
- 401 for non-platform users on platform routes, accountant read-only, and supervisor refused.

The browser flow:
1. Create the plan "Standard annual" (₹24,000, annual paid monthly).
2. Assign it with a ₹2,400 discount, through the confirm step.
3. Result: ACTIVE, ₹21,600, 12 × ₹1,800, invoices `TS/2627/000001…3`.
4. Record a bank transfer: receipt `TSRC/2627/000001`.
5. MRR shows ₹1,800 and ARR ₹21.6K; the outstanding report and the companies list are correct.
6. At 390 px there is no horizontal scroll.

## Failed tests

- **On `bl-core`:** `vercel-production.test.ts` › "the self-hosted server refuses a placeholder secret" hit a 60 s timeout starting a child process under parallel load. It passes alone (31 passed, 1 skipped). Not billing related.
- **Earlier flake:** `migration-rollback-chain` failed once on the ordering of policy expressions from migration 025's loop, then passed in every other run.
- **Problems found in other runs** (see the payment report), reported as fixed in the 104 / 104 re-run:
  - the accountant rule in `roles.test.ts`;
  - platform audit on `/platform/billing/*`;
  - 400 instead of 404 on another company's `GET /billing/invoices/:id`.
- **Not exercised in the UI:**
  - instalment edit (`PATCH …/instalments/:id`) and custom schedules;
  - refund and reconciliation beyond the dialog and an empty list;
  - webhook events and payment links.
- **E-mail screens** were checked only against fixtures, because `bl-mail` was not merged into `bl-ui` when they were built (it is now in `billing`).

## Blocked integrations

None of its own; subscription management has no external provider. It depends on two blocked integrations:
- **Razorpay:** a verified payment restores ACTIVE. This is tested with `provider: 'MOCK'` and the mock gateway only, so it is **NOT verified against the Razorpay sandbox**. See report 3.
- **E-mail delivery** for `subscription_activated`, `_renewed`, `_expiring`, `_suspended` and `_reactivated`: **NOT verified against SES or SMTP.** See report 7.

## Missing credentials

- None of its own.
- Plan prices are not seeded. The owner must create the real plans: prices excluding GST, terms, limits and grace days.
- GST on plans needs the SAC and rate confirmed by the CA (report 6).
- Payment and e-mail credentials are listed in reports 3 and 7.

## External provider dependencies

- Razorpay, through the ledger, for payment-driven status changes.
- An e-mail provider for lifecycle mail.
- None for the plan, schedule, standing or dashboard logic itself.

## Security concerns

- **Isolation:** billing tables are read-only for the company login under RLS, and the `organizations` billing columns are trigger-protected. Tests confirm that a company cannot change its plan, discount or balance.
- **Platform routes need a platform admin;** company accounts get 401. Every change writes both the platform and the company audit log.
- **Discounts are platform-only,** with a required reason, the admin id and a UI confirm step.
- **The 032 routes conflict with billing.** For companies on a billing subscription, `PUT /platform/companies/:id/subscription` and `/renew` must not be used, because the next sync rewrites status and dates from the billing subscription. Nothing in the UI prevents it.
- **Time zone:** billing "today" is the India date. The 032 standing uses UTC dates, so the 032 end-date grace can differ by one day around midnight IST.

## Remaining implementation work

1. `PUT /billing/companies/:id/subscription/discount`, if a discount must change mid-term without re-assigning. The UI pattern is ready.
2. An employee-limit override per subscription. Today the limit comes from the plan, or from the Overview tab.
3. UI for instalment edit and custom schedules.
4. Guard or hide the 032 subscription routes for companies on a billing subscription.
5. Re-run the platform e-mail screens against the real `/api/v1/platform/email/*` now that `bl-mail` is in `billing` (`daf2cb8` already aligns the status type).
6. A platform view of owners' account-deletion requests (from the auth handoff).
7. A full-suite and end-to-end run on the integrated `billing` branch (report 9).

## Source notes

- **Plan and console dates are shown in the browser locale (`fmtDate`),** while billing logic uses the India date. Expect a display difference for viewers outside IST.
