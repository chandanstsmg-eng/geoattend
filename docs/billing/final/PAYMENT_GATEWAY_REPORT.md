# Payment gateway (Razorpay) — final report (phase 18)

Date: 29 Nov 2026. Code: branch `bl-pay`, merged into `billing` (402e2ba). Company checkout UI: `bl-ui`, merged (2318ae2).
Sources: `PAYMENT_GATEWAY_REPORT.md` (bl-pay), `COMPANY_BILLING_UI_NOTES.md` and `PLATFORM_UI_NOTES.md` (bl-ui),
`API-CONTRACT-PAYMENTS.md`, `research/PAYMENT_GATEWAY_RESEARCH.md` (bl-docs).

**Status: built, tested with mocks/fixtures. NOT verified against the Razorpay sandbox (test mode).** Testing used the
mock gateway and a stubbed Razorpay API (`fetch` stub, synthetic HMAC secrets, no network). No real or test-mode payment
was made, no live key was used, and nothing was pushed or deployed.

## Completed features

### API
- **Migration 052:** `payment_orders`, `payments`, `refunds`, `manual_payments` and `webhook_events`, with foreign keys to `invoices`. Every table has RLS, the company login can only read them, and a rollback exists.
- **Gateway interface:** `PaymentGateway { createOrder, verifyCheckoutSignature, verifyWebhook, parseEvent, fetchPayment, capturePayment, listPayments, createPaymentLink, cancelPaymentLink, refund }`.
- **Razorpay adapter:** REST calls with `fetch` and basic auth (no SDK). It has a 15 s timeout and error mapping that never carries secrets.
- **Mock gateway:** returns deterministic, Razorpay-shaped ids, signatures and webhooks. It is refused in production.
- **Company endpoints (owner only):**
  - `POST /api/v1/billing/invoices/:id/pay`
  - `POST /api/v1/billing/invoices/:id/payment-link`
  - `POST /api/v1/billing/payments/verify`
  - `POST /api/v1/billing/payments/cancel`
  - `POST /api/v1/billing/payments/mock/complete` (mock only)

  The history is billing-core's `GET /api/v1/billing/payments`, which carries `gatewayPayments`.
- **Webhook:** `POST /api/v1/payments/webhooks/razorpay`. It is mounted before `express.json` so it receives the raw body.
- **Platform endpoints:** payments list and detail, manual bank transfer, refund, payment links, reconciliation (up to 31 days), sync, and the webhook event log.
- **Rules enforced:**
  - **The client never sets the amount.** `{ mode }` only; `.strict()` rejects `amountPaise` with 400. The amount is the outstanding balance of the invoice, read under a row lock.
  - **No duplicate orders.** An open order is reused. A `PENDING` row is committed before the gateway is called. A unique index allows one open order per invoice and kind, and a concurrent request gets 409 `PAYMENT_IN_PROGRESS`.
  - **An invoice is marked paid only after the gateway confirms it.** The HMAC is checked against our stored order id, and the payment is fetched from Razorpay. It must be `captured` (an `authorized` payment is captured first) with the same amount and currency. A redirect or the browser handler alone never marks anything paid. A mismatch returns 409 `PAYMENT_MISMATCH`, and a payment that is not yet captured stays `PENDING`.
  - **Each payment is applied once.** Verify, every webhook and sync all go through `recordGatewayPayment`, which upserts on `(gateway, gateway_payment_id)` and calls the ledger only while `applied_at IS NULL`. Statuses never move backwards.
  - **Webhooks:**
    - The signature is checked over the raw bytes with a constant-time compare.
    - An invalid delivery gets 400 and is stored with a hash only. It cannot squat the event id, because the unique index covers valid events only.
    - A valid event is processed in the same transaction it is stored in. A duplicate gets 200 `{duplicate:true}`. A failure is rolled back and answered 500, so Razorpay retries.
    - Out-of-order events are handled: refund before capture, and a link's `payment.captured` before `payment_link.paid`.
  - **Lock order:** billing lock, then order, then payment or refund, then invoice. This fixed a deadlock seen under load.
  - **Refunds:** full or partial, with `X-Refund-Idempotency`. Refunds made on the Razorpay dashboard are learnt from the webhook. A refund of a manual payment is recorded at once.
  - **Manual bank transfer:**
    - The reference must be unique per company.
    - The amount cannot exceed the outstanding balance, and the date cannot be in the future.
    - A proof note is required.
    - Both the platform log and the company log record it.
  - **Reconciliation** reports `MISSING_LOCALLY`, `NOT_APPLIED`, `STATUS_DIFFERS`, `AMOUNT_DIFFERS` and `MISSING_AT_GATEWAY`, and is read-only. Sync records one payment through the normal path.
  - **Config:**
    - Production refuses the mock gateway.
    - Razorpay needs a key id, a key secret and a webhook secret of at least 16 characters that differs from the key secret.
    - Production refuses `rzp_test_` keys unless `RAZORPAY_ALLOW_TEST_KEYS=true`.
    - Outside production, `rzp_live_` keys are refused.
    - If none of this is set, online payments answer 503 `PAYMENTS_NOT_CONFIGURED`, and manual transfers still work.
