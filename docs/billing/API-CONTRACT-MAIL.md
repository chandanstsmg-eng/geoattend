# API contract — mail (phase 21)

Owner: mail agent (`bl-mail`). Code: `apps/api/src/lib/email/**`, `apps/api/src/modules/email-events/**`, migration 053.
Everything here is stable; additions will be backwards compatible.

## 1. `queueEmail` (in-process, for API agents)

```ts
import { queueEmail } from '../../lib/email/index.js';
const id = await queueEmail({ template: 'invoice_generated', to, orgId, data, dedupeKey: `invoice:${invoiceId}:generated`,
  attachments: [{ filename: `${number}.pdf`, contentType: 'application/pdf', content: pdf }], category: 'billing' }, db);
```

- Returns the `email_messages.id`, or **`null`** when the `dedupeKey` was already used (nothing new is queued), the
  address is suppressed (a `SUPPRESSED` row is still written for the history), or an **auth** mail could not be sent
  (its `FAILED` row is kept). In tests (`EMAIL_PROVIDER` resolves to `outbox`) every sent mail, OTP codes included, is
  readable in memory: `import { emailOutbox } from 'lib/email/index.js'` → `{ to, subject, html, text, attachments }`.
- A company login (`withOrg`) can only queue for its own company (`EmailDataError` otherwise).
- Pass the caller's transaction `db` so the mail is queued **only if** that transaction commits (billing: same transaction
  as the invoice). Works on the company login (`withOrg`, jobs) and on the owner login. `orgId` defaults to the
  current company; a company login may only queue for its own company.
- `dedupeKey` is **globally** unique: include an id, e.g. `invoice:<uuid>:generated`, `reminder:<instalmentId>:-3`,
  `payment:<paymentId>:success`, `otp:<challengeId>`.
- `category` defaults by template: `otp`, `password_reset`, `password_changed`, `email_change_verify`,
  `account_security_notice`, `welcome` → `auth`; the subscription/invoice/payment/refund templates → `billing`.
- **auth** mail is rendered and sent at once (one immediate retry), outside the caller's transaction; its outcome is
  recorded (`SENT` / `FAILED`). It is not retried later. **billing/system** mail is stored rendered and sent by the
  `email-outbox` job (every sweep) with exponential back-off.
- `otp`, `password_reset` and `email_change_verify` are always treated as secret: no body, no data is stored, nothing is
  logged; the subject never contains the code or link. They are always sent at once (category forced to `auth`).
- Attachments: max 5 per mail, 10 MB total. Bytes are kept in `email_attachments` until the message is finished and older
  than `EMAIL_ATTACHMENT_RETENTION_DAYS` (default 30). Not allowed on secret templates.
- Invalid template data (missing required field, non-integer paise, non-http link) throws `EmailDataError` — a programming
  error, the caller's transaction rolls back.

### Template data (all values are escaped; money is integer paise; dates `YYYY-MM-DD` or ISO timestamps)

