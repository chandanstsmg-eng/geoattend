# E-mail delivery — report (phase 21, and the e-mail side of phase 19)

Branch `bl-mail` (worktree `D:\bl-mail`), based on `billing` @ e7710ef. Written 2026-11-29.
API contract for other agents: [API-CONTRACT-MAIL.md](API-CONTRACT-MAIL.md). Previews: [email-previews/](email-previews/index.html).

**Status in one line:** built and tested against local fakes. **BLOCKED: real sending is untested.** No provider
credentials, sending domain or DNS exist yet, so no mail has left this machine. Nothing here may be called "working
with SES/Postmark/SMTP" until the checks in §6 have passed against the real provider.

## 1. What was implemented

| Item | Where | Notes |
|---|---|---|
| Migration 053 | `apps/api/src/db/migrations/053_email_delivery.sql`, rollback `docs/migrations/053_rollback.sql` | `email_messages`, `email_attachments`, `email_suppressions` |
| `queueEmail` (names and signature as in DESIGN.md) | `apps/api/src/lib/email/index.ts` | dedupe, suppression, auth sent at once, others to the outbox |
| Templates (17) | `apps/api/src/lib/email/templates/` | HTML + text, escaped, checked data, logo from `brand/png` |
| Providers | `apps/api/src/lib/email/providers/` | `ses` (recommended), `smtp`, `postmark`, `outbox` |
| Sender job | `apps/api/src/lib/email/sender.ts`, `JOBS` in `modules/jobs/sweeper.ts` | `email-outbox` every sweep, `email-attachment-retention` hourly |
| Webhooks + platform API | `apps/api/src/modules/email-events/`, mounted in `app.ts` | SES/SNS (signed), Postmark (Basic auth), `/api/v1/platform/email/*` |
| Config | `config.ts` (`config.email.*`, `productionConfigErrors`), `.env.example` | §4 |

### Design decisions

- **Where the rows live (RLS).** `email_messages` is company data under row-level security, the way `notifications` is:
  `org_id` nullable, policy `org_id = app_org()`, the restricted company login has `SELECT, INSERT` only. That lets billing
  code queue an invoice mail **inside the same transaction that issues the invoice** on the company login, so the mail
  exists only if the invoice commits; a company cannot see another company's mail, company-less (platform, sign-up) rows
  or change any delivery state. All status changes (sender job, webhooks, platform log) run on the owner login, which is
  how the codebase treats platform infrastructure (job bookkeeping, platform routes). `email_attachments` follows its
  message. `email_suppressions` is platform data, exactly like the `platform_*` tables: no rights at all for the company
  login (a query on it fails with 42501). This needs one line in `test/isolation.test.ts` (`NOT_TENANT_DATA`), which
  this branch may not edit — see Handoff and `docs/billing/mail-test-registry.patch`.
- **Secrets.** Templates `otp`, `password_reset` and `email_change_verify` are always treated as secret: category forced
  to `auth`, sent at once, no body and no data stored (two CHECK constraints make the database refuse it), subject never
  contains the code or link, never logged. The record keeps template, address, subject, status, attempts, provider id.
  The first two are required by the brief; `email_change_verify` carries a code/link too, so it is treated the same.
