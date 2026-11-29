# Payment gateway (Razorpay) — final report (phase 18)

Date: 29 Nov 2026. Code: `bl-pay`, merged into `billing` (402e2ba), with the integration and `bl-e2e` fixes. State:
`billing` @ 8e36454 (includes migration 054). Company checkout: `bl-ui`.
Sources: `PAYMENT_GATEWAY_REPORT.md`, `API-CONTRACT-PAYMENTS.md`, `COMPANY_BILLING_UI_NOTES.md`, `PLATFORM_UI_NOTES.md`,
`BILLING_END_TO_END_TEST_REPORT.md`, `research/PAYMENT_GATEWAY_RESEARCH.md`, the integration run.

**Status: built, tested with mocks and fixtures. NOT verified against the Razorpay sandbox (test mode).**
- Every test and the full end-to-end run used the mock gateway: Razorpay-shaped ids, signatures and webhooks, with public development secrets.
- The Razorpay adapter has only run against a stubbed `fetch`.
- No real or test-mode payment was made. Nothing was deployed.

## Completed features

### API
- **Migration 052:** `payment_orders`, `payments`, `refunds`, `manual_payments` and `webhook_events`. RLS on all of them, and the company login can only read. Rollback included.
- **Migration 054:** a manual-payment bank reference (UTR) is **unique across the whole platform**. The unique index is on the reference with spaces removed and case ignored, and replaces 052's per-company index. Rollback included.
- **The `PaymentGateway` interface** with the Razorpay adapter (REST with `fetch` and basic auth, 15 s timeout, errors never carry secrets) and the mock adapter (refused in production).
- **Company endpoints (owner only):**
  - `POST /api/v1/billing/invoices/:id/pay`
  - `/invoices/:id/payment-link`
  - `/payments/verify`
  - `/payments/cancel`
  - `/payments/mock/complete` (mock gateway only)

  History is the one `GET /api/v1/billing/payments` route (billing-core's), which owners and accountants can read. **These routes work while the company is read-only**, because `lib/auth.ts` exempts `/api/v1/billing/`; test in b9794b3.
- **Webhook:** `POST /api/v1/payments/webhooks/razorpay`, raw body, mounted before JSON parsing. `/mock` exists only with the mock gateway; with the mock on, the Razorpay route answers 404.
- **Platform endpoints:** list and detail, manual bank transfer, refund, payment links, reconciliation (up to 31 days), sync, webhook event log.
- **Daily reconciliation job `payments-reconcile`** (12a0954): it runs for the previous day with a real gateway and is skipped on mock. While differences exist it fails, so they show on the job list, and as an operations alert after three days running.
- **Reminder e-mails carry a Razorpay payment link** when the gateway makes links (f8f1bf8): `startPayment(invoiceId,'link',{kind:'system'})`, reused while the amount is unchanged. Otherwise they link to the dashboard billing page.
- **Rules:**
  - **The amount never comes from the client.** Extra keys → 400.
  - **One open order per invoice and kind.** A concurrent start → 409.
  - **An invoice is paid only after the HMAC check on our stored order id *and* a gateway fetch** showing it captured, with the same amount and currency.
  - **Each payment is applied once,** whether it arrives through verify, a webhook or sync.
  - **Webhooks:**
    - the signature is checked over the raw bytes;
    - each event is processed once, by event id;
    - an invalid delivery is stored but cannot squat the event id;
    - a failure rolls back and is answered 500, so Razorpay retries;
    - out-of-order events are handled.
  - **Lock order:** billing lock, then order, then payment, then invoice.
  - **Refunds** use `X-Refund-Idempotency`. Refunds made on the Razorpay dashboard are learnt from the webhook.
  - **Manual transfer:**
    - the UTR must be unique across the platform, enforced in code under an advisory lock and by migration 054;
    - the amount cannot exceed the outstanding balance;
    - the date cannot be in the future;
    - a proof note is required;
    - both audit logs record it.
  - **Config:**
    - production refuses the mock gateway;
    - Razorpay needs a key id, a key secret and a webhook secret (at least 16 characters, different from the key secret);
    - `rzp_test_` keys are refused in production unless `RAZORPAY_ALLOW_TEST_KEYS=true`;
    - `rzp_live_` keys are refused outside production.
  - **Card data never reaches our servers.**
- **Not in v1:** recurring auto-debit (UPI Autopay / e-mandate). It needs a mandate from the customer, a pre-debit notice 24 h ahead, and extra authentication above ₹15,000.

### Company web checkout (billing-ui)
- **Flow:**
  1. Pay now: `pay {mode:'checkout'}`.
  2. `checkout.js` is loaded on the first click only.
  3. The handler shows "Verifying payment… Do not close this page" and calls `verify`.
  4. **"Paid" is shown only when `verify` answers PAID.** PENDING shows "being confirmed — you do not need to pay again".
  5. Dismissing the window calls `cancel`.
- **Mock mode:** a labelled test window.
- **CSP:** the Razorpay origins are added only when the dashboard is **built** with `PAYMENT_GATEWAY=razorpay`:
  - `script-src checkout.razorpay.com`
  - `frame-src api/checkout.razorpay.com`
  - `connect-src api.razorpay.com lumberjack.razorpay.com`
  - `img-src *.razorpay.com`
- **The mobile app has no payment UI** (report 8).

### Platform console
Record bank transfer, Refund… with a confirm step, payments per company, and Reconciliation with "Fetch and apply".

## Tests run and results

| Run | Result |
|---|---|
| **Integration full API suite** (`billing` @ 8e36454) | 88 files, **1,415 passed**, 1 failure (`audit-tenant-cross` C5a `EADDRINUSE` under load; 19/19 alone) |
| Integration `tsc` api + admin; admin tests | clean; 158 / 158 |
| **Billing end-to-end, payment checks** (`bl-e2e`, mock gateway, Edge browser) | **all PASS**; see the table below |
| Multi-company payment checks (M5–M7) | Owner A paying, linking, mock-completing, **verifying with B's valid signature** or cancelling B's order → 404, and B's invoice is untouched. A forged signature on A's own order → 400 `INVALID_SIGNATURE` |
| Component suites | `payments-gateway` 19/19, `payments-flows` 29/29 (with the platform-wide UTR, read-only pay and reconcile-job tests added), `payments-ledger` 2/2 (+1 skipped) |
| Serial regression after the e2e fixes | 10 files, 189 passed, 1 skipped, 0 failed. Then billing and payments files 64 + 1 skipped, then 5 / 29 / 4 |

End-to-end payment checks:

| Check | What it showed |
|---|---|
| B2 | Pay now → mock window → "Payment received and confirmed". Invoice PAID, receipt `TSRC/2627/000001`, payment CAPTURED and applied. ₹2,000 paid, ₹22,000 remaining. `payment_successful` mail with receipt and invoice PDFs |
| B4 | A declined payment shows "Payment failed", sends `payment_failed`, and records the ledger row; the invoice stays open. Retry → PAID |
| B5 | A payment while read-only restores access at once |
| B6 | The same signed event sent twice → applied once and `duplicate:true`, one receipt. Another event for the same payment → `ALREADY_APPLIED`. A bad signature → 400, stored as invalid. A second Pay click reuses the order. A crafted `amountPaise` → 400 |
| B7 | Full refund by the super admin → PROCESSED, credit note `TSCN/2627/000001`, `refund_processed` with its PDF. A second refund → 409 |
| B8 | Bank transfer → receipt, PAID. Refused: more than outstanding (409); the same UTR again, case-insensitive (409); **the same UTR at another company, with spaces and case ignored (409)**; a future date (400) |
| B9 | A renewal invoice paid by Pay now or by bank transfer → ACTIVE |

## Failed tests

- **Integration:** the single load-related failure above. No payment test failed.
- **Resolved since the component run:**
  - the permission-matrix entries for the 13 payment routes (5d9a9df);
  - accountant access and 400-instead-of-404 on another company's invoice (fixed in bl-core; M2, M10 pass);
  - platform audit on billing routes (d12dd12).
- **Not exercised:**
  - real Razorpay Checkout (checkout.js, `payment.failed`, the CSP in a browser);
  - real capture and refund;
  - Razorpay's own webhook retries and signatures;
  - a customer paying a real payment link;
  - a reconciliation with real gateway data.

## Blocked integrations

- **Razorpay test mode: BLOCKED.** No test credentials. None of these has been verified against the sandbox: Orders, Checkout, payment fetch and capture, Payment Links, Refunds, the payments list, and webhook delivery and signatures.
- **The CSP origins are unverified.** Razorpay's CSP page could not be fetched. Check the browser console on the first sandbox run.
- **Not confirmed in Razorpay's docs:**
  - the field order of the payment-link callback signature (we never mark paid from a redirect);
  - sample payloads for `payment.captured` and `payment.failed`;
  - the key prefix as a documented rule.

## Missing credentials

Create these in the Razorpay Dashboard, in **Test mode**:
1. **API keys:** `RAZORPAY_KEY_ID=rzp_test_…` and `RAZORPAY_KEY_SECRET` (the secret is shown once).
2. **A webhook:**
   - URL `https://<public API host>/api/v1/payments/webhooks/razorpay`, public HTTPS on port 443 (use a tunnel locally; the domain must not contain "razorpay");
   - a secret of at least 16 random characters, different from the key secret: `RAZORPAY_WEBHOOK_SECRET`;
   - events `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`, `refund.failed`;
   - the ops alert e-mail.
3. **Payment Capture:** automatic.
4. **On a non-production API:** `PAYMENT_GATEWAY=razorpay` plus the three variables. On a staging server running in production mode, also `RAZORPAY_ALLOW_TEST_KEYS=true`. `PAYMENT_CHECKOUT_NAME` is optional.
5. **The dashboard build also needs `PAYMENT_GATEWAY=razorpay`,** or the CSP will block Checkout.

Later, for live mode, only with the owner's approval:
- KYC: business PAN, signatory PAN, GST certificate or UDYAM, ID, and a bank account;
- website verification: Contact, Pricing, Terms, Privacy and Refund pages;
- live keys on production only.

## External provider dependencies

- **Razorpay:**
  - Orders, Standard Checkout, Payments (fetch, capture, list), Payment Links, Refunds;
  - Webhooks: a 2xx answer within 5 s, retries for 24 h, possibly out of order.
- **Sandbox test data:** card 4100 2800 0000 1007; UPI `success@razorpay` and `failure@razorpay`.
- **Fallbacks (not built):** Cashfree and PayU, through the same interface. Stripe India is invite-only.

## Security concerns

- **Secrets:** taken from env only. They are never logged and never put in errors. The mock is refused in production, and live keys are refused outside it.
- **Webhooks:** the signature is the authentication. Limits: 600 per minute and a 256 kB body. A payload is stored only when its signature is valid.
- **Abuse limits:** 30 per minute per user on pay, verify, link, refund and sync.
- **Company isolation:** RLS, and the company login is read-only. Owner-path writes check the company. Cross-company ids answer 404 (tested end to end, M5–M7).
- **Webhook secret rotation is not implemented.** There is no "previous secret" setting, so events still being retried under an old secret would fail after a rotation. The daily reconciliation job and sync are the recovery path. Rotate only with care.
- **Over-payment:** a checkout and a payment link for the same invoice can both be paid. Both are recorded, the excess is held as credit, and reconciliation shows it.
- **Without the payment settings, online payments are off** (503 `PAYMENTS_NOT_CONFIGURED`) and bank transfers still work. Adding Razorpay keys to any deployment is the owner's decision.

## Remaining implementation work

1. **The sandbox run, once test keys and the webhook secret exist:**
   - checkout, payment link, a failed payment, partial and full refund, reconciliation;
   - each webhook landing once in `GET /api/v1/platform/payments/webhook-events`;
   - the CSP, in the browser console.

   Only then record "verified against Razorpay test mode".
2. **Webhook secret rotation** (accept a previous secret for a limited time).
3. **UI follow-ups:**
   - poll while a payment is PENDING;
   - optionally a "pay by link" button;
   - show payment links and the webhook log in the platform console;
   - optionally return the receipt number from `verify`.
4. **Recurring auto-debit,** only as a separate project, if the owner authorises it.

## Source notes

The contradictions in the component reports are resolved on `billing`:
- **Read-only companies can pay.** The exemption in `lib/auth.ts` covers it, with a test.
- **There is one `/billing/payments` route.**
- **The UTR is now unique across the platform,** in code and by migration 054. The e-2e report's handoff note that the index was "still per company" is out of date.
- **Reminder payment links and the daily reconciliation job,** listed as remaining in the payments report, are now built.
