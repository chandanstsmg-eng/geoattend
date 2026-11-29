# API contract — authentication, OTP and account security (phase 16)

Owner: auth-api (branch `bl-auth`). UI agents (auth-ui) build from this file. Every path is under
`/api/v1/auth`. Web calls carry the CSRF header (`x-csrf-token`) on signed-in POSTs as today; mobile uses
`Authorization: Bearer`. Errors are `{ "error": { "code", "message", "details"? } }` as everywhere else.

Status: **implemented** on `bl-auth` (see docs/billing/OTP_AUTHENTICATION_REPORT.md for test results).

## Common shapes

### `Challenge` (answer of every "send a code" call)

```json
{
  "challengeToken": "base64url, 43 chars — send it back with the code; never show it",
  "channel": "EMAIL" | "SMS",
  "destination": "a•••@example.com" | "+91 ••••••3210",
  "expiresAt": "ISO time (default 5 minutes)",
  "resendAfter": "ISO time (default 60 s) — enable 'Resend code' after this",
  "codeLength": 6 // digits; OTP_LENGTH, default 6
}
```

Public "send a code" calls (sign-up, password reset) answer **202 with the same shape whether or not an account
exists** (a decoy challenge is created for unknown accounts; its code is never sent and never matches). UI:
always show "If an account uses this address/number, we sent a 6-digit code".

### OTP errors (any call that takes `{ challengeToken, code }`)

| HTTP | code | meaning | UI |
|---|---|---|---|
| 400 | `OTP_INVALID` | wrong code, unknown/used/replaced challenge. `details.attemptsLeft` (number) when the challenge is still open | "That code is not right" (+ attempts left) |
| 400 | `OTP_EXPIRED` | the code is older than its TTL | offer "Send a new code" |
| 400 | `OTP_LOCKED` | too many wrong codes (default 5) for this challenge | offer "Send a new code" |
| 429 | `OTP_TOO_MANY_FAILURES` | too many wrong codes for this address/number and purpose in the last hour (default 10), counted ACROSS resent codes; new codes are refused too until the hour has passed | "Too many wrong codes. Try again in an hour" (no resend button) |
| 429 | `OTP_RESEND_COOLDOWN` | asked again before `resendAfter`; `details.retryAfterSec` | count down |
| 429 | `RATE_LIMITED` | too many codes for this address/number/account/device/network | "Try again later" |
| 503 | `SMS_UNAVAILABLE` | signed-in phone flows only: the server has no SMS provider | hide/disable phone features |

`code` is a string of `codeLength` digits (6 by default, `OTP_LENGTH`; leading zeros allowed). Size the input from `codeLength`.

### `GET /options` — public

→ `200 { "smsAvailable": boolean, "codeLength": number }`. These are server settings only and say nothing about any account. Before
sign-in, the forgot-password screens (web and app) offer "Mobile number" only when `smsAvailable` is true. Without an
answer, they offer e-mail only.

### `POST /otp/resend` — public

Body `{ "challengeToken": string }` → **202 `Challenge`** (a NEW `challengeToken`; the old one stops working).
429 `OTP_RESEND_COOLDOWN` before `resendAfter`. Works for every purpose (sign-up, login, reset, verify, change).
An unknown or used token answers 400 `OTP_INVALID` (every token a client can hold was issued by a request call, which always creates a challenge, real or decoy).

---

## Sign-up with a verified owner e-mail

Design: **the company is created only after the owner's e-mail is verified** — the existing `POST /signup` gains an
`otp` field; nothing else changes (same response, same cookies). A server with `SIGNUP_EMAIL_OTP=false`
(development/tests only; refused in production) accepts sign-ups without it, as before.

1. `POST /signup/request-otp` — public. Body `{ "email": string }` → **202 `Challenge`**. If the address already has
   an account, no code is sent (that address gets an "someone tried to sign up" notice) and the answer is the same.
2. `POST /signup` — public. Body (as before) `{ companyName, fullName, email, phone?, password }` **plus**
   `otp: { challengeToken, code }`. The challenge must have been issued to the same `email`.
   → 201 `{ user, csrfToken }` (web cookies set, as before). The owner's `emailVerifiedAt` is set.
   Errors: as before (`SIGNUP_CLOSED`, `WEAK_PASSWORD`, `EMAIL_TAKEN` 409) plus `OTP_REQUIRED` (400, no `otp`),
   and the OTP errors above. A failed sign-up (e.g. weak password) does **not** use up the code.

