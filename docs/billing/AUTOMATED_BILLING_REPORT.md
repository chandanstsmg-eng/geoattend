# Automated billing — billing-core report (phase 22 and the ledger)

Branch `bl-core`. Code: `apps/api/src/modules/billing/{job,events,ledger,notify}.ts`; JOBS entry `billing` in
`modules/jobs/sweeper.ts` (`everyMs: 3600_000`).

## The billing job (hourly, idempotent)

Runs on the owner login (billing tables are read-only to the company login), one company at a time, each in its own
transaction holding the company's billing advisory lock (the same lock the ledger and platform actions take), so a
payment and the job never interleave. One company failing never stops the others (runner `eachRecord`); failures are
recorded in `job_failures`. Visits every company with a subscription or an open invoice, **including read-only ones**
(they need the reminders). Never deletes data.

1. **Auto-renew** (plan `autoRenew`) `renewalAdvanceDays` before the end; `subscription_renewed` mail.
2. **Invoices** for instalments due within `issueAdvanceDays` (default 7) — not while suspended; held credit applied;
   `invoice_generated` mail with the PDF attached.
3. **Statuses**: DUE → OVERDUE the day after the due date (only invoiced instalments can be overdue); platform admins get
   `payment_overdue` once per newly overdue instalment (setting `notifyPlatformAdmins`).
4. **Reminders** at offsets from `platform_settings.billing_reminders` (default −7, −3, −1, 0, +1, +3, +7; editable via
   `PUT /platform/billing/settings/reminders`). Each (instalment, offset) at most once — `billing_reminders` UNIQUE, the
   row is inserted before the mail in the same transaction. A missed run sends only the **latest** offset due, never a
   burst. Offsets ≤ 0 → `payment_reminder`, > 0 → `payment_overdue`. Data: company, plan, invoice number, amount due,
   due date, amount already paid, outstanding, pay link (`DASHBOARD_URL/billing?invoice=<id>`), support contact.
5. **Standing** (`syncStanding`): PAST_DUE while overdue; **read-only** from due date + grace days + 1 (grace from the
   subscription ← plan ← platform `subscriptions.graceDays`), via the existing standing (`lib/company.ts`: admins read and
   export, employees keep recording attendance); `subscription_suspended` mail when read-only starts. A verified payment
   that clears every overdue amount restores ACTIVE **immediately** (the ledger syncs in the payment transaction) and
   sends `subscription_reactivated`.
6. **Expiry warning** once (`subscriptions.expiry_notice_sent_at`) `warningDays` before the end of a non-renewing term.

Platform can run it on demand: `POST /api/v1/platform/billing/run`.

## Ledger (`ledger.ts`, exact DESIGN.md signatures)

- `applyVerifiedPayment` — idempotent on `paymentId` (receipt `payment_id` UNIQUE + ledger partial unique index; a repeat
  returns `{ applied: false }` and changes nothing). Partial payments fine. **Overpayment is held as credit** (receipt
  `credit_paise`, ledger `CREDIT`), auto-applied to the next issued invoice (`CREDIT_APPLIED`). Refuses VOID invoices,
  credit notes, another company's invoice (404), amounts ≤ 0. Issues the receipt (TSRC series), audits, syncs standing,
  queues `payment_successful` with receipt + invoice PDFs.
- `applyRefund` — idempotent on `refundId`; takes unused credit from that payment first (`REFUND_CREDIT`, no credit note),
  the rest becomes a credit note against the invoice (`REFUND`); invoice `paid` ↓ and `credited` ↑ so the outstanding
  balance does not reappear; refuses more than the payment net of earlier refunds (`REFUND_TOO_LARGE`). `refund_processed`
  mail with the credit-note PDF.
- `recordFailedPayment` — `PAYMENT_FAILED` ledger row (idempotent on `attemptId`), `payment_failed` mail (dedupe key
  `billing-failed:<attemptId>`); counted on the dashboard (last 30 days).
- **Must run on the owner login**: `asSystem(() => tx((db) => …))`; a company connection gets `BILLING_NEEDS_SYSTEM`.

## E-mail

