# Payment gateway research — Razorpay (primary) vs Stripe India vs others

Status: research only, no code. Every rule cites its source and the date it was read (all read **2026-11-29**).
"Not verified" means the official page did not state it or could not be fetched; do not build on it without
checking in the Razorpay test dashboard. Items marked **[CA/lawyer]** need professional review.

Applies to: `apps/api/src/modules/payments/**` (payments agent) and the web checkout (billing-ui).
Names below match `docs/billing/DESIGN.md` (`PAYMENT_GATEWAY`, `PaymentGateway { createOrder,
verifyCheckoutSignature, verifyWebhook, fetchPayment, createPaymentLink, refund }`, `webhook_events.event_id`).

---

## What the user must do / provide

1. **Create a Razorpay account** (email or phone + OTP). Test mode is usable straight away, before KYC
   ("Explore Test Dashboard"). Generate **test** API keys: Dashboard → Account & Settings → API Keys.
   Download the key secret when it is shown; afterwards only the Key Id is visible.
2. **Create a test webhook** in the Razorpay dashboard pointing at
   `https://<api-host>/api/v1/payments/webhooks/razorpay` (port 443, TLS 1.2+), choose a webhook secret, and
   subscribe to the events in §5.3. Give us that secret.
3. **For live mode (later, only when you decide to take real money):** complete KYC — business PAN, authorised
   signatory PAN, GST certificate (or MSME/UDYAM certificate) + one more business document, identity proof,
   bank account (₹1 penny-drop verification) — and submit the website URL. The website must carry
   Contact us, Pricing, Terms and conditions, Privacy policy and Cancellation/Refund policy pages (see §8).
   Razorpay states website verification takes up to 3 working days.
4. **Decide** whether you want automatic recurring debit (Subscriptions / UPI Autopay / e-mandate). It needs a
   separate enablement for some methods and a **mandate registered by the customer** — see §6. Our
   recommendation for v1 is **no auto-debit**: invoice + "Pay now" (Checkout) + Payment Link in reminder emails.
5. **Provide these values** (test first; never commit them — set them as environment variables):

| Env var | Value | Notes |
|---|---|---|
| `PAYMENT_GATEWAY` | `razorpay` (or `mock` for dev/tests only — refused in production per DESIGN.md) | selects the adapter |
| `RAZORPAY_KEY_ID` | `rzp_test_…` / `rzp_live_…` | public; returned to the browser for Checkout. The `rzp_test_`/`rzp_live_` prefix was **not stated** on the API-keys page we read — verify on your dashboard |
| `RAZORPAY_KEY_SECRET` | key secret | server only; signs Checkout and Payment-Link callbacks; Basic-auth password for API calls |
| `RAZORPAY_WEBHOOK_SECRET` | the webhook secret you typed in the dashboard | server only; **different** from the key secret |
| `RAZORPAY_WEBHOOK_SECRET_PREVIOUS` | (optional) old webhook secret during rotation | retried events signed with the old secret must still verify (§5.2) |
| `PUBLIC_WEB_URL` (or the existing app URL var) | e.g. `https://timesync-admin.vercel.app` | Payment Link `callback_url` |

Stripe (`STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`) is **not** needed for v1 — see §2.

---

## 1. Recommendation

- **Razorpay Standard Checkout + Orders API** for "Pay now" on the web dashboard, **Payment Links** for
  reminder emails / offline payers, **webhooks** as the source of truth, **Refunds API** for platform refunds.
  No card data ever reaches our servers (keeps PCI scope minimal, §9).
- **No automatic recurring debit in v1.** If added later, use Razorpay Subscriptions (or recurring tokens)
  only **after a mandate is registered and confirmed** (§6). **Recurring auto-debit requires mandate
  registration with additional-factor authentication by the customer and must never be attempted without
  it** — RBI E-mandate Framework 2026 ¶4(a), ¶5(a) (§6.1). Without a mandate the debit is declined anyway
  (Stripe states the same: "Without a mandate for an off-session payment, the payment will be declined.").
- **Stripe India**: not usable for a new Indian business today — accounts are invite-only (§2).
- **Cashfree / PayU**: viable fallbacks with similar features; keep the `PaymentGateway` interface so an adapter
  can be added later (§3).

## 2. Gateway comparison

