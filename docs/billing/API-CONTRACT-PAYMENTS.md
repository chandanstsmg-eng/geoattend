# API contract — payments (phase 18 B/C)

Owner: payments agent, branch `bl-pay`. Money is integer **paise**. Errors use the usual shape
`{ "error": { "code": "...", "message": "...", "details"?: ... } }`. Company routes need a signed-in **owner**
(cookie + `X-CSRF-Token`, or bearer); supervisors, managers, accountants and employees get 403. Platform routes need a
platform administrator (`/api/v1/platform/...`, platform cookie + CSRF). Card data never reaches our servers:
the browser talks to Razorpay Checkout (or a Razorpay payment link) directly.

## Company (owner only)

### `POST /api/v1/billing/invoices/:id/pay`
Starts (or resumes) paying an issued invoice. The amount is **always the invoice's outstanding balance computed on
the server**; a body with any other key (e.g. `amountPaise`) is refused with 400 `VALIDATION_FAILED`.

Request: `{ "mode"?: "checkout" | "link" }` (default `checkout`).

Response 200, `mode: "checkout"`:
```json
{
  "mode": "checkout",
  "gateway": "RAZORPAY",                // or "MOCK" in development/tests
  "keyId": "rzp_test_xxx",              // public key id for checkout.js (never the secret)
  "orderId": "order_Nx...",             // pass as checkout `order_id`
  "amountPaise": 236000,
  "currency": "INR",
  "invoiceId": "uuid", "invoiceNumber": "TS/2026-27/0001",
  "attemptId": "uuid",                  // our payment_orders.id
  "reused": false,                      // true when an open order for the same invoice and amount was returned again
  "name": "TimeSync", "description": "Invoice TS/2026-27/0001",
  "prefill": { "name": "Owner name", "email": "owner@company.in" }
}
```
Response 200, `mode: "link"`: `{ "mode": "link", "gateway", "paymentLinkId", "shortUrl", "amountPaise", "currency", "invoiceId", "invoiceNumber", "attemptId", "reused" }`.

Calling it again (double click, retry after a network error) returns the **same** open order while the outstanding
amount is unchanged; it never creates a second order or invoice.

Errors: 404 `NOT_FOUND` (not this company's invoice), 409 `INVOICE_NOT_PAYABLE` (paid, void, credit note, nothing
outstanding), 409 `PAYMENT_IN_PROGRESS` (another request is creating the order right now — retry in a second),
503 `PAYMENTS_NOT_CONFIGURED` (no gateway on this server), 502 `GATEWAY_ERROR`.

**Checkout (web).** Load `https://checkout.razorpay.com/v1/checkout.js` and open
`new Razorpay({ key: keyId, order_id: orderId, amount: amountPaise, currency, name, description, prefill, handler, modal: { ondismiss } })`.
In `handler(response)` send the three fields to `/payments/verify` below. **Never show "paid" from the handler alone** —
show the result of verify. `modal.ondismiss` → call `/payments/cancel` (optional) and leave the invoice unpaid.
`rzp.on('payment.failed', …)` → show the error; the owner may try again with the same order (Razorpay allows several
attempts per order). With `gateway: "MOCK"` (development only) do not load checkout.js: call
`POST /api/v1/billing/payments/mock/complete` instead (below).

