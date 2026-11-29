# Company billing UI — notes (phase 22, billing-ui, branch `bl-ui`)

Owner of: `apps/admin/app/(dash)/billing/**`, `apps/admin/lib/billing*.ts` (+ tests),
`apps/admin/components/billing/company-*.tsx`, the banner hook-in and nav entry in `app/(dash)/layout.tsx`,
the `/billing` entry in `lib/roles.ts`, the optional `plan.subscription.billing` type in `lib/me.ts`, and the
Razorpay additions to the CSP in `apps/admin/next.config.ts`.

Built from `API-CONTRACT-CORE.md` (bl-core) and `API-CONTRACT-PAYMENTS.md` (bl-pay), first versions of 2026-11-29.

## Screens

### `/billing` (owner; accountant read-only)

| Section | Content | Source |
|---|---|---|
| Checkout notice | Opening secure payment… / Complete the payment in the payment window / **Verifying payment… Do not close this page** / Payment received and confirmed / pending (provider received it, being confirmed — do not pay again) / cancelled (nothing charged) / failed (reason; bank refunds automatically) / error | checkout state machine |
| Figures strip | Total value (after discount, excl. GST) · Amount paid (n of m instalments, remaining) · Outstanding (overdue since …, or credit held) · Next payment (amount, due date, invoice or "not issued yet") | `GET /billing/summary` → `subscription.figures` |
| Subscription | Status badge, plan, billing frequency, start, end (auto-renew), annual commitment, total value + GST rate, amount paid, outstanding (overdue), next payment, grace period, discount; red callout when view only, amber callout "becomes view only on …" during grace | same |
| To pay now | Each payable invoice (oldest due first): number, period, due date, part-paid, outstanding, **Pay now** (owner) | `GET /billing/invoices` |
| Instalment schedule | Month · Amount · Status (**Paid / Due / Part paid / Upcoming / Scheduled / Overdue / Waived / Cancelled**) · Due · Invoice; overdue rows tinted | `GET /billing/schedule` |
| Invoices | Number, title (Tax invoice / Invoice / Credit note), period, issued, due, total (CGST+SGST or IGST), outstanding, status; **overdue rows highlighted** (red tint, due date and outstanding in red); PDF download; Pay now. `?invoice=<id>` (the pay link in reminder e-mails) outlines and scrolls to that invoice | `GET /billing/invoices`, `/invoices/:id/pdf` |
| Receipts | Number, invoice, method, paid date, amount (credit held), PDF | `GET /billing/receipts`, `/receipts/:id/pdf` |
| Payment history | When, invoice, method · instrument · reference, amount (refunded), status (Received / Failed / Refunded / …) with the failure reason | `GET /billing/payments` (both contract shapes, see Gaps) |
| Pay by bank transfer | Seller bank details and payment instructions as configured by the platform (nothing invented; a plain message when empty), support contact | `summary.bankDetails`, `summary.paymentInstructions`, `summary.support` |
| Billing contact | Owner: form (billing name, billing e-mail, phone, GSTIN, address, state, PIN code) with validation; accountant: read-only list | `GET/PUT /billing/profile` |

Accountant: same page without Pay buttons and with the contact read-only (the payments routes are owner-only;
core GETs allow the accountant). Managers and supervisors: the page is closed (`lib/roles.ts`) and not in the menu.

### Payment-pending banner (dashboard layout, under the subscription banner)

`components/billing/company-banner.tsx`, levels from `bannerFor()` in `lib/billing.ts`:

- **due** (owner only, ≤ 3 days before a due date): "₹2,000 is due tomorrow."
- **grace** (overdue, before `readOnlyFrom`): "₹2,000 is due on 25 Nov. Everything keeps working for now; from
  2 Dec (in 3 days) the dashboard becomes view only until it is paid."
- **overdue** (past due, no grace date known): "… Pay it to avoid the dashboard becoming view only."
- **read-only** (`figures.readOnly` or SUSPENDED): "Payment overdue — the dashboard is view only. ₹4,000 is overdue
  since 25 Oct. Your data is safe and you can still view and export it; employees keep recording attendance.
  Changes are paused until the payment is received."

Owner: link **Pay now** → `/billing`; accountant: **View billing**; managers/supervisors (no billing access) read
`me.plan.subscription.billing` and are told "Ask the company owner to pay it." Never a silent block. Hidden in print.

### Checkout (web)

`components/billing/company-checkout.tsx`:

