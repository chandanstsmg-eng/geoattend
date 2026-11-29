# Auth UI (phase 16): OTP, password recovery, account management

Owner: auth-ui (branch `bl-auth`). Built against `docs/billing/API-CONTRACT-AUTH.md`. The auth-api endpoints were in the same
worktree, and every web flow below ran against them.

## Screens built

### Web dashboard (apps/admin)
| Screen | File | What it does |
|---|---|---|
| Sign-up | `app/signup/page.tsx` | Step 1: company, name, e-mail, optional mobile, password with its rules and strength shown live, repeated. Step 2: the 6-digit code e-mailed to the owner (`/signup/request-otp`, then `/signup` with `otp`). The company is created only once the code is verified. The wording does not confirm whether the address already has an account. |
| Sign-in | `app/login/page.tsx` | When `POST /login` answers `otpRequired`, a second step asks for the code (`/login/verify-otp`). "Start again" returns to the password. |
| Forgot password | `app/forgot-password/page.tsx` | Choose E-mail or Mobile number. Then the code and the new password (with its rules) on one screen (`/password-reset/request-otp`, then `/confirm-otp`). The answer is "If an account uses …" for every address. Success shows "Back to sign in". Nobody is signed in automatically. |
| Reset by link (existing) | `app/reset-password/page.tsx` | Same password rules component; "Back to sign in". |
| Account & security | `app/(dash)/account/page.tsx` (menu: "Account & security") | E-mail and mobile with Verified/Not verified badges. Verify e-mail, change e-mail (code to the new address, current password), add/change mobile (SMS code), remove mobile. Change password. Signed-in devices (browser/OS from the user agent or the phone model and platform, last used, "This device") with "Sign out" for one, "Sign out everywhere else" and "Sign out all devices" (then `/login`). Deletion request with what is kept, and its status and cancel. |
| Settings → Company | `app/(dash)/settings/page.tsx` | "Sign-in security": `security.loginOtp` OFF / ADMINS / ALL. |
| Settings → Privacy | same | "Account deletion requests" (owner): acknowledge, decline, mark completed. |

Shared parts: `components/otp.tsx` (`OtpInput`, which is one field with `autocomplete="one-time-code"`, numeric keyboard and paste of "123 456" or a whole message; `OtpStep`, which handles the resend countdown, `/otp/resend`, error states and disables the field when a new code is needed; `NewPasswordFields`) and `lib/auth-flow.ts` (pure logic). The old `components/sessions-dialog.tsx` was replaced by the account page.

Error states, mapped by `otpMessage` / `needsNewCode` from the API codes:
- `OTP_INVALID`: "That code is not right … N tries left". With 0 tries left the field is disabled and the screen offers "Send a new code".
- `OTP_EXPIRED` and `OTP_LOCKED`: the screen offers "Send a new code".
- `OTP_RESEND_COOLDOWN`: the countdown restarts from `retryAfterSec`.
- `RATE_LIMITED`: "Wait a few minutes".
- `SMS_UNAVAILABLE`: "use e-mail instead".

No message names an account. A decoy challenge for an unknown address behaves exactly like a real one (screenshot 21).

### Mobile app (apps/mobile, employees)
| Screen | File |
|---|---|
| Sign-in code step | `src/app/login.tsx`, `src/lib/auth.tsx` (`signIn` returns `{ otp }`; `verifyLoginOtp`) |
| Forgot password (e-mail or mobile, code + new password, then "Back to sign in") | `src/app/forgot-password.tsx` (public route, registered in `src/app/_layout.tsx`) |
| Sign-in & security: verified e-mail/mobile, add/change mobile by SMS code, signed-in devices with sign out one, "Sign out of all devices" | `src/app/(app)/security.tsx` (linked from the Account tab) |
| Request account deletion (in-app path for Apple/Google), with status and cancel | `src/app/(app)/delete-account.tsx` |
| Shared code field (`textContentType="oneTimeCode"`, Android `autoComplete="sms-otp"`), resend countdown, password rules | `src/components/otp.tsx`, `src/lib/auth-flow.ts` (same rules as the admin copy) |

Offline sync is unchanged. "Sign out of all devices" first tries to send queued items (10 s limit), then calls
`/sessions/revoke-all`, and clears only the credentials. Queued items stay on the phone (`reloadOutbox`), the same as a normal
sign-out and the 401 path (`authLost`). If revoke-all fails (for example offline), the phone stays signed in and shows the error. It does not end the session on this phone only.
Changing the password on the phone in a company that asks for a code: the phone tells the employee to sign in again, then signs out.

