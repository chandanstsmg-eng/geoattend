# Automated billing: job, reminders, overdue/read-only, ledger, company billing page — final report (phase 22)

Date: 29 Nov 2026. Code: `bl-core` and `bl-ui`, merged into `billing` with the integration and `bl-e2e` fixes. State:
`billing` @ 8e36454.
Sources: `AUTOMATED_BILLING_REPORT.md`, `COMPANY_BILLING_UI_NOTES.md`, `BILLING_END_TO_END_TEST_REPORT.md`,
`EMAIL_DELIVERY_REPORT.md`, `PAYMENT_GATEWAY_REPORT.md`, the integration run.

**Status: built and tested end to end, on the real API and database with the mock payment gateway and the outbox e-mail
provider.**
- **Billing e-mails are NOT verified against a real e-mail provider.** They are rendered, stored with their PDFs and marked SENT by the outbox, but never delivered.
- **Payment-driven restoration is NOT verified against the Razorpay sandbox.**

## Completed features

### The billing job (`billing`, hourly, idempotent)
- **Isolation:** runs on the owner login, one company at a time, under the company's billing lock. One company failing never stops the others. It visits read-only companies too, and never deletes data.
- **Two transactions per company** (f8f1bf8): first issue, then remind. Payment links for the reminders are made in between, never under the lock.
- **Steps:**
  1. **Auto-renew** `renewalAdvanceDays` before the end. A lapsed subscription renews into "awaiting payment" (report 4).
  2. **Invoices** `issueAdvanceDays` (7) before the due date. Credit held is applied first, and `invoice_generated` is sent with the PDF.
  3. **DUE → OVERDUE** the day after the due date. Platform admins are told once per instalment.
  4. **Reminders** at the platform offsets (default −7, −3, −1, 0, +1, +3, +7):
     - **each (instalment, offset) once only**;
     - after a missed run, only the latest due offset is sent;
     - offsets ≤ 0 send `payment_reminder`, offsets > 0 send `payment_overdue`;
     - the mail carries the invoice's own outstanding amount and **a Razorpay payment link when the gateway makes links**, otherwise the dashboard billing page.

     **Bookkeeping** (2b0e361): the mail is queued first and the `billing_reminders` row is written after it, in the same transaction. A mail that could not be queued is not marked as sent; it is counted (`reminderFailures`) and retried next run, and the dedupe key prevents a second copy.
  5. **Standing:**
     - PAST_DUE while overdue;
     - **read-only from due date + grace + 1**: admins can read and export, employees keep recording attendance;
     - **a verified payment that clears the overdue amount restores ACTIVE at once** and sends `subscription_reactivated`.
  6. **Access-limited mail** (fabac37): when a subscription becomes EXPIRED, or read-only begins (overdue past grace, suspended, or a renewal awaiting payment), `subscription_suspended` is sent **once per subscription and state**. It says what happened, that the data is kept, and how to pay or renew.
  7. **Expiry warning** once before the end of a non-renewing term.
- **On demand:** `POST /api/v1/platform/billing/run`.

### Ledger
- **`applyVerifiedPayment`:**
  - idempotent on `paymentId`;
  - partial payments allowed;
  - overpayment held as credit and auto-applied;
  - refuses VOID invoices, credit notes, another company's invoice and amounts ≤ 0;
  - issues a receipt, syncs the standing, and sends `payment_successful` with the receipt and invoice PDFs.
- **`applyRefund`:** idempotent. Credit is taken first, the rest becomes a credit note, and the outstanding balance does not reappear. `REFUND_TOO_LARGE` is refused. Sends `refund_processed`.
- **`recordFailedPayment`:** idempotent. Sends `payment_failed`.
- **The ledger must run on the owner login** (otherwise `BILLING_NEEDS_SYSTEM`).

### Billing e-mail now actually sent (critical fix)
- **Before the fix, no billing e-mail of any kind was ever queued.** The billing module sent its own field names, and the mail templates require `companyName`, `planName`, `issueDate`, `totalPaise`, `amountPaise`, `daysUntilDue` and others.
- Every mail failed the template checks, and the error was logged and swallowed. Reminders were still marked as sent, so they were never retried.
- Fixed in `da85411` (bl-e2e) and `f8f1bf8` (billing): fields are filled from the invoice and subscription, and each caller adds its own.
- In tests, billing mail errors are now **rethrown**, so a mismatch fails the test that causes it (`BILLING_MAIL_ERRORS=log` opts back into logging).
- Tests: `billing-mail.test.ts` (fails before the fix, passes after), and billing-core "billing e-mail", which requires all 11 billing templates in `email_messages`.

### Company billing page `/billing` (owner; accountant read-only)
- **Content:** figures strip, subscription card, To pay now, schedule, invoices (overdue highlighted; `?invoice=<id>` from mails), receipts, payment history, bank transfer details, billing contact form.
- **Payment-pending banner levels:**
  - due (within 3 days);
  - grace ("from … the dashboard becomes view only");
  - overdue;
  - read-only ("Your data is safe … employees keep recording attendance");
  - **renewal awaiting payment** (5f071ff);
  - plain "view only" when nothing is overdue.
- **Who sees what:** the owner gets Pay now, the accountant View billing, the others "Ask the company owner to pay it".
- **Messages on refused changes** while read-only now give the real reason: a payment is overdue (400cae7), or a renewal invoice must be paid (b7674c4). The old message said the subscription had ended. The code `SUBSCRIPTION_EXPIRED` is kept for clients.
- **A billing-contact change** sends `account_security_notice` to the previous address (90dc313; before the fix it was never sent).
- **The mobile app has no billing** (store compliance).