| | Razorpay | Stripe (India) | Cashfree | PayU India |
|---|---|---|---|---|
| New Indian business can sign up | Yes, self-serve; test mode before KYC [R-SETUP] | **No — invite-only.** "Businesses from India are not able to sign up for a new Stripe account through our website." [S-INVITE] | Yes (not researched in depth) | Yes (not researched in depth) |
| Hosted checkout (no card data on our server) | Standard Checkout, Payment Links | Checkout / Payment Element | Yes | PayU Hosted |
| Webhook signing | HMAC-SHA256(raw body, webhook secret) in `X-Razorpay-Signature`; `x-razorpay-event-id` [R-WH-VAL] | `Stripe-Signature` (not researched further) | HMAC-SHA256 over timestamp + raw body, base64, `x-webhook-signature` + timestamp header [C-WH] | SHA-512 "reverse hash" with salt; field order differs per product [P-HASH] |
| India e-mandate support | Subscriptions, UPI Autopay, emandate [R-SUB-FAQ] | Only via Subscriptions; pre-debit handled by Stripe partner; waits 26 h for cards [S-IN-REC] | Yes | Yes |
| Published fees (read 2026-11-29) | 2% per successful txn for domestic cards / UPI / netbanking platform fee; up to 3% international; 18% GST on the fee [R-PRICE] — **confirm in your agreement** | n/a | not researched | not researched |

Sources: [R-SETUP] https://razorpay.com/docs/payments/set-up/ · [S-INVITE]
https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india · [C-WH]
https://www.cashfree.com/docs/payments/online/webhooks/signature-verification (from search results; page not
opened) · [P-HASH] https://docs.payu.in/docs/working-with-response-after-a-customer-checkout (from search
results; page not opened) · [R-PRICE] https://razorpay.com/pricing/ · all 2026-11-29.

## 3. Others — notes

- **Cashfree**: sign webhooks with HMAC-SHA256 over `timestamp + rawBody`, base64; verify on the raw body
  (a JSON parser rewriting `170.00` → `170` breaks the signature). Source: Cashfree docs via search,
  2026-11-29 — pages not fetched in full; **not verified**.
- **PayU**: SHA-512 hashes with merchant salt; field order differs per product. Source as above; **not verified**.
- Neither is needed for v1.

---

## 4. Razorpay APIs we need

Base URL `https://api.razorpay.com/v1`, HTTP Basic auth `RAZORPAY_KEY_ID:RAZORPAY_KEY_SECRET`, server side only.
All amounts are integers in **paise** (matches DESIGN.md).

### 4.1 Orders API — `POST /v1/orders`

Source: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/ and
https://razorpay.com/docs/api/orders/create/ (2026-11-29).

| Field | Rule |
|---|---|
| `amount` (required) | integer in currency subunit (₹500 = `50000`). Minimum INR 1.00 (100 paise) — docs are slightly inconsistent on whether 100 itself is allowed; use ≥ 100 |
| `currency` (required) | 3 letters, `INR` |
| `receipt` | max **40 characters**, ASCII recommended; the orders page says it "has to be unique" and is treated as an idempotency key (a second create with the same value is rejected) — **verify this behaviour in test mode**; use e.g. `inv_<invoiceNumber>_<attemptSeq>` |
| `notes` | up to 15 key/value pairs, values ≤ 256 chars — put `org_id`, `invoice_id`, `attempt_id` here |
| `partial_payment`, `first_payment_min_amount` | optional |

Order statuses: `created` → `attempted` (first payment attempt) → `paid` (after capture). A failed payment can be
retried against the same order; an order reaches `paid` only once.

