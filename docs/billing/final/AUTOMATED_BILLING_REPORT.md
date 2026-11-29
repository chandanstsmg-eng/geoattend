# Automated billing: job, reminders, overdue/read-only, ledger, company billing page — final report (phase 22)

Date: 29 Nov 2026. Code: `bl-core` (job, ledger) and `bl-ui` (company billing page, banner), both merged into `billing`.
Sources: `AUTOMATED_BILLING_REPORT.md` (bl-core), `COMPANY_BILLING_UI_NOTES.md` (bl-ui), `EMAIL_DELIVERY_REPORT.md` §7,
`PAYMENT_GATEWAY_REPORT.md` › Handoff, `DESIGN.md`.

**Status: built and tested on throw-away databases and in the browser with the mock payment gateway and the outbox e-mail
provider.**
- **Reminder, invoice and overdue e-mails are NOT verified against a real e-mail provider** (SES/SMTP).
- **Payment-driven restoration is NOT verified against the Razorpay sandbox.**
- The run on the integrated branch is pending (report 9).

## Completed features

### The billing job
- **Registration:** JOBS entry `billing` in `modules/jobs/sweeper.ts`, `everyMs: 3600_000`. It runs every hour and is idempotent.
- **Isolation:**
  - It runs on the owner login, one company at a time, each in its own transaction holding that company's billing advisory lock. Payments and platform actions take the same lock, so they never interleave with the job.
  - If one company fails, the others still run. The failure is recorded in `job_failures`.
  - It visits read-only companies too, and never deletes data.
- **Steps:**
  1. **Auto-renew**, `renewalAdvanceDays` before the end, followed by the `subscription_renewed` mail.
  2. **Invoices** for instalments due within `issueAdvanceDays` (default 7):
     - none while the company is suspended;
     - held credit is applied;
     - `invoice_generated` is sent with the PDF attached.
  3. **Statuses:** DUE → OVERDUE the day after the due date; only invoiced instalments can be overdue. Platform admins get `payment_overdue` once per instalment that becomes overdue.
  4. **Reminders** at the offsets in `platform_settings.billing_reminders` (default −7, −3, −1, 0, +1, +3, +7, editable through `PUT /platform/billing/settings/reminders`):
     - **Each (instalment, offset) pair is sent at most once.** `billing_reminders` is UNIQUE on it, and the row is inserted in the same transaction as the mail.
     - After a missed run, only the latest due offset is sent, never a burst.
     - Offsets ≤ 0 send `payment_reminder`; offsets > 0 send `payment_overdue`.
     - The mail carries the company, plan, invoice number, amount due, due date, amount already paid, outstanding, pay link (`DASHBOARD_URL/billing?invoice=<id>`) and support contact.
  5. **Standing:**
     - PAST_DUE while an instalment is overdue.
     - **Read-only from due date + grace days + 1.** Grace comes from the subscription, then the plan, then the platform default. While read-only, admins can read and export, and employees keep recording attendance. `subscription_suspended` is sent when read-only starts.
     - **A verified payment that clears every overdue amount restores ACTIVE immediately** (in the payment transaction) and sends `subscription_reactivated`.
  6. **Expiry warning:** sent once, `warningDays` before the end of a non-renewing term.
- **On demand:** `POST /api/v1/platform/billing/run`.

### Ledger (`ledger.ts`, the signatures in DESIGN.md)
- **`applyVerifiedPayment`:**
  - Idempotent on `paymentId`: a repeat returns `{applied:false}`.
  - Partial payments are allowed. **Overpayment is held as credit**, and that credit is applied automatically to the next invoice.
  - Refused: VOID invoices, credit notes, another company's invoice (404), and amounts ≤ 0.
  - It issues the receipt (TSRC series), syncs the standing and queues `payment_successful` with the receipt and invoice PDFs.
- **`applyRefund`:**
  - Idempotent on `refundId`.
  - Unused credit is taken first. The rest becomes a credit note, and the outstanding balance does not reappear.
  - `REFUND_TOO_LARGE` is refused, and `refund_processed` is sent with the credit-note PDF.
