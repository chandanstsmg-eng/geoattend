# Billing: end-to-end test report (phase 24)

Date: 29 Nov 2026. Branch `bl-e2e` (D:\bl-e2e). Code under test: the `billing` integration (billing core migration 051, payments 052, mail 053) plus the dashboard screens from `bl-ui`.

**Result: 101 checks run, all PASS after three fixes.** Before the first fix, no billing e-mail of any kind was ever queued (see Bugs). Two items are reported as open design questions, and four items could not be tested (see "Not testable").

## Stack

| Part | Setting |
|---|---|
| API | `npx tsx watch … src/server.ts` on **4721** |
| Dashboard | `npx next dev --webpack --port 3721`. Turbopack refuses to run because `node_modules` is a junction outside the workspace root ("Could not find the Next.js package"), so webpack is used. |
| Postgres | embedded, on **54721**, database `geoattend_demo` in `D:\bl-e2e\data` |
| `.env` | created from `.env.example` with fresh random secrets (node crypto) and not committed. Settings: `DEMO_MODE=true`, `PAYROLL_ENABLED=true`, `PAYMENT_GATEWAY=mock`, `EMAIL_PROVIDER=outbox`, `SMS_PROVIDER=log`, and a test `RAZORPAY_WEBHOOK_SECRET`. |
| Data | `db:seed` creates company A ("Alpha Traders"), its owner and 3 demo employees. `demo:seed` was not used. `e2e-billing/setup.mjs` adds a platform admin (by SQL, as the platform-ui agent did), creates companies **B** (Bravo) and **C** (Charlie) with their owners through `POST /platform/companies`, and adds an accountant, supervisor and manager to A through `POST /team`. Test passwords are random and kept in `e2e-billing/state.local.json`, which git ignores. |
| Browser | Edge, headless, through `playwright-core` from `D:\ga-e2e\e2e\node_modules` (`chromium.launch({channel:'msedge'})`) |
| API calls | `fetch` with a cookie jar and CSRF header (`e2e-billing/lib.mjs`) |

Scripts: `e2e-billing/01…07-*.mjs`. Raw results with evidence: `e2e-billing/results-*.json`. Screenshots: `docs/billing/screens/e2e-*.png`.

### How dates were moved (time travel)

`POST /platform/billing/run` has no `now` parameter; `runBillingJob(now)` takes one, but only from code. A job run with a future `now` would also be undone by the hourly sweeper, which uses the real date. So dates were moved **backwards in this test database only**:

1. Instalment 2 was brought forward with the platform's own `PATCH /platform/billing/companies/:id/instalments/:id {dueOn: today+7}`. This is the supported route.
2. Once it was invoiced, `subscription_instalments.due_on` and `invoices.due_date` were set together by SQL, in a session with `SET session_replication_role = replica` to get past the trigger that makes issued invoices immutable. The due dates used were today+3, +1, 0, −1 and −4. After each move the billing job was run twice through `POST /platform/billing/run`.
3. For expiry, `subscriptions.starts_on/ends_on` of company C were moved to before the platform grace period, then the job was run.

All of this is in `e2e-billing/03-due-overdue.mjs` (`setDue`) and `05-expiry.mjs`.

## Billing: results