Common optional fields on every template: `recipientName`, `companyName`, `supportEmail` (overrides the configured
support address, e.g. the seller's support contact from `platform_settings.billing`), `supportPhone`.

| Template | Required | Optional |
|---|---|---|
| `welcome` | `companyName` | `recipientName`, `dashboardUrl`, `trialEndsOn`, `planName` |
| `otp` | `code` (4–8 digits), `expiresInMinutes` | `purpose` (`SIGNUP`, `EMAIL_VERIFY`, `LOGIN`, `PASSWORD_RESET`, `SENSITIVE_CHANGE`, `PHONE_VERIFY`), `recipientName` |
| `password_reset` | `resetUrl`, `expiresInMinutes` | `recipientName` |
| `password_changed` | `changedAt` | `recipientName`, `ip`, `device`, `secureAccountUrl` |
| `email_change_verify` | `newEmail`, `expiresInMinutes`, and `verifyUrl` and/or `code` | `recipientName` |
| `account_security_notice` | `event` (plain sentence, e.g. "A new device signed in"), `occurredAt` | `recipientName`, `ip`, `device`, `location`, `actionUrl` |
| `subscription_activated` | `companyName`, `planName`, `startsOn`, `endsOn` | `billingFrequency`, `commitmentPaise`, `instalments`, `dashboardUrl` |
| `subscription_renewed` | `companyName`, `planName`, `startsOn`, `endsOn` | `commitmentPaise`, `dashboardUrl` |
| `invoice_generated` | `companyName`, `planName`, `invoiceNumber`, `issueDate`, `dueDate`, `totalPaise` | `paidPaise` (0), `outstandingPaise` (total − paid), `periodFrom`, `periodTo`, `payUrl`, `invoiceUrl` |
| `payment_reminder` | as `invoice_generated` + `daysUntilDue` (negative = overdue by) | |
| `payment_successful` | `companyName`, `invoiceNumber`, `amountPaise`, `paidAt` | `planName`, `receiptNumber`, `method`, `reference`, `totalPaise`, `paidPaise`, `outstandingPaise`, `invoiceUrl` |
| `payment_failed` | `companyName`, `invoiceNumber`, `amountPaise` | `planName`, `reason`, `dueDate`, `outstandingPaise`, `payUrl` |
| `payment_overdue` | as `invoice_generated` + `daysOverdue` | `graceEndsOn` (date access becomes read-only) |
| `subscription_expiring` | `companyName`, `planName`, `endsOn`, `daysLeft` | `renewUrl` |
| `subscription_suspended` | `companyName`, `planName` | `reason`, `outstandingPaise`, `payUrl` |
| `subscription_reactivated` | `companyName`, `planName` | `endsOn`, `dashboardUrl` |
| `refund_processed` | `companyName`, `invoiceNumber`, `amountPaise` | `creditNoteNumber`, `reason`, `refundedAt`, `method` |

Links (`*Url`) must be `https://` (plain `http://` is accepted outside production only); anything else is refused.

## 2. Platform API (platform-ui: e-mail log screen)

All under `/api/v1/platform/email`, `access: 'platform'` (platform cookies + `X-CSRF-Token` on writes, or Bearer).
Every write goes to the platform audit log. Errors use the usual `{ error: { code, message, details? } }`.

### `GET /api/v1/platform/email/messages`

Query: `orgId` (uuid), `template`, `status` (`QUEUED|SENDING|SENT|FAILED|BOUNCED|COMPLAINED|SUPPRESSED`), `category`,
`to` (exact address, case-insensitive), `from` / `until` (`YYYY-MM-DD`, on `created_at`, IST days), `limit` (1–200, 50),
`offset` (0).

```json
{ "total": 3, "items": [ {
  "id": "uuid", "orgId": "uuid|null", "companyName": "Acme Ltd|null", "template": "invoice_generated", "category": "billing",
  "to": "owner@acme.in", "from": "TimeSync Billing <billing@…>", "subject": "Invoice TS/2026-27/0001 …",
  "status": "SENT", "attempts": 1, "maxAttempts": 6, "nextAttemptAt": "iso|null", "lastError": "text|null",
  "provider": "postmark", "providerMessageId": "…|null", "sentAt": "iso|null", "bouncedAt": "iso|null",
  "bounceType": "HardBounce|null", "containsSecret": false, "hasBody": true,
  "attachments": [ { "filename": "TS-2026-27-0001.pdf", "contentType": "application/pdf", "sizeBytes": 48211, "kept": true } ],
  "createdAt": "iso", "updatedAt": "iso" } ] }
```

### `GET /api/v1/platform/email/messages/:id`
The item above. 404 `NOT_FOUND`.

### `GET /api/v1/platform/email/messages/:id/preview`
`text/html` of the stored rendered mail, served with a strict CSP (no scripts) for an `<iframe sandbox>`. 404 when there
is no stored body (secret templates, or none). Query `format=text` for the plain-text part (`text/plain`).

### `POST /api/v1/platform/email/messages/:id/retry`
Body `{ "reason": "string 3–500" }`. Re-queues a `FAILED` message (attempts reset, sent by the next job run).
409 `NOT_RETRYABLE` for any other status, for secret templates (no stored body) or when an attachment's bytes were purged;
409 `SUPPRESSED` when the address is suppressed. Answer: the item.

### `GET /api/v1/platform/email/suppressions`
Query `q` (part of the address), `reason`, `limit` (1–200, 50), `offset`.
`{ "total": 1, "items": [ { "address": "x@y.in", "reason": "HARD_BOUNCE|SPAM_COMPLAINT|PROVIDER_INACTIVE|MANUAL", "source": "postmark-webhook|platform", "details": "text|null", "messageId": "uuid|null", "createdAt": "iso" } ] }`

### `POST /api/v1/platform/email/suppressions`
Body `{ "address": "x@y.in", "details": "optional, ≤ 500" }` → 201, the item (`reason: MANUAL`, `source: platform`).
409 `ALREADY_SUPPRESSED`.

### `POST /api/v1/platform/email/suppressions/remove`
Body `{ "address": "x@y.in", "reason": "string 3–500" }` → 200 `{ "removed": true, "providerNote"?: "…" }`. 404 when not
suppressed. `providerNote` (show it) when the suppression came from SES or Postmark: the address may also be on the
provider's own suppression list and must be removed there too.

### `GET /api/v1/platform/email/status`
`{ "provider": "ses|smtp|postmark|outbox|none", "ready": true, "fromAuth": "…", "fromBilling": "…", "replyTo": "…|null",
"supportEmail": "…|null", "webhook": { "path": "/api/v1/email-events/postmark", "configured": true },
"last24h": { "QUEUED": 0, "SENT": 12, "FAILED": 1, … } }` — never credentials.

## 3. Provider webhooks

### `POST /api/v1/email-events/ses` (recommended provider: Amazon SES)
Amazon SNS HTTPS subscription of the topic the SES configuration set publishes Bounce/Complaint (and Delivery) events to.
Body: the SNS message (sent as `text/plain`). Verified before use: SignatureVersion 1 or 2, certificate fetched over HTTPS
from `sns.<region>.amazonaws.com` (and naming that host), `TopicArn` = `EMAIL_WEBHOOK_SNS_TOPIC_ARN`, timestamp within
24 h. `SubscriptionConfirmation` is confirmed automatically. Answers: 200 `{ ok, action }`; 401 `INVALID_SIGNATURE`;
400 not an SNS message; 404 when `EMAIL_WEBHOOK_SNS_TOPIC_ARN` is unset; 5xx on a database error (SNS retries).

### `POST /api/v1/email-events/postmark` (alternative provider)
Postmark Bounce and Spam Complaint webhooks (Delivery and SubscriptionChange are accepted and ignored/recorded).
Authenticated with HTTP Basic credentials embedded in the webhook URL
(`https://<EMAIL_WEBHOOK_USER>:<EMAIL_WEBHOOK_PASSWORD>@api.<domain>/api/v1/email-events/postmark`) — Postmark does not
sign webhooks. Answers: 200 handled or ignored; 401 bad credentials; 404 when not configured; 400 malformed payload;
500 database error (Postmark retries 5xx).