- **Auth mail** is sent immediately with one immediate retry (750 ms later) on a temporary error, recorded on its own
  connection (it survives the caller's rollback because the mail already left). It is not retried later: a code expires
  in minutes and the person asks again. `queueEmail` answers `null` when it could not be sent.
- **Attachments**: bytes kept in `email_attachments.content` (bytea, `STORAGE EXTERNAL`) with size and SHA-256, so a retry
  sends exactly what was queued. Removed hourly once the message is finished and older than
  `EMAIL_ATTACHMENT_RETENTION_DAYS` (30); metadata stays. Chosen over a regenerate-callback because issued invoices are
  immutable and the bytes are what was promised; the invoice stays downloadable from billing anyway. Max 5 per mail,
  10 MB total; not allowed on secret templates.
- **At most once.** The sender claims one row at a time (`SELECT … FOR UPDATE SKIP LOCKED` → `SENDING` with a 5-minute
  claim) in its own short transaction, then sends, then records the result. Two or more workers never claim the same row
  (tested with three). A row still `SENDING` after its claim belonged to a worker that died mid-send: whether the
  provider accepted it is unknown, so it is **not resent** — it becomes `FAILED` ("outcome unknown") and a platform
  administrator can re-queue it after checking the provider's activity. The dedupe key is globally unique
  (`ON CONFLICT DO NOTHING`), so at most one message per key ever exists.
- **Retries.** Temporary errors (network, 4xx SMTP, 429, 5xx, throttling, account paused, bad credentials) → back to
  `QUEUED` after 1, 4, 16, 64, 256 min … capped at 6 h, ±10 % jitter; permanent errors (5xx SMTP, SES MessageRejected /
  BadRequest, Postmark 300/406) or the last of `EMAIL_MAX_ATTEMPTS` (6) → `FAILED`. A provider saying the address is
  inactive/unknown (SMTP 550/551/553, Postmark 406) also suppresses it.
- **Suppression** is checked when queueing (row recorded as `SUPPRESSED`, `null` returned) and again just before sending.
- **No provider configured** (production without `EMAIL_PROVIDER`/`SMTP_URL`): mail is held as `QUEUED`, nothing is
  claimed, auth mail is recorded `FAILED`. The production config check does not force e-mail on (existing deployments
  keep starting); see Handoff.
- **Suspended companies** still get their billing mail (the sender does not use the "messaging" company scope that
  notifications use): a suspension notice must reach a suspended company.
- **Logs** carry message id, template, attempt and a redacted error only — never data, bodies or recipient addresses.

### Providers (`EMAIL_PROVIDER`)

| Value | What | Bounces/complaints |
|---|---|---|
| `ses` (**recommended**, per `bl-docs:docs/billing/research/EMAIL_DELIVERABILITY.md`) | Amazon SES API v2 `SendEmail`, region `ap-south-1`, called with `fetch` + our own SigV4 signer (no AWS SDK), raw MIME built by nodemailer so the inline logo and PDFs travel as with SMTP; configuration set + tags `timesync_message`, `template` (ids only) | SNS → `POST /api/v1/email-events/ses`, signed and verified |
| `smtp` | Existing nodemailer `SMTP_URL`: company SMTP, Zoho, Google Workspace, SES SMTP (`email-smtp.ap-south-1.amazonaws.com:465`) | none automatic (bounces go to the envelope sender) |
| `postmark` | Postmark Email API, open/link tracking off | `POST /api/v1/email-events/postmark`, Basic auth (Postmark does not sign) |
| `outbox` | Never sends; keeps the latest 200 rendered mails in memory (tests read OTPs there) and, in development only, writes `data/email-outbox/<id>.html/.txt`. **Refused in production** (config check and at send) | – |

Postmark was implemented first; the coordinator then relayed the deliverability research recommending SES (signed
webhooks, Mumbai region, lowest cost), so SES was added as the recommended provider and Postmark kept as the alternative.

### Webhook verification (docs read 2026-11-29)

- **SES/SNS** — https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html: SignatureVersion 1
  (SHA1withRSA) and 2 (SHA256withRSA, recommended) both verified; string to sign per
  https://docs.aws.amazon.com/sns/latest/dg/sns-example-code-endpoint-java-servlet.html (Notification: Message,
  MessageId, Subject?, Timestamp, TopicArn, Type; confirmations: Message, MessageId, SubscribeURL, Timestamp, Token,
  TopicArn, Type). `SigningCertURL` must be `https://sns.<region>.amazonaws.com/….pem` (no port, no user info); the
  certificate is fetched over HTTPS (TLS proves the source), must name that host and be within its dates, cached per
  URL. Unexpected `TopicArn` rejected, as the page requires. Timestamp must be within 24 h. `SubscriptionConfirmation`
  confirmed by visiting `SubscribeURL` (same host rule). Event fields per
  https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html (`notificationType` or `eventType`).
  Permanent bounce → `BOUNCED` + `HARD_BOUNCE`; complaint (except feedback type `not-spam`) → `COMPLAINED` +
  `SPAM_COMPLAINT`; transient/undetermined → recorded (`bounce_type`), undetermined also logged as a warning.
  Not done: a full X.509 chain check to Amazon's root (Node has no trust-store API for that; the AWS SDK validators also
  rely on the HTTPS fetch from an SNS host).
- **Postmark** — https://postmarkapp.com/developer/webhooks/webhooks-overview: "Postmark does not currently support HMAC
  webhook signature verification"; protection is Basic credentials in the HTTPS URL (+ optional IP allow-list). We require
  `EMAIL_WEBHOOK_USER`/`EMAIL_WEBHOOK_PASSWORD` (constant-time compare, ≥ 24 URL-safe characters in production) and
  validate the payload. Answer codes follow its retry rules (4xx dropped, 5xx retried). Types per
  https://postmarkapp.com/developer/api/bounce-api; error codes per https://postmarkapp.com/developer/api/overview.

### Templates

