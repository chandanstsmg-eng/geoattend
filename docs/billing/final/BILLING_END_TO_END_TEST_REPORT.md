# Billing end-to-end test report (phases 16–25)

Date: 29 Nov 2026. **DRAFT: the end-to-end runs are still in progress.** Every "PENDING" below is to be filled from:
- `bl-e2e:docs/billing/BILLING_END_TO_END_TEST_REPORT.md` (billing: plans → subscription → invoice → payment → reminders → read-only → restore, on the integrated `billing` code);
- `bl-e2ea:docs/billing/AUTH_END_TO_END_TEST_REPORT.md` (auth: sign-up OTP, login OTP, password recovery, account management).

Neither file existed when this draft was written. **Rule for this report:** no payment, OTP, e-mail or subscription
integration may be marked complete unless it ran against the provider's sandbox or an equivalent verified environment. Runs
using the mock gateway, the `log` SMS provider or the `outbox` e-mail provider are recorded as "built, tested with
mocks/fixtures; NOT verified against <provider> sandbox".

Known before the runs (from reports 1–8):
- No Razorpay, MSG91/Twilio or SES/SMTP/Postmark credentials exist, so every external integration is expected to stay **NOT verified**.
- `bl-auth` is not merged into `billing`. The auth run is on `bl-e2ea`, based on `bl-auth`.
- The integrated `billing` branch has no full-suite result recorded in any source report.

## Completed features

What the end-to-end runs exercise. Fill in the result of each step.

| # | Flow | Environment | Result |
|---|---|---|---|
| A1 | Owner sign-up with an e-mail OTP; the company is created only after the code | `bl-e2ea`, e-mail stub/outbox | PENDING |
| A2 | Login second step (OFF / ADMINS / ALL), web and mobile | `bl-e2ea` | PENDING |
| A3 | Password reset by e-mail code, by link, and by verified mobile (`SMS_PROVIDER=log`) | `bl-e2ea` | PENDING |
| A4 | E-mail and mobile change, sessions, sign out everywhere, deletion request | `bl-e2ea` | PENDING |
| B1 | Platform: create a plan, assign a subscription with a discount and reason, 12-instalment schedule | `bl-e2e` | PENDING |
| B2 | Billing job: invoice issue (numbering, no-GST / GST variants), `invoice_generated` with PDF | `bl-e2e`, outbox | PENDING |
| B3 | Company pays by checkout (**mock gateway**): verify → PAID → receipt → figures and banner | `bl-e2e`, mock | PENDING |
| B4 | Webhook duplicate / out-of-order handling end to end | `bl-e2e`, mock | PENDING |
| B5 | Reminder offsets (−7 … +7) sent once each; missed run sends the latest only | `bl-e2e`, outbox | PENDING |
| B6 | Overdue → grace → read-only (employees still record attendance) → payment restores ACTIVE | `bl-e2e` | PENDING |
| B7 | Manual bank transfer, partial and full refund → credit note | `bl-e2e`, mock | PENDING |
| B8 | Platform dashboard figures (MRR, ARR, outstanding, overdue) match the data | `bl-e2e` | PENDING |
| B9 | Platform e-mail log and suppressions against the real `/api/v1/platform/email/*` | `bl-e2e` | PENDING |
| B10 | Company isolation: company B cannot see or pay company A's invoices | `bl-e2e` | PENDING |

## Tests run and results

| Run | Command / tool | Result |
|---|---|---|
| Full API suite on integrated `billing` | `npx vitest run` (apps/api) | PENDING |
| Admin suite on integrated `billing` | `npm test -w @geoattend/admin` | PENDING |
| Typecheck | `npx tsc --noEmit` (api, admin) | PENDING |
| Billing browser flow (B1–B10) | playwright-core / Edge | PENDING |
| Auth API flows (A1–A4) | `bl-e2ea` suite | PENDING |
| Auth browser flow | playwright-core / Edge | PENDING |
| Mobile | `npm test` (apps/mobile) | PENDING |

For reference, the component results already reported, each on its own branch and not on the integrated code:

| Branch | Result |
|---|---|
| bl-auth | 74 / 74 new auth tests; full suite 1191 passed / 18 failed (load) / 28 skipped / 1 todo of 1238 |
| bl-core | full suite 1181 passed / 1 failed (timeout) / 11 skipped / 1 todo of 1194 |
| bl-pay | 19 + 29 + 2 payment tests passed |
| bl-mail | 44 + 17 + 15 + 12 + 1 e-mail tests passed; full suite 1228 passed / 11 failed / 12 skipped |
| bl-ui | admin 144 / 144 |
| bl-auth UI | admin 114 / 114, mobile 83 / 83 |

## Failed tests

PENDING. List every failure from the runs above, with the file, the test name, whether it reproduces when run alone, and the cause.
Known flaky under parallel load in the component runs:
- `vercel-production` (start-up timeout);
- `migration-rollback-chain` (policy ordering);
- `isolation` "under load" (pool timeout).

## Blocked integrations

Expected unchanged unless credentials arrive during the run:

| Integration | Status |
|---|---|
| Razorpay (Orders, Checkout, Payment Links, Refunds, webhooks) | Built, tested with mocks/fixtures; **NOT verified against Razorpay sandbox**. E2E result: PENDING |
| SMS OTP (MSG91 / Twilio, DLT) | Built, tested with mocks/fixtures; **NOT verified against MSG91 sandbox or live SMS**. E2E result: PENDING |
| E-mail (SES / SMTP / Postmark, SNS bounces) | Built, tested with mocks/fixtures; **NOT verified against SES sandbox**. E2E result: PENDING |
| GST tax invoices with a real seller GSTIN | Waiting for seller data and CA review. E2E result: PENDING |
| Store submission | Not submitted |

## Missing credentials

Same as reports 1–8. The summary is in [README.md](README.md):
- Razorpay test keys and webhook secret;
- MSG91 credentials and DLT registration;
- SES (or SMTP) with DNS SPF/DKIM/DMARC;
- seller legal name, address, GSTIN, PAN and state, with CA review;
- Apple and Google developer accounts, the public privacy and account-deletion pages, and a demo account.

Additional credentials needed by the e2e runs: PENDING.

## External provider dependencies

Razorpay, MSG91 and DLT, Amazon SES and SNS (or SMTP/Postmark), DNS, Apple App Store, Google Play. A real run for each is
PENDING credentials.

## Security concerns

PENDING the e2e findings. Carried over from reports 1–8:
- Production can start without an e-mail provider while sign-up requires an e-mail OTP.
- No Razorpay webhook secret rotation.
- Account deletion only records a request, which is a store-compliance gap.
- E-mail delivery history is never purged (DPDP).
- The 6-digit OTP sits just under ASVS 5.0's 20 bits, with compensating controls.
- `OTP_SECRET` must be kept separate from database access.

## Remaining implementation work

PENDING the e2e findings. Known items:
1. Merge `bl-auth` into `billing` and re-run the full suite on the integrated branch.
2. Sandbox verification runs once credentials exist: Razorpay (report 3), SES (report 7), MSG91 (report 1).
3. Pay links in reminder mails; a daily reconciliation job.
4. The account deletion outcome; the platform view of owner deletion requests.
5. The s.34(2) credit-note deadline check; the GSTR-1 export.
