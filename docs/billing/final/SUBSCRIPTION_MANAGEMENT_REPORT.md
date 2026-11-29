# Subscription management and super-admin billing — final report (phases 17, 18, 20)

Date: 29 Nov 2026. Code: `bl-core` (API) and `bl-ui` (platform console), merged into `billing` with the integration and `bl-e2e`
fixes. State: `billing` @ 8e36454.
Sources: `SUBSCRIPTION_MANAGEMENT_REPORT.md`, `AUTOMATED_BILLING_REPORT.md`, `PLATFORM_UI_NOTES.md`, `API-CONTRACT-CORE.md`,
`BILLING_END_TO_END_TEST_REPORT.md`, `DESIGN.md`, the integration run.

**Status.**
- The subscription logic has no external provider of its own. It is **built and tested end to end** against the real API and database, in the browser.
- It ran with the **mock** payment gateway and the **outbox** e-mail provider. Changes driven by payments are therefore **NOT verified against the Razorpay sandbox**, and lifecycle e-mails are **NOT verified against a real e-mail provider**.

## Completed features

### Data model (migration 051)
- **Platform tables:** `billing_plans`, `invoice_sequences`. No company access.
- **Company tables, under RLS and read-only for the company login:** `subscriptions`, `subscription_instalments`, `invoices`, `payment_receipts`, `billing_ledger_entries`, `billing_reminders`.
- **`company_billing_profiles`:** the company edits its own billing contact.
- **The `organizations.billing_*` standing columns** are trigger-protected.
- **No prices are seeded.** Companies without a subscription keep running on their 032 edition.

### Plans
- Create and edit, with no delete (deactivate instead).
- **Types:** MONTHLY, QUARTERLY, ANNUAL, ANNUAL_MONTHLY_INSTALMENTS, CUSTOM, TRIAL.
- **Fields:** the price in paise excluding GST, instalments, edition and modules, limits, GST rate and SAC, grace days, auto-renew and advance days.
- Existing subscriptions keep a snapshot of what they agreed to, except SAC and rate, which apply at invoice issue.
- A duplicate code is refused (`PLAN_CODE_TAKEN`, checked end to end).

### Subscriptions
- **Assign:** plan, start, frequency, grace, custom schedule, `replaceCurrent`, and a discount. The discount is platform-only, needs a **reason**, records the admin id, and is written to both audit logs.
- **Schedule:**
  - billed in advance and counted from the start date, with month-end clamping;
  - the commitment (price − discount) is split evenly, with the remainder on the last instalment;
  - **annual ₹24,000 paid monthly = 12 × ₹2,000** (end to end, B1).
- **Lifecycle actions:** extend, renew, auto-renew, suspend and reactivate, cancel, move a due date, waive. Each runs in one transaction under the billing lock, with both audit logs.
- **Renewal of a lapsed subscription waits for payment** (fabac37). This covers a subscription that is expired, suspended, past its end, or read-only for non-payment.
  - The renewal (manual, or automatic by the job) starts **SUSPENDED: "view only until the first renewal invoice is paid"**. Its invoices are issued and the billing routes stay open.
  - Settling the first renewal instalment, by a verified payment or a recorded bank transfer, makes it ACTIVE automatically and sends `subscription_reactivated`.
  - The super admin can pass `reactivateNow: true`. A reason is required and the action is audited as `platform.billing.subscription.renew_reactivate_now`.
  - Renewing a subscription that has not lapsed is unchanged.
- **Figures** (one derivation): commitment, paid, credited, waived, remaining, invoiced, outstanding, overdue, credit, next payment and the read-only date. **Amount paid never equals the commitment until every instalment is paid** (end to end: ₹2,000 paid, ₹22,000 remaining).
- **Standing:** one function, `syncStanding`. It writes the 032 fields and the billing columns. `/auth/me` carries `plan.subscription.billing`, and `awaitingRenewalPayment` for a renewal waiting on payment (5f071ff).

### Super-admin dashboard and console
- **Dashboard API metrics:**
  - companies: total, active, trial, suspended, read-only;
  - expired subscriptions;
  - users: total, and active within 30 days;
  - **MRR** (Σ commitment ÷ term months over ACTIVE/PAST_DUE) and **ARR** (12 × MRR);
  - payments received, net of refunds;
  - outstanding and overdue invoices;
  - renewals within 30 days;
  - failed payments in 30 days.
- **Screens:**
  - **`/platform`:** 14 KPI tiles.
  - **`/platform/plans`:** list and dialog.
  - **`/platform/companies`:** billing columns and filter.
  - **Company → Billing tab:** subscription card, Assign/change (with a discount confirm step), Renew, Extend, Suspend/Reactivate, Cancel, Recalculate, schedule (Invoice now, Waive), invoices (PDF, Void), receipts, Record bank transfer, payments and Refund, the ledger and the audit trail.
  - **`/platform/settings` → Billing:** reminder offsets, seller profile, invoice prefixes.
  - **`/platform/billing`:** Outstanding and Overdue, with CSV/Excel/PDF, Reconciliation, and "Run billing job now".
  - **`/platform/emails`:** report 7.
