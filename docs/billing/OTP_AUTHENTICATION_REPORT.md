# OTP authentication — report (phase 16, auth-api)

Branch `bl-auth` (worktree D:\bl-auth). Contract: [API-CONTRACT-AUTH.md](API-CONTRACT-AUTH.md). Design: [DESIGN.md](DESIGN.md) › OTP.
Recovery flows: [PASSWORD_RECOVERY_REPORT.md](PASSWORD_RECOVERY_REPORT.md).

## Completed

| Item | Where |
|---|---|
| Migration 050: `otp_challenges` (DESIGN.md columns plus `ticket_hash`, `destination_box`, `decoy`, `context`, `created_at`), `users.email_verified_at`, `users.phone` + `phone_verified_at` (verified recovery mobile, E.164, unique), `account_contact_changes`, `account_deletion_requests`, `refresh_tokens.user_agent`; rollback; docs/MIGRATIONS.md, DATABASE-SCHEMA.md and openapi.json regenerated | `apps/api/src/db/migrations/050_otp_and_account_security.sql`, `docs/migrations/050_rollback.sql` |
| Company setting `security.loginOtp` = OFF (default) / ADMINS / ALL in `application_settings`; `PUT /api/v1/settings/security` | `modules/settings/settings.service.ts`, `settings.routes.ts` |
| `lib/otp.ts`: issue / verify / resend | `apps/api/src/lib/otp.ts` |
| `lib/sms/`: `sendSms` interface, `log` / `msg91` / `twilio` / `none`, phone normalisation and masking | `apps/api/src/lib/sms/index.ts`, `phone.ts` |
| Routes: sign-up code, login second step (web + mobile), resend, reset by e-mail or mobile code, e-mail verify/change, mobile verify/change/remove, sessions with device details, sign out everywhere, deletion requests | `modules/auth/auth.routes.ts`, `account.routes.ts`, `account-mail.ts` |
| Production config checks | `config.ts` `otpSmsConfigErrors` (part of `productionConfigErrors`) |

### Where phones live

Before 050 phones were free-text contact fields in `employee_profiles.phone` and `administrator_profiles.phone`
(and `organizations.phone`), never verified. They are **left as they are and not copied**. The sign-in/recovery
mobile is the new `users.phone`, set only after an SMS code sent to it is entered. An unverified number never gets a
reset code.

### How a code works

- **Generation:** `crypto.randomInt(0, 10^n)`, zero-padded. `n` = `OTP_LENGTH` (default 6, production 6–10).
- **Storage:** never in clear. `code_hash = HMAC-SHA256(k, "code:<challenge id>:<code>")`. The key `k` is
  HMAC(`OTP_SECRET` or `JWT_SECRET`, "timesync:otp:v1"). The id binds the hash to its row. The destination is stored
  as an HMAC (`destination_hash`, for limits and superseding) and AES-GCM-encrypted (`destination_box`, via
  lib/field-crypto, so "resend" can reach it). The client holds a 256-bit challenge token, stored as its SHA-256.
- **Checking:** `timingSafeEqual` on the HMACs, under a row lock, in one transaction with the action it
  authorises. Two simultaneous uses: exactly one succeeds (tested). If the action fails (weak password, e-mail
  taken), it rolls back and the code is not spent.
- **Lifetime:** `OTP_TTL_SEC` (300). Single use. A new code for the same purpose and destination supersedes the
  old one (request or resend).
