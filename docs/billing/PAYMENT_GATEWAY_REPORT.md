# Payment gateway — phase 18 B/C report (payments agent, branch `bl-pay`)

Date: 29 Nov 2026. Status: **implemented and tested against the mock gateway and a stubbed Razorpay API. Not
verified against Razorpay's sandbox — BLOCKED: no Razorpay test credentials** (see below). No real payment was made;
no live key was used; nothing was pushed or deployed.

## What is implemented

| Area | Where |
|---|---|
| Migration 052: `payment_orders` (orders and payment links), `payments`, `refunds`, `manual_payments`, `webhook_events`; FKs to `invoices` (051); RLS on all; company login **read-only** on all of them (writes go through the payment code on the owner login after checking the company, like the 051 billing tables); rollback `docs/migrations/052_rollback.sql` | `apps/api/src/db/migrations/052_payments.sql` |
| Gateway interface `PaymentGateway { createOrder, verifyCheckoutSignature, verifyWebhook, parseEvent, fetchPayment, capturePayment, listPayments, createPaymentLink, cancelPaymentLink, refund }` | `modules/payments/gateway.ts` |
| Razorpay adapter: REST with `fetch` + basic auth (no SDK), 15 s timeout, error mapping that never carries secrets | `modules/payments/razorpay.ts` |
| Mock gateway: deterministic, Razorpay-shaped ids/signatures/webhooks with public dev secrets; refused in production | `modules/payments/mock.ts` |
| Flows: start payment (idempotent), verify checkout, cancel, payment links, refunds, manual transfers, sync, history | `modules/payments/service.ts` |
| Webhooks: raw body, signature, once per event id, same-transaction processing, retry-safe | `modules/payments/webhooks.ts` |
| Reconciliation (gateway vs us, date range ≤ 31 days) | `modules/payments/reconcile.ts` |
| Routes | `modules/payments/payments.routes.ts`, mounted in `app.ts` (webhook router **before** `express.json`) |
| Settings `PAYMENT_GATEWAY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_ALLOW_TEST_KEYS`, `PAYMENT_CHECKOUT_NAME`; `paymentConfigErrors()` used by `productionConfigErrors()` and at start outside production | `config.ts`, `.env.example` |
| API contract for the UI | `docs/billing/API-CONTRACT-PAYMENTS.md` |

### Endpoints
Company (owner only; supervisors, managers, accountants, employees → 403; invoice ids scoped with `scope: 'invoice'`):
`POST /api/v1/billing/invoices/:id/pay` · `POST /api/v1/billing/invoices/:id/payment-link` ·
`POST /api/v1/billing/payments/verify` · `POST /api/v1/billing/payments/cancel` ·
`POST /api/v1/billing/payments/mock/complete` (mock gateway only, never production). The company's payment history is
billing-core's `GET /api/v1/billing/payments`, which returns our `payments` rows as `gatewayPayments` (two routes on
one path would collide, so mine were dropped).
Webhook: `POST /api/v1/payments/webhooks/razorpay` (and `/mock` only with the mock gateway).
Platform: `GET /api/v1/platform/payments` · `GET /api/v1/platform/payments/:id` · `POST /api/v1/platform/payments/manual` ·
`POST /api/v1/platform/payments/:id/refund` · `POST /api/v1/platform/payments/links` ·
`GET /api/v1/platform/payments/reconciliation` · `POST /api/v1/platform/payments/sync` ·
`GET /api/v1/platform/payments/webhook-events`.

### How the rules are enforced
- **Amount never from the client.** `pay` accepts only `{ mode }` (`.strict()`: `amountPaise` → 400). The amount is
  `total − paid − credited` of the invoice read `FOR UPDATE`.
- **No duplicate orders.** Under the invoice lock: an open order for the same invoice, kind, amount and gateway is
  returned again (`reused: true`). Otherwise a `PENDING` row (receipt = invoice number, then `/2`, `/3`…;
  `idempotency_key = <gateway>:<kind>:<receipt>` unique) is committed **before** the gateway call; a unique partial
  index allows one open order per invoice and kind, so a concurrent request gets 409 `PAYMENT_IN_PROGRESS`. A gateway
  failure marks the row `FAILED`; the next try uses the next receipt. Razorpay itself rejects a duplicate receipt.
  An order whose amount no longer matches (part paid by transfer) is `SUPERSEDED` (links are also cancelled).
