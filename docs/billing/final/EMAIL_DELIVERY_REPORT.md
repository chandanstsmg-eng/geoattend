# E-mail delivery — final report (phase 21)

Date: 29 Nov 2026. Code: `bl-mail`, merged into `billing` (c0907d3), with the integration fixes. State: `billing` @ 8e36454.
Sources: `EMAIL_DELIVERY_REPORT.md`, `API-CONTRACT-MAIL.md`, `research/EMAIL_DELIVERABILITY.md`, `PLATFORM_UI_NOTES.md`,
`BILLING_END_TO_END_TEST_REPORT.md`, `AUTH_END_TO_END_TEST_REPORT.md`, `docs/DEPLOYMENT.md`, the integration run.

**Status: built, tested with mocks and fixtures. NOT verified against the Amazon SES sandbox, Postmark or any SMTP server.**
- Every provider was tested only against a local fake server.
- The end-to-end runs used the `outbox` provider: mail is rendered, stored and marked SENT, but not delivered. The auth run also used a local SMTP sink.
- **No mail has left the machine.**

## Completed features

- **Migration 053:** `email_messages` (company data under RLS; the company login can only INSERT and SELECT its own), `email_attachments`, and `email_suppressions` (platform-only). Rollback included.
- **`queueEmail`:**
  - dedupe through a globally unique key;
  - suppression checked at queueing and again at send;
  - auth mail sent at once, everything else through the outbox;
  - **a required template field that is missing makes it refuse the mail.** This check exposed the billing and auth field bugs.
- **17 templates** (HTML + text):
  - **layout:** table layout, inline CSS, Outlook wrappers, a dark-mode palette, the inline logo;
  - **content rules:** every value escaped, `https://` links only, money shown as `₹1,47,412.90`, dates in IST;
  - **footer:** the support contact and "TimeSync never asks for your password or a sign-in code".
- **Secret templates** (`otp`, `password_reset`, `email_change_verify`): category auth, sent at once, **no body or data stored** (CHECK constraints), the subject never carries the code, never logged.
- **Providers:**
  - `ses` (recommended): SES v2 in ap-south-1, our own SigV4 signer;
  - `smtp`;
  - `postmark`;
  - `outbox`: development and tests only, refused in production.
- **Sender job (`email-outbox`):**
  - each row is claimed with `FOR UPDATE SKIP LOCKED`;
  - at most one send per message (3 workers × 24 messages, exactly once);
  - an interrupted send is not repeated;
  - back-off 1, 4, 16, 64, 256 min, capped at 6 h, up to 6 attempts;
  - permanent errors fail at once and suppress the address.
- **Attachments:** stored with their SHA-256 and sent byte for byte. At most 5 per mail and 10 MB in total. Bytes are deleted after 30 days.
- **Bounces and complaints:**
  - SES through SNS (v1 and v2 signatures verified, certificate host checked, TopicArn must match, 24 h freshness, subscription confirmed automatically);
  - Postmark through Basic auth.
  - A hard bounce or complaint marks the message and suppresses the address.
- **Production refuses to start without a provider that actually sends** (589bec6). `EMAIL_PROVIDER` unset with no `SMTP_URL`, `none`, or `outbox` are all refused by `productionConfigErrors` and by `config-check`. `docs/DEPLOYMENT.md` lists it as required.
- **`config-check` and `integrations-check` understand `EMAIL_PROVIDER`** (4e5c998), including ses, smtp, postmark and the bounce webhook. `integrations-check` sends its test mail through the configured provider.
- **`docs/COMPANY-ISOLATION.md`** lists e-mail delivery as owner-login work (9f51610).
- **All mail now goes through `queueEmail`:**
  - **Billing:** **every billing template now renders and is queued.** Before the integration fix, none was. See report 5.
  - **Auth:** `otp`, `password_reset` (through `sendPasswordResetMail`), `email_change_verify`, `password_changed`, `account_security_notice` (cc8f684).
  - **Invitations:** no template yet. They are plain text through the configured provider, not stored.