| # | Case | Result | Evidence |
|---|---|---|---|
| B1 | Super admin creates a monthly plan (₹1,500 / 1 month), an annual plan (₹18,000 / 12 months, 1 instalment) and an annual commitment paid monthly (₹24,000 / 12 months, 12 instalments); a duplicate plan code is refused | **PASS** | results-01: 201 ×3; `PLAN_CODE_TAKEN` 409 |
| B1 | Plans assigned: A → annual paid monthly, B → monthly, C → annual | **PASS** | 201 ×3, all ACTIVE |
| B1 | A's schedule: 12 × ₹2,000, monthly from the start date (29 Nov … 29 Oct, 28 Feb clamped); commitment ₹24,000; only the first instalment is invoiced | **PASS** | results-01 B1.3 and B1.4 |
| B1 | Invoice number `TS/2627/000001`: 14 characters (limit 16); one gap-free series across companies; title "Invoice" (no seller GSTIN, so no GST) | **PASS** | B1.4, B3.2 |
| B2 | First instalment paid with **Pay now** on the dashboard → test payment window (mock) → "Payment received and confirmed" | **PASS** | e2e-01, e2e-02, e2e-03 |
| B2 | Invoice PAID; receipt `TSRC/2627/000001` (its PDF downloads); payment row MOCK / CAPTURED / verified through checkout / applied | **PASS** | results-02 |
| B2 | **Amount paid against the commitment: ₹2,000 paid, ₹22,000 remaining**, 1 of 12 instalments paid | **PASS** | B2.4 and the figures strip in e2e-03 |
| B2 | `payment_successful` e-mail in the outbox (status SENT, provider outbox) with **two PDFs attached**, receipt and invoice: `email_attachments` rows `receipt-TSRC-2627-000001.pdf` (15,064 B) and `invoice-TS-2627-000001.pdf` (17,309 B), both starting `%PDF-` | **PASS** (after fix 1) | B2.5 |
| B3 | Second instalment becomes due: invoice `TS/2627/000004` is issued once it falls within the 7 issue-advance days, and `invoice_generated` is sent with its PDF | **PASS** | results-03a B3.1–B3.3 |
| B3 | Reminders at the configured offsets −7, −3, −1, 0 (due) and +1, +3 (overdue) are each sent once and logged in `billing_reminders` with the message id. **Rerunning the job after every step sends nothing new.** | **PASS** | B3.4–B3.7, B5.4 |
| B4 | Payment declined in the mock window: "Payment failed …" shown; `payment_failed` e-mail sent; ledger `PAYMENT_FAILED` and payment `FAILED` recorded; invoice still ISSUED with ₹2,000 outstanding | **PASS** | e2e-05, B4.1–B4.3 |
| B4 | Retry succeeds: Pay now → Pay (test) → PAID | **PASS** | e2e-10, B5.13 |
| B5 | One day late: instalment OVERDUE, subscription PAST_DUE, not yet read-only (read-only from due + grace 3 + 1); `payment_overdue` sent to the company, and the overdue notice sent once to platform admins | **PASS** | B5.1, B5.2, e2e-06 (grace banner) |
| B5 | Past grace: company **read-only**. `/auth/me` shows `readOnly` and `billing.readOnly`; `subscription_suspended` mail sent; owner writes are refused (403); reads and all `/billing/*` routes work (billing contact saved while read-only); **no data deleted** (users, attendance, workplaces and invoices counted before and after) | **PASS** | B5.3–B5.8 |
| B5 | Read-only banner for owner (with Pay now), accountant (no Pay buttons) and supervisor ("Ask the company owner to pay it") | **PASS** | e2e-07, e2e-08, e2e-09 |
| B5 | **The employee records attendance while the company is read-only**, through the real mobile API: mobile sign-in → notice acknowledged → session started → permissions → location readings → photo intent and upload → `POST /attendance` returns 201 VERIFIED | **PASS** | B5.9 |
| B5 | Verified payment → **access restored automatically**: subscription ACTIVE, read-only lifted, owner writes return 201, `subscription_reactivated` sent to the new billing e-mail; figures show ₹4,000 paid and ₹20,000 remaining | **PASS** | B5.13–B5.16 |
| B6 | **Duplicate webhook**: the same signed `payment.captured` event (same `x-razorpay-event-id`) sent twice → first `APPLIED`, second `duplicate: true`, **one receipt**. A different event (`order.paid`) for the same payment → `ALREADY_APPLIED`. A bad signature → 400, stored as `INVALID_SIGNATURE`. Every event is in `webhook_events`. | **PASS** | results-04 B6.2–B6.6 |
| B6 | A second Pay click reuses the same order; a crafted `amountPaise` in the pay body is refused (400) | **PASS** | B6.1b, B6.1c |
| B7 | Refund by the super admin (₹2,000, full): refund PROCESSED, payment REFUNDED, credit note `TSCN/2627/000001` for ₹2,000 against the invoice, money received net of refunds −₹2,000, `refund_processed` sent with the credit note PDF; a further refund is refused (409) | **PASS** | B7.1–B7.6 |
| B8 | Manual bank transfer recorded by the super admin (UTR, date, proof note): 201, receipt `TSRC/2627/000004` (provider MANUAL), invoice PAID, `payment_successful` sent. Refused: more than the outstanding amount (409), the same UTR again for the same company (409, case-insensitive), a received date in the future (400) | **PASS** | results-04, results-04b |
| B9 | Subscription past its end date and the platform grace: status **EXPIRED**, company read-only, writes 403, **nothing deleted** (users, invoices, receipts, subscriptions) | **PASS** | results-05 B9.1, B9.2 |
| B9 | Reactivation: platform **Renew** → new subscription and invoice `TS/2627/000008`; renewal paid through the verified mock checkout → ACTIVE, writes work, the old subscription kept in history as EXPIRED; `subscription_renewed` and `payment_successful` sent | **PASS** (see open item O2) | B9.4–B9.6 |
| B10 | Super admin dashboard, checked against independent SQL: **MRR ₹5,000** (₹2,000 + ₹1,500 + ₹1,500); **ARR ₹60,000**; **outstanding ₹3,499 on 2 invoices**; **overdue 0**; **failed payments (30 days) 1**; **upcoming renewals 1** (B, 28 Dec, renews automatically); **payments received ₹42,001** (receipts ₹44,001 net of the ₹2,000 refund); 3 companies, 3 active, 0 read-only | **PASS** | results-06, e2e-12 |
| B10 | Platform company billing tab, outstanding report and e-mail log render with no page errors; the e-mail log lists 47 messages, all Sent (outbox) | **PASS** | e2e-11, e2e-13, e2e-14 |