### `POST /api/v1/billing/payments/verify`
Request: `{ "razorpay_order_id": "order_…", "razorpay_payment_id": "pay_…", "razorpay_signature": "hex" }`
(the checkout handler's response as is). The server checks the signature **and** fetches the payment from the gateway
(status captured — an authorized payment is captured first —, amount, currency and order must match) before the invoice
is marked paid.

Response 200: `{ "status": "PAID" | "PENDING" | "FAILED", "paymentId": "uuid", "invoiceId": "uuid", "applied": true|false }`
- `PAID`: the payment was recorded against the invoice (`applied` false when the webhook had already recorded it).
- `PENDING`: signature valid but the gateway has not captured it yet; the webhook will finish it. Poll the invoice.
- `FAILED`: the gateway reports the payment failed.

Errors: 400 `INVALID_SIGNATURE`, 404 `NOT_FOUND` (order not this company's), 409 `PAYMENT_MISMATCH` (amount, currency
or order differ from ours — never applied), 502 `GATEWAY_ERROR`.

### `POST /api/v1/billing/payments/cancel`
The owner closed checkout. Request `{ "orderId": "order_…" }`. Response 204. The invoice stays unpaid; the open
order remains reusable.

### `POST /api/v1/billing/invoices/:id/payment-link`
Same as `pay` with `mode: "link"` (for the "pay by link" button and reminder emails). Response as above.

### Payment item (platform routes below)
`{ id, invoiceId, invoiceNumber, gateway: "RAZORPAY|MOCK|MANUAL", gatewayPaymentId, status: "CREATED|AUTHORIZED|CAPTURED|FAILED|REFUNDED|PARTIALLY_REFUNDED", amountPaise, refundedPaise, currency, method, instrument: "Visa •••• 1007" | "UPI su•••@razorpay" | null, errorCode, errorDescription, verifiedAt, createdAt, refunds: [{ id, amountPaise, status: "PENDING|PROCESSED|FAILED", reason, createdAt }] }`

### Company payment history
Served by billing-core: `GET /api/v1/billing/payments` (docs/billing/API-CONTRACT-CORE.md) returns the ledger entries
(`items`) and this area's `payments` rows (`gatewayPayments`: `id, invoice_id, gateway, gateway_payment_id, status,
amount_paise, refunded_paise, method, card_network, card_last4, vpa_masked, bank, wallet, error_code,
error_description, verified_at, created_at`). Never card numbers. (An earlier draft of this contract listed
`GET /billing/payments` and `/billing/payments/:id` here; they were dropped to avoid two routes on one path.)

### `POST /api/v1/billing/payments/mock/complete` (development / tests only; 404 unless `PAYMENT_GATEWAY=mock`, never in production)
Request `{ "orderId": "order_mock_…", "outcome": "success" | "failure" }` → `{ "razorpay_order_id", "razorpay_payment_id", "razorpay_signature" }`
to send to `/payments/verify`, exactly like the real checkout handler.

## Webhook (Razorpay → us)

`POST /api/v1/payments/webhooks/razorpay` — raw body, `X-Razorpay-Signature` (HMAC-SHA256 of the raw body with the
webhook secret), `x-razorpay-event-id`. 200 `{ ok: true }` when processed or a duplicate; 400 `INVALID_SIGNATURE`
(stored as invalid, never applied); 500 when processing failed (Razorpay retries). Events handled:
`payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`,
`refund.failed`. Others are stored and ignored. (`/api/v1/payments/webhooks/mock` exists only with the mock gateway.)

## Platform (platform administrators)

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/api/v1/platform/payments` | `orgId?, invoiceId?, status?, gateway?, from?, to? (YYYY-MM-DD), limit, offset` | `{ items: [item + orgId, orgName], total }` |
| GET | `/api/v1/platform/payments/:id` | | item + `orgId`, `orgName`, `manual` (reference, proofNote, receivedOn) |
| POST | `/api/v1/platform/payments/manual` | `{ invoiceId, amountPaise, reference, receivedOn: "YYYY-MM-DD", proofNote, method?: "bank_transfer"|"cheque"|"cash"|"upi_direct" }` | 201 item. 409 `DUPLICATE_REFERENCE`, 409 `AMOUNT_EXCEEDS_OUTSTANDING`, 409 `INVOICE_NOT_PAYABLE` |
| POST | `/api/v1/platform/payments/:id/refund` | `{ amountPaise?: number (default: all refundable), reason }` | 201 `{ refund: {id, gatewayRefundId, amountPaise, status}, payment: item }`. 409 `NOT_REFUNDABLE`, 409 `AMOUNT_EXCEEDS_REFUNDABLE` |
| POST | `/api/v1/platform/payments/links` | `{ invoiceId }` | payment link as in company `mode: "link"` |
| GET | `/api/v1/platform/payments/reconciliation` | `from, to (YYYY-MM-DD, ≤ 31 days)` | `{ from, to, gateway, checked: { ours, gateway }, mismatches: [ { kind, gatewayPaymentId, paymentId?, orgId?, ours?: {status, amountPaise}, theirs?: {status, amountPaise, orderId} } ] }` — kinds `MISSING_LOCALLY`, `NOT_APPLIED`, `STATUS_DIFFERS`, `AMOUNT_DIFFERS`, `MISSING_AT_GATEWAY` |
| POST | `/api/v1/platform/payments/sync` | `{ gatewayPaymentId }` | fetches the payment from the gateway and records it like a verified capture (recovery for `MISSING_LOCALLY` / `NOT_APPLIED`) → `{ status, paymentId, applied }` |
| GET | `/api/v1/platform/payments/webhook-events` | `gateway?, signatureValid?, result?, limit, offset` | `{ items: [{ id, gateway, eventId, eventType, signatureValid, payloadSha256, receivedAt, processedAt, result, attempts, lastError }], total }` |

All platform changes are written to the platform audit log and the company's audit log.
