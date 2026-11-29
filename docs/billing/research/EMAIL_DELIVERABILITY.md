# Email deliverability for TimeSync transactional mail (OTP, billing, invoices)

Research note for the **mail** agent (`apps/api/src/lib/email/**`, migration 053 `email_messages` /
`email_suppressions`, bounce webhook). Research only, with no code. Every rule below cites the page it came from.
All pages were read on **2026-11-29** unless a note says otherwise. Prices are copied from the provider's
own page on that date. They are in USD unless marked, and they change often, so check them again before you buy.

---

## What the user must do / provide

1. **Choose the sending domain.** Use a domain we own, for example a subdomain such as `mail.<our-domain>`
   or `notify.<our-domain>`. Our recommendation is to keep the root domain for staff mail (Zoho or Google
   Workspace) and send product mail from the subdomain, so that a problem with one does not hurt the other.
   **Never use a personal `@gmail.com` address** (see §7).
2. **Grant DNS access** (registrar or Cloudflare) so that someone can add the SPF, DKIM, DMARC, MAIL FROM and
   Return-Path records listed in §2–§4.
3. **Create the provider account.** We recommend Amazon SES in `ap-south-1` (Mumbai) (§6). An AWS account
   needs a card and identity details. SES then needs a **production-access request** that names our website
   URL and confirms we handle bounces and complaints. AWS answers within about 96 hours (§3.1).
4. **Provide these credentials as environment variables** (never commit them), listed in §8:
   `EMAIL_PROVIDER`, `EMAIL_FROM`, `SMTP_URL` *or* `AWS_REGION` + `AWS_ACCESS_KEY_ID` +
   `AWS_SECRET_ACCESS_KEY`, `SES_CONFIGURATION_SET`, `EMAIL_WEBHOOK_SNS_TOPIC_ARN`, plus the webhook
   secret for whichever provider is chosen.
5. **Provide a mailbox for DMARC aggregate reports**, for example `dmarc-reports@<our-domain>`, and a
   monitored **reply-to/support address**. Do not use `no-reply` as the only contact on billing mail.
6. **Register with Google Postmaster Tools** for the sending domain to watch the spam rate (§1).
7. **Legal review (lawyer):** decide whether any mail we send counts as *marketing*, such as plan-upgrade
   offers or "your trial is ending, buy now" messages. If it does, it needs one-click unsubscribe and a consent
   basis. Pure transactional mail does not need unsubscribe (§1). Whether DPDP Act 2023 obligations apply to
   the stored delivery history was **not researched here and needs review**.

---

## 1. Mailbox-provider rules we must meet (Gmail, Yahoo, Outlook.com)

| Rule | Gmail | Yahoo | Outlook.com |
|---|---|---|---|
| SPF **or** DKIM (all senders) | Required | Required ("SPF or DKIM at a minimum") | – |
| SPF **and** DKIM (bulk) | Required for > 5,000 msgs/day to Gmail | Required for bulk | Required for > 5,000/day |
| DMARC (bulk) | Required, `p=none` allowed. From: must align with SPF **or** DKIM domain | "at least p=none – DMARC must pass" | At least `p=none`, aligned with SPF or DKIM |
| One-click unsubscribe | Only for **marketing and subscribed** messages: `List-Unsubscribe` + `List-Unsubscribe-Post` | Marketing/subscribed. RFC 8058 POST "highly recommended". Honour within **2 days** | – |
| Spam-complaint rate | Below **0.30%** (aim < 0.10%) in Postmaster Tools | Below **0.3%** | – |
| Other | TLS, valid forward and reverse DNS (PTR), RFC 5322, no impersonated Gmail From: | Valid forward/reverse DNS, RFC 5321/5322 | Non-compliant mail goes to Junk from 5 May 2025; rejection with `550 5.7.515` is announced, date to be given |
| DKIM key length | ≥ 1024 bits, 2048 recommended | – | – |

Sources:
- Gmail: https://support.google.com/a/answer/81126 (Email sender guidelines). Enforcement began 1 Feb 2024.
  TLS was added Dec 2023.
- Yahoo: https://senders.yahooinc.com/best-practices/
- Outlook.com: https://techcommunity.microsoft.com/blog/microsoft-defender-for-office-365-blog/strengthening-email-ecosystem-outlook%E2%80%99s-new-requirements-for-high%E2%80%90volume-senders/4399730
  (April 2025 announcement, updated 29 April 2025). We could not confirm whether rejection has started since
  then. **Unverified for Nov 2026.**