- **`recordFailedPayment`:** idempotent on `attemptId`. It sends `payment_failed` and counts toward the dashboard.
- **The ledger must run on the owner login.** A company connection gets `BILLING_NEEDS_SYSTEM`.
- **E-mail:** sent through `queueEmail`, category `billing`, with a dedupe key per recipient and PDFs as attachments. The idempotency of reminders and payments relies on unique keys in the database, not on mail. A transport error is logged and never undoes a payment.

### Company billing page `/billing` (billing-ui; owner, accountant read-only)
- **Figures strip:** total value (excluding GST), amount paid (n of m), outstanding (overdue since …, or credit held), and the next payment.
- **Subscription card:** red callout when view-only; amber callout "becomes view only on …" during grace.
- **To pay now**, with Pay now (owner only).
- **Instalment schedule** (Month · Amount · Status: Paid, Due, Part paid, Upcoming, Scheduled, Overdue, Waived, Cancelled). Overdue rows are tinted.
- **Invoices:** Tax invoice, Invoice or Credit note, with CGST+SGST or IGST; overdue rows are highlighted; PDF download. `?invoice=<id>`, the link in reminder mails, scrolls to and outlines that invoice. It deliberately does not open Checkout.
- **Receipts, payment history with failure reasons, and Pay by bank transfer:** the seller bank details and instructions as configured, with nothing invented.
- **Billing contact form:** GSTIN check character and state match, validated before sending.
- **Access:** the accountant sees the same page without Pay buttons, with the contact read-only. Managers and supervisors cannot open it.
- **Payment-pending banner** (`components/billing/company-banner.tsx`, levels from `bannerFor()`):
  - **due:** owner only, within 3 days of the due date;
  - **grace:** "… from 2 Dec (in 3 days) the dashboard becomes view only …";
  - **overdue**;
  - **read-only:** "Your data is safe … employees keep recording attendance".

  The owner gets Pay now, the accountant View billing, and the others "Ask the company owner to pay it". Nothing is ever blocked silently.
- **Mobile app: no billing, by store-compliance decision.**

## Tests run and results

| Suite | Result |
|---|---|
| `test/billing-core.test.ts`: reminders once per offset, safe to re-run, only the latest after a missed run; overdue → read-only after grace → restored by payment; idempotent payment; failed attempts; `BILLING_NEEDS_SYSTEM`; overpayment credit; refund → credit note, idempotent, too-large refused; void + reissue; isolation; settings validation; CSV/XLSX/PDF report | 17 / 17 passed |
| `test/billing-schedule.test.ts` | 13 / 13 passed |
| Re-run of the previously failing files | 6 files, 104 / 104 passed |
| Full API suite on `bl-core` | **1181 passed, 1 failed, 11 skipped, 1 todo (1194)** |
| `test/payments-ledger.test.ts` (payments driving the real ledger) | 2 passed (+1 skipped) |
| `npx tsc --noEmit` (apps/api) | clean |
| `lib/billing.test.ts` (13), `lib/billing-api.test.ts` (4), `lib/roles.test.ts` (1), inside the whole admin suite | 144 / 144 passed |
| `npx tsc --noEmit` apps/admin and apps/api, after the merges | clean |
| Browser check (Edge, mock gateway, outbox mail); see below | passed; 0 page errors, 0 console errors |

`lib/billing.test.ts` covers:
- paise formatting with exact BigInt sums;
- the labels, including the 30-day Upcoming window;
- the banner levels by role;
- the checkout state machine: Paid only after verify answers PAID, and a late dismiss cannot cancel a verifying payment;
- the GSTIN mod-36 check character;
- validation of the billing contact.

The browser check (data: plan "Standard annual" ₹24,000 − ₹2,400 = 12 × ₹1,800, no seller GSTIN):
1. The owner's `/billing` shows the banner "₹1,800 is due today".
2. Pay → Verifying → Paid: outstanding ₹0, 2 of 12 paid, receipt and history row, banner gone.
3. Cancel and Decline leave the invoice payable.
4. Contact errors are shown before sending.
5. Grace and read-only banners render, with the summary rewritten in the browser.
6. At 390 px there is no overflow.

