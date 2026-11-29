# E-mail delivery — final report (phase 21)

Date: 29 Nov 2026. Code: branch `bl-mail`, merged into `billing` (c0907d3, registry fix 6a8d30f). Platform e-mail screens: `bl-ui`,
merged (2318ae2, status type fixed in daf2cb8).
Sources: `EMAIL_DELIVERY_REPORT.md` (bl-mail), `API-CONTRACT-MAIL.md`, `research/EMAIL_DELIVERABILITY.md` (bl-docs),
`PLATFORM_UI_NOTES.md`.

**Status: built, tested with mocks and fixtures (a local fake HTTP server, synthetic SNS signatures, the in-memory outbox).
NOT verified against the Amazon SES sandbox, or against Postmark or any SMTP server.**
- No mail has left the machine.
- Nothing may be called "working with SES/Postmark/SMTP" until the checks under Remaining implementation work have passed.

## Completed features

- **Migration 053:** `email_messages`, `email_attachments`, `email_suppressions`, with a rollback.
- **`queueEmail`** (the DESIGN.md signature) handles dedupe and suppression. Auth mail is sent at once; everything else goes to the outbox.
- **Where the rows live:**
  - `email_messages` is company data under RLS. The company login may only INSERT and SELECT.
  - Billing code therefore queues mail inside the transaction that issues the invoice, so the mail exists only if the invoice commits.
  - `email_suppressions` is platform data, with no rights at all for the company login.
- **17 templates** (HTML + text): `welcome`, `otp`, `password_reset`, `password_changed`, `subscription_activated`, `subscription_renewed`, `invoice_generated`, `payment_reminder`, `payment_successful`, `payment_failed`, `payment_overdue`, `subscription_expiring`, `subscription_suspended`, `subscription_reactivated`, `refund_processed`, `email_change_verify`, `account_security_notice`.
  - **Layout:**
    - table layout with inline CSS, 600 px wide with a phone breakpoint;
    - Outlook MSO wrappers and bulletproof buttons;
    - a dark-mode palette;
    - the inline logo (`cid:timesync-logo`), or `EMAIL_LOGO_URL`.
  - **Content rules:**
    - every value is escaped;
    - only `https://` links;
    - money from paise, shown as `₹1,47,412.90`;
    - dates in IST.
  - **Footer:** the support contact, why the mail was sent, and "TimeSync never asks for your password or a sign-in code".
  - Previews are in `docs/billing/email-previews/`, with screenshots of otp (light and dark), invoice_generated (desktop and 375 px), payment_overdue and payment_successful.
- **Secret templates** (`otp`, `password_reset`, `email_change_verify`):
  - always category `auth`, sent at once;
  - **no body or data is stored** (two CHECK constraints refuse it);
  - the subject never carries the code;
  - never logged.

  Auth mail gets one immediate retry, 750 ms later.
- **Providers:**
  - `ses` (**recommended**): SES API v2 in `ap-south-1`, with our own SigV4 signer and MIME built by nodemailer; uses a configuration set and tags;
  - `smtp` (`SMTP_URL`);
  - `postmark`, with tracking off;
  - `outbox`, for development and tests only, **refused in production**.
- **Sender job:**
  - `email-outbox` runs every sweep. Each row is claimed with `FOR UPDATE SKIP LOCKED` (5-minute claim), so there is at most one send per message (tested with 3 workers).
  - A row whose claim expired is not resent; it is marked `FAILED` ("outcome unknown") for a platform admin to re-queue.
  - Retries follow 1, 4, 16, 64, 256 min, capped at 6 h, with ±10 % jitter, up to `EMAIL_MAX_ATTEMPTS` (6).
  - Permanent errors fail at once. "Inactive address" errors also suppress the address.
- **Attachments:**
  - bytes are stored with their SHA-256, so a retry sends exactly what was queued;
  - at most 5 per mail and 10 MB in total;
  - the bytes are deleted after `EMAIL_ATTACHMENT_RETENTION_DAYS` (30).
- **Bounces and complaints:**
  - **SES:** SNS `POST /api/v1/email-events/ses`.
    - Signature v1 and v2 are verified.
    - The `SigningCertURL` host is checked, the TopicArn must match, and the timestamp must be within 24 h.
    - The subscription is confirmed automatically.
  - **Postmark:** `POST /api/v1/email-events/postmark`, with Basic auth.
  - Hard bounces and complaints mark the message `BOUNCED` or `COMPLAINED` and add a suppression.
- **No provider configured:**
  - mail is held as `QUEUED`;
  - auth mail is recorded as `FAILED`;
  - production still starts.