- **The company banner** for a renewal awaiting payment says "Renewal awaiting payment — the dashboard is view only", with the amount, not "Payment overdue" (5f071ff).

## Tests run and results

| Run | Result |
|---|---|
| **Integration full API suite** (`billing` @ 8e36454) | 88 files, **1,415 passed**, 1 failure (load; see below) |
| Integration `tsc` api + admin; admin `npm test` | clean; **158 / 158** (includes `platform-billing.test.ts` and the banner tests) |
| **Billing end-to-end, subscription checks** (`bl-e2e`) | **all PASS** (116 checks in the whole run); see the table below |
| Multi-company / role checks (M8–M15) | **PASS**; see below |
| Component and new suites | `billing-schedule` 13/13, `billing-core` 17/17 (component run); `billing-renewal.test.ts` and `billing-reminders-retry.test.ts` added in the e2e round; serial regression 64 + 1 skipped, then 5 / 29 / 4 |

End-to-end subscription checks:

| Check | What it showed |
|---|---|
| B1 | Three plans (monthly ₹1,500; annual ₹18,000 in 1 instalment; annual ₹24,000 in 12); a duplicate code refused. Plans assigned to A, B and C. A's schedule is 12 × ₹2,000 with 28 Feb clamped, and only instalment 1 is invoiced |
| B5 | Overdue → PAST_DUE → read-only after grace → restored by payment |
| B9 | Expiry → EXPIRED, read-only, nothing deleted. **Renew → SUSPENDED awaiting payment → paid by Pay now → ACTIVE** (company C). **Auto-renew → SUSPENDED → bank transfer → ACTIVE** (company B) |
| B10 | Dashboard checked against independent SQL: **MRR ₹5,000, ARR ₹60,000, outstanding ₹3,499 on 2 invoices, overdue 0, failed payments 1, upcoming renewals 1, received ₹42,001** (₹44,001 less a ₹2,000 refund), 3 companies, 3 active. Company billing tab, outstanding report and e-mail log render with no errors |

Multi-company and role checks (M8–M15):
- Owner A cannot change B's billing e-mail. Owner A cannot change its own plan, discount or balance: every crafted request is refused (400, 401 or 404), and the subscription is unchanged.
- Accountant: read-only billing.
- Supervisor, manager and employee: refused.
- **43 platform routes × (no session, owner, accountant): 129 requests, all 401 or 403.**

## Failed tests

- **Integration:** `audit-tenant-cross` C5a `EADDRINUSE` under load. It passes 19/19 alone. Not billing related.
- **First-round B9 (renew made a subscription ACTIVE before payment):** this contradicted the brief, was fixed (fabac37) and was re-tested PASS.
- **Not exercised in the UI:**
  - instalment edit (`PATCH …/instalments/:id`; used through the API in the e2e set-up);
  - custom schedules;
  - changing the discount mid-term (not offered by the API).

## Blocked integrations

None of its own. It depends on:
- **Razorpay:** payment-driven reactivation. **NOT verified against the Razorpay sandbox** (mock only; report 3).
- **E-mail:** `subscription_activated`, `_renewed`, `_expiring`, `_suspended`, `_reactivated`. **NOT verified against SES or SMTP** (outbox only; report 7).

## Missing credentials

- None of its own.
- The owner must create the real plans: prices excluding GST, terms, limits, grace days.
- The SAC and rate on plans need the CA's confirmation (report 6).
- Razorpay and e-mail credentials: reports 3 and 7.

## External provider dependencies

Razorpay, through the ledger, and the e-mail provider. None for plans, schedules, standing or the dashboard.

## Security concerns

- **Isolation:** billing tables are read-only for the company login under RLS, and the standing columns are trigger-protected. The multi-company checks found no leak and no way for a company to change its own plan, discount or balance.
- **Platform routes require a platform admin:** 129 cross-checks, all refused. Every change is written to both audit logs. A discount needs a reason and a confirm step.
- **The 032 routes conflict with billing:** for companies on a billing subscription, `PUT /platform/companies/:id/subscription` and `/renew` must not be used, because the next sync rewrites the status. Nothing in the UI prevents it.
- **MRR and ARR leave out renewals awaiting payment** (SUSPENDED) until they are paid. This is by design, but it is easy to misread.
- **Time zone:** billing uses the India date. The 032 standing uses UTC, which can differ by one day around midnight IST. Console dates are shown in the browser's locale.

## Remaining implementation work

1. A mid-term discount change (`PUT …/subscription/discount`), if needed.
2. An employee-limit override per subscription.
3. UI for instalment edit and custom schedules.
4. Guard or hide the 032 subscription routes for companies on billing.
5. Watch a real hourly job crossing a real midnight on staging (the e2e run moved dates in the test database).

## Source notes

- **Renewal behaviour.** The component report described renewal as immediate. On `billing`, renewal of a lapsed subscription waits for payment (fabac37); `reactivateNow` keeps the old behaviour as an audited exception.
- **E-mail screens.** The platform UI notes say they were checked only against fixtures. On `billing` they run against the real API (B10: the e-mail log lists 47 messages, all Sent through the outbox; the status type was aligned in daf2cb8).