- **Guess limits:** `OTP_MAX_ATTEMPTS` (5) per challenge, then `OTP_LOCKED`. Also, per NIST SP 800-63B, a resend
  does **not** reset the budget: at most `OTP_MAX_FAILURES_PER_DESTINATION_HOUR` (10) wrong codes per destination
  and purpose per hour, counted across every challenge **from one source** (the network address or device that asked
  for the codes). After that, that source's checks and new codes answer `429 OTP_TOO_MANY_FAILURES` until the hour has
  passed (tested: resend-then-guess stops at 10). Another source, such as the owner on their own phone or network, is not
  blocked. Across all sources, `OTP_DESTINATION_FAILURE_CEILING_HOUR` (30) wrong codes put the address or number into
  strict mode: one code per `OTP_STRICT_COOLDOWN_SEC` (900 s) for everyone, which never blocks outright. The e-mail reset
  link is not affected by either.
  - *Trade-off (changed in the phase 24 end-to-end run):* a per-destination lock stops guessing best but lets anyone
    lock a person out of reset by entering wrong codes for their address. Per-source locking removes that, at a cost:
    someone rotating addresses and devices gets 10 guesses per source until the ceiling. After that, strict mode allows
    about 4 codes × 5 tries an hour, which with 6 digits is about 2×10⁻⁵ per hour. People behind one shared address (an
    office NAT) share a source: one of them guessing can block the others' codes for that address, but not the link.
  - Sign-in codes (`LOGIN`, issued only after the right password) have their own budget, `OTP_MAX_LOGIN_PER_ACCOUNT_HOUR`
    (30). They are not counted in the per-address, per-account, per-device or per-network limits, so frequent sign-ins
    with `loginOtp` on do not block resets, changes or a shared office address.
- **Resend cooldown:** `OTP_RESEND_COOLDOWN_SEC` (60) → `429 OTP_RESEND_COOLDOWN` with `retryAfterSec`. Sign-in
  skips it (the password is the gate).
- **Rate limits:** two layers.
  - Database counts per hour: per destination (5), per account (10), per device id (10, from body `deviceId` or
    header `x-device-id`) and per network address (30). A per-destination advisory lock makes the check race-free.
  - `express-rate-limit` per address on every send (20 per 15 min) and check (30 per 15 min) route, on top of the
    existing sign-in, sign-up and link limiters.
- **No enumeration:** for an unknown, deactivated or suspended account, public calls create a **decoy**
  challenge. It has the same row, limits, cooldown, answer shape and wrong-code answers, but its code is never sent
  and never matches. Delivery runs after the answer, outside tests, so timing does not depend on mail/SMS. Sign-up
  and e-mail change for an address that already has an account also answer with a decoy; the address owner gets a
  notice.
- **Never logged:** codes and texts are not logged anywhere. The `log` SMS provider logs only the masked number and
  template (tested by capturing the logger). The OTP test outbox exists only when `NODE_ENV=test`.

### Exception: 6-digit codes and OWASP ASVS 5.0

6 digits is ~19.9 bits, just under ASVS 5.0's 20-bit minimum for out-of-band codes. We keep 6 by default because
it fits DLT SMS templates and is easy to type. `OTP_LENGTH` (6–10) can raise it. Compensating controls:

- 5-minute expiry, single use, and superseding.
- 5 guesses per code and 10 per destination per hour across resends. An attacker gets at most ~10/10^6 per hour per
  destination.
- Per-account, per-device and per-address limits.
- Codes are only ever a second factor or a recovery channel to an address/number the person controls.

## Login second step

When `security.loginOtp` requires it (ADMINS: role ADMIN; ALL: everyone), a correct password gives
`200 { otpRequired: true, challenge }`. No cookie or token is issued. `POST /login/verify-otp` then issues exactly
what `/login` used to. The code goes by e-mail, or by SMS if `otpChannel: 'SMS'` is asked and the account has a
verified mobile. For mobile, the device-binding check runs at the password step, and the `client`/`deviceId` are
kept in the challenge context. Deactivation or suspension between the steps is refused. A password change or
reset supersedes open codes (`revokeAllForUser`, `setChosenPassword`).

## Sign-up design (owner e-mail verified before the company exists)

This is the least disruptive option. The existing `POST /signup` keeps its request, response and cookies, and gains
`otp: { challengeToken, code }` from `POST /signup/request-otp`. The code must have been sent to the same e-mail.
It is consumed in the transaction that creates the company, so a refused sign-up does not spend it. No
unverified company ever exists, and no "unverified" state has to be enforced across the app.
`SIGNUP_EMAIL_OTP` defaults on (off only when `NODE_ENV=test`, so the 13 existing tests that sign up keep working).
Turning it off is refused in production.

## Tests and results

New files (vitest, throw-away embedded Postgres):