1. `POST /billing/invoices/:id/pay {mode:'checkout'}` (the amount is the server's outstanding balance).
2. `RAZORPAY`: `checkout.js` is injected on the first Pay click (never on other pages, never on load), then
   `new Razorpay({ key, order_id, amount, currency, name, description, prefill, handler, modal:{ondismiss, confirm_close} })`.
   `payment.failed` keeps the window open for a retry; the failure is shown if the owner then closes it.
   `ondismiss` → `POST /payments/cancel` (fire and forget) and "Payment cancelled".
3. `handler` → state **verifying** → `POST /payments/verify` with the three `razorpay_*` fields as received.
   Only `status: 'PAID'` shows Paid (with `applied:false` too — the webhook got there first). `PENDING` (and anything
   unknown) shows "being confirmed — you do not need to pay again"; `FAILED` / an error code shows failed.
4. After verify, every billing query and `/auth/me` are refetched, so balances, schedule, invoices, receipts and the
   banner come from the API. Pay buttons are disabled and leaving the page asks first while a payment is in flight.
5. `MOCK` (PAYMENT_GATEWAY=mock, development only): no checkout.js; a labelled "Test payment (mock gateway)" window
   with Cancel / Decline (test) / Pay (test) → `POST /payments/mock/complete {orderId, outcome}` → the same verify call.

CSP (`next.config.ts`), only when `PAYMENT_GATEWAY=razorpay` at build time: `script-src https://checkout.razorpay.com`,
`frame-src https://api.razorpay.com https://checkout.razorpay.com`, `connect-src https://api.razorpay.com
https://lumberjack.razorpay.com`, `img-src https://*.razorpay.com`. With `mock` or no gateway nothing changes.

### Mobile

**No billing in the mobile app.** The TimeSync app is the employee app (no owner screens), and the store-rules
research (`bl-docs:docs/billing/PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md`) decided: no purchases, prices,
upgrade/pay buttons or links to web checkout in the apps in any region. Owners manage billing on the web dashboard.
Nothing was changed in `apps/mobile`.

## Tests

`npm test -w @geoattend/admin` (node --test):

- `lib/billing.test.ts` — Indian grouping; paise formatting (₹24,000, ₹1,47,412.90, ₹0.05, −₹500, exact BigInt sums);
  subscription labels; instalment labels incl. the 30-day Upcoming window and "past its date before the nightly
  job ran"; invoice labels / outstanding / payability (credit notes, void); banner due / grace / overdue / read-only and
  owner vs other roles; checkout state machine (Paid only after verify PAID; late dismiss and reset cannot cancel a
  verifying payment; PENDING/unknown → pending; FAILED; cancel; gateway failure; start error; restart from final
  states; out-of-order events ignored); GSTIN format, entity number, Z, state code and mod-36 check character;
  billing contact validation and payload (normalised e-mail/GSTIN/phone, nulls for empty optional fields).
- `lib/billing-api.test.ts` — payment history from both `GET /billing/payments` shapes; saved profile → form.
- `lib/roles.test.ts` — `/billing` for owner and accountant only.

Results (2026-11-29, after merging bl-core fd4352a, bl-pay, bl-mail):

- `npm test -w @geoattend/admin`: **144 tests, 144 pass, 0 fail** (billing: 13 in `billing.test.ts`, 4 in
  `billing-api.test.ts`, 1 in `roles.test.ts`).
- `npx tsc --noEmit` in `apps/admin`: clean. `npx tsc --noEmit` in `apps/api` after the merges: clean.

### Browser check (Edge via playwright-core, headless, shared stack of this worktree)

Stack: API :4711, dashboard :3711 (`next dev`), embedded Postgres :54711, database `geoattend_demo`, `DEMO_MODE=true`,
`PAYMENT_GATEWAY=mock`, `EMAIL_PROVIDER=outbox`, `SMS_PROVIDER=log`; `.env` from `.env.example` with fresh random
secrets (not committed). Data: `npm run db:seed` (owner `admin@geoattend.local`; `npm run demo:seed` refuses to run on
a Sunday afternoon because no shift is within 12 h), plans and the subscription assigned by platform-ui
(Standard annual, ₹24,000 − ₹2,400 discount = ₹21,600 over 12 instalments of ₹1,800, no seller GSTIN so "Invoice").

| Step | Result |
|---|---|
| Owner signs in, opens /billing | Figures, subscription, schedule (12 rows), invoices, receipts, history, bank-transfer card, contact form render; banner "Payment due soon. ₹1,800 is due today." |
| Pay now on TS/2627/000001 (₹1,800) | Mock window opens; no request to any razorpay.com host |
| Pay (test) | `/payments/mock/complete` → `/payments/verify` (held 2 s by the test): page shows **"Verifying payment… Do not close this page."**, figures still say Outstanding ₹1,800 |
| Verify answers PAID | "Payment received and confirmed"; refetched from the API: Amount paid ₹1,800 → **₹3,600**, 1 → **2 of 12** instalments, remaining ₹19,800 → ₹18,000, Outstanding ₹1,800 → **₹0**, next payment moves to 29 Jan 2027; receipt TSRC/2627/000002 and a UPI history row appear; the banner disappears |
| Cancel on TS/2627/000003 | "Payment cancelled. Nothing was charged." invoice still payable |
| Decline (test) | verify answers FAILED → "Payment failed: The payment provider reports that the payment failed…" invoice still payable |
| Billing contact | Wrong GSTIN check character and a GSTIN/state mismatch are explained before sending; a valid contact saves ("Billing contact saved") |
| Banner levels | Real summary with the standing switched by the test (route interception, rendering only): grace and read-only messages shown with Pay now |
| Phone (390 px) | No horizontal page overflow; tables stack into label/value rows |
| Console | 0 page errors, 0 console errors |

Found and fixed during the check: the GSTIN error was hidden after editing the field (`1066a04`), and the payment
history clipped its Status column next to Receipts (`afa6dea`).

The script is not committed (it lives in the session scratchpad); it signs in, pays through the mock window, and
needs an open invoice for the cancel/decline part.

## Screenshots

`docs/billing/screens/`:

- `company-billing-overview.png` — /billing, owner, with an open invoice (desktop, full page)
- `company-checkout-mock.png` — the test payment window (mock gateway)
- `company-checkout-verifying.png` — "Verifying payment…" while figures still show the old balance
- `company-billing-paid.png` — after verify PAID: outstanding ₹0, 2 of 12 paid, new receipt and history row
- `company-checkout-cancelled.png`, `company-checkout-declined.png` — cancellation and failure
- `company-billing-contact-errors.png` — GSTIN check-character and state-mismatch messages
- `company-banner-grace.png`, `company-banner-readonly.png` — payment-pending banner levels
- `company-billing-phone.png` — 390 px wide

## Gaps

- **Real Razorpay Checkout not run — BLOCKED: missing credentials.** Only the mock gateway was exercised. The
  Razorpay branch (checkout.js load, `handler`, `payment.failed`, `ondismiss`) is written to the payments contract
  and Razorpay's documented options but has not been tested against the sandbox. The CSP origins
  (checkout.razorpay.com, api.razorpay.com, lumberjack.razorpay.com, *.razorpay.com images) are the commonly
  documented set; Razorpay's CSP page could not be fetched, so check them in the browser console the first time a
  sandbox key is used.
- **Accountant view not checked in the browser** (no accountant login in this database). It is the same page with
  Pay hidden and the contact read-only; with the routing chosen in the merge the accountant's GET /payments works.
- The grace and read-only banners were checked by rewriting the summary response in the browser (rendering), not
  by letting an invoice go overdue; the logic is covered by unit tests.
- `?invoice=<id>` (pay links in e-mails) highlights and scrolls to the invoice but does not open Checkout by itself
  (deliberate: a payment starts with the owner's click).
- No "pay by link" button on the page (the payments API offers `mode: 'link'`); Checkout covers the web case.
- The pending state ("being confirmed") does not poll: it refreshes with the page's queries (summary every 5 min) or
  on reload. A short poll of the invoice could be added if PENDING turns out common with real UPI.
- Mobile: deliberately nothing (see Mobile above).

## Handoff

- **Integrator — `GET /api/v1/billing/payments` is defined twice**: bl-core (`{ items: LedgerEntry[], gatewayPayments }`,
  owner + accountant) and bl-pay (`{ items: PaymentItem[], total }`, owner only). In `bl-ui` the merge mounts the core
  router first (commit `ec3303b`), so the core answer wins and accountants can read it. The UI reads either shape
  (`normalizePayments`). Pick one in `billing`; if bl-pay's wins, accountants get 403 on payment history (the rest of
  the page still works).
- **Integrator — app.ts merge**: bl-core and bl-pay both add routers at the same lines of `apps/api/src/app.ts`; the
  union is in `ec3303b` (platform-ui merged the newer heads again in `fe0c9d0` / `6b3d43f`).
- **Deploy (dashboard project)**: set `PAYMENT_GATEWAY=razorpay` in the **dashboard** build environment too — the CSP
  is fixed at build time and only allows Razorpay when that variable is `razorpay`. Without it Checkout is blocked by CSP.
- **payments**: verify could return the receipt number (the success message points to the Receipts list instead).
- **billing-core**: `summary.banner` is not used for its text (the dashboard builds its own from `figures`, tested in
  `lib/billing.test.ts`); keep `figures.readOnly`, `readOnlyFrom`, `pastDueSince`, `overduePaise` and `nextPayment`
  stable. `/auth/me` → `plan.subscription.billing` is read for managers and supervisors.
- **Shared files touched (small)**: `app/(dash)/layout.tsx` (Billing nav item under Administration; `<PaymentPendingBanner>`
  under the subscription banner), `lib/roles.ts` (`/billing`: owner, accountant), `lib/me.ts` (optional
  `plan.subscription.billing` type), `next.config.ts` (Razorpay CSP behind `PAYMENT_GATEWAY=razorpay`).
- **Store compliance**: no billing UI, prices or links in `apps/mobile` (coordinator decision, 2026-11-29).