**What this means for us:** we will be far below 5,000/day at first. Even so, we should meet the
**bulk-sender** bar from day one (SPF + DKIM + aligned DMARC). It costs nothing extra, and OTP mail must
reach the inbox. OTP, password reset, invoice, receipt and reminder mail is transactional. None of it is
marketing, so `List-Unsubscribe` is not mandatory for it. If we ever add product news or upgrade offers, send
them on a **separate stream or subdomain** with one-click unsubscribe.

---

## 2. Generic SPF / DKIM / DMARC setup

### SPF (RFC 7208)
- Publish **one** TXT record per hostname that starts with `v=spf1`. If you need more senders, merge their
  `include:` entries into that one record. The SPF specification allows at most **10 DNS lookups**.
  Sources: https://www.zoho.com/mail/help/adminconsole/spf-configuration.html and Google's
  "Set up SPF" / troubleshooting help (https://support.google.com/a/answer/33786, found via search; the Google
  page itself was not fetched, so we rely on the search result's summary of it).
- SPF checks the **envelope MAIL FROM / Return-Path** domain, not the visible From:. To get SPF *alignment*
  under DMARC, the Return-Path must be our domain (or a subdomain of it, in relaxed mode). Use the provider's
  "custom MAIL FROM" or "custom Return-Path" feature for this (§3, §4).
  Source: https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html

### DKIM
- The provider signs each message. We publish the public key, either as TXT at `<selector>._domainkey.<domain>`
  or as CNAMEs that point to the provider's key. Use **2048-bit** keys where the DNS host allows it.
  Source: https://support.google.com/a/answer/81126
- DKIM alignment means the `d=` domain in the signature equals the From: domain, or is its parent/subdomain
  under relaxed alignment. Aligned DKIM alone is enough for DMARC to pass, and it survives forwarding.
  Source: https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html

### DMARC
- TXT at `_dmarc.<domain>`. AWS example: `"v=DMARC1;p=quarantine;rua=mailto:my_dmarc_report@example.com"`.
- AWS recommends a phased roll-out: `p=none` (monitor reports), then `p=quarantine`, then `p=reject`.
  Keep alignment **relaxed**, which is the default. A strict `aspf=s` breaks SES SPF alignment.
  Source: https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html

**Starter record for us** (move to quarantine after 2–4 weeks of clean reports):
```
_dmarc.<our-domain>   TXT   "v=DMARC1; p=none; rua=mailto:dmarc-reports@<our-domain>"
```
If the root domain's DMARC record has no `sp=` tag, it also covers the mail subdomain.

---

## 3. Provider-specific DNS

### 3.1 Amazon SES (recommended)
- **Domain identity + Easy DKIM:** SES gives **three CNAME records**, in the form
  `<token>._domainkey.<domain>` → `<token>.dkim.amazonses.com`. For `ap-south-1` the DKIM domain is the
  generic `dkim.amazonses.com`. The default key is RSA 2048. Sources:
  https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html ,
  https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dkim-easy.html ,
  https://docs.aws.amazon.com/general/latest/gr/ses.html (DKIM domains table)
- **Custom MAIL FROM** (needed for SPF alignment). Use a dedicated subdomain such as `bounce.<our-domain>`,
  which must not also send or receive mail:
  ```
  bounce.<our-domain>  MX   10 feedback-smtp.ap-south-1.amazonses.com
  bounce.<our-domain>  TXT  "v=spf1 include:amazonses.com ~all"
  ```
  Publish exactly one MX record there. Set "Behavior on MX failure" to *Reject message* in production so
  that mail never goes out unaligned. Source: https://docs.aws.amazon.com/ses/latest/dg/mail-from.html
- **Sandbox:** new accounts can only send **to verified addresses**, at most **200 messages per 24 h** and
  **1 per second**, per region. The production-access request asks for mail type (Transactional), website URL
  and contacts, and an acknowledgement that we handle bounces and complaints. AWS answers within 96 h.
  Source: https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html
- **Region:** `ap-south-1` (Mumbai) has the API endpoint `email.ap-south-1.amazonaws.com` and the SMTP
  endpoint `email-smtp.ap-south-1.amazonaws.com`. `ap-south-2` (Hyderabad) has the API but **no SMTP
  endpoint**. Source: https://docs.aws.amazon.com/general/latest/gr/ses.html
- **Enforcement thresholds:** keep the bounce rate below 2%. At **≥ 5%** the account goes *under review*, and
  at **≥ 10%** sending may be *paused*. Keep complaints below 0.1%: at **≥ 0.1%** the account goes under review,
  and at **≥ 0.5%** sending may be paused. An account-level pause emits **no EventBridge event**, so poll
  `GetAccount` → `EnforcementStatus` (not `SendingEnabled`).
  Source: https://docs.aws.amazon.com/ses/latest/dg/faqs-enforcement.html

### 3.2 Postmark
- DKIM: a TXT record whose hostname and value are shown on the domain's *DNS Settings* page. Postmark's help
  article does not publish a fixed selector.
- Custom Return-Path: CNAME `pm-bounces.<domain>` → `pm.mtasv.net`. One article says the default host is
  `pm-bounces`, another says `pm_bounces`, so use whatever the DNS Settings page shows. Without it, SPF passes
  on Postmark's domain but does **not align**, and DMARC then depends on DKIM alone.
  Sources: https://postmarkapp.com/support/article/910-how-do-i-add-a-custom-return-path ,
  https://postmarkapp.com/support/article/how-do-i-verify-a-domain .
  The DMARC help article https://postmarkapp.com/support/article/1091-how-do-i-set-up-dmarc-for-postmark
  returned **404**.

### 3.3 Twilio SendGrid
- Domain authentication with "automated security" uses CNAMEs: `em####.<domain>` → `u####.wl###.sendgrid.net`
  (covers SPF/Return-Path), plus `s1._domainkey` and `s2._domainkey` → `s1/s2.domainkey.u####.wl###.sendgrid.net`
  (DKIM). SendGrid also suggests a `_dmarc` TXT `v=DMARC1; p=none;`. Subdomains do not inherit authentication
  from the parent. Source: https://www.twilio.com/docs/sendgrid/ui/account-and-settings/how-to-set-up-domain-authentication

### 3.4 Zoho Mail / Google Workspace (staff mailboxes, and why not to use them for product mail)
- **Zoho Mail SPF:** `v=spf1 include:zohomail.com ~all`, or `include:one.zoho.com` for several Zoho
  services. The page does **not** say whether India-DC accounts (zoho.in) need a different include. Check the
  value shown in the Zoho admin console. Source: https://www.zoho.com/mail/help/adminconsole/spf-configuration.html
- **Zoho DKIM:** pick a selector (for example `zoho`), publish TXT at `zoho._domainkey.<domain>`, 1024 or 2048 bits.
  Source: https://www.zoho.com/mail/help/adminconsole/dkim-configuration.html
- **Google Workspace SPF:** `v=spf1 include:_spf.google.com ~all` (from Google's "Set up SPF" help, seen via
  search). **DKIM:** default selector `google`, TXT `google._domainkey`, 2048 bits. Click *Start
  authentication* only after the TXT record is published.
  Source: https://knowledge.workspace.google.com/admin/security/set-up-dkim
- **If the root domain has Workspace or Zoho staff mail and also sends through SES on the root**, merge the
  records into one SPF record, for example `v=spf1 include:zohomail.com include:amazonses.com ~all`. With the
  recommended layout (product mail from a subdomain, custom MAIL FROM `bounce.`), the root SPF needs no
  change. The SES SPF lives on the MAIL FROM subdomain.
- **Workspace SMTP is not a transactional platform:** it has **2,000 messages/day per user** (500 on trial
  accounts) and 10,000 total recipients per day, and once a limit is hit sending stops "for up to 24 hours".
  It also has no bounce/complaint webhooks.
  Source: https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace .
  Zoho Mail's SMTP limits were **not researched**.

---

## 4. Bounce and complaint handling (webhooks)

The common rule: **hard bounce or complaint → add the address to `email_suppressions` at once and stop
sending to it**. A soft bounce is only logged. Deduplicate on the provider's event id. Verify every webhook
before parsing it.

### 4.1 Amazon SES → SNS → our HTTPS endpoint
- SES requires bounce/complaint handling through one of three channels: an SNS topic, email feedback
  forwarding, or event publishing (configuration-set event destinations: SNS, EventBridge, Firehose, CloudWatch).
  Source: https://docs.aws.amazon.com/ses/latest/dg/monitor-sending-activity-using-notifications-sns.html
- **Payload:** `notificationType` (`Bounce` | `Complaint` | `Delivery`) holds the type. Under
  *event publishing* the field is named **`eventType`** instead, so handle both. `mail.messageId` is the SES id
  returned at send time, which we must store on `email_messages`. `bounce.bounceType` is `Permanent`,
  `Transient` or `Undetermined`, with a `bounceSubType` (for example `General`, `NoEmail`, `Suppressed`,
  `OnAccountSuppressionList`, `MailboxFull`). `bounce.bouncedRecipients[].emailAddress` lists the addresses,
  and `bounce.feedbackId` is a unique id. For complaints: `complaint.complainedRecipients[]`,
  `complaintFeedbackType` (`abuse`, `fraud`, `not-spam`, …) and `feedbackId`. One notification may cover one
  or many recipients. There is no ordering guarantee, and SES may add fields.
  Source: https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html
- **Action:** `Permanent` → suppress. `Transient` → log only, because SES already retried. `Undetermined` →
  log and alert. Any complaint → suppress. Note that ISPs often redact the complainer, which is one more
  reason to send **one recipient per message** (no BCC lists). Source: same page + faqs-enforcement.
- **Verification (mandatory):** SNS signs every HTTP(S) message. Verify the signature
  (SignatureVersion 2 = SHA256 is recommended). Fetch `SigningCertURL` over HTTPS only and accept only
  certificates issued by SNS from an SNS domain. **Reject any unexpected `TopicArn`**. Handle the
  `SubscriptionConfirmation` message, which must also be verified, by visiting `SubscribeURL` once. The AWS
  SDKs have a built-in validator. Source: https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
- **Idempotency key:** the SNS `MessageId`, plus `feedbackId` per event.

### 4.2 Postmark
- Bounce webhook: `RecordType: "Bounce"`, `Type`/`TypeCode` (1 = HardBounce, 4096 = SoftBounce, 2 = Transient),
  `Email`, `MessageID`, `MessageStream`, `Inactive` (Postmark deactivated the address), `CanActivate`.
  Source: https://postmarkapp.com/developer/webhooks/bounce-webhook
- Spam-complaint webhook: same shape. "Once a spam complaint is recorded, Postmark will deactivate this
  address and will not let you reactivate it."
  Source: https://postmarkapp.com/developer/webhooks/spam-complaint-webhook
- **Security: "Postmark doesn't sign webhooks."** Protect the URL with HTTP Basic Auth credentials embedded in
  the webhook URL, plus an IP allow-list. Postmark retries on any non-2xx response or timeout, so deduplicate
  on the `X-PM-Webhook-Trace-Id` header, or on (MessageID, Email, BouncedAt) when it is absent.
  Source: bounce-webhook page above.

### 4.3 Twilio SendGrid Event Webhook
- Events: `processed`, `dropped`, `delivered`, `deferred`, `bounce` (`type: "bounce"` = hard, `"blocked"` =
  soft), `open`, `click`, `spamreport`, `unsubscribe`, `group_unsubscribe`. `sg_event_id` is documented as the
  **deduplication** key and `sg_message_id` as the message id. The page does not document batching or retry
  duration. Source: https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event
- **Signed Event Webhook:** ECDSA. The headers are `X-Twilio-Email-Event-Webhook-Signature` and
  `X-Twilio-Email-Event-Webhook-Timestamp`. Verify over SHA-256 of *timestamp + raw body bytes* (never re-
  serialise the JSON) with the public key shown in the webhook settings. OAuth 2.0 client-credentials can be
  added on top.
  Source: https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features

### 4.4 Zoho ZeptoMail (Indian transactional option, not fully verified)
- The fetched page (https://www.zoho.com/zeptomail/help/webhooks.html) describes *Zoho CPaaS Agent* webhooks:
  hard/soft bounce, open, click and feedback-loop events, an optional Authorization header, and an
  HMAC-SHA256 `producer-signature` header (`ts`, `s`, `s-algorithm`). **It does not name ZeptoMail explicitly,
  so confirm in the ZeptoMail console before relying on it.**

### 4.5 Mapping to our design (mail agent, migration 053)
| Our object | Provider data to store |
|---|---|
| `email_messages.provider_message_id` | SES `MessageId` from `SendEmail` / Postmark `MessageID` / SendGrid `X-Message-Id`. Required, because complaints are matched back through it |
| `email_messages.status` | queued → sent → delivered / bounced / complained / failed |
| `email_suppressions` (address, reason `HARD_BOUNCE` \| `COMPLAINT` \| `MANUAL`, source event id, created_at) | Check before **every** send, including auth mail. For OTP to a suppressed address, show a generic error and suggest SMS (never reveal whether the account exists) |
| Webhook event table / unique key | SNS `MessageId` (+ `feedbackId`) / `X-PM-Webhook-Trace-Id` / `sg_event_id` |
| Webhook route | `POST /api/v1/email/webhooks/<provider>`: raw body, signature check before parsing, 2xx fast, idempotent |

Also: create one SES **configuration set** (for example `timesync-transactional`) with an event destination
to the SNS topic. Pass it on every send so that delivery/bounce/complaint events arrive per message. Send one
recipient per message. Never put OTP codes or reset links in logs or provider tags, because tags and headers
come back in notifications.

---

## 5. Cost (from providers' pages, 2026-11-29)

| Provider | Price | Free / trial | Source |
|---|---|---|---|
| Amazon SES | **$0.10 per 1,000** emails à la carte, + $0.12/GB of attachments (invoice PDFs count). Dedicated IP $24.95/month (not needed) | New AWS customers: up to $200 Free Tier credits (6-month free plan) | https://aws.amazon.com/ses/pricing/ |
| Postmark | Basic **$15/month for 10,000** (+$1.80 / 1,000). Pro $16.50 (+$1.30). Platform $18 (+$1.20). Prices only in USD | Free: 100 emails/month | https://postmarkapp.com/pricing |
| SendGrid | Essentials **from $19.95/month**, Pro from $89.95/month (includes 1 dedicated IP). The page does not list tier volumes | Free **trial: 100 emails/day for 60 days** | https://www.twilio.com/en-us/products/email-api/pricing |
| Zoho ZeptoMail | Third-party listings say $2.50 per credit (1 credit = 10,000 emails, valid 6 months, first credit free). **Zoho's own pricing page did not render prices, so unverified.** An INR price of ₹150 appears only on a reseller site, so also unverified | 10,000 free (unverified) | https://www.zoho.com/zeptomail/pricing.html (fetch returned CPaaS content without figures) |

At our expected volume (low thousands per month), every option costs only a few dollars a month. Cost is not
what decides the choice.

---

## 6. Recommendation

**Primary: Amazon SES, region `ap-south-1` (Mumbai), domain identity on a subdomain, Easy DKIM 2048, custom
MAIL FROM `bounce.<sub>`, a configuration set publishing to an SNS topic, and an HTTPS subscription to our
webhook.**

Why:
- It is the cheapest per message ($0.10/1k) and is pay-as-you-go with no monthly minimum (pricing page).
- It runs in an Indian region with both API and **SMTP** endpoints, so the existing `SMTP_URL` transport in
  `apps/api/src/config.ts` / `lib/email` keeps working (SES SMTP credentials) while the mail agent moves to the
  HTTP API. The HTTP API is better on Vercel serverless functions, which suit short HTTPS calls better than
  long-lived SMTP connections. That last point is our engineering judgement, not a provider statement.
- Webhooks are **cryptographically signed** (SNS), unlike Postmark.
- Gaps: a stricter onboarding (the sandbox and production review), and the SNS signature/confirmation
  handling takes more work. There is no built-in UI for message search, so our `email_messages` table is the
  log.

**Alternative if the user wants the least setup work: Postmark.** It has a transactional-only reputation, a
simple dashboard and good bounce data. But its webhooks are **unsigned** (Basic Auth + IP allow-list only), and
it costs about $15/month minimum. **SendGrid:** its signed webhooks are good, but the free tier is only a 60-day
trial, and its shared IPs also carry marketing traffic. **ZeptoMail:** Indian vendor and INR billing are
attractive if the user already uses Zoho, but we could not verify its pricing or webhook docs today.

Independent of provider: an `email_suppressions` check before every send, one recipient per message, a
plain-text part alongside HTML, a clear From name ("TimeSync Billing"), a working reply-to, and alerts when the
complaint rate exceeds 0.1% or the bounce rate exceeds 2%.

---

## 7. Why a personal Gmail account must not be used

1. **Hard limits:** a personal Gmail account is limited at "more than 500 emails sent in a day" or more than
   500 recipients in one message. Source: https://support.google.com/mail/answer/22839 . A single billing run
   or a burst of OTPs could lock the account for up to a day, which also blocks logins that depend on email OTP.
2. **Authentication is not ours:** we cannot publish DKIM or a custom Return-Path for `gmail.com`, so mail can
   never be DMARC-aligned to *our* domain. Sending a `@gmail.com` From: through any other server fails
   alignment, and Google's rules say "Don't impersonate Gmail From: headers"
   (https://support.google.com/a/answer/81126). Note: on 2026-11-29 `_dmarc.gmail.com` published
   `v=DMARC1; p=none; sp=quarantine; ...` (our own DNS lookup). Google can tighten it at any time, and
   Yahoo's own domain is already `p=reject`.
3. **App passwords are a discouraged workaround:** SMTP from code needs an app password, which requires
   2-Step Verification. Google says "App passwords aren't recommended and are unnecessary in most cases", and
   they are revoked whenever the account password changes, which would silently break production mail.
   Source: https://support.google.com/accounts/answer/185833
4. **No bounce/complaint webhooks**, so we could not keep `email_suppressions` correct or meet the SES-style
   hygiene described above.
5. **Trust and continuity:** invoices and OTPs from a free consumer address look like phishing to Indian B2B
   customers. Billing mail also ends up tied to one person's private account. Using a consumer account for
   automated business sending may also conflict with Google's terms. **We did not fetch the Gmail Program
   Policies to confirm this. Lawyer/owner to check if relevant.**

The same reasoning applies, more mildly, to sending product mail through a Workspace or Zoho staff mailbox
over SMTP (§3.4): it has daily caps, no event webhooks, and it mixes staff reputation with product reputation.

---

## 8. Environment variables / credentials needed

Existing: `SMTP_URL`, `EMAIL_FROM` (in `apps/api/src/config.ts`). Proposed additions, which the mail agent
owns and should confirm in its API contract:

| Variable | Example / note |
|---|---|
| `EMAIL_PROVIDER` | `ses` \| `postmark` \| `sendgrid` \| `smtp` \| `log` (`log` refused in production, like SMS) |
| `EMAIL_FROM` | `TimeSync <no-reply@mail.<our-domain>>` (must be on the verified domain) |
| `EMAIL_REPLY_TO` | `billing@<our-domain>` (monitored) |
| `SMTP_URL` | SES SMTP: `smtps://<SMTP_USER>:<SMTP_PASS>@email-smtp.ap-south-1.amazonaws.com:465`. SES SMTP credentials are separate from IAM access keys and are generated in the SES console |
| `AWS_REGION` | `ap-south-1` |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | IAM user limited to `ses:SendEmail`/`ses:SendRawEmail` (+ `ses:GetAccount` for enforcement polling) |
| `SES_CONFIGURATION_SET` | `timesync-transactional` |
| `EMAIL_WEBHOOK_SNS_TOPIC_ARN` | expected `TopicArn`. Reject others |
| `POSTMARK_SERVER_TOKEN`, `POSTMARK_WEBHOOK_BASIC_USER`/`_PASS` | only if Postmark is chosen |
| `SENDGRID_API_KEY`, `SENDGRID_WEBHOOK_PUBLIC_KEY` | only if SendGrid is chosen |

---

## 9. Pre-launch checklist

- [ ] Domain identity verified in SES `ap-south-1`. All 3 DKIM CNAMEs resolve.
- [ ] Custom MAIL FROM is *Success*, with MX failure set to *Reject*.
- [ ] `_dmarc` TXT published (`p=none` with `rua`). Reports arriving.
- [ ] SES production access granted (out of sandbox).
- [ ] Configuration set with a bounce/complaint/delivery destination on an SNS topic. HTTPS subscription
      confirmed. Signature verification and the TopicArn check are covered by tests with fixture messages.
- [ ] Tested with the SES mailbox simulator (bounce/complaint addresses) → suppression row created.
- [ ] Gmail "Show original" on a test message shows `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS` with our domain.
- [ ] Google Postmaster Tools domain verified.
- [ ] CloudWatch alarms on `Reputation.BounceRate` ≥ 2% and `Reputation.ComplaintRate` ≥ 0.1%.
- [ ] No OTP or reset link appears in logs, the outbox body, or provider tags.

## Could not verify
- Postmark DMARC help article (404). Postmark DKIM selector format (shown only in the account).
- ZeptoMail official pricing and ZeptoMail-specific webhook documentation.
- Zoho Mail India-DC SPF include and Zoho SMTP sending limits.
- Whether Outlook.com has started *rejecting* (not just junking) non-compliant bulk mail.
- Whether Gmail's consumer terms prohibit automated business sending (Gmail Program Policies not fetched).
- SendGrid Event Webhook retry duration (not on the fetched page).
