# OTP authentication — final report (phase 16)

Date: 29 Nov 2026. Branch: `bl-auth` (API and UI). **Not yet merged into `billing`.**
Sources: `bl-auth:docs/billing/OTP_AUTHENTICATION_REPORT.md`, `AUTH_UI_NOTES.md`, `API-CONTRACT-AUTH.md`,
`DESIGN.md` › OTP, `bl-docs:docs/billing/research/OTP_SMS_INDIA.md`. Password reset and account management are covered in
[PASSWORD_RECOVERY_REPORT.md](PASSWORD_RECOVERY_REPORT.md).

**Status: built, tested with mocks/fixtures; NOT verified against MSG91 (or Twilio) sandbox or live SMS, and NOT
verified against any real e-mail provider (SES/SMTP/Postmark).** No SMS or e-mail has been sent through a provider.
On `bl-auth`, OTP e-mail goes through the `queueEmail` stub. The real mail module is on `bl-mail` and has not yet been
joined with `bl-auth`.

## Completed features

### API (auth-api)
| Item | Where |
|---|---|
| Migration 050: `otp_challenges` (DESIGN.md columns plus `ticket_hash`, `destination_box`, `decoy`, `context`, `created_at`), `users.email_verified_at`, `users.phone` + `phone_verified_at` (verified mobile, E.164, unique), `account_contact_changes`, `account_deletion_requests`, `refresh_tokens.user_agent`. Has a rollback | `apps/api/src/db/migrations/050_otp_and_account_security.sql`, `docs/migrations/050_rollback.sql` |
| Company setting `security.loginOtp` = OFF (default) / ADMINS / ALL; `PUT /api/v1/settings/security` | `modules/settings/*` |
| `lib/otp.ts`: issue / verify / resend | `apps/api/src/lib/otp.ts` |
| `lib/sms/`: `sendSms` with the `log`, `msg91`, `twilio` and `none` providers, phone normalisation and masking | `apps/api/src/lib/sms/` |
| Routes: sign-up code, login second step (web + mobile), resend, e-mail verify/change, mobile verify/change/remove, sessions, sign out everywhere, deletion requests (19 new routes) | `modules/auth/auth.routes.ts`, `account.routes.ts`, `account-mail.ts` |
| Production config checks (`otpSmsConfigErrors` in `productionConfigErrors`) | `config.ts` |

How a code works:
- **Generation:** codes come from `crypto.randomInt`. They are `OTP_LENGTH` digits long: 6 by default, 6–10 allowed in production.
- **Storage:** codes are never stored in clear. The hash is `HMAC-SHA256(k, "code:<challenge id>:<code>")`, where k is derived from `OTP_SECRET`, or from `JWT_SECRET` when `OTP_SECRET` is not set. The destination is stored twice: as an HMAC (used for limits) and AES-GCM-encrypted (used for resend). The client holds a 256-bit token, which is stored only as its SHA-256.
- **Checking:** constant-time compare under a row lock, in the same transaction as the action the code authorises. Two simultaneous uses: exactly one succeeds. If the action fails (for example a weak password), the code is not spent.
- **Lifetime and use:** 300 s TTL. Each code works once. A new code for the same purpose and destination supersedes the old one.
- **Guess limits:** 5 attempts per code. Across resends, at most 10 wrong codes per destination per hour (NIST SP 800-63B). After that the API answers `429 OTP_TOO_MANY_FAILURES`.
- **Resend:** 60 s cooldown, which returns `retryAfterSec`.
- **Rate limits:** per hour in the database: 5 per destination, 10 per account, 10 per device, 30 per address. `express-rate-limit` adds 20 sends and 30 checks per 15 min per address.
- **No account enumeration:** unknown, deactivated and suspended accounts get a decoy challenge. It has the same answers and limits, its code is never sent and never matches, and delivery happens after the response. Sign-up and e-mail change to an address that is already taken also get a decoy, and the owner of that address gets a notice.
- **Logging:** codes are never logged. The `log` SMS provider records only the masked number. The test outbox exists only when `NODE_ENV=test`.
- **Login second step:** when the setting requires it, a correct password returns `{ otpRequired, challenge }` and no cookie or token. Sessions are issued only by `/login/verify-otp`. The code goes by e-mail, or by SMS when the account has a verified mobile. A password change or reset supersedes any open codes.
- **Sign-up:** the owner's e-mail is verified before the company exists. `/signup/request-otp` comes first, then `/signup` with `otp`, and the code is consumed in the transaction that creates the company. `SIGNUP_EMAIL_OTP` is on by default, and turning it off is refused in production.
- **Existing phones:** the old free-text phones in profiles are left as they are and never copied. Only a mobile verified by SMS can receive codes.