- **Platform console `/platform/emails`:**
  - provider status;
  - the delivery log with filters and detail (attempts, bounce, attachments, sandboxed preview, a "never stored" note for code mails) and Send again;
  - suppressions.

  These run against the real `/api/v1/platform/email/*` on `billing`. The status type was aligned in daf2cb8, and the end-to-end run's log listed 47 messages, all Sent through the outbox.

## Tests run and results

| Run | Result |
|---|---|
| **Integration full API suite** (`billing` @ 8e36454) | 88 files, **1,415 passed**, 1 failure (`audit-tenant-cross` C5a `EADDRINUSE` under load; 19/19 alone) |
| Integration `tsc` api + admin; admin `npm test` | clean; 158 / 158 |
| **Billing end-to-end:** mails checked in `email_messages` / `email_attachments` | **PASS**. Coverage: `payment_successful` with 2 PDFs (B2); `invoice_generated` with its PDF and each reminder offset once (B3); `payment_failed` (B4); `payment_overdue` to company and platform admins, `subscription_suspended`, `subscription_reactivated` (B5, B9); `refund_processed` with the credit note (B7); billing-contact change notice to the previous address (M16); e-mail log 47 messages, all Sent (B10) |
| **Auth end-to-end** | **PASS**: code e-mails matched the stored HMAC (A1–A2); notices to taken addresses (A10, K1); `password_changed` (G4); reset link (H1). Codes and tokens were never found in logs or database rows (P1–P2). P3 (the outbox table) was n/a on `bl-e2ea`; it is covered on `billing` by `auth-recovery-reset` (reset link, reset code and `password_changed` reach `email_messages` as SENT with no stored body) |
| Component suites (bl-mail) | templates 44/44, queue 17/17, webhooks 15/15, providers 12/12, previews 1/1 |
| Coverage of the component suites | dedupe (5 concurrent calls → 1 row); suppression; back-off; OTP and reset never stored or logged; escaping and header injection; attachments byte for byte; SNS valid, tampered, wrong-topic, foreign-host and stale messages; Postmark credentials; SigV4 equals AWS's published example signature |
| New tests | `billing-mail.test.ts`; billing-core "billing e-mail" requires all 11 billing templates in `email_messages`; deploy-config covers the new production e-mail rule |

## Failed tests

- **Integration:** the single load-related failure above. No e-mail test failed.
- **Resolved since the component run:**
  - the route and table registries (`mail-test-registry.patch`, applied in 6a8d30f);
  - the suppression-table policy, now platform-only;
  - the billing and auth template-field mismatches, found in the end-to-end runs.
- **Not tested:**
  - real delivery;
  - real SNS certificates and payloads;
  - rendering in Gmail, Outlook and Apple Mail;
  - spam placement.

## Blocked integrations

- **Real sending: BLOCKED.** No sending domain, DNS, SES account, Postmark token or SMTP credentials exist. The SigV4 signer matching AWS's example is evidence the signing is right, not proof that SES accepts our requests.
- **Bounce and complaint handling end to end: BLOCKED.** Only synthetic SNS messages signed by a test key have been used.
- **Rendering in real mail clients: not checked.**

## Missing credentials

1. **A sending domain** (for example `mail.<domain>`) and **DNS access.** Never use a personal @gmail.com address.
2. **Amazon SES in `ap-south-1`:**
   - a verified domain identity;
   - **production access** (the sandbox allows only verified recipients, 200 a day, 1 a second);
   - configuration set `timesync-transactional`, with an SNS destination for Bounce, Complaint and Delivery;
   - the topic subscribed to `https://<api-host>/api/v1/email-events/ses`;
   - an IAM user allowed only `ses:SendEmail` and `ses:SendRawEmail`.
3. **DNS:**
   ```
   <token1..3>._domainkey.mail.<domain>  CNAME  <token>.dkim.amazonses.com     ; DKIM (3 records)
   bounce.mail.<domain>   MX   10 feedback-smtp.ap-south-1.amazonses.com        ; MAIL FROM
   bounce.mail.<domain>   TXT  "v=spf1 include:amazonses.com ~all"               ; SPF
   _dmarc.<domain>        TXT  "v=DMARC1; p=none; rua=mailto:dmarc-reports@<domain>"  ; DMARC, then quarantine
   ```