## Tests run and results

| Run | Result |
|---|---|
| **Integration full API suite** (`billing` @ 8e36454) | 88 files, **1,415 passed**, 1 failure (load; see below) |
| Integration `tsc` api + admin; admin `npm test` | clean; **158 / 158** (includes `lib/billing.test.ts` with the renewal-pending banner) |
| **Billing end-to-end** (`bl-e2e`) | **116 checks, all PASS**; see the table below |
| New suites | `billing-mail.test.ts`, `billing-reminders-retry.test.ts` (queue down → no row and no mail; queue back → one reminder; mail error in a test → 500 and nothing half-issued), `billing-renewal.test.ts` |
| Serial regression (`--maxWorkers=1`) | 10 files, 189 passed, 1 skipped, 0 failed; after round 2: billing and payments files 64 + 1 skipped, then 5 / 29 / 4 |

End-to-end billing checks:

| Check | What it showed |
|---|---|
| B2 | `payment_successful` with **two PDFs** attached: receipt 15,064 B and invoice 17,309 B, both valid `%PDF-` |
| B3 | Instalment 2 invoiced 7 days ahead (`TS/2627/000004`) with `invoice_generated` and its PDF. Reminders −7, −3, −1, 0, +1, +3 **each sent once and logged with the message id; re-running the job sends nothing new** |
| B4 | Declined payment → `payment_failed` |
| B5 | One day late → OVERDUE / PAST_DUE, `payment_overdue` to the company and once to the platform admins. Past grace → **read-only**: owner writes 403, reads and `/billing/*` work, **no data deleted** (users, attendance, workplaces and invoices counted). Banners for owner, accountant and supervisor. **The employee records attendance through the real mobile API (201 VERIFIED) while read-only.** A payment restores ACTIVE, writes return 201, and `subscription_reactivated` is sent |
| B9 | Expiry: one `subscription_suspended` (the job ran twice, it was sent once). The renewal invoice and "pay the renewal invoice" mail |
| B10 | The e-mail log lists 47 messages, all Sent (outbox) |

## Failed tests

- **Integration:** `audit-tenant-cross` C5a `EADDRINUSE` under load. It passes 19/19 alone.
- **End-to-end bugs found and fixed:**
  - no billing mail sent (critical);
  - billing-contact notice not sent;
  - wrong read-only message;
  - reminder marked sent when its mail failed;
  - renewal activating before payment;
  - UTR unique only per company;
  - no mail when access was limited.

  All are re-tested PASS.
- **One results-04 FAIL row** was a wrong test input. It passed when re-run in results-04b.
- **Not testable here:**
  - the hourly sweeper crossing a real midnight (dates were moved backwards in the test database);
  - GST invoices (no seller GSTIN);
  - real delivery.

## Blocked integrations

- **Billing e-mails: BLOCKED.** No e-mail provider credentials, sending domain or DNS. Affected: `invoice_generated`, `payment_reminder`, `payment_overdue`, `payment_successful`, `payment_failed`, `refund_processed`, `subscription_*`. Each was checked in `email_messages` and `email_attachments`, not in a mailbox.
- **Payment-driven restoration and reminder payment links: BLOCKED.** There are no Razorpay test credentials. With the mock gateway, reminders link to the dashboard. The gateway-link path is unit-tested.

## Missing credentials

- **E-mail:** `EMAIL_PROVIDER` and its settings, which are **required in production**. Also `EMAIL_FROM_BILLING`, `EMAIL_REPLY_TO`, `EMAIL_SUPPORT_ADDRESS` / `EMAIL_SUPPORT_PHONE`, and DNS. Report 7.
- **Payments:** `PAYMENT_GATEWAY=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plus `PAYMENT_GATEWAY=razorpay` in the dashboard build. Report 3.
- **`DASHBOARD_URL`:** the public HTTPS dashboard address.
- **Seller bank details and payment instructions,** in `/platform/settings`. Empty by default.

## External provider dependencies

The e-mail provider (SES recommended) and Razorpay. The job itself runs on the app's own sweeper.

## Security concerns

- **The job and the ledger run on the owner login,** which bypasses RLS by design. Company checks in the ledger are explicit, with cross-company 404 tested.
- **Read-only never blocks billing routes,** so a company that must pay can always pay.
- **"Paid" is shown only after the server verifies.**
- **Silently swallowed mail errors were the cause of the critical bug.** Production still logs, rather than throws, billing mail errors, so a future template mismatch would again be visible only in logs. Monitor the logs for `EmailDataError`, and the `reminderFailures` count.
- **Billing mail reaches suspended companies too,** by design.
- **Time zone:** India date for billing, UTC for the 032 grace.

## Remaining implementation work

1. Verify billing mail with the real provider (report 7) and payment links with Razorpay test mode (report 3).
2. Add an alert on billing mail errors and `reminderFailures` in production.
3. Pass the seller support contact as `data.supportEmail` once the seller profile is filled.
4. Poll the invoice while a payment is PENDING.
5. Check the accountant view, and a real overdue → read-only cycle over real days, on staging.

## Source notes

- **The `SMTP_URL` stub.** The component report's note that "the stub sends nothing without `SMTP_URL`" is superseded. The real mail module is in place.
- **The e-mail critical bug.** The component report did not catch it, because no billing mail was ever queued. It was found in the end-to-end run.
- **Reminder pay links.** The component report says reminders link to the dashboard. On `billing` they use a Razorpay payment link when the gateway makes links.