### Web dashboard (auth-ui, `apps/admin`)
- Sign-up in two steps: details, with the password rules and strength shown live, then the 6-digit e-mail code (`app/signup/page.tsx`).
- Sign-in code step and "Start again" (`app/login/page.tsx`).
- Settings → Company → "Sign-in security": OFF / ADMINS / ALL.
- Shared `components/otp.tsx`:
  - a single field with `autocomplete="one-time-code"`, a numeric keyboard, and paste of "123 456" or a whole message;
  - a resend countdown that follows `retryAfterSec`;
  - error mapping: tries left, "Send a new code", "use e-mail instead", and wording that never names an account.

  The input length comes from `codeLength`.

### Mobile app (`apps/mobile`, employees)
- Sign-in code step (`src/app/login.tsx`, `src/lib/auth.tsx`). The shared code field uses `textContentType="oneTimeCode"` and, on Android, `autoComplete="sms-otp"`.

## Tests run and results

| Suite | Result |
|---|---|
| `test/otp-core.test.ts`. Covers the code mechanics: expiry, replay, attempts lock, cooldown, supersede, guess budget across resends, DB and express rate limits, enumeration, decoys, purpose separation, concurrent use | 20 / 20 passed |
| `test/otp-sms.test.ts`. Covers phone normalisation and masking, MSG91 and Twilio request shapes **with a mocked `fetch`**, provider errors and timeouts, `log` keeping codes out of logs, and the production config refusals | 25 / 25 passed |
| `test/otp-flows.test.ts`. Covers the login code OFF / ADMINS / ALL on web and mobile, sign-up with a code, e-mail and mobile change, and deletion requests | 17 / 17 passed |
| `test/auth-recovery-reset.test.ts` (see the password recovery report) | 12 / 12 passed |
| **New auth API tests in total** | **74 / 74 passed** |
| `npx tsc --noEmit` (apps/api) | clean |
| Route inventories (permission matrix, public routes, scope), run together | 7 files, 105 / 105 passed |
| `npm test -w @geoattend/admin` (on `bl-auth`) | 114 / 114 passed, including `lib/auth-flow.test.ts` (10) |
| `npm test` in apps/mobile | 83 / 83 passed |
| `npx tsc --noEmit` admin / mobile | clean / clean |
| Browser check (Edge, playwright-core) | 21 screenshots against the real API, with `SMS_PROVIDER=log` and the e-mail stub. Codes were recovered from `code_hash` by a test-only helper that is not in the product |

## Failed tests

- Full API suite on `bl-auth`: 1238 tests in 78 files. **1191 passed, 18 failed, 28 skipped, 1 todo.**
  - The 18 failures were in 13 files, all load or concurrency sensitive. The machine was shared with other agents' suites.
  - Each of the 13 files passed when re-run alone: dates 41/41, audit-permission-matrix 15/15, audit-tenant-cross 19/19, audit-tenant-roles 11/11, background-processing 47/47, db-concurrency 12/12, exports 18/18, isolation 33/33, jobs 26/26, monitoring 45/45, penetration 27/27, policies 20/20, tenancy 9/9.
  - An earlier full run also failed `migration-rollback-chain`, which passes alone (3/3).
  - No clean full run under normal load is recorded.
- Not run:
  - `npx expo lint`: no eslint config exists in apps/mobile.
  - `npm ci` for apps/mobile: its `node_modules` was copied from a worktree with a byte-identical lockfile.
- Not tested:
  - iOS: no macOS or EAS build was available.
  - Android on a device: no SDK or emulator.
  - OTP autofill on both platforms.
  - The `ALL` setting in the mobile app.
  - In the browser, resend after the 60 s cooldown and expiry after 5 min. Both are covered by unit tests.

## Blocked integrations

- **SMS (MSG91): BLOCKED. There are no credentials and no DLT registration.** The adapter has only run against a mocked `fetch`. Research notes that some MSG91 accounts use `template_id` and others `flow_id`. The code sends `template_id`, so the field name must be confirmed on the real account.
- **SMS (Twilio): BLOCKED and UNVERIFIED for India.** How it handles DLT is not confirmed. MSG91 is the recommended provider.
- **OTP by e-mail: BLOCKED.**
  - On `bl-auth` the codes go to the `queueEmail` stub.
  - The real mail module (`bl-mail`, now in `billing`) is itself only tested against local fakes (see [EMAIL_DELIVERY_REPORT.md](EMAIL_DELIVERY_REPORT.md)).
  - `bl-auth` has not been merged with it. The auth end-to-end run (`bl-e2ea`) is in progress (report 9).

## Missing credentials

The user must provide the following.

1. **DLT registration (India, TRAI TCCCPR).**
   - Register the legal entity as a Principal Entity on one DLT portal. This needs PAN, GSTIN, CIN/TAN and an authorisation letter. Research reports a fee of about ₹5,000–₹5,900; confirm it on the portal.
   - Register a 6-letter header, for example `TMSYNC`.
   - Register this template under **Service Implicit**, with both variables numeric, no URL and no call-back number. The text must match exactly:
     ```
     {#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.
     ```