**Capture** (https://razorpay.com/docs/payments/payments/capture-settings/, 2026-11-29): default is automatic
capture; payments `authorized` but not captured within 3 days (or the configured timeout, min 12 minutes) are
auto-refunded. Keep auto-capture on. Late authorisation: Razorpay polls the bank for up to 3 days, so a
"failed/pending" payment can later become `authorized` → `captured` — the webhook handler must handle this.

### 4.2 Standard Checkout and signature verification

Source: integration-steps page above (2026-11-29).

- Browser loads Razorpay Checkout with `key` = `RAZORPAY_KEY_ID`, `order_id`, amount, prefill.
- On success the handler receives `razorpay_payment_id`, `razorpay_order_id`, `razorpay_signature`.
- **Verification formula** (server, our `verifyCheckoutSignature`):

  ```
  generated_signature = hmac_sha256(order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)   // hex digest
  valid = constantTimeEqual(generated_signature, razorpay_signature)
  ```

  `order_id` must come **from our database**, not the `razorpay_order_id` returned by Checkout (docs: "do not
  use the razorpay_order_id returned by Checkout"). A mismatch → reject.
- Docs: "Rely on webhooks for all automation"; when the user flow needs an instant answer, fetch the payment
  (`GET /v1/payments/:id`) and check `status == captured`, `order_id`, `amount`, `currency`. This matches
  DESIGN.md (`/billing/payments/verify` verifies the signature AND fetches the payment before applying).
- Subscriptions use a **different order of fields**:
  `hmac_sha256(razorpay_payment_id + "|" + subscription_id, key_secret)` — source
  https://razorpay.com/docs/payments/subscriptions/integration-guide/ (2026-11-29).

### 4.3 Payment Links — `POST /v1/payment_links/`

Source: https://razorpay.com/docs/api/payments/payment-links/create-standard/ and
https://razorpay.com/docs/payments/payment-links/apis/ (2026-11-29).

| Field | Rule |
|---|---|
| `amount`, `currency` | paise, `INR` |
| `accept_partial` | default `false` — keep false (instalments are separate invoices) |
| `expire_by` | Unix time; default validity 6 months, **max 6 months**, at least 15 minutes ahead |
| `reference_id` | **unique per link**, max 40 chars; reuse → error. Use the invoice number + attempt |
| `customer` | `name`, `email`, `contact` |
| `notify` | `{ sms, email }` — set both `false`; we send our own emails (`payment_reminder`) |
| `callback_url` + `callback_method: "get"` | redirect after payment |
| `notes` | ≤ 15 pairs, ≤ 256 chars |

Callback query params: `razorpay_payment_id`, `razorpay_payment_link_id`, `razorpay_payment_link_reference_id`,
`razorpay_payment_link_status`, `razorpay_signature` (HMAC-SHA256 hex, key = `RAZORPAY_KEY_SECRET`).
Razorpay's page lists the four signed fields but did **not** show the exact concatenation in what we read; the
official Node SDK (`validatePaymentVerification({ payment_link_id, payment_id, payment_link_reference_id,
payment_link_status }, signature, secret)`, https://raw.githubusercontent.com/razorpay/razorpay-node/HEAD/documents/paymentVerfication.md)
and a community SDK indicate
`payment_link_id|payment_link_reference_id|payment_link_status|payment_id`. **Verify against a real test-mode
callback before relying on it.** In any case, treat the callback only as a UX hint — apply the payment from the
`payment_link.paid` / `payment.captured` webhook or after `fetchPayment`.

### 4.4 Refunds — `POST /v1/payments/{payment_id}/refund`

Source: https://razorpay.com/docs/api/refunds/create-normal/ (2026-11-29).

- `amount` (paise; omit = full refund; partial must be < payment amount), `speed` (`normal`, 5–7 working days;
  page also mentions `optimum` — inconsistent), `notes` (≤ 15), `receipt` (our reference, e.g. credit-note no.).
- **Idempotency header** `X-Refund-Idempotency: <key ≥ 10 chars, [A-Za-z0-9_-]>`; retries must send the same key
  and identical body; `409 Conflict` while the first is processing. Use our `refundId`.
- Refund not possible for payments **older than 6 months** (status `failed`).
- Statuses `pending` → `processed` (final) or `failed`. Webhooks: `refund.created`, `refund.processed`,
  `refund.failed`, `refund.speed_changed` (https://razorpay.com/docs/webhooks/payloads/refunds/, 2026-11-29).
- Call `applyRefund` (ledger → credit note) on `refund.processed`, not on request. **[CA]** confirm credit-note
  timing against GST rules (see GST_INVOICE_RULES.md).

---

## 5. Webhooks

### 5.1 Delivery

Source: https://razorpay.com/docs/webhooks/best-practices/ and https://razorpay.com/docs/webhooks/ (2026-11-29).

- HTTP POST, JSON. Ports **80 or 443** only; TLS 1.0/1.1 not supported → TLS 1.2+.
- Respond **2xx within 5 seconds**; otherwise treated as failed and retried with exponential backoff for
  **24 hours** from event creation. If it keeps failing for 24 hours **the webhook is disabled** and must be
  re-enabled in the dashboard (alert sent to the account email). ⇒ verify, store the event, return 200, then
  process (in the same request only if it is fast).
- **At-least-once**: duplicates are expected. **Ordering is not guaranteed** (e.g. `payment.captured` may arrive
  before `payment.authorized`).
- Razorpay recommends allow-listing its webhook IPs (list on its "IPs and certificates" page — not fetched).
  On Vercel this is not practical; signature verification is the control.

### 5.2 Signature verification (our `verifyWebhook`)

Source: https://razorpay.com/docs/webhooks/validate-test/ (2026-11-29).

```
expected = hex(HMAC_SHA256(key = RAZORPAY_WEBHOOK_SECRET, message = <raw request body bytes>))
valid    = constantTimeEqual(expected, header["X-Razorpay-Signature"])
```

- "Do not parse or cast the webhook request body" — compute over the **raw bytes** (route needs a raw-body parser).
- After rotating the secret, Razorpay's retries of older events are still signed with the **old** secret —
  try `RAZORPAY_WEBHOOK_SECRET_PREVIOUS` as a fallback during the 24 h retry window.
- The webhook secret is **not** the API key secret.

### 5.3 Idempotency and events

- Header **`x-razorpay-event-id`** is "unique per event" → store in `webhook_events.event_id` (UNIQUE); if
  already present, return 200 and skip. Also make `applyVerifiedPayment` idempotent on the Razorpay payment id
  (DESIGN.md already requires this) — the Checkout callback and the webhook will both try to apply the payment.
- Payload: top-level `event`, `account_id`, `created_at`, `payload.payment.entity` (`id`, `amount`, `currency`,
  `status`, `order_id`, `method`, …). `payment.captured` contains only the payment entity; `order.paid` contains
  order + payment (https://razorpay.com/docs/webhooks/payloads/payments/, 2026-11-29).
- Subscribe to (v1): `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`,
  `payment_link.expired`, `payment_link.cancelled`, `refund.processed`, `refund.failed`
  (payment-link events: https://razorpay.com/docs/webhooks/payment-links/; payments: payloads page above).
  If Subscriptions are added: `subscription.authenticated`, `.activated`, `.charged`, `.pending`, `.halted`,
  `.cancelled`, `.paused`, `.resumed`, `.completed`, `.updated` (https://razorpay.com/docs/webhooks/subscriptions/)
  and `token.confirmed` for recurring tokens (§6.3).
- Before applying: check `payload.payment.entity.order_id` maps to our order, `amount`/`currency` match the
  invoice attempt, and `account_id` is ours.

---

## 6. Recurring payments, e-mandates and UPI Autopay

### 6.1 RBI rules (primary source)

Source: RBI, *Digital Payments – E-mandate Framework, 2026*, RBI/DPSS/2026-27/396, 21 Apr 2026, effective
immediately — https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=13374 (fetched 2026-11-29). Applies to
recurring transactions using **cards, PPIs and UPI** (¶2).

| Rule | Paragraph |
|---|---|
| Mandate is registered **only after successful additional factor of authentication (AFA)** | ¶4(a) |
| **First transaction requires AFA** (may be combined with registration) | ¶5(a) |
| Subsequent transactions **without AFA up to ₹15,000 per transaction**; above that, AFA each time | ¶8(a) |
| ₹1,00,000 per transaction without AFA **only** for insurance premiums, mutual-fund subscriptions and credit-card bill payments — **not SaaS** | ¶8(b) |
| **Pre-transaction notification at least 24 hours before the debit**, containing merchant name, amount, date/time of debit, e-mandate reference, reason for debit | ¶6(a), ¶6(b) |
| Customer can opt out of a single transaction or the whole mandate (AFA-validated) | ¶6(c) |
| Customer can modify validity or withdraw the mandate at any time; can set a max value (variable mandates) | ¶4(b), ¶4(c) |
| Post-transaction notification with grievance-redressal details | ¶7 |
| No charges may be levied on the customer for the e-mandate facility | ¶10(a) |

The pre-debit notification is sent by the **issuer/through the network**, triggered by the gateway — Razorpay:
"Razorpay first sends a Pre-Debit Notification (PDN) to the customer through the issuing bank … at least 24 hours
before the actual debit … schedules the debit after 25 hours" (UPI, §6.3). We do not send it ourselves, but we
should also email the company before each auto-debit (good practice; our `payment_reminder` −1 day).
**[lawyer]** confirm our terms of service describe the auto-debit and cancellation.

### 6.2 Razorpay Subscriptions

Sources: https://razorpay.com/docs/payments/subscriptions/ , /subscriptions/workflow/ , /subscriptions/faqs/
(2026-11-29).

- Flow: create **Plan** → create **Subscription** → customer completes the **authentication transaction** in
  Checkout (or a subscription link) — this registers the mandate → Razorpay auto-charges each cycle and creates
  an invoice per cycle (`invoice.paid`).
- Authentication amount: immediate start, no upfront → plan amount (not refunded); future start → ₹5
  auto-refunded; with upfront → upfront (+ plan amount if immediate).
- Methods: cards (tokenised per RBI with consent), **UPI Autopay**, **emandate** (Aadhaar / netbanking / debit card).
  Cards and UPI can be toggled in Dashboard → Subscriptions → Settings; other method changes need Razorpay support.
- Limits (FAQ): cards — up to **₹15,000** debited without customer intervention, above that AFA;
  UPI — "maximum transaction amount allowed is ₹15,000 when using UPI as a payment method for Subscriptions"
  (₹1,00,000 for certain MCCs); emandate — default mandate max ₹1,00,00,000 if none set.
- Customers can cancel from their bank portal / UPI app; then debits fail → `subscription.pending` → `halted`.
- Test mode: card tokens valid only **3 days**, so test the next debit within 3 days.

**Implication for TimeSync**: an annual plan paid monthly (₹2,000/month) fits under ₹15,000; a ₹24,000 annual
up-front charge would need AFA each time (i.e. the customer approves it) — no advantage over a Payment Link.

### 6.3 UPI Autopay via recurring tokens (alternative to Subscriptions)

Source: https://razorpay.com/docs/payments/payment-gateway/s2s-integration/recurring-payments/upi/ (2026-11-29).

1. `POST /v1/customers` → 2. `POST /v1/orders` with a `token` object (`max_amount`, `frequency`
   daily/weekly/monthly/quarterly/yearly/as_presented, `expire_at`, default 10 years, max 30 for UPI) — the order
   amount is the first debit → 3. customer authorises (intent flow; collect is "deprecated for new UPI Autopay
   registrations effective 28 February 2026") → 4. wait for **`token.confirmed`** — "Do not attempt any debits
   before this event fires."
- Subsequent debit: `POST /v1/payments/create/recurring`; amount ≤ `max_amount`; **one debit per frequency
  cycle**; Razorpay sends the PDN and debits after ~25 h — keep ≥ 1 business day buffer before cycle end; never
  start another debit on the same token until a terminal webhook arrives.
- Max token amount (other MCCs): ₹25,000 for `as_presented`, ₹1,00,000 for other frequencies; silent debits up
  to ₹15,000.

### 6.4 Rules for our implementation (if/when auto-debit is built)

- Never charge a saved method without a **confirmed mandate** (`token.confirmed` / `subscription.authenticated`).
- Store mandate id, max amount, frequency, status; stop on cancel/halt; fall back to invoice + Payment Link.
- Show the mandate terms (amount cap, frequency, how to cancel) on the web before the authentication payment.
- Auto-debit stays **owner-initiated on the web dashboard only** (store-policy reasons: see
  PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md).

---

## 7. Supported methods, test mode, test data

**Methods** (https://razorpay.com/docs/payments/payment-methods/, 2026-11-29): enabled by default — debit and
credit cards, **netbanking**, **UPI**, EMI, wallets. Require approval — cardless EMI, pay later, bank transfer,
**emandate** (approval + integration). International card acceptance needs a separate activation request
(Razorpay blog/learn pages via search — **not verified on a docs page**).

**Test mode** (https://razorpay.com/docs/payments/dashboard/account-settings/api-keys/): simulation only,
"customers will not be able to make payments in this mode"; if test keys are left in production, customers see a
success screen but nothing is captured — refuse test keys when `NODE_ENV=production` unless an explicit flag is set.

**Test cards** (https://razorpay.com/docs/payments/payments/test-card-details/, 2026-11-29) — any future expiry,
any CVV, OTP of 4–10 digits succeeds (< 4 digits fails):

| Card | Use |
|---|---|
| Visa 4100 2800 0000 1007 | domestic debit |
| Mastercard 5555 5100 0008 1006 | domestic credit (business) |
| Mastercard 5180 2872 0009 1001 | domestic prepaid |
| Visa 4718 6091 0820 4366 | domestic, Subscriptions |
| Visa 4012 8888 8888 1881 | international |
| Mastercard 5104 0155 5555 5558 / 5104 0600 0000 0008 | international Subscriptions (credit / debit) |

**Test UPI** (https://razorpay.com/docs/payments/payments/test-upi-details/): `success@razorpay` → success,
`failure@razorpay` → failure. In test mode a UPI cancellation results in a *successful* payment.
**Netbanking test behaviour**: not on the pages read — **not verified**; try it in test mode and record what
the test bank page offers.

Stripe India mandate test cards (only if Stripe is ever used): 4000003560000123 (success),
…0248 (PDN undelivered), …0131 (declined), …0297 (customer skips), …0263 (mandate cancelled) —
https://docs.stripe.com/india-recurring-payments (2026-11-29).

## 8. Getting test and live keys (KYC)

Source: https://razorpay.com/docs/payments/set-up/ and /dashboard/account-settings/api-keys/ (2026-11-29).

- Test keys: immediately after sign-up, no KYC.
- Live keys: only after activation (status `activated`; others `under_review`, `needs_clarification`,
  `suspended`, `rejected`) **and** website details; "We will verify your website within 3 working days".
- KYC for a registered business: business PAN + authorised signatory PAN; GSTIN + GST certificate (or "I don't
  have a GSTIN" / MSME certificate) plus one additional business document (e.g. Shop & Establishment
  certificate); identity proof (CKYC, else Aadhaar via DigiLocker / Voter ID / passport); bank account with ₹1
  verification.
- Website pages Razorpay checks (from Razorpay docs/learn pages via search, wording varies by version):
  About us, **Contact us** (registered name, address, phone, email), **Pricing**, **Terms and conditions**,
  **Privacy policy**, **Cancellation / Refund policy** (some versions also list Shipping policy). Our marketing
  site (timesync-site) needs these before live activation. **[lawyer]** draft terms/refund policy.
- Key secret: download at generation; only the Key Id is visible later; regenerate if lost (old key can be
  deactivated immediately or within 24 h).

## 9. PCI DSS scope with hosted checkout

Sources: https://razorpay.com/docs/security/shared-responsibility-model/ and Razorpay security pages via search
(2026-11-29).

- With Standard Checkout / Payment Links, card details are entered on Razorpay's page/iframe and never reach our
  servers. Razorpay: merchants must be PCI DSS certified **before customer payment information reaches their
  servers**; server-to-server card collection requires full PCI DSS compliance and an annual AOC. ⇒ **never
  build S2S card capture.**
- Razorpay's materials say hosted checkout can reduce merchant scope to **SAQ A**, but also that eligibility is
  conditional and should be confirmed with the acquirer — treat SAQ A as likely, **not guaranteed**. Our
  remaining duties: keep keys secret, HTTPS everywhere, protect the page that loads `checkout.js` (no
  untrusted third-party scripts on the billing page; CSP), never log card or UPI data, restrict dashboard access.
- Razorpay lists PCI DSS v4.0 attestations for its entities (https://razorpay.com/security/certifications/, via
  search; not opened).

## 10. Implementation checklist for the payments agent

- [ ] `createOrder`: amount from the invoice/instalment (paise), `receipt` ≤ 40 chars unique, `notes` with ids.
- [ ] `verifyCheckoutSignature`: `hmac_sha256(order_id_from_db + "|" + payment_id, KEY_SECRET)`, constant-time.
- [ ] After a valid signature, `fetchPayment` and check status `captured`, order id, amount, currency.
- [ ] Webhook route: raw body, `X-Razorpay-Signature` with `WEBHOOK_SECRET` (+ previous), `x-razorpay-event-id`
      unique insert, 2xx within 5 s, tolerate duplicates and out-of-order events and late authorisations.
- [ ] `applyVerifiedPayment` idempotent on payment id (callback and webhook both arrive).
- [ ] Payment Links: `reference_id` unique ≤ 40, `expire_by` ≤ 6 months, `notify` off, callback only as UX hint.
- [ ] Refunds: `X-Refund-Idempotency`, ≤ 6 months, credit note on `refund.processed`.
- [ ] Refuse `mock` gateway and `rzp_test_` keys in production (configurable).
- [ ] No auto-debit without a confirmed mandate; no auto-debit in v1.

## 11. Not verified / could not fetch

- `https://razorpay.com/docs/payments/subscriptions/payment-methods/` returned **404**; limits were taken from the
  Subscriptions FAQ and the UPI Autopay page instead.
- Exact Payment Link callback concatenation order (from SDK, not from the docs page text).
- Key prefixes `rzp_test_` / `rzp_live_` (not stated on the page read).
- Webhook IP list, netbanking test flow, international-card activation steps.
- Razorpay fees: from the public pricing page; Subscriptions card fee shown as "0.9% plus platform fee" and UPI /
  e-mandate pricing "on request" — confirm with Razorpay before quoting.
- Cashfree and PayU details are from search-result summaries, not full page reads.
- Whether Stripe India has reopened sign-ups: the support page gives no date; still invite-only as read.