- **Card data never reaches our servers.** We keep only the method, card network and last 4 digits, a masked UPI id, the bank or wallet, fees, and error codes.

### Company web checkout (billing-ui, merged from the UI notes)
- **Flow** (`components/billing/company-checkout.tsx`):
  1. `pay {mode:'checkout'}`.
  2. `checkout.js` is injected on the first Pay click only.
  3. `new Razorpay({...})` opens the payment window.
  4. The handler moves to "Verifying payment… Do not close this page" and calls `verify`.
  5. Paid is shown only when `verify` answers `PAID`. `PENDING` shows "being confirmed — you do not need to pay again".
  6. `ondismiss` calls `cancel`.
- **During a payment:** Pay buttons are disabled, and leaving the page asks first.
- **Mock mode:** a labelled "Test payment (mock gateway)" window with Cancel, Decline and Pay.
- **CSP** (`apps/admin/next.config.ts`) adds the Razorpay origins only when `PAYMENT_GATEWAY=razorpay` at build time:
  - `script-src https://checkout.razorpay.com`
  - `frame-src https://api.razorpay.com https://checkout.razorpay.com`
  - `connect-src https://api.razorpay.com https://lumberjack.razorpay.com`
  - `img-src https://*.razorpay.com`
- **Mobile:** no payment UI, by store-compliance decision (report 8).

### Platform console (platform-ui)
- Record bank transfer, Refund… (with a confirm step), payments per company, and refunds per payment.
- The **Reconciliation** tab, with "Fetch and apply" for `MISSING_LOCALLY` and `NOT_APPLIED`.

### Not in v1 (by decision)
No automatic recurring charges: no card-on-file, UPI Autopay or e-mandate. These would need a mandate registered by the customer, a pre-debit notice at least 24 h ahead (RBI) and additional authentication above ₹15,000. Out of scope unless authorised.

## Tests run and results

| Suite | Result |
|---|---|
| `test/payments-gateway.test.ts`. Covers the Razorpay adapter against a stubbed `fetch`: checkout and webhook signatures, request body and basic auth, refund idempotency header, links, pagination, error mapping; the mock gateway; the key rules | 19 / 19 passed |
| `test/payments-flows.test.ts`. Covers the HTTP API with the mock gateway and a mocked ledger; see below | 29 / 29 passed, including the re-run after the merge |
| `test/payments-ledger.test.ts` against the **real** billing-core ledger (bl-core @ 238e41c): checkout → verify → PAID with one receipt, 2 webhooks change nothing; manual transfer → PAID; refund → credit note | 2 passed (+1 marker skipped) |
| `isolation`, `migration-rollback-chain` (051 + 052), `security`, `deploy-config`, `dates`, `tenancy`, `audit-tenant-inventory` | passed |
| `npx tsc --noEmit` (apps/api) | clean |
| Admin `npm test` (bl-ui, after merging bl-core, bl-pay, bl-mail): `lib/billing.test.ts` 13, including the checkout state machine; `billing-api.test.ts` 4; `roles.test.ts` 1 | 144 / 144 passed (whole admin suite) |
| Browser check, **mock gateway only** (Edge, :4711/:3711) | Pay → mock window → no request to any razorpay.com host → "Verifying…" → PAID. Balances were refetched: paid ₹1,800 → ₹3,600, 2 of 12, outstanding ₹0, receipt TSRC/2627/000002, banner gone. Cancel → "Nothing was charged". Decline → FAILED message. 0 console errors |