- **Suspended companies still receive billing mail.**
- **Logs** hold only the message id, template, attempt and a redacted error.
- **Platform console** (`/platform/emails`, bl-ui):
  - a provider status card;
  - the delivery log with filters and a detail drawer (attempts, errors, bounce, attachments, a sandboxed preview, and a "never stored" note for code mails), with **Send again**;
  - suppressed addresses: search, Remove…, and Suppress an address….

## Tests run and results

| Suite | Result |
|---|---|
| `test/email-templates.test.ts`: 17 render, 17 injection, OTP, reset links, billing fields, money, errors, header injection | 44 / 44 passed |
| `test/email-queue.test.ts` | 17 / 17 passed |
| `test/email-webhooks.test.ts` | 15 / 15 passed |
| `test/email-providers.test.ts` | 12 / 12 passed |
| `test/email-previews.test.ts` (with `EMAIL_PREVIEWS=1`) | 1 / 1 passed |
| `npx tsc --noEmit` (apps/api) | clean |
| Platform e-mail screens (bl-ui) | built and screenshotted **against fixtures** in the contract's shape (Playwright route interception). The mail API was not on that server |

The suites cover:
- dedupe, sequential and with 5 concurrent calls: one row;
- suppression when queueing and again at send;
- the back-off schedule and the attempt limit;
- **OTP and reset are never stored and never logged.** Every logger call was captured through a failing, retrying, permanently failed send;
- escaping, attribute break-out and subject newlines;
- attachments carried byte for byte;
- SNS v1 and v2: valid, tampered, wrong topic, foreign certificate host, stale and unsigned messages, and a forged SubscribeURL;
- Postmark credentials;
- outbox refused in production;
- **3 concurrent senders send 24 messages exactly once**;
- an interrupted send is not repeated;
- the company-login rules;
- **SigV4 output equals AWS's published example signature**;
- SES and Postmark requests inspected on a fake server.

## Failed tests

- Full API suite on `bl-mail` (79 files, one run): **1228 passed, 11 failed, 12 skipped.**
  - **8 in `audit-permission-matrix` and 1 in `isolation`:** the new routes and the public webhooks were not registered. Fixed by `docs/billing/mail-test-registry.patch`, which integration commit 6a8d30f applies on `billing`.
  - **1 in `audit-tenant-inventory`:** a deny-all policy on `email_suppressions` was not keyed on the company. Fixed by making the table platform-only.
  - **1 in `vercel-production`:** a 60 s start-up timeout under load.
- With the patch applied locally, `isolation`, `audit-permission-matrix`, `audit-tenant-inventory`, `migration-rollback-chain` and `email-queue` gave **70 passed, 1 failed**. The failure was a pool connection timeout in isolation's "under load" test.
- Re-run alone, `isolation` + `vercel-production` gave **64 passed, 1 skipped, 0 failed**.
- **The integrated `billing` branch has no recorded full-suite result.** It is pending in report 9.

## Blocked integrations

- **Real sending: BLOCKED.** No sending domain, DNS, AWS SES account, Postmark token or SMTP credentials exist. The SigV4 signer matching AWS's example is evidence the signing is right, not proof that SES accepts our requests.
- **Bounce and complaint handling end to end: BLOCKED.** It has been tested only with synthetic SNS messages signed by a test key. The real SNS certificate and payloads have never been seen.
- **Rendering in real mail clients: not checked** (Gmail web and app, Outlook desktop, Apple Mail, light and dark).
- **OTP and password e-mail from `bl-auth`: not yet joined.** `bl-auth` still uses the stub, and `lib/account-tokens.ts` still sends invitations and link resets through nodemailer directly.

## Missing credentials

1. **A sending domain**, for example `mail.<domain>` (keep the root for staff mail), and **DNS access**. Never use a personal @gmail.com address.
2. **Amazon SES in `ap-south-1`** (recommended):
   - an AWS account;
   - a verified domain identity;
   - a **production access request** (the sandbox allows only verified recipients, 200 per day, 1 per second);
   - configuration set `timesync-transactional`, with an SNS event destination for Bounce, Complaint and Delivery;
   - the SNS topic subscribed to `https://<api-host>/api/v1/email-events/ses`;
   - an IAM user limited to `ses:SendEmail` and `ses:SendRawEmail`.
3. **DNS records:**
   ```
   <token1..3>._domainkey.mail.<domain>  CNAME  <token>.dkim.amazonses.com      ; Easy DKIM, 3 records
   bounce.mail.<domain>   MX   10 feedback-smtp.ap-south-1.amazonses.com         ; custom MAIL FROM
   bounce.mail.<domain>   TXT  "v=spf1 include:amazonses.com ~all"                ; SPF
   _dmarc.<domain>        TXT  "v=DMARC1; p=none; rua=mailto:dmarc-reports@<domain>"  ; DMARC: p=none, then quarantine after 2-4 clean weeks
   ```
   Set "Behavior on MX failure" to *Reject message*. The Postmark and Zoho/Google Workspace alternatives are in the bl-mail report §3.