- **Paid only after gateway confirmation.** `verify` checks `HMAC_SHA256(order_id|payment_id, key_secret)` using
  **our stored order id**, then **fetches the payment** from the gateway: it must be for that order, `captured` (an
  `authorized` one is captured via the API first), same amount and currency. Only then, inside one transaction,
  `applyVerifiedPayment` is called. Signature valid but not captured → `PENDING` (webhook finishes it); amount differs
  → 409 `PAYMENT_MISMATCH`, never applied. A redirect or the checkout handler alone never marks anything paid.
- **Applied once.** Every path (verify, each webhook event, sync) goes through `recordGatewayPayment`, which upserts the
  payment by `(gateway, gateway_payment_id)`, takes its row lock, and calls the ledger only while `applied_at IS NULL`.
  Statuses never move backwards (captured stays captured). Refunds likewise via `refunds.applied_at`.
- **Webhooks.** Signature over the raw bytes with the webhook secret (constant-time compare). Invalid → 400, stored
  with `signature_valid=false`, hash only, payload `NULL`; the unique index on event id covers **valid** events only,
  so a forged delivery cannot block the genuine event. Valid → inserted and processed in the **same transaction**;
  duplicate event id already processed → 200 `{duplicate:true}` without reprocessing; a failure rolls back, is marked
  `ERROR` and is processed again on Razorpay's retry (500). Processing is DB-only (no gateway calls), well inside
  Razorpay's 5 s. Out-of-order deliveries: `refund.processed` before the capture event records the payment from the
  refund event's payment entity first; `payment.captured` for a link payment before `payment_link.paid` is ignored and
  the `payment_link.paid` event applies it. Events for orders that are not ours are acknowledged and ignored.
- **Failures and cancellation.** `payment.failed` (webhook or verify) → payment `FAILED`, order stays open for another
  attempt, `recordFailedPayment` once per payment. Closing checkout → `cancel` records it; invoice stays unpaid.
- **Lock order** (no deadlocks with billing-core): every payment transaction takes billing-core's per-company
  `billingLock` first (the ledger takes it too), then the order, then the payment/refund, then the invoice (in the
  ledger). The first full-suite run, before this, showed verify + webhooks deadlocking under load.
- **Refunds** (platform): full or partial up to what is not already refunded/pending; gateway first with
  `X-Refund-Idempotency: refund_<our id>` and our refund id in `notes`, then `applyRefund` when processed (now or on
  `refund.processed`). Refunds made on the Razorpay dashboard are learnt from the webhook and applied once.
  A refund of a manual payment is recorded as processed at once.
- **Manual bank transfer** (platform): reference unique per company (case-insensitive), amount ≤ outstanding, date
  not in the future, proof note required; `applyVerifiedPayment` with provider `MANUAL`; platform audit + company audit.
- **Reconciliation**: kinds `MISSING_LOCALLY` (with `forOurOrder`), `NOT_APPLIED`, `STATUS_DIFFERS`, `AMOUNT_DIFFERS`,
  `MISSING_AT_GATEWAY`; read-only. `sync` records one gateway payment through the normal path. `reconcile(from,to)`
  needs no request and can be scheduled as a job (not scheduled yet — see Handoff).
- **Card data**: never touches our servers (Checkout / payment links). We keep method, card network + last 4, masked
  UPI id (`su•••@okaxis`), bank, wallet, fee/tax, error code/description. No contact details from the gateway.
- **Configuration**: production refuses `PAYMENT_GATEWAY=mock`; Razorpay needs key id, key secret and webhook secret
  (≥ 16 chars, ≠ key secret); production refuses `rzp_test_` keys unless `RAZORPAY_ALLOW_TEST_KEYS=true`; outside
  production `rzp_live_` keys are refused at start **and** by `currentGateway()`. Unset in production = no online
  payments (503 `PAYMENTS_NOT_CONFIGURED`); manual transfers still work.