`payments-flows.test.ts` covers:
- order reuse, and 6 concurrent starts producing 1 order;
- an owner cannot set the amount;
- the verify variants: valid, invalid signature, not captured, authorized, amount mismatch, failed;
- duplicate webhooks, and a forged event that cannot squat the event id;
- **concurrent verify plus 2 webhooks, 3 times over: the ledger is called once each time**;
- cross-company and role refusals, and the company login cannot write the payment tables (42501);
- manual transfer rules, partial and full refunds, a dashboard refund arriving by webhook, and reconciliation → sync.

## Failed tests

Full API suite on `bl-pay` after merging bl-core @ 238e41c: the payments suites passed. Many unrelated suites failed under parallel load with 500/503 "database unavailable", because other agents were running suites at the same time; these pass when re-run alone. Four failures remained when run alone:
1. `audit-permission-matrix.test.ts` (9 tests): the 13 payment routes were not in MATRIX. Integration commit 5d9a9df on `billing` adds them. **No re-run result is recorded in the sources.**
2. `platform-console.test.ts`, "every platform route that changes something writes the platform audit log". This concerns billing-core's `/platform/billing/...` routes.
3. `roles.test.ts`, accountants: billing-core's `/api/v1/billing/...` routes are open to accountants.
4. `penetration.test.ts` / `audit-tenant-cross.test.ts` C2b: `GET /api/v1/billing/invoices/:id` answers 400 instead of 404 for another company's id.

The billing-core report says penetration, audit-tenant-cross, platform-console and roles were fixed and re-run (6 files, 104 / 104). The order of these runs against the payments run is not recorded. **The integrated `billing` branch has no full-suite result yet.** That run is pending in report 9.

Not exercised at all:
- the real Razorpay Checkout (checkout.js, `handler`, `payment.failed`, `ondismiss`);
- payment links paid by a customer;
- refunds against a real gateway payment;
- a reconciliation with real gateway data. The UI went only as far as the dialog and an empty mismatch list.

## Blocked integrations

- **Razorpay test mode: BLOCKED. No test credentials.** Nothing has been verified against the sandbox: Orders, Checkout, payment fetch and capture, Payment Links, Refunds, the payments list, and real webhook delivery and signatures.
- **The CSP origins are unverified.** They are the commonly documented set, but Razorpay's CSP page could not be fetched. Check the browser console on the first sandbox run.
- **Unconfirmed in Razorpay's docs, and not relied on:**
  - the field order of the payment-link callback signature (we never mark paid from a redirect);
  - the exact `payment.captured` / `payment.failed` sample payloads;
  - the `rzp_test_` / `rzp_live_` prefix as a documented rule.

## Missing credentials

Create these in the Razorpay Dashboard, in **Test mode**:
1. API keys (Account & Settings → API Keys): `RAZORPAY_KEY_ID=rzp_test_…` and `RAZORPAY_KEY_SECRET`. The secret is shown only once.
2. A webhook (Account & Settings → Webhooks):
   - URL: `https://<public API host>/api/v1/payments/webhooks/razorpay`. It must be public HTTPS on port 443, so for local tests use a tunnel. The domain must not contain "razorpay".
   - Secret: at least 16 random characters, different from the key secret. This becomes `RAZORPAY_WEBHOOK_SECRET`.
   - Events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`, `refund.failed`.
   - Alert e-mail: the ops address.
3. Payment Capture: automatic, which is the default.
4. On a non-production API, set `PAYMENT_GATEWAY=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. A production-mode staging server additionally needs `RAZORPAY_ALLOW_TEST_KEYS=true`. `PAYMENT_CHECKOUT_NAME` is optional.
5. **The dashboard build also needs `PAYMENT_GATEWAY=razorpay`.** The CSP is fixed at build time, and without it the browser blocks Checkout.