4. **Environment variables:**
   - `EMAIL_PROVIDER=ses`
   - `EMAIL_FROM` (e.g. `TimeSync <no-reply@mail.<domain>>`)
   - `EMAIL_FROM_BILLING`
   - `EMAIL_REPLY_TO`, a monitored mailbox
   - `EMAIL_SUPPORT_ADDRESS`, `EMAIL_SUPPORT_PHONE`
   - `SES_REGION` (`ap-south-1`)
   - `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
   - `SES_CONFIGURATION_SET`
   - `EMAIL_WEBHOOK_SNS_TOPIC_ARN`
5. **Alternatives:**
   - SMTP: `EMAIL_PROVIDER=smtp` and `SMTP_URL` (e.g. `smtps://<user>:<pass>@email-smtp.ap-south-1.amazonaws.com:465`). This has no automatic bounce handling.
   - Postmark: `POSTMARK_SERVER_TOKEN`, `POSTMARK_MESSAGE_STREAM`, and `EMAIL_WEBHOOK_USER` / `EMAIL_WEBHOOK_PASSWORD` (the password at least 24 URL-safe characters).
6. **Mailboxes:** `dmarc-reports@<domain>`, plus a monitored reply-to and support address.
7. **Google Postmaster Tools** registered for the sending domain.

## External provider dependencies

- **Amazon SES v2** (recommended) and **Amazon SNS**, for bounce and complaint events.
- **Alternatives:** Postmark (its webhooks are unsigned and use Basic auth), any SMTP server (Zoho, Google Workspace, SES SMTP).
- **The DNS provider or registrar.**
- **Mailbox-provider sender rules** (Gmail, Yahoo, Outlook): SPF, DKIM, DMARC, and a spam rate kept low.

## Security concerns

- **Codes and reset links** are never stored (enforced by CHECK constraints) and never logged. Tests cover this.
- **SNS verification** does not do a full X.509 chain check to Amazon's root (Node has no trust-store API for it). It relies on the HTTPS fetch from an `sns.<region>.amazonaws.com` host, as the AWS SDK validators do.
- **Postmark webhooks are unsigned.** They rely on Basic credentials in the URL, compared in constant time, plus an optional IP allow-list.
- **Production may start without `EMAIL_PROVIDER`.** Auth mail is then recorded as FAILED, while sign-up requires an e-mail OTP in production (auth report). This needs an integrator decision: refuse to start, or warn only (today's behaviour, shown through `/status`).
- **Privacy:** the stored delivery history (addresses, subjects, bodies of billing mail) is **never purged**; only attachment bytes are. This needs a DPDP review and a retention period **[LAWYER]**.
- **Mail is transactional only.** Anything promotional ("trial ending, buy now") would need one-click unsubscribe and a consent basis **[LAWYER]**.
- **`scripts/config-check.ts` and `scripts/integrations-check.ts` still look only at `SMTP_URL`.** They will mis-report an SES setup.

## Remaining implementation work

1. **Verification run, once credentials exist:**
   1. On staging, `GET /api/v1/platform/email/status` shows `provider: ses` with the webhook configured.
   2. The SNS subscription shows *Confirmed*.
   3. A `welcome` mail to your own address ends `SENT` with a provider id, and Gmail "Show original" shows SPF, DKIM and DMARC PASS. Check the layout in Gmail, Outlook and Apple Mail, light and dark.
   4. Mail to `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` ends `BOUNCED` / `COMPLAINED`, with suppression rows.
   5. An invoice mail arrives with its PDF.

   Only then record "SES verified".
2. **Merge `bl-auth`:** OTP via `queueEmail({template:'otp', dedupeKey:'otp:<challengeId>'})`, and move `lib/account-tokens.ts` resets and invitations to `queueEmail`. If a suppressed address returns `null`, answer generically.
3. **Re-check the platform e-mail screens** against the real `/api/v1/platform/email/*` on `billing`.
4. **Update `config-check` / `integrations-check`** for `EMAIL_PROVIDER=ses`.
5. **Add a row to `docs/COMPANY-ISOLATION.md`:** e-mail delivery uses the owner login.
6. **Add a retention job** for `email_messages`, once the period is decided.
7. **Decide whether production must refuse to start without an e-mail provider.**

## Source notes

- **Provider history.** Postmark was implemented first; SES was added as the recommended provider after the deliverability research recommended it. Both remain.
- **No webhook secret for SES.** The research's credential list ends with "the webhook secret for whichever provider is chosen". SES/SNS needs no shared secret (messages are signature-verified), so only Postmark has webhook credentials.