All 17 names from DESIGN.md, in `templates/index.ts`; data fields in API-CONTRACT-MAIL.md. Table layout, inline CSS,
600 px with a phone breakpoint, Outlook (MSO) wrappers, bulletproof buttons, hidden preheader, navy header with the
white logo `brand/png/timesync-logo-white@2x.png` (embedded in `templates/logo.ts` and sent inline as `cid:timesync-logo`,
or `EMAIL_LOGO_URL`), explicit backgrounds everywhere plus a `prefers-color-scheme: dark` palette. Every value escaped;
links must be `https://` (http only outside production) without credentials; money is integer paise shown as
`₹1,47,412.90`; dates in IST. OTP: code, expiry, "We will never ask for this code". Billing: company, plan, invoice
number, invoice date, period, amount, already paid, outstanding, due date, pay link, invoice link. Footer: support e-mail
and phone (`EMAIL_SUPPORT_ADDRESS`/`EMAIL_SUPPORT_PHONE`, or per mail `data.supportEmail`), why the mail was sent, and
"TimeSync never asks for your password or a sign-in code".
Previews: `docs/billing/email-previews/*.html` + `.txt` (regenerate: `EMAIL_PREVIEWS=1 npx vitest run
test/email-previews.test.ts`); screenshots taken with playwright-core + Microsoft Edge: `otp.png`, `otp-dark.png`,
`invoice_generated.png`, `invoice_generated-mobile.png` (375 px), `payment_overdue.png`, `payment_successful.png`.
Not yet checked in real clients (Gmail web/app, Outlook desktop, Apple Mail): needs real sending (§6).

## 2. Tests and real results

Run in `apps/api` (embedded PostgreSQL, throw-away databases; no mail sent anywhere, no network except a local fake
HTTP server on 127.0.0.1):

| File | Tests | Result |
|---|---|---|
| `test/email-templates.test.ts` | 44 (17 render, 17 injection, OTP, reset links, billing fields, money, errors, header injection) | 44 passed |
| `test/email-queue.test.ts` | 17 | 17 passed |
| `test/email-webhooks.test.ts` | 15 | 15 passed |
| `test/email-providers.test.ts` | 12 | 12 passed |
| `test/email-previews.test.ts` | 1 (only with `EMAIL_PREVIEWS=1`) | passed |
| Whole API suite (`npx vitest run`) | see below | see below |

Covered as the brief asks: dedupe (sequential and 5 concurrent calls → one row); suppression at queue and at send time;
retry/back-off schedule and max attempts; permanent failure + provider suppression; OTP and reset **never stored**
(columns checked, CHECK constraints refuse a body) **and never logged** (every `logger.*` call captured while a send
fails, retries and fails permanently; neither the code, the token nor the address appears); HTML escaping in every
template, attribute break-out, subject new lines; attachments stored with SHA-256 and carried byte for byte; SNS
signature valid (v1, v2) / tampered / wrong topic / foreign certificate host / stale / unsigned, subscription
confirmation, forged SubscribeURL; Postmark credentials valid/missing/wrong; outbox provider refused in production;
three concurrent senders send 24 messages exactly once; interrupted send not repeated; company login: insert inside its
transaction, rollback leaves nothing, cannot queue for another company, cannot update status, sees no suppression;
SigV4 equals AWS's published example signature; SES and Postmark requests inspected on a fake server; config rules.

Full suite (`npx vitest run`, 79 files, one run while the suppression table still had a deny-all policy): 1228
passed, 11 failed, 12 skipped. The failures, and what became of each:
- 8 in `audit-permission-matrix.test.ts` and 1 in `isolation.test.ts` (public routes): the new routes are not in those
  hand-written registries yet. They are meant to be changed on purpose and this branch may not edit them, so the change
  is in `docs/billing/mail-test-registry.patch` (Handoff).
- 1 in `audit-tenant-inventory.test.ts`: the deny-all policy on `email_suppressions` was not keyed on the company. Fixed
  by making the table platform-only (no company rights), which the same patch lists in `NOT_TENANT_DATA`.
- 1 in `vercel-production.test.ts` (start-up refusal): a 60 s timeout while 79 files ran at once.
With the patch applied locally, `isolation`, `audit-permission-matrix`, `audit-tenant-inventory`,
`migration-rollback-chain` and `email-queue` gave 70 passed, 1 failed: a pool connection timeout under load in
isolation's "under load" test. Run again on their own, `isolation` + `vercel-production` gave 64 passed, 1 skipped,
0 failed. The patch was then removed from the working tree; it is not committed in the test files.

`npx tsc --noEmit` in `apps/api`: clean.

## 3. DNS records the user must add

Use a sending subdomain, e.g. `mail.<domain>` (keep the root for staff mail). Replace `<domain>` with yours.

