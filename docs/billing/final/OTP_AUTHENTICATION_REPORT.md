# OTP authentication — final report (phase 16)

Date: 29 Nov 2026. Code: `bl-auth`, merged into `billing` (bafd6d3). Integration fixes are on `billing`. The end-to-end fixes
came from `bl-e2ea`, merged at 8e36454. Final integrated state: `billing` @ 8e36454.

Sources:
- `docs/billing/OTP_AUTHENTICATION_REPORT.md` (updated after the end-to-end run)
- `API-CONTRACT-AUTH.md`
- `AUTH_UI_NOTES.md`
- `AUTH_END_TO_END_TEST_REPORT.md`
- `research/OTP_SMS_INDIA.md`
- the integration test run reported by the coordinator

Password reset and account management are in [PASSWORD_RECOVERY_REPORT.md](PASSWORD_RECOVERY_REPORT.md).

**Status: built, tested with mocks and fixtures. NOT verified against the MSG91 (or Twilio) sandbox or live SMS, and NOT
verified against a real e-mail provider (SES, SMTP or Postmark).**
- SMS used the `log` provider.
- E-mail used the outbox, or a local SMTP sink in the auth end-to-end run.
- No SMS or e-mail has left the machine.

## Completed features

### API
- **Migration 050:**
  - `otp_challenges`;
  - `users.email_verified_at`, and `users.phone` + `phone_verified_at` (the verified mobile: E.164, unique);
  - `account_contact_changes`, `account_deletion_requests`, `refresh_tokens.user_agent`;
  - a rollback.
- **Company setting `security.loginOtp`** = OFF (default) / ADMINS / ALL (`PUT /api/v1/settings/security`).
- **`lib/otp.ts`** (issue, verify, resend) and **`lib/sms/`** (`log`, `msg91`, `twilio`, `none`; normalisation and masking).
- **Routes:**
  - sign-up code;
  - login second step (web and mobile);
  - resend;
  - reset by e-mail or mobile code;
  - e-mail and mobile changes;
  - sessions, and sign out everywhere;
  - deletion requests;
  - public **`GET /api/v1/auth/options` → `{ smsAvailable, codeLength }`** (6c8259f).
- **Auth mail goes through the real mail queue** (cc8f684). Templates: `otp`, `email_change_verify`, `password_changed` and `account_security_notice`.
  - Required template fields were missing before the fix, so `password_changed` and the notices were never sent. They are now covered by tests.
  - Codes are sent at once (category `auth`) and their body is never stored.

### How a code works
- **Generation:** `crypto.randomInt`. `OTP_LENGTH` is 6 by default (6–10 allowed). The client sizes its input from `codeLength`.
- **Storage:** only `HMAC-SHA256(k, "code:<id>:<code>")`. `k` is derived from `OTP_SECRET`, or from `JWT_SECRET` when it is not set. The destination is stored as an HMAC and AES-GCM-encrypted. The token is stored as its SHA-256.
- **Checking:** a constant-time compare under a row lock, in the same transaction as the action it authorises. When two uses race, exactly one succeeds. A failed action (for example a weak password) does not spend the code.
- **Lifetime:** 300 s, single use. A newer code supersedes the older one. Resend cooldown: 60 s.
- **Guess limits** (changed in the end-to-end run, 1ed9494):
  - 5 attempts per code.
  - **Wrong codes are counted per destination and per source** (the network address or device that asked for the code): 10 per hour, then `429 OTP_TOO_MANY_FAILURES` for that source only. An attacker's guesses therefore no longer lock the owner out from their own network or phone.
  - Across all sources, 30 wrong codes per hour (`OTP_DESTINATION_FAILURE_CEILING_HOUR`) switch the destination to **strict mode**: one code per 900 s (`OTP_STRICT_COOLDOWN_SEC`) for everyone, and never a hard block. With 6 digits that allows guessing at about 2×10⁻⁵ per hour.
  - The e-mail reset link is not affected by either limit.
- **Sign-in codes (`LOGIN`)** have their own budget, `OTP_MAX_LOGIN_PER_ACCOUNT_HOUR` (30). They are left out of the other counts, so frequent sign-ins do not block resets.
- **Issue limits per hour:** per destination 5, per account 10, per device 10, per network address 30. `express-rate-limit` adds 20 sends and 30 checks per 15 min per address.
- **No account enumeration:**
  - Unknown, deactivated and suspended accounts get a decoy challenge with identical answers.
  - Delivery happens after the answer.
  - A taken address gets a notice instead of a code.
- **Never logged or stored in clear.** The end-to-end run searched for 103 codes and 7 tokens in 5,170 log lines and in every row of 71 tables, and found 0 hits.

