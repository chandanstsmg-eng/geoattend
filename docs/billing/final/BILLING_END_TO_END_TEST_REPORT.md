# Billing and authentication end-to-end test report (phases 16–25)

Date: 29 Nov 2026. Final integrated code: `billing` @ 8e36454. It contains bl-auth, bl-core, bl-pay, bl-mail, bl-ui, bl-e2e and bl-e2ea, plus migration 054.
Sources:
- `docs/billing/BILLING_END_TO_END_TEST_REPORT.md` (branch `bl-e2e`, 116 checks);
- `docs/billing/AUTH_END_TO_END_TEST_REPORT.md` (branch `bl-e2ea`, 81 checks plus 8 re-tests);
- the integration test run on `billing`, reported by the coordinator.

Raw evidence:
- `e2e-billing/results-*.json` and screenshots `docs/billing/screens/e2e-*.png`;
- auth scripts and results in that session's scratchpad (not in the repo);
- screenshots `docs/billing/screens/e2e-auth-*.png`.

**Rule applied:** a check against the mock gateway, the `log` SMS provider, the `outbox` e-mail provider or a local SMTP sink
proves our code, not the provider. **No payment, OTP, e-mail or subscription integration is verified against a provider sandbox.**

## Completed features

What the runs proved end to end, on the real API, database, dashboard and the app's requests:

| Area | Result |
|---|---|
| Plans, subscriptions, schedules (B1) | PASS: 3 plan types; 12 × ₹2,000; duplicate code refused; gap-free numbers across companies |
| Payment through the dashboard (B2, B4, B6) | PASS **with the mock gateway**: Pay now → verify → PAID, receipt, ₹2,000 paid and ₹22,000 remaining; decline and retry; duplicate and forged webhooks; order reuse; client amount refused |
| Invoices, reminders, overdue, read-only, restore (B3, B5) | PASS: issued 7 days ahead; reminders −7 … +3 each once; read-only after grace with no data deleted; **the employee still records attendance**; payment restores access |
| Refunds and bank transfers (B7, B8) | PASS: credit note; UTR unique **across the platform** |
| Expiry and renewal (B9) | PASS: EXPIRED, then the **renewal waits for payment**, then ACTIVE after Pay now or a bank transfer |
| Super-admin dashboard (B10) | PASS: figures equal independent SQL (MRR ₹5,000, ARR ₹60,000, outstanding ₹3,499, received ₹42,001) |
| Company isolation and roles (M1–M16) | PASS: no cross-company read, pay or verify; no self-change of plan, discount or balance; 43 platform routes × 3 callers all refused |
| Billing e-mails (all of the above) | PASS **in the outbox**: every billing template queued, with PDFs attached; e-mail log 47 messages |
| Sign-up e-mail OTP and employee invitation (A1–A10, F1–F3) | PASS |
| SMS OTP (E1–E3, J2) | PASS **with the `log` provider**; logs show only the masked number |
| Expiry, lockout, cooldown, resend budget (D1, B1, C1–C3, W10) | PASS |
| Rate limits (O1–O6) | PASS (O6 after fix 479a187) |
| No enumeration, including timing (I1–I5) | PASS |
| Password recovery by mobile code, e-mail code and link (G1–G8, H1–H4) | PASS: never signs in; every old session ends |
| Sign-in code OFF / ADMINS / ALL (J1–J5) | PASS |
| E-mail and mobile change, sessions, sign out (K1–K3, L1–L3, Q1–Q2) | PASS (Q2 after fix 05a0943) |
| Deactivation, suspension, lock (M1–M3, Q4) | PASS |
| Deletion requests (N1–N2, W11, Q3) | PASS: recorded only; nothing deleted |
| Codes and links never stored or logged (P1–P2) | PASS: 103 codes and 7 tokens; 0 hits in 5,170 log lines and 71 tables |
| Auth follow-up fixes re-tested (R1–R4, W14–W17) | PASS: per-source lock, LOGIN budget, `/auth/options`, sign-out wording, suspended → signed out |

## Tests run and results

| Run | Result |
|---|---|
| **Billing end-to-end** (`bl-e2e`; API :4721, dashboard :3721, Postgres :54721; mock gateway, outbox, `SMS_PROVIDER=log`; Edge via playwright-core) | **116 checks, all PASS**. One FAIL row in results-04 was a wrong test input and passed when re-run in results-04b |
| **Auth end-to-end** (`bl-e2ea`; API :4731, dashboard :3731, Postgres :54731; `SMS_PROVIDER=log`, local SMTP sink; Edge) | **81 checks, 81 PASS**, plus 8 re-tests of follow-up fixes, all PASS |
| **Integration: full API suite** (`billing` @ 8e36454) | **88 files, 1,415 tests passed, 1 failure** (below) |
| Integration: `npx tsc --noEmit` api and admin | clean |
| Integration: `npm test -w @geoattend/admin` | **158 / 158** |
| Integration: `npm test` apps/mobile | **88 / 88** (mobile `tsc` not runnable in that worktree; clean on `bl-e2ea`) |
| Serial runs during the e2e work | billing: 10 files, 189 passed, 1 skipped, 0 failed, then round-2 files all passed. Auth: otp-core 24/24, otp-flows + otp-sms + auth-recovery-reset 55/55, otp-core + permission-matrix + isolation 73/73, security + deploy-config 58/58 |