### Not in v1: automatic recurring charges
No card-on-file, UPI Autopay or e-mandate charging. Razorpay Subscriptions would need a **mandate registration** by
the customer (UPI Autopay: VPA authorisation, mandates up to ₹1,00,000; eNACH/e-mandate via netbanking/debit card/
Aadhaar) and, under RBI's e-mandate framework, a **pre-debit notification at least 24 hours before each debit** and an
additional factor of authentication above the frictionless limit (₹15,000 per debit for most categories). That is a
separate product decision (consent flow, notifications, failure handling, cancellation) and is **out of v1 unless
authorised**. Every instalment is paid by the owner (checkout or payment link) or by bank transfer.

## Sources (Razorpay official docs, read 29 Nov 2026)
- Orders API, create: https://razorpay.com/docs/api/orders/create.md (amount in paise, currency, receipt ≤ 40 chars and unique, notes ≤ 15, `partial_payment`); index https://razorpay.com/docs/api/orders/ ; payments of an order https://razorpay.com/docs/api/orders/fetch-payments.md
- Standard Checkout integration and signature: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps.md (`order_id + "|" + razorpay_payment_id`, HMAC-SHA256 with key secret; use the server's order id; `modal.ondismiss`, `payment.failed`)
- Payments: https://razorpay.com/docs/api/payments/fetch-with-id.md · capture https://razorpay.com/docs/api/payments/capture.md · list https://razorpay.com/docs/api/payments/fetch-all-payments.md (`from`/`to` Unix seconds, `count` ≤ 100, `skip`)
- Capture settings: https://razorpay.com/docs/payments/payments/capture-settings.md and https://razorpay.com/docs/payments/payments/capture-settings/api.md
- Payment links: https://razorpay.com/docs/api/payments/payment-links/create-standard.md · https://razorpay.com/docs/payments/payment-links/apis.md · events https://razorpay.com/docs/webhooks/payment-links.md
- Webhooks: https://razorpay.com/docs/webhooks · validate/test https://razorpay.com/docs/webhooks/validate-test.md (X-Razorpay-Signature over raw body; `x-razorpay-event-id`; 2xx within 5 s; retries with back-off for 24 h; out-of-order delivery) · setup https://razorpay.com/docs/webhooks/setup-edit-payments.md · https://razorpay.com/docs/payments/dashboard/account-settings/webhooks.md · orders https://razorpay.com/docs/webhooks/orders.md · refunds https://razorpay.com/docs/webhooks/refunds.md · https://razorpay.com/docs/payments/refunds/subscribe-to-webhooks.md
- Refunds: https://razorpay.com/docs/api/refunds/create-normal.md (`X-Refund-Idempotency`, statuses pending/processed/failed)
- Test mode: https://razorpay.com/docs/payments/payments/test-card-details.md (`success@razorpay` / `failure@razorpay`, test cards) · API keys https://razorpay.com/docs/payments/dashboard/account-settings/api-keys.md
- Subscriptions / UPI Autopay / e-mandate: https://razorpay.com/docs/payments/subscriptions/supported-payment-methods.md ; RBI 24-hour pre-debit notice and ₹15,000 limit also from the compliance research on branch `bl-docs` (`docs/billing/research/PAYMENT_GATEWAY_RESEARCH.md`).

Not confirmed from the docs (so not relied on): the payment-link **callback** signature's field order (we never mark
paid from a link redirect — only from the signed webhook or a gateway fetch); the exact `payment.captured` /
`payment.failed` webhook sample (we read `payload.payment.entity`, the shape confirmed for `order.paid`, refund and
payment-link events); the `rzp_test_`/`rzp_live_` prefix as a documented rule (it is Razorpay's universal key
format; our check would need a change only if Razorpay changed it).