Later, for live mode, and only with the owner's approval:
- KYC: business PAN, signatory PAN, the GST certificate or UDYAM plus one more business document, ID, and a bank account.
- Razorpay website verification: the site must have Contact, Pricing, Terms, Privacy, and Cancellation/Refund pages.
- Live keys, set on production only.

## External provider dependencies

- Razorpay: Orders API, Standard Checkout (`https://checkout.razorpay.com/v1/checkout.js`), Payments (fetch, capture, list), Payment Links, Refunds, and Webhooks. Webhooks need a 2xx answer within 5 s; Razorpay retries for 24 h and may deliver out of order.
- Razorpay test data, for the sandbox run: card 4100 2800 0000 1007, UPI `success@razorpay` and `failure@razorpay`.
- Fallback gateways (Cashfree, PayU) are possible through the same interface but not built. Stripe India is invite-only, per the research.

## Security concerns

- **Secrets:**
  - Secrets come only from env. They are never logged and never appear in errors.
  - The mock secrets are public by design, and the mock is refused in production.
  - Live keys are refused outside production.
- **Webhook endpoint:**
  - The signature is its authentication, so it needs no cookies or CSRF.
  - Rate limit 600/min, raw body limit 256 kB.
  - The payload is stored only when the signature is valid.
- **Rate limits:** 30/min per user on pay, verify, link, refund and sync.
- **Company isolation:** RLS on all five tables, with read-only rights for the company login. Every owner-path write checks the company, and another company's id answers 404.
- **Over-payment is possible:** if a checkout order and a payment link for the same invoice are both paid, both are real money. Both are recorded, the excess becomes credit through the ledger, and reconciliation shows it.
- **No webhook secret rotation.** Research suggests `RAZORPAY_WEBHOOK_SECRET_PREVIOUS` so retried events signed with an old secret still verify. It is not implemented, so rotating the secret can drop events that are mid-retry. Reconciliation and sync are the recovery path.
- **`webhook_events` is platform data kept under RLS.** The integrator may move it to `NOT_TENANT_DATA` and revoke the company SELECT.
- **PCI:** card data stays on Razorpay's hosted Checkout and links, which keeps our PCI scope minimal.

## Remaining implementation work

1. **The sandbox run.** Once the test keys and webhook secret exist, pay an invoice by:
   - checkout;
   - payment link;
   - a failed payment;
   - a partial and then a full refund;
   - a reconciliation for the day.

   Confirm that each webhook lands once in `GET /api/v1/platform/payments/webhook-events`, and check the CSP in the console. Only then record "verified against Razorpay test mode".
2. Schedule `reconcile(yesterday, yesterday)` as a daily job and alert on mismatches. Today it runs on demand only.
3. Wire Razorpay payment links into reminder e-mails with `startPayment(invoiceId, 'link', { kind: 'system' })`. Today reminders link to `DASHBOARD_URL/billing?invoice=<id>` (see report 5).
4. UI follow-ups:
   - poll the invoice while a payment is `PENDING` (today it refreshes with the 5-minute summary or a reload);
   - optionally add a "pay by link" button;
   - show payment links and webhook events in the platform console;
   - optionally return the receipt number from `verify`.
5. Optional: webhook secret rotation, and Cashfree or PayU fallback adapters.
6. Recurring auto-debit (UPI Autopay / e-mandate) only if the owner authorises it as a separate project.

## Source notes

- **Read-only companies and the pay routes.** The payments report says these routes are refused with 403 `SUBSCRIPTION_EXPIRED` and asks for them to be added to `allowedWhenReadOnly`. Billing-core's report says `/api/v1/billing/*` is already exempt. On the integrated `billing` branch, `lib/auth.ts:247` exempts `/api/v1/billing/`, which covers the four routes. The payments note is out of date.
- **`GET /api/v1/billing/payments`.** The company UI notes say it is defined twice (core and pay). The payments report says the pay version was dropped. On `billing` only billing-core's route exists, so accountants can read the payment history.