| File | Tests | Covers |
|---|---|---|
| `test/otp-core.test.ts` | 20 | 6 digits, hashed storage, single use and replay, expiry, wrong codes, attempts lock, non-digit/padded codes, weak password does not spend the code, cooldown, supersede by request and by resend, guess budget across resends (NIST), the right code refused after the budget is spent, `OTP_LENGTH`, unknown token, rate limits per destination / account / device / address (DB) and per address (express-rate-limit at production ceilings), no enumeration (status, shape, attempts, cooldown, deactivated account), decoys never match, purpose separation, concurrent use |
| `test/otp-sms.test.ts` | 25 | phone normalisation and masking, MSG91 and Twilio request shapes with a mocked fetch (URL, headers, body), provider errors and timeouts, `none`, the `log` provider keeping codes out of logs, production checks (`SMS_PROVIDER=log` refused, msg91/twilio required vars, `SIGNUP_EMAIL_OTP=false`, weak or reused `OTP_SECRET`, TTL/attempts/cooldown/length ranges), `log` never sending in production |
| `test/otp-flows.test.ts` | 17 | login code OFF / ADMINS / ALL on web and mobile, no cookies before the code, wrong password never sends a code, SMS only to a verified mobile, deactivation between steps, password change ends an open code, owner setting validation, sign-up with code (missing, another address, weak password keeps the code, verified flag), existing address gets a decoy and a notice, e-mail verify, e-mail change (password, same address, code to new, notice to old, sign-in moves), change to a taken address, another user's code refused, mobile verify / change / remove, taken number, no SMS provider, deletion requests (create, duplicate, owner list/resolve, cross-company 404, cancel) |
| `test/auth-recovery-reset.test.ts` | 12 | see PASSWORD_RECOVERY_REPORT.md |

Results: the 4 new files give **74 passed / 74**. `npx tsc --noEmit` is clean. For the full suite (1238 tests; only load-sensitive failures, all passing when rerun alone), see the end of PASSWORD_RECOVERY_REPORT.md. Existing inventories were updated for the 19 new routes: `audit-permission-matrix` MATRIX plus docs/audit/PERMISSION_MATRIX.md, and the public-route list in `isolation.test.ts`.

## BLOCKED integrations (no credentials)

- **Real SMS: BLOCKED. No MSG91 or Twilio credentials, and no DLT registration.** The adapters only ran against
  a mocked `fetch`. No message has been sent through any provider.
  - MSG91 Flow API (`POST https://control.msg91.com/api/v5/flow`, `authkey` header). Research says some
    accounts use `flow_id` instead of `template_id`; confirm on the account panel before go-live.
  - Twilio Programmable Messaging adapter: **UNVERIFIED for India.** Its DLT handling is not confirmed; MSG91 is
    the recommended provider (docs/billing/research/OTP_SMS_INDIA.md).