2. **MSG91 account with KYC.** Link the DLT telemarketer chain and map the DLT template to a Flow with the variables `##otp##` and `##minutes##`. Then set:
   - `SMS_PROVIDER=msg91`
   - `MSG91_AUTH_KEY`
   - `MSG91_OTP_TEMPLATE_ID` (the MSG91 flow/template id)
   - `MSG91_SENDER_ID`
   - `MSG91_OTP_VAR` (default `otp`)

   A new MSG91 authkey has IP whitelisting on by default. Either turn it off or allow the API's egress addresses (Vercel's vary).
3. **Twilio, only if chosen instead:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`.
4. **`OTP_SECRET`:** a random value of at least 32 characters, different from every other secret. Setting it is recommended; without it the key is derived from `JWT_SECRET`.
5. **E-mail provider for e-mailed codes:** `EMAIL_PROVIDER` and its variables, plus DNS. See the e-mail report.
6. **Mobile builds:** an Apple developer account, macOS or EAS for iOS, and an Android device or emulator, to check OTP autofill.

The optional tuning variables and their defaults are in `.env.example`: `OTP_TTL_SEC` (300), `OTP_RESEND_COOLDOWN_SEC` (60), `OTP_MAX_ATTEMPTS` (5), `OTP_MAX_FAILURES_PER_DESTINATION_HOUR` (10), `OTP_LENGTH` (6), `OTP_MAX_PER_*_HOUR`, `OTP_DEFAULT_COUNTRY_CODE` (91), `SMS_TIMEOUT_MS` (10000) and `SIGNUP_EMAIL_OTP` (must stay on).

## External provider dependencies

- **MSG91 Flow API** (`POST https://control.msg91.com/api/v5/flow`, `authkey` header). This is the recommended provider; research gives ₹0.16–0.25 per SMS + 18 % GST.
- **Twilio Programmable Messaging** is the alternative. It is unverified for India and more expensive (US$0.0832 per segment).
- **The DLT operator portal** (Jio, Airtel, Vi, BSNL and others) for the entity, header and template.
- **An e-mail provider** (SES recommended) for e-mailed codes.
- **Apple and Google platform autofill:** iOS `oneTimeCode` and Android `sms-otp`. Neither has been tested.

## Security concerns

- **The 6-digit default is about 19.9 bits**, just under OWASP ASVS 5.0's 20-bit minimum. This is a recorded exception. The compensating controls are:
  - 5-minute TTL, single use and superseding;
  - 5 attempts per code and 10 per destination per hour across resends;
  - limits per account, device and address.

  `OTP_LENGTH` can raise the length to 10.
- **`OTP_SECRET` must stay secret.** In the browser check, a helper holding the local secret recovered codes from the database by trying all 10^6 candidates. Anyone with both the database and the secret could do the same. Use a dedicated `OTP_SECRET` that is not stored alongside database access.
- **Signed-in users can learn one thing about other accounts:** whether a mobile number is verified on another account (`PHONE_TAKEN`). They get this only at confirm time, after entering a code sent to that number.
- **Production can start without an e-mail provider** (see the e-mail report), while `SIGNUP_EMAIL_OTP` is mandatory in production. In that state, sign-up and e-mailed sign-in codes cannot be delivered. The integrator must decide whether production should refuse to start without `EMAIL_PROVIDER`.
- **Code outside the auth folders was edited:** `modules/settings/*`, `test/isolation.test.ts`, `lib/auth.ts` and `config.ts`. These must be reviewed at merge.
- **Passwords stay on scrypt** (N=2^15, r=8, p=3), the OWASP-approved alternative to Argon2id. See DESIGN.md.

## Remaining implementation work

1. Merge `bl-auth` into `billing` and wire it to the real `queueEmail`. Use the templates `otp`, `email_change_verify`, `password_changed` and `account_security_notice`, with `dedupeKey` `otp:<challenge id>` and category `auth`. Then re-run the full suite. The auth end-to-end run (`bl-e2ea`) is in progress.
2. When the DLT and MSG91 credentials arrive, send a real test SMS on staging and confirm three things:
   - the `template_id` / `flow_id` field name;
   - that the delivered text matches the DLT template exactly;
   - that the masked logging holds.

   Only after that may SMS be called verified.
3. Build the app with EAS and check OTP autofill on iOS and Android. Run `npm ci` / `npx expo install` and add an eslint config for `expo lint`.
4. Decide whether production must refuse to start without an e-mail provider.
5. Optional: Android SMS Retriever. It needs the app hash in a separately registered DLT template, and has not been researched.

## Source notes (differences between documents)

- **SMS environment variable names.** The code's names are authoritative.
  - Research proposes `MSG91_AUTHKEY`, `MSG91_FLOW_OTP`, `DLT_ENTITY_ID`, `DLT_SENDER_ID` and `DLT_TEMPLATE_OTP`. The implementation uses `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_SENDER_ID` and `MSG91_OTP_VAR`, and has no `DLT_ENTITY_ID`, because the MSG91 panel maps the DLT ids.
  - For Twilio, research lists `TWILIO_API_KEY`, `TWILIO_API_SECRET` and `TWILIO_MESSAGING_SERVICE_SID`. The code uses `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`.