## Tests and results (vitest, embedded Postgres throw-away DBs, synthetic secrets, no network)
| File | Tests | Result |
|---|---|---|
| `test/payments-gateway.test.ts` — Razorpay adapter with stubbed `fetch`: checkout signature valid/invalid (other order, payment, secret, truncated, garbage), webhook signature over raw bytes (re-serialised body fails, key secret ≠ webhook secret, no secret = refuse), order body + basic auth, fetch payment keeps no contact details, id validation before any call, refund idempotency header, payment links, pagination, error mapping; mock gateway; settings: mock refused in production, live/test key rules, `currentGateway()` refuses mock in production and live keys outside it | 19 | 19 passed |
| `test/payments-flows.test.ts` (re-run after the merge: 29 passed) — HTTP API + mock gateway, ledger mocked with `vi.mock`: order reuse on retry, 6 concurrent starts → 1 order, owner cannot set the amount, gateway failure → new receipt, void not payable; verify: valid → applied once (retry no-op), invalid signature refused and nothing stored, not captured → PENDING not applied, authorized → captured then applied, amount differs → 409 not applied, failed → `recordFailedPayment` once and same order payable again, cancel leaves unpaid; webhooks: duplicate event id processed once, other event for same payment `ALREADY_APPLIED`, bad signature refused/stored invalid/not applied and cannot squat the event id, `payment.failed` once, **concurrent verify + 2 webhooks ×3 → ledger once each**, unknown orders ignored, bad JSON, wrong gateway 404; payment link reuse + `payment_link.paid` once; company B cannot start/verify/cancel/mock-complete/view A's; employee, supervisor, manager, accountant 403; company accounts get 401 on platform routes; company login cannot write payment tables (42501); manual transfer once + duplicate reference + over-outstanding + both audits; partial + remaining refund, `refund.processed` after → ledger once, over-refund and re-refund 409; dashboard refund via webhook once; reconciliation `MISSING_LOCALLY` → sync → resolved, > 31 days 400; platform listing and webhook log | 29 | 29 passed |
| `test/payments-ledger.test.ts` — the **real** ledger (bl-core @ 238e41c merged): checkout → verify → invoice PAID with one receipt, then 2 webhooks change nothing; manual transfer → PAID; refund → PROCESSED + credit note | 2 (+1 marker, skipped) | 2 passed |
| `isolation`, `migration-rollback-chain` (051 + 052), `security`, `deploy-config`, `dates`, `tenancy`, `audit-tenant-inventory` | — | passed |

`npx tsc --noEmit` (apps/api): clean.

**Full API suite** (`npx vitest run`, after merging bl-core @ 238e41c): the payments suites pass. Under full parallel
load on this machine many unrelated suites failed with 500/503 "database unavailable" (other agents were running
suites at the same time); re-run on their own, they pass except the ones below:
- `audit-permission-matrix.test.ts` (9 tests): the hand-written MATRIX does not list the 13 new payment routes yet (lines in Handoff). Expected; not my file.
- `platform-console.test.ts` "every platform route that changes something writes the platform audit log": only **bl-core's** `/platform/billing/...` routes are listed (mine audit in the handler).
- `roles.test.ts` accountants: bl-core's `/api/v1/billing/...` routes allow accountants, outside the test's allowed-path list.
- `penetration.test.ts` / `audit-tenant-cross.test.ts` C2b: bl-core's `GET /api/v1/billing/invoices/:id` answers 400 instead of 404 for another company's id. Before this merge, the full suite with all my routes passed both files.