### Generic (any provider)
```
; SPF — one TXT per host; merge includes into a single record (max 10 DNS lookups)
<sending-host>         TXT  "v=spf1 include:<provider-include> ~all"
; DKIM — published as the provider tells you (TXT or CNAMEs), 2048-bit keys
<selector>._domainkey.<sending-host>  ...
; DMARC — start at p=none, move to quarantine after 2–4 weeks of clean reports; keep alignment relaxed
_dmarc.<domain>        TXT  "v=DMARC1; p=none; rua=mailto:dmarc-reports@<domain>"
```

### Amazon SES, ap-south-1 (recommended) — from the deliverability research, which cites the AWS pages
```
; Easy DKIM: three CNAMEs shown by SES for the domain identity (RSA 2048)
<token1>._domainkey.mail.<domain>  CNAME  <token1>.dkim.amazonses.com
<token2>._domainkey.mail.<domain>  CNAME  <token2>.dkim.amazonses.com
<token3>._domainkey.mail.<domain>  CNAME  <token3>.dkim.amazonses.com
; Custom MAIL FROM (SPF alignment); this subdomain must not send or receive other mail
bounce.mail.<domain>   MX   10 feedback-smtp.ap-south-1.amazonses.com
bounce.mail.<domain>   TXT  "v=spf1 include:amazonses.com ~all"
; DMARC
_dmarc.<domain>        TXT  "v=DMARC1; p=none; rua=mailto:dmarc-reports@<domain>"
```
Set "Behavior on MX failure" to *Reject message*. Request SES production access (sandbox: verified recipients only,
200/day, 1/s). Create configuration set `timesync-transactional` with an SNS event destination for Bounce, Complaint
(and Delivery); subscribe `https://<api-host>/api/v1/email-events/ses` (HTTPS) to that topic — the API confirms the
subscription itself once `EMAIL_WEBHOOK_SNS_TOPIC_ARN` is set. IAM user limited to `ses:SendEmail` and
`ses:SendRawEmail`.

### Postmark (alternative)
DKIM TXT with the host and value shown on the domain's DNS Settings page; Return-Path CNAME `pm-bounces.<domain>` →
`pm.mtasv.net` (use the host the page shows); DMARC as above. Webhooks (Bounce, Spam Complaint) to
`https://<user>:<password>@<api-host>/api/v1/email-events/postmark`.

### SMTP (Zoho / Google Workspace / company server)
SPF `include:zohomail.com` (Zoho) or `include:_spf.google.com` (Workspace) merged into the one SPF record; DKIM selector
from the admin console (`zoho._domainkey`, `google._domainkey`); DMARC as above. No automatic bounce handling, and
Workspace caps at 2,000 mails/user/day: fine for a start, not recommended for billing at scale.

## 4. Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `EMAIL_PROVIDER` | production: to send at all | `ses` \| `smtp` \| `postmark` (`outbox` dev/test only, refused in production) |
| `EMAIL_FROM` | with a provider | sign-in and system sender, e.g. `TimeSync <no-reply@mail.<domain>>` |
| `EMAIL_FROM_BILLING` | recommended | billing sender, e.g. `TimeSync Billing <billing@mail.<domain>>` (default `EMAIL_FROM`) |
| `EMAIL_REPLY_TO` | recommended | a monitored mailbox |
| `EMAIL_SUPPORT_ADDRESS`, `EMAIL_SUPPORT_PHONE` | recommended | footer support contact (default: reply-to; nothing shown when unset) |
| `EMAIL_LOGO_URL` | optional | public https PNG instead of the inline logo |
| `EMAIL_MAX_ATTEMPTS` (6), `EMAIL_ATTACHMENT_RETENTION_DAYS` (30) | optional | |
| `SES_REGION` (or `AWS_REGION`, default `ap-south-1`), `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (`AWS_SESSION_TOKEN` optional), `SES_CONFIGURATION_SET`, `EMAIL_WEBHOOK_SNS_TOPIC_ARN` | with `ses` | `SES_API_URL` is for tests only (refused in production) |
| `SMTP_URL` | with `smtp` | e.g. `smtps://<user>:<pass>@email-smtp.ap-south-1.amazonaws.com:465` |
| `POSTMARK_SERVER_TOKEN`, `POSTMARK_MESSAGE_STREAM` (`outbound`), `EMAIL_WEBHOOK_USER`, `EMAIL_WEBHOOK_PASSWORD` | with `postmark` | password ≥ 24 chars, letters/digits/`-`/`_` |

## 5. Missing credentials (BLOCKED)