### Login second step and sign-up
- **When a code is required at sign-in:**
  - A correct password returns `{ otpRequired, challenge }` and no cookie or token.
  - `/login/verify-otp` issues the session.
  - The code goes by e-mail, or by SMS to a verified mobile.
- **Sign-up:** the owner's e-mail is verified before the company exists. `SIGNUP_EMAIL_OTP` is on, and production refuses to turn it off.

### Clients
- **Web (`apps/admin`):**
  - sign-up with a code step;
  - the sign-in code step;
  - the setting under Settings → Company → "Sign-in security";
  - the shared `OtpInput` / `OtpStep`: `autocomplete="one-time-code"`, a resend countdown, and error mapping that never names an account.
- **Mobile (`apps/mobile`):**
  - the sign-in code step and `oneTimeCode` / `sms-otp` hints;
  - **every API call sends `X-Device-Id`** (479a187), so the per-device limit also covers forgot-password and resend;
  - a `403 COMPANY_SUSPENDED` answer signs the user out and gives the reason, on both web and app (70d8d35).

## Tests run and results

| Run | Result |
|---|---|
| **Integration, `billing` @ 8e36454:** full API suite | **88 files, 1,415 tests passed; 1 failure** (see Failed tests) |
| Integration: `npx tsc --noEmit` (api, admin) | clean |
| Integration: `npm test -w @geoattend/admin` | 158 / 158 passed |
| Integration: `npm test` in apps/mobile | 88 / 88 passed (mobile `tsc` could not be run in that worktree; on `bl-e2ea` it was clean) |
| **Auth end-to-end run** (`bl-e2ea`; real API, Edge browser, the app's exact requests at API level) | **81 checks, 81 PASS**, plus 8 re-tests of follow-up fixes, all PASS. 20 screenshots `docs/billing/screens/e2e-auth-*.png` |
| Covered by the e2e run for OTP | sign-up code (A1–A10); SMS code to a new mobile and logs show only the masked number (E1–E3); expiry, 5-wrong lockout, cooldown, resend keeps the failure budget (D1, B1, C1–C3, W10); rate limits per destination / route / network / account / device (O1–O6); no enumeration incl. timing (I1–I5); sign-in code ADMINS / ALL / OFF and SMS channel (J1–J5); codes never stored or logged (P1–P2) |
| Follow-up fixes re-tested live | an attacker's address is blocked while the owner on another address still resets (R1); the link is still sent (R2); 12 sign-ins with a code in a row still leave a reset code available (R3); `/auth/options` (R4, W16, W17) |
| Specific files after the fixes (`--maxWorkers=1`) | otp-core 24/24; otp-flows + otp-sms + auth-recovery-reset 55/55; otp-core + permission-matrix + isolation 73/73; security + deploy-config 58/58 |
| Phase-16 component run (bl-auth) | 74/74 new tests (otp-core 20, otp-sms 25, otp-flows 17, auth-recovery-reset 12) |

## Failed tests

- **Integration full suite:** 1 failure, `audit-tenant-cross` C5a with `EADDRINUSE` under load. It passes 19/19 when run alone. This is a port collision in the test harness, not an auth defect.
- **End-to-end checks that failed first and were then fixed:**
  - **O6:** the app's forgot-password request did not name the device, so the per-device limit never applied. Fixed in 479a187.
  - **Q2:** the sessions list showed no phone model for a new sign-in. Fixed in 05a0943.
  - **27c85d2:** a developer `.env` leaked `SIGNUP_EMAIL_OTP=true` into vitest. The vitest env now pins it.
- **Not tested:**
  - iOS (needs macOS or EAS) and Android on a device or emulator;
  - OTP autofill on both;
  - rate limits across real separate client networks (they were simulated with `X-Forwarded-For`).

## Blocked integrations

- **SMS (MSG91): BLOCKED.** There are no credentials and no DLT registration. The adapter has only run against a mocked `fetch`. It sends `template_id`, and research says some accounts expect `flow_id`, so confirm on the account.
- **SMS (Twilio): BLOCKED, and unverified for India.**
- **Delivery of e-mailed codes: BLOCKED.**
  - Codes are queued through the real mail module (`email_messages` rows are SENT with no stored body, tested).
  - No provider has delivered one.
  - See [EMAIL_DELIVERY_REPORT.md](EMAIL_DELIVERY_REPORT.md).

## Missing credentials

1. **DLT (TRAI TCCCPR):**
   - register as a Principal Entity (PAN, GSTIN, CIN/TAN, an authorisation letter; about ₹5,000–5,900, confirm on the portal);
   - a 6-letter header (for example `TMSYNC`);
   - this template under **Service Implicit**, with numeric variables and no URL or call-back number. It must match exactly:
     ```
     {#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.
     ```
2. **MSG91** (KYC, the DLT chain, a Flow with `##otp##` and `##minutes##`):
   - `SMS_PROVIDER=msg91`
   - `MSG91_AUTH_KEY`
   - `MSG91_OTP_TEMPLATE_ID`
   - `MSG91_SENDER_ID`
   - `MSG91_OTP_VAR` (default `otp`)

   Turn off MSG91's authkey IP whitelisting or allow our egress addresses (Vercel's vary).