## BLOCKED: sandbox verification (no Razorpay test credentials)
To verify against Razorpay's test mode the user must create (Dashboard in **Test mode**):
1. **API keys**: Account & Settings → API Keys → Generate Key → `RAZORPAY_KEY_ID=rzp_test_…`, `RAZORPAY_KEY_SECRET=…` (secret shown once).
2. **Webhook**: Account & Settings → Webhooks → Add New Webhook
   - URL: `https://<public API host>/api/v1/payments/webhooks/razorpay` (public HTTPS, port 443; not localhost — for local tests use a tunnel; the URL must not contain "razorpay" in its **domain**, the path is fine)
   - Secret: a random string ≥ 16 chars, different from the key secret → `RAZORPAY_WEBHOOK_SECRET`
   - Active events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`, `refund.failed`
   - Alert email: the ops address.
3. **Capture**: Account & Settings → Payment Capture → automatic (default) — our verify also captures an authorized payment.
4. Set `PAYMENT_GATEWAY=razorpay` and the three variables on a non-production server (or `NODE_ENV=production` staging with `RAZORPAY_ALLOW_TEST_KEYS=true`).
5. Then run, with test card 4100 2800 0000 1007 / UPI `success@razorpay` and `failure@razorpay`: pay an invoice by checkout, by payment link, a failed payment, a partial and full refund, and a reconciliation for the day; confirm each webhook lands once in `GET /api/v1/platform/payments/webhook-events`.
Live keys only after website verification by Razorpay and only on production.

## Security notes
- Secrets only from env; never logged, never in errors (gateway errors carry code + description only). Mock secrets are public by design and the mock is refused in production.
- Signatures: HMAC-SHA256, constant-time compare, hex validated, our stored order id used.
- Webhook endpoint: rate-limited (600/min), 256 kB raw limit, no auth cookies involved, no CSRF needed (signature is the authentication); payload stored only when the signature is valid.
- Company isolation: RLS on all five tables; company login has SELECT only; every owner-path write checks the invoice/order company explicitly before writing on the owner login; cross-company ids answer 404.
- Per-user rate limit (30/min) on pay/verify/link/refund/sync.
- Over-payment: a checkout order and a payment link of the same invoice could both be paid; both are real money and both are recorded (ledger must accept an excess — see Handoff); reconciliation shows it.

## Handoff
- **billing-core**: the ledger (bl-core @ 238e41c) is used as is: called inside our owner-login transaction, `paymentId` = `payments.id`, `attemptId` = `payments.id`. Its overpayment-as-credit rule covers a checkout and a link both being paid. Your failures listed above (accountant access on `/billing/*`, 400 vs 404 on `GET /billing/invoices/:id`, platform audit on `/platform/billing/*`) are yours to settle. Keep `billingLock` exported: payments take it first.
- **billing-core / reminders**: for a "pay now" link in reminder mails call `startPayment(invoiceId, 'link', { kind: 'system' })` from `modules/payments/service.ts` (returns `shortUrl`, reused while the amount is unchanged). Optionally schedule `reconcile(yesterday, yesterday)` daily and alert on mismatches.
- **Integrator — `lib/auth.ts`** (not mine): a company past its grace period is read-only, so `POST /api/v1/billing/invoices/:id/pay`, `/payment-link`, `/payments/verify` and `/payments/cancel` are refused with 403 `SUBSCRIPTION_EXPIRED` — exactly the companies that must pay. Add `/api/v1/billing/invoices/` + `/pay|/payment-link` and `/api/v1/billing/payments/` to `allowedWhenReadOnly`. Suspended companies cannot sign in at all; they pay by transfer (platform records it) or by a payment link sent by the platform.
- **Integrator — `test/isolation.test.ts`**: `webhook_events` is platform data kept under RLS (rows visible to a company only once matched to it); no change needed. If preferred, move it to `NOT_TENANT_DATA` and revoke the SELECT grant.
- **Integrator — permission matrix tests** (`audit-permission-matrix.test.ts`, `audit-tenant-inventory.test.ts`, `docs/audit/PERMISSION_MATRIX.md`): add the new routes —
  ```
  POST   /api/v1/billing/invoices/:id/pay                           O
  POST   /api/v1/billing/invoices/:id/payment-link                  O
  POST   /api/v1/billing/payments/verify                            O
  POST   /api/v1/billing/payments/cancel                            O
  POST   /api/v1/billing/payments/mock/complete                     O
  GET    /api/v1/platform/payments/                                 PLATFORM
  GET    /api/v1/platform/payments/reconciliation                   PLATFORM
  GET    /api/v1/platform/payments/webhook-events                   PLATFORM
  POST   /api/v1/platform/payments/manual                           PLATFORM
  POST   /api/v1/platform/payments/links                            PLATFORM
  POST   /api/v1/platform/payments/sync                             PLATFORM
  GET    /api/v1/platform/payments/:id                              PLATFORM
  POST   /api/v1/platform/payments/:id/refund                       PLATFORM
  ```
  The platform `:id` routes and `/billing/payments/verify|cancel` check the company themselves (404 for another company's).
- **billing-ui**: build from `docs/billing/API-CONTRACT-PAYMENTS.md`. Show "paid" only from `verify`'s `PAID`; on `PENDING` poll the invoice. With `gateway: "MOCK"` call `/payments/mock/complete` instead of loading checkout.js. CSP: the dashboard needs `https://checkout.razorpay.com` in `script-src` and `frame-src`/`connect-src` for `https://api.razorpay.com` (dashboard app's CSP, not the API's).
- **mail**: templates `payment_successful`, `payment_failed`, `refund_processed` are queued by the ledger (billing-core), not by payments.