4. **Environment variables:**
   - `EMAIL_PROVIDER=ses`
   - `EMAIL_FROM`, `EMAIL_FROM_BILLING`, `EMAIL_REPLY_TO`
   - `EMAIL_SUPPORT_ADDRESS`, `EMAIL_SUPPORT_PHONE`
   - `SES_REGION=ap-south-1`
   - `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
   - `SES_CONFIGURATION_SET`
   - `EMAIL_WEBHOOK_SNS_TOPIC_ARN`

   Alternatives:
   - SMTP: `EMAIL_PROVIDER=smtp` + `SMTP_URL` (no automatic bounce handling);
   - Postmark: `POSTMARK_SERVER_TOKEN`, `POSTMARK_MESSAGE_STREAM`, `EMAIL_WEBHOOK_USER`, `EMAIL_WEBHOOK_PASSWORD` (at least 24 characters).
5. **Mailboxes:** `dmarc-reports@<domain>` and a monitored reply-to / support address. Register the domain with Google Postmaster Tools.
6. **The live Vercel API must have `EMAIL_PROVIDER` and its settings before its next deploy.** Production now refuses to start without them.

## External provider dependencies

- Amazon SES v2 and SNS (recommended), or Postmark (unsigned webhooks with Basic auth), or SMTP (Zoho, Google Workspace, SES SMTP).
- The DNS provider.
- Mailbox-provider sender rules (Gmail, Yahoo, Outlook).

## Security concerns

- **Codes and reset links are never stored or logged.** This is enforced in the database, tested in the suites, and checked end to end across 5,170 log lines and 71 tables.
- **SNS verification** relies on the HTTPS fetch from an `sns.<region>.amazonaws.com` host. There is no full X.509 chain check.
- **Postmark webhooks are unsigned.** They use Basic credentials compared in constant time.
- **Privacy:** the stored delivery history (addresses, subjects, bodies of billing mail) is **never purged**; only attachment bytes are. It needs a DPDP review and a retention period **[LAWYER]**.
- **Mail must stay transactional.** Anything promotional would need unsubscribe and consent **[LAWYER]**.
- **Billing mail errors are logged, not thrown, in production.** A future data mismatch would be visible only in the logs. Monitor them.
- **Resolved:** production can no longer start without a sending provider. Sign-up codes and resets therefore cannot be silently undeliverable.

## Remaining implementation work

1. **The verification run, once credentials exist:**
   1. On staging, `GET /api/v1/platform/email/status` shows `provider: ses` with the webhook configured.
   2. The SNS subscription is *Confirmed*.
   3. A `welcome` mail to your own address is SENT with a provider id, and SPF, DKIM and DMARC all PASS.
   4. The layout is checked in Gmail, Outlook and Apple Mail, light and dark.
   5. Mail to `bounce@` and `complaint@simulator.amazonses.com` ends BOUNCED / COMPLAINED, with suppression rows.
   6. An invoice mail arrives with its PDF.

   **Only then record "SES verified".**
2. Set `EMAIL_PROVIDER` on the live Vercel API before its next deploy. This needs the owner's approval of the credentials.
3. Add an invitation template.
4. Add a retention job for `email_messages` once the period is decided.
5. Alert on billing mail errors in production.

## Source notes

- **Production without an e-mail provider.** The component report said production does not force e-mail on. That is superseded by 589bec6: production refuses to start without it.
- **The config scripts.** The component report said `config-check` and `integrations-check` looked only at `SMTP_URL`. Fixed in 4e5c998.
- **The platform e-mail screens.** The platform UI notes said they were checked against fixtures only. On `billing` they run against the real API (B10).
- **Plain nodemailer sends.** The component report said `lib/account-tokens.ts` sent through nodemailer directly. Resets now go through `queueEmail('password_reset')`, and invitations through the configured provider (cc8f684).