## Failed tests

- **Integration:** `audit-tenant-cross` C5a fails with `EADDRINUSE` under parallel load. It passes **19 / 19** when run alone. This is a test-harness port collision, not a product defect.
- **Defects found by the end-to-end runs, all fixed and re-tested PASS:**

| Commit | Defect |
|---|---|
| da85411 / f8f1bf8 | **No billing e-mail was ever sent (critical).** Template field names did not match, and the errors were swallowed |
| 90dc313 | The billing-contact change notice was never sent |
| 400cae7, b7674c4, 5f071ff | Wrong read-only wording and banner for an overdue payment or a renewal awaiting payment |
| 2b0e361 | A reminder was marked as sent when its mail failed |
| fabac37 | Renewing a lapsed subscription made it ACTIVE before payment. Also: no mail when access became limited |
| 644715e, 848a17f (migration 054) | The UTR was unique only per company |
| cc8f684 | `password_changed` and the security notices were never sent (template fields) |
| 479a187 | The app's forgot-password and resend requests did not carry the device id |
| 05a0943 | The sessions list showed no phone model |
| 27c85d2 | A developer `.env` broke a test |
| 1ed9494 | One attacker could block someone's reset codes. Sign-in codes used up the reset limits |
| 7c88cf9 | An owner's own deletion request appeared in their own list |
| 70d8d35, 6c8259f, d75a5b4 | Suspended → signed out; `/auth/options`; sign-out wording |

## Blocked integrations

| Integration | Status |
|---|---|
| Razorpay (Orders, Checkout, Payment Links, Refunds, webhooks, CSP) | Built, tested with mocks and fixtures. **NOT verified against the Razorpay sandbox.** With the mock gateway on, the real webhook route answers 404 (checked), so the duplicate-webhook test used `/webhooks/mock`, which runs the same handler |
| SMS OTP (MSG91 / Twilio, DLT) | Built, tested with mocks and fixtures. **NOT verified against MSG91 or live SMS** |
| E-mail (SES / SMTP / Postmark, SNS bounces) | Built, tested with mocks and fixtures. **NOT verified against the SES sandbox or any provider.** The outbox and a local SMTP sink only |
| GST tax invoices | No seller GSTIN, so every invoice was "Invoice" with no GST. The GST split is covered by unit and API tests only. CA review is outstanding |
| iOS / Android | No device, emulator or build. The app's flows ran at API level with its exact requests |
| Real time | Due dates were moved in the test database. The hourly sweeper crossing a real midnight was not observed |

## Missing credentials

See [README.md](README.md) for the owner's list:
- Razorpay test keys and webhook secret, plus `PAYMENT_GATEWAY=razorpay` in the dashboard build;
- DLT registration and MSG91;
- SES (or SMTP) with DNS SPF, DKIM and DMARC;
- the seller's legal name, address, GSTIN, PAN and state, and the CA review;
- Apple and Google developer accounts, `/privacy`, `/account-deletion`, and a demo account.

**The live Vercel API needs `EMAIL_PROVIDER` and its settings before its next deploy,** because production now refuses to start without them.

## External provider dependencies

Razorpay, MSG91 with DLT, Amazon SES with SNS (or SMTP or Postmark), DNS, Apple App Store, Google Play. A sandbox run is
outstanding for each.

## Security concerns

- **Verified by the runs:**
  - company isolation (M1–M16);
  - platform route protection;
  - no client-set amounts;
  - idempotent webhooks and payments;
  - codes and tokens never stored or logged;
  - no account enumeration;
  - a reset never signs anyone in.
- **Open:**
  1. **Account deletion only records a request.** This is a store-compliance gap that needs the owner's decision: automatic anonymisation after N days, or manual with a stated period.
  2. **A shared office IP (NAT)** can block colleagues' OTP codes for an hour. The reset link still works.
  3. **5 codes per hour per destination** can be used up by someone else. A mobile-only account has no link fallback.
  4. **Razorpay webhook secret rotation is not implemented.**
  5. **The e-mail delivery history is never purged** (DPDP, [LAWYER]).
  6. **6-digit codes are just under ASVS 5.0's 20 bits,** with compensating controls.
  7. **`OTP_SECRET`** must be kept separate from database access.
  8. **About 1 in 40 `ECONNRESET`** on a reused keep-alive connection after a 4xx answer (low).
  9. **Billing mail errors are logged, not thrown, in production.** Monitor them.

## Remaining implementation work

1. **Sandbox verification runs** once credentials exist: Razorpay (report 3), SES (report 7), MSG91 (report 1).
2. **The account deletion outcome** (owner decision, then [LAWYER], then build), and the public `/account-deletion` page.
3. **iOS and Android EAS builds,** and device testing, including OTP autofill.
4. **GST:** the seller details, the CA review, the s.34(2) credit-note deadline check, and the GSTR-1 export.
5. **Webhook secret rotation;** optionally count issued OTP codes per destination and source.
6. **Set `EMAIL_PROVIDER` on the live Vercel API before the next deploy,** and build the dashboard with `PAYMENT_GATEWAY=razorpay` when Razorpay is switched on. Both are owner-approved deployment steps.
7. **On staging:** watch the hourly billing job over real days, and check the accountant view.