## Login with a second step (company setting)

Company setting `security.loginOtp` ∈ `OFF` (default) | `ADMINS` | `ALL`, edited by the owner with
`PUT /api/v1/settings/security` body `{ "value": { "loginOtp": "ADMINS" } }` (read in `GET /api/v1/settings`).

`POST /login` (unchanged body, plus optional `otpChannel: "EMAIL" | "SMS"`; SMS only when the account has a verified
mobile, otherwise e-mail is used). When the company requires a code for this account and the password is right:

```json
200 { "otpRequired": true, "challenge": Challenge }
```

No cookies or tokens are issued yet. Then:

`POST /login/verify-otp` — public. Body `{ "challengeToken", "code" }` → exactly what `POST /login` returns today
(web: `{ user, csrfToken }` + cookies; mobile: `{ user, accessToken, refreshToken, accessTokenExpiresIn }`).
The `client`/`deviceId`/`platform` given at the password step are used (they are not sent again).
Errors: OTP errors; `401` if the account was deactivated or the company suspended in between.
Resend: `POST /otp/resend`.

## Password recovery

Existing (unchanged request/response): `POST /forgot-password { email }` (one-time link, 60 min) and
`POST /reset-password { token, newPassword }`. Now also: sets `emailVerifiedAt`, ends every session and refresh
token, and e-mails a `password_changed` confirmation. It never signs the person in.

New, by code:

1. `POST /password-reset/request-otp` — public. Body **either** `{ "email": string }` (code by e-mail) **or**
   `{ "phone": string }` (code by SMS to the account's **verified** mobile; `+91…`, `91…`, `0…` or 10 digits — Indian
   numbers default to +91). → **202 `Challenge`**, same for unknown accounts.
2. `POST /password-reset/confirm-otp` — public. Body `{ "challengeToken", "code", "newPassword" }` →
   `200 { "ok": true, "role": "ADMIN" | "EMPLOYEE" }`. The UI then sends the person to sign in (web) or the app's
   sign-in screen (EMPLOYEE). Errors: OTP errors, `WEAK_PASSWORD` (checked before the code is used, so it is not
   spent). Ends every session and refresh token; sends `password_changed`.

## Signed-in account management (any signed-in person: owners, all admin roles, employees)

`GET /account` →
```json
{ "email": "…", "emailVerifiedAt": "ISO|null", "phone": "+919876543210|null", "phoneVerifiedAt": "ISO|null",
  "pendingEmailChange": { "newEmail": "…", "expiresAt": "ISO" } | null,
  "pendingPhoneChange": { "phone": "…", "expiresAt": "ISO" } | null,
  "deletionRequest": DeletionRequest | null,
  "smsAvailable": true|false }
```
`phone` here is the **verified sign-in/recovery mobile** (`users.phone`), separate from the contact phone in the
employee/administrator profile.

| Method & path | Body | Answer | Notes |
|---|---|---|---|
| `POST /account/email/request-verify` | `{}` | 202 `Challenge` (to current e-mail) | 409 `ALREADY_VERIFIED` |
| `POST /account/email/verify` | `{ challengeToken, code }` | `{ ok, emailVerifiedAt }` | |
| `POST /account/email/request-change` | `{ newEmail, currentPassword }` | 202 `Challenge` (code to the NEW address) | 400 `WRONG_PASSWORD`, 400 `SAME_EMAIL`. If the new address is taken the answer is the same but no code is sent |
| `POST /account/email/confirm-change` | `{ challengeToken, code }` | `{ ok, email }` | old address gets an `account_security_notice`; open invitation/reset links are cancelled; 409 `EMAIL_TAKEN` if taken meanwhile |
| `POST /account/phone/request-change` | `{ phone, currentPassword }` | 202 `Challenge` (SMS to the NEW number) | 400 `WRONG_PASSWORD`, 400 `INVALID_PHONE`, 503 `SMS_UNAVAILABLE`. First number = PHONE_VERIFY, replacing = SENSITIVE_CHANGE |
| `POST /account/phone/confirm-change` | `{ challengeToken, code }` | `{ ok, phone }` | 409 `PHONE_TAKEN` (verified on another account); notice e-mail to the account |
| `POST /account/phone/remove` | `{ currentPassword }` | `{ ok }` | reset by SMS stops working |