## Late contract changes (auth-api f0a0ee8), followed
- `POST /sessions/revoke-all` sends `{ confirm: true }` (web account page, app "Sign out of all devices").
- Owners resolve with `POST /deletion-requests/resolve { id, status }`.
- The code field is sized from the challenge's `codeLength` (4–10 accepted, else 6): length, placeholder, label, "Enter the N digits" and the intro text. Before a code is sent the screens say "a one-time code".
- `429 OTP_TOO_MANY_FAILURES`: "Too many wrong codes in the last hour … try again in an hour". The field is disabled and "Resend" is replaced by "New codes can be sent again in an hour".
- `smsAvailable: false`: web and app hide add/change mobile. A number already saved is still shown and can be removed on the web. The public forgot-password screen keeps the mobile option, because it cannot know `smsAvailable`; the API answers the same 202.
- Re-checked in the browser: acknowledging a deletion request via the new resolve path, and sign out all devices with `confirm`.

## Tests and checks (29 Nov 2026)
- `npm test -w @geoattend/admin`: **115/115 pass**. New: `lib/auth-flow.test.ts` (11 tests: code length from `codeLength`, OTP_TOO_MANY_FAILURES, code cleaning, password rules and strength, countdown and resend timing with clock skew, Indian/international mobile normalising, masking, OTP error mapping incl. attempts left, no-enumeration wording, session labels and order). `lib/roles.test.ts` covers `/account`.
- `npm test` in apps/mobile: **84/84 pass**, including the same `src/lib/auth-flow.test.ts`.
- `npx tsc --noEmit`: admin clean, mobile clean.
- `npx expo lint`: **not configured** in apps/mobile (no eslint config). Not run, to avoid it installing one.
- apps/mobile has its own lockfile outside the npm workspaces and was not installed. Its `node_modules` was copied from `D:\ts-stat`, whose lockfile is byte-identical. `npm ci` was not run.

## Browser check
Stack: API :4701, dashboard :3701, embedded Postgres :54701 (`geoattend_demo`, `DEMO_MODE=true`, `SMS_PROVIDER=log`), seeded with
the demo seed. 29 Nov is a Sunday with no shift, so the seed ran with its clock moved to Monday 10:00 through a luxon `Settings.now` preload. Driven by playwright-core with Edge (`channel: 'msedge'`).
Codes are never logged. A test-only helper in the scratchpad recovered each code from `otp_challenges.code_hash` using the local
`OTP_SECRET`, by trying all 10^6 candidates. That helper is not part of the product.

Screenshots (`docs/billing/screens/`):
1. `web-01-signup-password-rules`: rules ticked live, strength "Too weak"
2. `web-02-signup-otp`: code step with resend countdown
3. `web-03-signup-wrong-code`: "not right … 4 tries left"
4. `web-04-signup-done-dashboard`: new company signed in after the code
5. `web-05-forgot-choose-mobile`: e-mail / mobile choice
6. `web-06-forgot-otp-and-new-password`
7. `web-07-forgot-password-mismatch`
8. `web-08-forgot-wrong-code-attempts-left`
9. `web-09-forgot-done-back-to-sign-in`
10. `web-10-settings-sign-in-code`: loginOtp = ADMINS
11. `web-11-login-otp-step`: second step at sign-in (masked address)
12. `web-12-account-page`
13. `web-13-account-mobile-sms-code`: add mobile, SMS code
14. `web-14-account-change-email-code`: code to the new address
15. `web-15-account-verified-badges`: both verified, three sessions, "This device"
16. `web-16-account-deletion-request-dialog`
17. `web-17-account-deletion-requested`: status + cancel
18. `web-18-settings-deletion-requests`: owner's list
19. `web-19-account-sign-out-all-confirm`
20. `web-20-after-sign-out-all`: back on sign-in
21. `web-21-forgot-unknown-account-too-many-wrong-codes`: decoy, identical behaviour

## Not tested
- **iOS**: cannot be built or run on this Windows PC (needs macOS/Xcode or an EAS build). The iOS code autofill (`oneTimeCode`) is untested.
- **Android**: no SDK, adb or emulator on this PC, so the mobile screens were typechecked and unit-tested but not run on a device. SMS Retriever/`sms-otp` autofill is untested.
- Real e-mail and SMS delivery (the e-mail stub and the `log` SMS provider were used).
- The `ALL` login-code setting with the mobile app (the code path is shared with the web flow, which was tested, but the app was not run).
- Resend after the 60 s cooldown and `OTP_EXPIRED` after 5 min in the browser (covered by unit tests of the mapping; the API side by auth-api tests).

## Handoff
- **auth-api**:
  - The owner deletion list (`/deletion-requests`) included the owner's own request (screenshot 18). The contract says an owner's own request is handled by TimeSync support, so either filter it out or confirm that this is intended.
- **platform-ui**: a platform screen for owners' deletion requests (contract: "TimeSync support via the platform") is not built here.
- **mail**: the sign-up wording promises the existing account "a note instead" (`account_security_notice` `SIGNUP_ATTEMPT_EXISTING`). Keep that template.
- **integrator**: in apps/mobile, run `npx expo install` / `npm ci` in a clean install, and add an eslint config if `expo lint` should run. Build the app (EAS) to check OTP autofill on iOS and Android.