All through `queueEmail` (lib/email, mail agent) with `category: 'billing'`, a dedupe key per recipient, and PDFs as
attachments. The current stub sends nothing without `SMTP_URL` (tests) and cannot deduplicate; idempotency of reminders
and payments does not depend on it (database unique keys). A transport error is logged and never undoes a payment.

## Test results (this run)

Run on 29 Nov 2026, worktree `D:l-core`, embedded PostgreSQL (throw-away databases), `npx tsc --noEmit` clean.

| Suite | Result |
|---|---|
| `test/billing-schedule.test.ts` (pure rules: every plan type incl. 24,000 / 12, remainders, discount, custom, trial, frequency; GST split; numbers; GSTIN; rupees in words) | 13 / 13 passed |
| `test/billing-core.test.ts` (platform plans and subscriptions; paid vs commitment after 1 payment; partial payment; trial; extend / suspend / reactivate / renew; 20 concurrent numbers + 2 rollbacks gap-free; GST none / intra / inter + SAC_REQUIRED + immutability; reminders once per offset, rerun-safe, latest only after a missed run; overdue → read-only after grace → restored by payment; idempotent payment; failed attempts; BILLING_NEEDS_SYSTEM; overpayment credit; refund → credit note, idempotent, too-large refused; void + reissue; isolation A/B via API and RLS; company cannot change plan/discount/balance; non-platform users get 401 on platform routes; accountant read-only; supervisor refused; CSV/XLSX/PDF report; settings validation) | 17 / 17 passed |
| Previously failing after the new routes, fixed and re-run together (audit-tenant-cross, penetration, platform-console, roles, migration-rollback-chain, billing-core) | 6 files, 104 / 104 passed |
| **Full API suite** (`npx vitest run`) | **1181 passed, 1 failed, 11 skipped, 1 todo (1194)**; 74 / 76 files passed, 1 skipped |

The one failure in the full run is `vercel-production.test.ts › the self-hosted server refuses a placeholder secret`:
a 60 s timeout starting a child process while 76 files ran in parallel; run alone it passes (31 passed, 1 skipped).
Not related to billing. In an earlier full run, `migration-rollback-chain` failed once on the **ordering** of policy
expressions generated by migration 025's loop (not a billing table) and passed in every other run — a load-dependent
flake to note for the integrator. `isolation.test.ts` passes.

## Blocked / not verified

- Real e-mail delivery: mail agent's outbox replaces the stub (dedupe, retries). Not tested against SMTP.
- Real payments: payments agent (gateway sandbox). The ledger is exercised with `provider: 'MOCK'` in tests only.
- Time zone: billing "today" is India's date (Asia/Kolkata); the 032 standing uses UTC dates — a difference of at most
  one day around midnight IST for the 032 end-date grace (billing read-only uses India dates throughout).

## Handoff

- **payments**: call the ledger inside `asSystem(() => tx(...))` after verifying with the gateway; use scope `'invoice'`
  (added to `lib/tenancy.ts`) on `POST /api/v1/billing/invoices/:id/pay`; mount your router on `/api/v1/billing` too
  (the read-only exemption in `lib/auth.ts` already covers `/api/v1/billing/`). Add your routes to the MATRIX in
  `test/audit-permission-matrix.test.ts` (billing rows are already there; the accountant rule allows `billing/`).
- **mail**: templates listed in `API-CONTRACT-CORE.md › E-mails`; `data.subject` / `data.text` are provided as a fallback.
- **Integrator**: hooks outside `modules/billing` — `app.ts` (2 mounts), `jobs/sweeper.ts` (JOBS `billing`),
  `lib/company.ts` (billing standing), `lib/auth.ts` (read-only exemption for `/api/v1/billing/`), `lib/tenancy.ts`
  (`invoice`, `receipt` scopes), `docs/migrations/051_rollback.sql`; tests adjusted: `isolation.test.ts`
  (`billing_plans`, `invoice_sequences` are platform tables), `audit-permission-matrix.test.ts` (billing rows, accountant
  rule, scope fixtures), `tenancy.test.ts` (invoice/receipt fixtures; routes closed to supervisors expect 403).