Screenshots: `docs/billing/screens/company-*.png` (10).

## Failed tests

- **On `bl-core`:** `vercel-production.test.ts` start-up refusal, a 60 s timeout under parallel load. It passes alone (31 passed, 1 skipped).
- **On `bl-core`:** an earlier one-off `migration-rollback-chain` ordering flake.
- **Banners:** the grace and read-only banners were checked by rewriting the API response in the browser, not by letting an invoice really go overdue. The logic is unit-tested.
- **Not checked:** the accountant view in the browser (no accountant login in the test database).
- **The job's timing:** hourly runs, a real missed run, and a reminder sequence spread over days were tested only in the API tests, not on a running server over time.

## Blocked integrations

- **Billing e-mails: BLOCKED.** No e-mail provider credentials, sending domain or DNS. Affected: `invoice_generated` with the PDF, `payment_reminder`, `payment_overdue`, `payment_successful`, `payment_failed`, `refund_processed`, `subscription_*`. Rendering and queueing are tested against local fakes and the outbox only.
- **Payment-driven restoration: BLOCKED.** No Razorpay test credentials. The ledger is exercised with `provider: 'MOCK'` only.

## Missing credentials

- **E-mail:** `EMAIL_PROVIDER` and its variables; `EMAIL_FROM_BILLING` (recommended); `EMAIL_REPLY_TO` and `EMAIL_SUPPORT_ADDRESS`/`EMAIL_SUPPORT_PHONE`, the support contact shown in reminders. Plus the DNS records. See report 7.
- **Payments:** `PAYMENT_GATEWAY=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. See report 3.
- **`DASHBOARD_URL`:** the public HTTPS dashboard address, used by the pay link in reminder mails.
- **Seller bank details and payment instructions** for the "Pay by bank transfer" card, entered in `/platform/settings`. They are empty by default.

## External provider dependencies

- The e-mail provider (SES recommended), for every billing notification.
- Razorpay, for online payments that clear overdue amounts.
- None for the job's scheduling. It runs on the app's own sweeper.

## Security concerns

- **The job and the ledger run on the owner login,** which bypasses RLS by design. A company connection gets `BILLING_NEEDS_SYSTEM`. Company isolation in the ledger relies on explicit checks (another company's invoice → 404, tested).
- **Read-only never blocks billing routes** (`/api/v1/billing/*` is exempt), so a company that must pay can always reach the payment flow.
- **The company UI shows Paid only after verify answers PAID.** It never trusts the checkout handler alone.
- **Billing mail goes to suspended companies too,** by design, so that suspension notices arrive.
- **Time zone:** the billing date is India time, while the 032 standing uses UTC. Expect up to one day of difference around midnight IST in the 032 end-date grace.

## Remaining implementation work

1. **Reminder pay links point to the dashboard** (`DASHBOARD_URL/billing?invoice=<id>`), not to a Razorpay Payment Link. The payments handoff suggests `startPayment(invoiceId, 'link', { kind: 'system' })` for a "pay now" link that works without signing in. This is not wired yet.
2. Schedule daily payment reconciliation and alert on mismatches (report 3).
3. Pass the seller support contact to billing mail as `data.supportEmail` once `platform_settings.billing` has it.
4. Poll the invoice while a payment is PENDING. Today the page refreshes with the 5-minute summary.
5. Check the accountant view in the browser, and watch a real overdue-to-read-only cycle on staging.
6. Run the integrated end-to-end test (report 9).

## Source notes

- **Superseded e-mail stub note.** The billing-core report says the e-mail stub "sends nothing without `SMTP_URL`" and cannot deduplicate. That described the stub on `bl-core`. On `billing` the real `bl-mail` module, with dedupe, an outbox and retries, has replaced it.
- **Banner text.** `summary.banner` from the API is not used for the banner's wording; the dashboard builds the text from `figures`. Both exist, so the two can diverge if one is changed.