Wrong `currentPassword` counts toward the same lock as sign-in (8 wrong → 15 min, `423 ACCOUNT_LOCKED`).

## Sessions

`GET /sessions` → array of
```json
{ "id": "uuid", "client": "web"|"mobile", "deviceId": "…|null", "platform": "android|ios|web|simulator|unknown|null",
  "model": "…|null", "userAgent": "…|null", "signedInAt": "ISO", "lastActiveAt": "ISO", "expiresAt": "ISO", "current": true|false }
```
(`platform`/`model` come from the registered phone; `userAgent` is recorded for sign-ins from this release on.)

| Method & path | Answer |
|---|---|
| `POST /sessions/:id/revoke` | `{ ok }` (existing) |
| `POST /sessions/revoke-others` | `{ ok, ended }` (existing) |
| `POST /sessions/revoke-all` (body `{ "confirm": true }`) | `{ ok, ended }` — **every** sign-in including this one; web cookies are cleared. The UI then goes to the sign-in screen |

Deactivating an employee/administrator and suspending a company end their sessions at once (every request
re-checks; refresh is refused). These are covered by tests. While a company is suspended, a request with a still-valid
access token gets `403 COMPANY_SUSPENDED` (not 401). The clients treat it as signed out. The web dashboard signs out and
shows the reason on `/login?reason=suspended`. The app clears its credentials as for a 401, keeps queued items, and
shows the reason on the sign-in screen.

## Account deletion requests (no hard delete)

Attendance and payroll records have legal retention, so nothing is deleted by the API. A person records a request;
the company owner (and, for an owner's own request, TimeSync support via the platform) acts on it.

`DeletionRequest` = `{ id, status: "REQUESTED"|"ACKNOWLEDGED"|"COMPLETED"|"REJECTED"|"CANCELLED", reason, requestedAt, resolvedAt, resolutionNote }`

| Method & path | Who | Body | Answer |
|---|---|---|---|
| `POST /account/deletion-request` | anyone signed in | `{ currentPassword, reason? (≤1000) }` | 201 `DeletionRequest`; 409 `ALREADY_REQUESTED` while one is open. Owners of the company are e-mailed |
| `GET /account/deletion-request` | anyone signed in | — | `DeletionRequest | null` (latest) |
| `POST /account/deletion-request/cancel` | anyone signed in | `{}` | `{ ok }`; 404 if none open |
| `GET /deletion-requests?status=OPEN|ALL` | owner | — | `[{ ...DeletionRequest, user: { id, email, fullName, role } }]` (OPEN = REQUESTED + ACKNOWLEDGED; default OPEN). The caller's own request is never listed and `resolve` refuses it (403 `SELF_APPROVAL`): an owner's own request goes to TimeSync support — every active platform administrator gets an `account_security_notice` (kind `OWNER_DELETION_REQUESTED`, sent without the company's org_id) |
| `POST /deletion-requests/resolve` | owner | `{ id, status: "ACKNOWLEDGED"|"COMPLETED"|"REJECTED", note? }` | `DeletionRequest`. COMPLETED means the owner deactivated/anonymised what may be removed; the API does not delete |

## E-mail templates used (mail agent)

Field names are the mail templates' (API-CONTRACT-MAIL.md); a required field missing makes `queueEmail` refuse the mail.

`otp` (data: `code`, `expiresInMinutes`, `purpose`, `recipientName?`), `password_reset` (`resetUrl`, `expiresInMinutes`,
`recipientName?`; lib/account-tokens.ts `sendPasswordResetMail`), `email_change_verify` (`code`, `expiresInMinutes`, `newEmail`),
`password_changed` (`changedAt`, `recipientName?`), `account_security_notice` (`event` — one sentence, `occurredAt`,
`recipientName?`; plus `kind` ∈ `EMAIL_CHANGED` | `PHONE_CHANGED` | `PHONE_REMOVED` | `SIGNUP_ATTEMPT_EXISTING` |
`EMAIL_CHANGE_ATTEMPT_EXISTING` | `DELETION_REQUESTED`). Every call also passes `subject` and `text` (plain-text
fallback). All with `category: 'auth'` (sent at once). Invitations have no template yet: `sendAccountMail` sends them as
plain text through the configured provider (EMAIL_PROVIDER), not stored.