- **Real e-mail:** codes go through `queueEmail` (the mail agent's area; a stub on this branch). Delivery is
  tested only through the test outbox.

### DLT registration the user must do (India, TRAI TCCCPR)

1. Register the legal entity as a Principal Entity on one DLT portal (PAN, GSTIN, CIN/TAN, authorisation letter).
2. Register a sender header (e.g. `TMSYNC`) and link the provider's telemarketer chain.
3. Register this template in category **Service Implicit**. Mark both variables **numeric**. Add no URL and no
   call-back number. The text must match **exactly**, as `smsText()` in `lib/sms/index.ts` renders it:

   ```
   {#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.
   ```
   Variables: 1 = code, 2 = minutes. In MSG91, map the DLT template id to a Flow whose variables are `##otp##` and
   `##minutes##` (`MSG91_OTP_VAR=otp`).
4. Give us `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID` (the MSG91 flow/template id) and `MSG91_SENDER_ID`.

## Env vars added (all in `.env.example`, read in `config.ts`)

| Var | Default | Production rule |
|---|---|---|
| `OTP_SECRET` | empty → derived from `JWT_SECRET` | if set: ≥ 32 chars, different from other secrets |
| `OTP_TTL_SEC` | 300 | 60–900 |
| `OTP_RESEND_COOLDOWN_SEC` | 60 | 30–600 |
| `OTP_MAX_ATTEMPTS` | 5 | 1–10 |
| `OTP_MAX_FAILURES_PER_DESTINATION_HOUR` (per source) | 10 | 3–50 |
| `OTP_DESTINATION_FAILURE_CEILING_HOUR` / `OTP_STRICT_COOLDOWN_SEC` | 30 / 900 | ≥ the per-source budget, ≤ 200 / 300–3600 |
| `OTP_MAX_LOGIN_PER_ACCOUNT_HOUR` | 30 | — |
| `OTP_LENGTH` | 6 | 6–10 |
| `OTP_MAX_PER_DESTINATION_HOUR` / `_PER_ACCOUNT_HOUR` / `_PER_DEVICE_HOUR` / `_PER_IP_HOUR` | 5 / 10 / 10 / 30 | — |
| `OTP_DEFAULT_COUNTRY_CODE` | 91 | — |
| `SIGNUP_EMAIL_OTP` | true (false only under `NODE_ENV=test`) | must not be false |
| `SMS_PROVIDER` | `log` in dev/test, `none` in production | `log` refused; `none`, `msg91`, `twilio` |
| `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_OTP_VAR` (otp), `MSG91_SENDER_ID` | — | key and template required with msg91 |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | — | all required with twilio (SID format, E.164 or MG…) |
| `SMS_TIMEOUT_MS` | 10000 | — |

## Security notes

- **Password hashing stays scrypt** (`lib/password.ts`: N=2^15, r=8, p=3, 64-byte key, 16-byte salt, 32 MB).
  OWASP's Password Storage Cheat Sheet lists these scrypt parameters as an approved alternative when Argon2id is
  not used. scrypt is built into Node, so it needs no native module (the Vercel build cannot rely on one).
  Verification is constant-time, weaker hashes are rehashed at sign-in, and a dummy hash equalises timing for
  unknown accounts. DESIGN.md records this decision.
- `otp_challenges` is not company data. Only the owner login reaches it, and the restricted login has no rights
  (`test/isolation.test.ts` lists it with `platform_login_challenges`). `account_contact_changes` (via the user)
  and `account_deletion_requests` (`org_id`) have row-level security, and the isolation test checks them.
- Every e-mail/mobile change needs the current password, held to the sign-in lock (8 wrong → 15 min).
- A changed e-mail cancels open invitation/reset links, and the old address is told. Every security event is
  audited (`auth.login_otp_sent`, `auth.password_reset_code`, `auth.email_changed`, `auth.phone_changed`,
  `auth.sessions_revoked_all`, `account.deletion_*`, …).
- Signed-in users can still learn whether a *mobile number* is verified on another account (`PHONE_TAKEN` at
  confirm, only after entering a code sent to that number — which they cannot get). The request itself is a decoy.

## Handoff

**auth-ui (admin + mobile)**
- Build from API-CONTRACT-AUTH.md. Changed since the first version: the `OTP_TOO_MANY_FAILURES` (429) error;
  `codeLength` sizes the input (do not hard-code 6); an unknown/used token on resend answers 400 `OTP_INVALID`.
- `POST /sessions/revoke-all` requires body `{ "confirm": true }`. Owners resolve deletion requests with `POST /deletion-requests/resolve { id, status, note? }` (no path id).
- `POST /login` can now answer `{ otpRequired: true, challenge }`. Show the code step, then call
  `/login/verify-otp`. The resend button is `/otp/resend`, which returns a NEW token.
- Sign-up: call `/signup/request-otp` first, then send `otp` with `/signup`.
- Hide phone features when `GET /account` says `smsAvailable: false`.

**mail agent**
- Templates and data: `otp` (`code`, `purpose`, `expiresInMinutes`, `fullName`), `email_change_verify` (+ `newEmail`),
  `password_changed` (`fullName`, `when`, `how`), `account_security_notice` (`kind` + fields). Every call also
  passes `subject`/`text`.
- `otp` and `email_change_verify` carry the code: keep metadata only in the outbox (DESIGN.md). `dedupeKey` is
  `otp:<challenge id>`.
- Auth mail should send at once (category `auth`).

**platform / billing-core**
- An owner's own deletion request has no other owner to review it. Platform should list `account_deletion_requests`
  of owners (or all) in the console. The table is readable on the owner login.

**integrator**
- I edited outside my folders: `modules/settings/*` (new `security` section), `test/isolation.test.ts`
  (classification), `lib/auth.ts` (user agent, supersede codes in `revokeAllForUser`) and `config.ts`. Check these
  on merge.