3. **Twilio instead, only if chosen:** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`.
4. **`OTP_SECRET`:** at least 32 random characters, different from every other secret. Recommended.
5. **E-mail provider:** `EMAIL_PROVIDER` and its settings, plus DNS. These are now **required in production** (report 7). **The live Vercel API must have them before its next deploy.**
6. **Mobile builds:** an Apple developer account with macOS or EAS, and an Android device or emulator, to test autofill.

Optional tuning variables (`.env.example`):
- `OTP_TTL_SEC` (300), `OTP_RESEND_COOLDOWN_SEC` (60), `OTP_MAX_ATTEMPTS` (5), `OTP_LENGTH` (6);
- `OTP_MAX_FAILURES_PER_DESTINATION_HOUR` (10, per source), `OTP_DESTINATION_FAILURE_CEILING_HOUR` (30), `OTP_STRICT_COOLDOWN_SEC` (900), `OTP_MAX_LOGIN_PER_ACCOUNT_HOUR` (30);
- `OTP_MAX_PER_DESTINATION_HOUR` / `_ACCOUNT_` / `_DEVICE_` / `_IP_HOUR` (5 / 10 / 10 / 30);
- `OTP_DEFAULT_COUNTRY_CODE` (91), `SMS_TIMEOUT_MS` (10000).

## External provider dependencies

- MSG91 Flow API (recommended; about ₹0.16–0.25 per SMS + GST), or Twilio.
- A DLT operator portal.
- An e-mail provider (SES recommended).
- iOS and Android one-time-code autofill.

## Security concerns

- **6-digit codes (about 19.9 bits) sit just under OWASP ASVS 5.0's 20 bits.** This is a documented exception, with the compensating controls above. `OTP_LENGTH` can raise the length.
- **A shared office address can block colleagues.** People behind one shared address (an office NAT) count as one source. One of them guessing can block the others' codes for that destination for an hour. The e-mail reset link still works, and so does another network or the app's own device ID. This is a documented trade-off.
- **Mobile-only accounts can lose their reset codes for an hour.** The issue limit of 5 codes per hour per destination can be used up by someone else requesting codes. With e-mail, the reset link is still a way back. A mobile-only account has no link. A possible later change is to count issued codes per destination and source as well.
- **`OTP_SECRET` must stay secret.** With the database and the secret, a code can be recovered by trying all 10^6 candidates, which the test helper did. Keep `OTP_SECRET` separate from database access.
- **One fact can leak to signed-in users:** whether a mobile number is verified on another account (`PHONE_TAKEN`), and only after entering a code sent to that number.
- **About 1 in 40 POSTs from Node fetch got `ECONNRESET`** on a reused keep-alive connection after a 4xx answer. Phones usually retry this on their own. Express 5 keep-alive behaviour needs checking. Low severity, owner: integrator.
- **Resolved:** production now refuses to start without an e-mail provider (589bec6), so sign-up codes cannot be silently undeliverable.
- **Passwords stay on scrypt** (N=2^15, r=8, p=3), the OWASP-approved alternative to Argon2id.

## Remaining implementation work

1. **The SMS sandbox or live check.** Once DLT and MSG91 exist: send a code on staging, confirm `template_id` versus `flow_id`, check that the delivered text matches the DLT template exactly, and confirm only masked logging. Only then call SMS verified.
2. **The e-mailed code check against the chosen provider** (report 7 steps).
3. **EAS builds for iOS and Android,** to check autofill and run the app on devices. Add an eslint config for `expo lint`.
4. Optional:
   - count issued codes per destination and source, to protect mobile-only accounts;
   - Android SMS Retriever (needs the app hash in a separately registered DLT template);
   - look at Express keep-alive behaviour after error answers.

## Source notes

- **SMS environment variable names.** The code's names are authoritative.
  - Research proposes `MSG91_AUTHKEY`, `MSG91_FLOW_OTP` and `DLT_*`. The code uses `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_SENDER_ID` and `MSG91_OTP_VAR`, and has no `DLT_ENTITY_ID`, because MSG91 maps it in its panel.
  - The Twilio names differ the same way. `scripts/config-check.ts` now names MSG91's settings (529033e).
- **The "Mobile number" option on the forgot-password screen.** `AUTH_UI_NOTES.md` says the public forgot-password screen keeps it because it cannot know `smsAvailable`. That is superseded: `GET /auth/options` now tells it, and the option is shown only with SMS (6c8259f, 70d8d35).