## Multi-company security: results

| # | Case | Result | Evidence (results-07) |
|---|---|---|---|
| M1 | Owner A's invoice list contains none of B's numbers | **PASS** | |
| M2 | Owner A: `GET /billing/invoices/:B`, `/invoices/:B/pdf`, `/receipts/:B/pdf` → 404 | **PASS** | |
| M3 | Owner A's receipts list and payments list (ledger and gateway rows) contain nothing of B | **PASS** | |
| M4 | Owner A: `GET /billing/schedule?subscriptionId=<B's>` → an empty schedule (no B data) | **PASS** | 200 `{subscriptionId:null, instalments:[]}` |
| M5 | Owner A: pay B's invoice (checkout and link) and `payment-link` → 404 | **PASS** | |
| M6 | Owner A: mock-complete, **verify** (with B's valid signature) and cancel on B's order → 404; B's invoice untouched | **PASS** | |
| M7 | A forged checkout signature on A's own order → 400 `INVALID_SIGNATURE` | **PASS** | |
| M8 | Owner A cannot change B's billing e-mail: the company route with `orgId` → 400 (unknown key); the platform route → 401 | **PASS** | |
| M9 | Owner A cannot change its own outstanding, plan or discount. Crafted requests: extra keys on the profile → 400; assign or replace a plan with a 100 % discount, renew with a discount, waive an instalment, void an invoice, change a plan's price, record a manual payment → all 401; invented company routes → 404. The subscription, discount and commitment are unchanged. | **PASS** | |
| M10 | Accountant: all 9 billing GETs 200 (including PDFs); profile change, pay and cancel → 403 | **PASS** | |
| M11 | Supervisor and manager: every billing route 403 | **PASS** | |
| M12 | Employee (mobile token): billing 403, platform 401 | **PASS** | |
| M13 | **43 routes** under `/platform/billing`, `/platform/payments` and `/platform/email` × (no session, owner A, accountant A) → all 401 or 403 | **PASS** | 129 requests, none answered |
| M14/15 | Company bearer token on a platform route → 401; platform session on a company billing route → 401 | **PASS** | |
| M16 | Owner B changes the billing e-mail: saved, audited (`billing.profile.update`), and the previous address gets `account_security_notice` | **PASS** (after fix 2) | results-07b |

## Bugs found and fixed (commits on `bl-e2e`)

1. **`da85411` No billing e-mail was ever sent (critical).** The billing module passed its own data names (`company`, `plan`, `amountDue…`), but the mail templates (`API-CONTRACT-MAIL.md`) require `companyName`, `planName`, `issueDate`, `totalPaise`, `amountPaise`, `daysUntilDue` and others. Every billing mail threw `EmailDataError` (`subscription_activated: companyName is required`, `invoice_generated: totalPaise must be a whole number`). `sendBilling` caught the error and only logged it, so activation, invoice, reminder, overdue, read-only, receipt, failure, refund and reactivation mails all silently vanished. A reminder was also marked as sent in `billing_reminders`, so it was never retried. Fix: `sendBilling` now fills the template fields from the invoice and subscription the mail is about (`mailFields` in `notify.ts`), and each caller adds its own fields (`amountPaise`, `paidAt`, `daysUntilDue`/`daysOverdue`/`graceEndsOn`, `daysLeft`, `creditNoteNumber`). Reminders now show the invoice's outstanding amount instead of the company total. New test `apps/api/test/billing-mail.test.ts`: it fails before the fix and passes after.
2. **`90dc313` The billing e-mail change notice was never sent.** `PUT /billing/profile` queued `account_security_notice` without `event`/`occurredAt`, and `.catch(() => null)` hid the refusal. Fixed; covered in `billing-mail.test.ts`.
3. **`400cae7` Wrong message when read-only for non-payment.** Owners of a company made read-only by an overdue invoice were told "Your TimeSync subscription has ended … renew to make changes again". The code stays `SUBSCRIPTION_EXPIRED`, which clients rely on; the message now says a payment is overdue and to pay it under Billing (`lib/auth.ts`). Covered in `billing-mail.test.ts`.

Regression runs:
- billing-core, billing-schedule, payments-flows, payments-ledger, payments-gateway, email-queue and email-templates: **140 passed, 1 skipped**.
- billing-mail and billing-core after the third fix: 18 passed.
- Full API suite: see the summary at the end.
- `npx tsc --noEmit` in apps/api: clean.

## Open items (not fixed: design decisions or larger)

- **O1. A failed mail queue still uses up the reminder.** `job.ts` inserts the `billing_reminders` row before queueing, and `sendBilling` swallows errors. If queueing ever fails again (bad data, an unexpected database error inside the template), that offset is never sent. Suggestion: insert the log row only when `queueEmail` returns an id. Also consider letting `EmailDataError` fail tests loudly (for example, rethrow when `NODE_ENV=test`), so a contract drift like bug 1 cannot pass CI again. Billing-core and mail owners should decide.
- **O2. Renewal restores access before payment.** After `subscription/renew` on an EXPIRED company, the company is ACTIVE and writable at once (`readOnlyBeforePayment: false`). The renewal invoice then follows the normal due date and grace. The brief says "reactivated after verified payment"; the payment does go through and keeps it active, but it is not what restores access. If access should wait for payment, renew would need to start in a pending state. This is a product decision.
- **O3. A refund forgives the instalment.** A full refund issues a credit note and marks the invoice settled by credit. "Remaining" (₹18,000) did not grow back, so the refunded ₹2,000 is never billed again. This matches `ledger.ts` ("the invoice's outstanding balance does not come back") and is fine for refunds of duplicate payments. When a refund should re-bill, the platform has to issue a new charge manually. Document this for support.
- **O4. Manual payment reference (UTR) is unique per company, not across the platform.** By design (`service.ts`), but worth knowing: the same UTR typed for another company is accepted. This run recorded a ₹1 test transfer on B's invoice that way, and it is counted in the dashboard figures above.
- **O5. No mail when a subscription expires.** `subscription_expiring` is sent only between `ends_on − warningDays` and `ends_on`. A company that jumps past that window (as in this test) gets no expiry mail, and there is no "expired" template.
- **O6. Dashboard dev server.** With node_modules as a junction, `next dev` (Turbopack) fails. Use `--webpack`, or set `turbopack.root`, in junction worktrees.

## Not testable here, and why

- **Razorpay sandbox: BLOCKED, no test credentials.** Everything ran on the mock gateway. It uses Razorpay's id, signature and webhook formats with public development secrets (`modules/payments/mock.ts`). With `PAYMENT_GATEWAY=mock`, `/payments/webhooks/razorpay` answers 404 (checked), so the `RAZORPAY_WEBHOOK_SECRET` in `.env` is unused. The duplicate-webhook test was signed with the mock's webhook secret through `/payments/webhooks/mock`. That route runs the same `handleWebhook` code with the same event-id idempotency. Real Checkout (checkout.js, `payment.failed`, the CSP), real captures and refunds, and Razorpay's webhook retries need sandbox keys.
- **Real e-mail delivery: not tested.** `EMAIL_PROVIDER=outbox` renders, stores and marks messages SENT without delivering them. Each mail was checked in `email_messages` and `email_attachments` (template, recipient, subject, status, PDF bytes), not in a mailbox. SES/Postmark delivery, bounces and spam placement are untested.
- **GST invoices.** No seller GSTIN is configured, so every invoice is "Invoice" with no GST (by design, nothing is invented). The CGST/SGST/IGST split is covered by `billing-core.test.ts`, not by this run.
- **Waiting for real time.** Due dates were moved in the test database, as described above. The hourly sweeper's own billing run was not observed crossing a real midnight.

## Wider API test run

The full API suite was not run here: the attempt ran out of memory alongside the other stacks, and the integration agent runs it. Instead, these files were run serially (`--maxWorkers=1`) after the three fixes: isolation, billing-core, billing-schedule, billing-mail, payments-flows, payments-ledger, payments-gateway, email-queue, email-templates and email-webhooks. Result: **10 files, 189 passed, 1 skipped, 0 failed.**

Handoff to the integrator: run the full suite on `billing` after merging `bl-e2e`. Fix 3 changes a message in `lib/auth.ts`; no other test quotes that text.