- **BLOCKED: real sending untested.** Needed: a sending domain with DNS access; an AWS account with SES in
  `ap-south-1`, production access, IAM keys, configuration set and SNS topic (or a Postmark server token, or SMTP
  credentials). None exist in this environment. Every provider was tested only against a local fake server; the SigV4
  signer matches AWS's published example, which is evidence the signing is right but not that SES accepts our requests.
- **BLOCKED: bounce handling untested end to end.** The SNS and Postmark handlers are tested with synthetic messages
  signed by a test-only key; the real SNS certificate and real payloads have not been seen.

## 6. Bounce handling status and checks to run once credentials exist

Implemented: SES (SNS, signed) and Postmark (Basic auth) webhooks; hard bounce/complaint → message `BOUNCED`/`COMPLAINED`
+ suppression; provider "inactive" errors at send time → suppression; platform API to list and remove suppressions
(with a note to clear the provider's own list too). SMTP has no automatic bounce handling.

1. Set the SES variables on a staging API; `GET /api/v1/platform/email/status` shows `provider: ses`, webhook configured.
2. SNS subscription shows *Confirmed* in the AWS console (our endpoint confirms it automatically).
3. Queue a `welcome` to your own address → `SENT`, `provider_message_id` set; Gmail "Show original": SPF, DKIM, DMARC
   PASS for your domain; check the layout in Gmail web + app, Outlook desktop, Apple Mail (light and dark).
4. Send to `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` → `BOUNCED` / `COMPLAINED` and a
   suppression row each.
5. Queue an invoice mail with a PDF → arrives with the attachment.
6. Only then record "SES verified" in this report.

## 7. Handoff

- **auth-api (`bl-auth`)**: send OTP mail with `queueEmail({ template: 'otp', to, data: { code, expiresInMinutes, purpose },
  dedupeKey: 'otp:<challengeId>' })` and resets with `template: 'password_reset'` (`resetUrl`, `expiresInMinutes`). In tests
  read the code from `emailOutbox` (exported from `lib/email/index.js`). `lib/account-tokens.ts` `sendAccountMail` /
  `resetText` still send plain text through nodemailer directly — moving password resets and invitations to
  `queueEmail` (and adding an invitation template if wanted) belongs to whoever owns `lib/account-tokens.ts`. On a
  suppressed address `queueEmail` returns `null`: answer generically (no account enumeration) and offer SMS.
- **billing-core (`bl-core`)**: call `queueEmail(..., db)` inside the issuing/payment transaction with
  `orgId`, `category` defaulted, keys like `invoice:<id>:generated`, `reminder:<instalmentId>:<offset>`,
  `payment:<paymentId>:success`; store the returned id in `billing_reminders.email_message_id` (it is `null` when
  deduplicated or suppressed). Pass the seller's support contact as `data.supportEmail` once `platform_settings.billing`
  has it. Data fields: API-CONTRACT-MAIL.md. A company-side "e-mails sent to us" view, if wanted, should be a filtered
  billing route (`org_id = <company>`; the company login can already read its own rows).
- **platform-ui (`bl-ui`)**: build the e-mail log from API-CONTRACT-MAIL.md §2 (list + filters, detail, preview in an
  `<iframe sandbox>`, retry with reason, suppressions add/remove showing `providerNote`, status card).
- **integrator**: (1) `docs/COMPANY-ISOLATION.md` "What uses the owner login" should gain a row: *E-mail delivery
  (sender job, provider webhooks, platform e-mail log, auth-mail records, suppression checks) — platform infrastructure;
  the company login may only insert and read its own company's messages*. (2) **Apply
  `docs/billing/mail-test-registry.patch` when merging `bl-mail`** (`git apply docs/billing/mail-test-registry.patch`):
  it adds `email_suppressions` to `NOT_TENANT_DATA` and the two webhook paths to the public-route list in
  `test/isolation.test.ts`, and the ten new routes to `MATRIX` in `test/audit-permission-matrix.test.ts` (also add them
  to `docs/audit/PERMISSION_MATRIX.md`). Those registries must be changed on purpose and this branch may not edit them;
  without the patch 10 tests in those two files fail (route not in the matrix / unexpected public route / table not
  listed). With it they pass (§2). (3) Decide whether production should refuse to start without `EMAIL_PROVIDER` once OTP sign-in
  depends on e-mail (today it only warns through `/status`; the check was left optional so existing deployments start).
  (4) `scripts/config-check.ts` / `scripts/integrations-check.ts` still look only at `SMTP_URL`.
- **compliance (`bl-docs`)**: DPDP review of the stored delivery history (addresses, subjects, bodies of billing mail)
  and a retention period for `email_messages` (not purged today; only attachment bytes are).
