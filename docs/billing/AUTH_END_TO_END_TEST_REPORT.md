# Authentication end-to-end test report (phase 24, authentication part)

Branch `bl-e2ea`: the sign-in work from `bl-auth` (OTP, forgot/reset, account security, web and mobile screens), with `bl-auth`
merged up to 9401a90 (the auth-ui contract fixes) and the three fixes listed below. Run on 29 Nov 2026.

## Set-up

| Part | How |
|---|---|
| API | `tsx watch src/server.ts` on :4731, `.env` from `.env.example` with fresh random secrets, `PG_DATABASE=geoattend_demo`, `DEMO_MODE=true`, `SMS_PROVIDER=log`, `CORS_ORIGINS=http://localhost:3731` |
| Database | built-in Postgres on :54731, demo seed (`demo:seed`). 29 Nov is a Sunday, which the seed refuses, so the seed ran with luxon's clock moved to Sat 28 Nov 10:00 IST through a `--import` preload (seed only) |
| Dashboard | `next dev --webpack --port 3731`. Turbopack would not start because `node_modules` is a junction to `D:\bl-int`, outside the worktree root ("Could not find the Next.js package"). Webpack works |
| E-mail | The e-mail module on this branch is still the stub, which sends at once over SMTP. `SMTP_URL` pointed to a local SMTP sink (test-only, outside the repo) that writes each message to a file. Nothing was sent anywhere |
| SMS | `SMS_PROVIDER=log` (in-memory outbox, never printed) |
| Codes | Codes are never logged or returned. A test-only helper outside the repo recovered each code from `otp_challenges.code_hash` with the local `OTP_SECRET` by trying all 10^6 candidates, as auth-ui did. E-mailed codes were also checked against the sink |
| Browser | playwright-core with Edge (`channel: 'msedge'`, headless). Each flow closed its browser |
| Mobile | There is no emulator or device on this PC. The app's flows were run against the API with the same requests that `apps/mobile` sends (Bearer tokens, `deviceId`/`platform`/`model` at sign-in, `{ confirm: true }` for sign out of all devices, and `X-Device-Id` after fix 479a187) |
| Network addresses | `TRUST_PROXY=loopback`. Each scripted caller set its own `X-Forwarded-For`, so the per-address limits could be tested on their own |
| Time travel | Expiry was tested by moving `expires_at` in this test database. Cooldown was skipped by moving `resend_after`. The per-address database limit was tested by inserting 30 earlier rows for one address |

The scripts and raw results (`results.json`, mail sink, API logs) are in the session scratchpad and are not part of the
product.

## Results: 81 checks, 81 PASS (one passed only after fix 479a187, one after fix 05a0943), plus 8 re-tests of the follow-up fixes, all PASS

### Registration and e-mail OTP
| # | Case | Result | Evidence |
|---|---|---|---|
| A1–A2 | New company: `/signup/request-otp` → 202 Challenge (`codeLength` 6, `expiresAt` +5 min, `resendAfter` +60 s, masked `o•••@e2e.test`). The code e-mailed matches the stored HMAC | PASS | sink: "###### is your TimeSync code" |
| A3 | `/signup` without `otp` → 400 `OTP_REQUIRED` | PASS | |
| A4 | Wrong code → 400 `OTP_INVALID`, `attemptsLeft: 4` | PASS | screenshot e2e-auth-02 |
| A5 | Weak password with the right code → `WEAK_PASSWORD`, code not spent | PASS | the same code worked afterwards |
| A6 | A code issued to another address → `OTP_INVALID` "sent to another e-mail address" | PASS | |
| A7–A8 | Right code → 201, cookies `ga_at`/`ga_rt`/`ga_csrf`; owner `emailVerifiedAt` set | PASS | e2e-auth-01, -03 |
| A9 | Used code replayed → `OTP_INVALID` | PASS | |
| A10 | Sign-up for an address that already has an account: same 202 and keys, no code; that address gets "Someone tried to register a company with your e-mail" | PASS | |
| F1 | **Employee registration** (employees do not sign up; the owner invites them): owner creates the employee with `delivery: invitation` → link e-mailed → `/accept-invitation` sets the password (role EMPLOYEE) → first app sign-in `403 DEVICE_PENDING` → owner approves the phone → app sign-in 200 with tokens | PASS | |
| F2 | Employee on the web dashboard → 403 `WRONG_APP` | PASS | |
| F3 | Invitation link used twice → `LINK_INVALID` | PASS | |

### SMS OTP (log provider)
| # | Case | Result | Evidence |
|---|---|---|---|
| E1–E2 | Add mobile: SMS challenge to the new number (`+91 ••••••5812`). A wrong code is refused, then the right one → `phoneVerifiedAt` set; "The mobile number of your TimeSync account was changed" e-mailed | PASS | |
| E3 | The API log line for the SMS shows only `to: "+91 ••••••5812"`, `template: "otp"`. No code, no full number | PASS | |
| J2 | Sign-in code by SMS (`otpChannel: SMS`) to the verified mobile | PASS | |

### Expiry, wrong codes, lockout, resend
| # | Case | Result | Evidence |
|---|---|---|---|
| D1 | Right code after `expires_at` → 400 `OTP_EXPIRED` (TTL as issued: 298–300 s) | PASS | |
| B1 | 5 wrong codes: `attemptsLeft` 4,3,2,1,0, then the **right** code → `OTP_LOCKED` | PASS | |
| C1 | Resend before `resendAfter` → 429 `OTP_RESEND_COOLDOWN`, `retryAfterSec` 50–56 | PASS | |
| C2 | After the cooldown, resend → 202 with a new token. The old token → `OTP_INVALID` | PASS | |
| C3 | **A resend keeps the per-destination failure budget**: after 5 wrong codes on the first code, the resent code counts down 4,3,2,1,0 (not 5). After 10 failures, a new request for that address → 429 `OTP_TOO_MANY_FAILURES` (since 1ed9494 this applies per source; see Follow-up fixes) | PASS | |
| W10 | Browser: 10th wrong code for a number across two codes → "That code is not right, and no tries are left". "Send a new code" (after the 60 s countdown) → 429 `OTP_TOO_MANY_FAILURES` → "Too many wrong codes in the last hour. For your security, try again in an hour." with no resend button | PASS | e2e-auth-11, -12 |

### Rate limits
| # | Case | Result | Evidence |
|---|---|---|---|
| O1 | Per address/number: 5 codes, the 6th in the hour → 429 `RATE_LIMITED` (each request from a different network address) | PASS | `[202×5, 429]` |
| O2 | Per network address (route limiter): 11th reset request from one address in 15 min → 429 | PASS | `[202×10, 429]` |
| O3 | Per network address (database count, 30/h): with 30 earlier codes from the address → 429. Another address is still served | PASS | |
| O4 | Per account (10/h): e-mail-change codes for one account, each from a new address. First run: the account already had 9 codes this hour, so the next was 202 and the following one 429 | PASS | |
| O5 | Per device (10/h, `x-device-id`): 11th code for one device from different addresses → 429 | PASS | |
| O6 | The app's own forgot-password request names the device | **FAIL → fixed (479a187)**, then PASS | before: `otp_challenges.device_id` NULL; after: the install id |

### No account enumeration
| # | Case | Result | Evidence |
|---|---|---|---|
| I1 | Reset code by e-mail: known and unknown address → same status, keys and mask shape | PASS | |
| I2 | Reset code by mobile: known and unknown number → same | PASS | |
| I3 | Reset link: same body "If an account uses this address, a reset link is on its way…" | PASS | |
| I4 | Sign-in: wrong password and unknown address → identical 401 "Incorrect email or password." | PASS | |
| I5 | Timing of reset requests, median of 3: known 13 ms, unknown 27 ms (delivery happens after the answer) | PASS | |
| A10, K2 | Sign-up and change e-mail to a taken address: same answer, no code, that address is told | PASS | |

### Password recovery
| # | Case | Result | Evidence |
|---|---|---|---|
| G1 | Reset by **mobile OTP**: SMS challenge. A weak password is refused without spending the code, then 200 `{ ok, role: ADMIN }` | PASS | e2e-auth-09 |
| G2 / W9 | **No auto-login**: no cookies or tokens in the answer. In the browser, "Password changed" → "Back to sign in", and opening /account goes to `/login?next=%2Faccount` | PASS | e2e-auth-10 |
| G3 | **Every old session ended**: two signed-in browsers → `/me` 401, old refresh cookie → 401 | PASS | |
| G4 | "Your TimeSync password was changed" e-mailed | PASS | |
| G5 | New password signs in; old one → 401 | PASS | |
| G6 | Reset code reused → `OTP_INVALID` | PASS | |
| G7–G8 | Employee reset by **e-mail OTP** (app requests): role EMPLOYEE. **Old access token → 401**, old refresh → 401. The app signs in with the new password | PASS | |
| H1 | Reset by **e-mail link**: link e-mailed, new password set, no cookies, old session → 401, confirmation e-mail | PASS | |
| H2 | **Reused** reset link → `LINK_INVALID` | PASS | |
| H3 | **Expired** reset link (`expires_at` moved) → `LINK_INVALID` | PASS | |
| H4 | Refused links did not change the password | PASS | |

### Sign-in code (company setting)
| # | Case | Result | Evidence |
|---|---|---|---|
| J1 / W4 | `loginOtp=ADMINS`: password step → `{ otpRequired, challenge }` (e-mail), **no cookies yet**. Wrong code refused; right code signs in | PASS | e2e-auth-04 |
| J3 | ADMINS: employees' app sign-in needs no code | PASS | |
| J4 | `ALL`: the app's sign-in asks for a code; `/login/verify-otp` returns `accessToken`, `refreshToken`, `accessTokenExpiresIn` | PASS | |
| J5 | Back to OFF: password alone | PASS | |

### Change e-mail and mobile
| # | Case | Result | Evidence |
|---|---|---|---|
| K1 / W6 | Wrong current password → `WRONG_PASSWORD`. Code to the **new** address; confirm; **notice to the old address** ("The e-mail address of your TimeSync account was changed"). Old address can no longer sign in, the new one can | PASS | e2e-auth-06 |
| K3 | Change mobile: SMS to the new number with purpose `SENSITIVE_CHANGE`; notice e-mail. A reset request to the old number is now a decoy | PASS | |
| Q1 | App "Sign-in & security": `/account` (`smsAvailable: true`), add a mobile by SMS code | PASS | |

### Sessions
| # | Case | Result | Evidence |
|---|---|---|---|
| L1 / W5 | Sessions list: one row per sign-in, user agent, last active, exactly one `current` ("This device") | PASS | e2e-auth-05 |
| L2 / W7 | Sign out one: that browser → 401 at once, the others keep working; the list shrinks by one | PASS | |
| L3 / W8 | Sign out of all devices: without `confirm: true` → 400. With it: every session, this one included → 401, cookies cleared, refresh refused. The browser sends `{"confirm":true}` and lands on /login | PASS | e2e-auth-07, -08 |
| Q2 | App: device list shows platform and model, sign out one phone, sign out of all devices | **FAIL → fixed (05a0943)**, then PASS | `model` was null for a newly signed-in phone |

### Deactivation, suspension, lock
| # | Case | Result | Evidence |
|---|---|---|---|
| M1 | Employee deactivated → their app's next request 401, refresh 401, sign-in 401 "deactivated" | PASS | |
| M2 | Company suspended (platform admin) → owner and employee next request **403 `COMPANY_SUSPENDED`**, refresh 401, sign-in 403 | PASS | |
| M3 | Reactivated → sign-in works. The pre-suspension session stays dead (401) | PASS | |
| Q4 | 8 wrong current passwords on account actions → 9th `423 ACCOUNT_LOCKED`, and sign-in is locked too | PASS | |

### Account deletion requests
| # | Case | Result | Evidence |
|---|---|---|---|
| N1 | Employee request → 201 REQUESTED; a second → 409 `ALREADY_REQUESTED`. Owner e-mailed ("Account deletion request on TimeSync") and sees it. Resolve COMPLETED. **Nothing deleted**: the user row still exists and is still active | PASS | |
| N2 | Another company's owner does not see it (row-level security) | PASS | 0 rows |
| W11 | Browser Settings → Privacy: "Acknowledge" sends `POST /auth/deletion-requests/resolve { id, status }` → ACKNOWLEDGED, account still there | PASS | e2e-auth-13, -14 |
| Q3 | App: request, status, cancel | PASS | |

### Retest of the auth-ui contract fixes (bl-auth 9401a90, merged)
| Fix | Result |
|---|---|
| revoke-all with `{ confirm: true }` | PASS (W8, Q2) |
| deletion resolve by id in the body | PASS (W11) |
| code length from `codeLength` | PASS: 6 by default (W1), and with `OTP_LENGTH=8` the field shows 8 places and "8-digit code" (W13, e2e-auth-16) |
| `OTP_TOO_MANY_FAILURES` | PASS (W10) |
| `smsAvailable` | PASS: with `SMS_PROVIDER=none`, `/account` → `smsAvailable: false`, "Add mobile"/"Change" hidden, an existing number can only be removed (W12, e2e-auth-15) |

### Codes and links never stored or logged
| # | Case | Result | Evidence |
|---|---|---|---|
| P1 | 103 codes (all 47 still-recoverable real challenges, 11 of them SMS, plus every code seen in delivered e-mail) and all 7 reset/invitation tokens, searched for in every API log (normal, `SMS_PROVIDER=none` and restarted runs; 5,170 lines) and the dashboard log | PASS | 0 hits |
| P2 | The same codes and tokens searched for in **every row of every table** (71 tables, row as text, codes as whole numbers) | PASS | 0 hits; codes exist only as HMACs, tokens only as SHA-256 |
| P3 | E-mail outbox in the database: this branch has no `email_messages` table (mail migration 053 is not merged), and the stub stores nothing | n/a | re-check once `bl-mail` is merged |

## Bugs fixed (on bl-e2ea, each with a test)

1. **479a187 (app): the per-device OTP limit did not apply to the app's forgot-password and resend requests.** Only
   `/login` carried `deviceId`, so `otp_challenges.device_id` was NULL for those requests and `OTP_MAX_PER_DEVICE_HOUR` never counted
   them. Now every API call sends `X-Device-Id` (the install id), built by the tested `requestHeaders()` in
   `apps/mobile/src/lib/api/auth-rules.ts`. Mobile `npm test` 85/85, `tsc --noEmit` clean (run with `node_modules` borrowed by
   junction from `D:\ts-stat\apps\mobile`; that junction is gitignored).
2. **05a0943 (API): the sessions list showed no phone model for a new sign-in.** `/login` stores the model as
   `device_registrations.model_hint`, but `/auth/sessions` read only `model`, which the phone fills in later. It now uses
   `COALESCE(model, model_hint)`, as the devices list does. New test in `auth-recovery-reset.test.ts` (13/13).
3. **27c85d2 (tests): a developer `.env` made from `.env.example` broke `platform.test.ts`.** `SIGNUP_EMAIL_OTP=true` leaked
   into vitest, and "starts a self-registered company on a Starter trial" failed with 400 `OTP_REQUIRED`. The vitest env now pins
   it to `false`; the OTP tests switch it themselves. platform 27/27 and otp-flows pass with the `.env` present.

API `tsc --noEmit` is clean. Only specific test files were run (as instructed); the integrator runs the full suite.

## Follow-up fixes (coordinator's list, same day)

Each fix was committed on `bl-e2ea` with tests, then re-tested on the live stack (API calls `R*`, browser `W14–W17`).

| Item | Commit | What changed | Tests | Live re-test |
|---|---|---|---|---|
| 1. Reset blocked by someone guessing | 1ed9494 | The wrong-code lock counts per **destination + source**: the network address or device that asked for the codes. Only the holder of a challenge token can try codes on it, so a challenge's attempts belong to its requester. Across all sources, `OTP_DESTINATION_FAILURE_CEILING_HOUR` (30) switches the address into **strict mode**: one code per `OTP_STRICT_COOLDOWN_SEC` (900 s) for everyone, never a hard block. The e-mail reset link is never affected. The trade-off is in OTP_AUTHENTICATION_REPORT.md › Guess limits, and production config checks were added | otp-core: the owner is not blocked by an attacker's address or device; strict mode; link while locked (24/24 with item 2) | **R1 PASS**: the attacker's address gets 429 `OTP_TOO_MANY_FAILURES` after 10; the owner from another address gets a code and resets. **R2 PASS**: the reset link e-mail is sent even when requested from the attacker's address |
| 2. Sign-in codes using up the limits | 1ed9494 | `LOGIN` codes have their own `OTP_MAX_LOGIN_PER_ACCOUNT_HOUR` (30) and are left out of the per-address, per-account, per-device and per-network counts. They follow a correct password, which has its own limiter and lock | otp-core: 4 LOGIN codes with every other limit at 2, then a reset code is still issued, and the 5th LOGIN code meets its own limit | **R3 PASS**: 12 sign-ins with a code in a row all get a code (before, the 6th hit the per-address limit of 5), and a reset code is still issued |
| 3. Public SMS flag | 6c8259f, 70d8d35 | `GET /api/v1/auth/options` (public) → `{ smsAvailable, codeLength }`. It is in the public-route list, the permission matrix, OpenAPI and the contract. The web and app forgot-password screens show "Mobile number" only when `smsAvailable` is true | otp-core (options); isolation and permission-matrix updated; admin and app `recoveryChannels` | **R4 PASS**. **W16 PASS** (offered with SMS, e2e-auth-19). **W17 PASS** (hidden with `SMS_PROVIDER=none`, e2e-auth-20) |
| 4. Sign-out wording | d75a5b4 | "Signing one out ends it at once." The app had no such text | — | **W14 PASS** (e2e-auth-17) |
| 6. 403 `COMPANY_SUSPENDED` = signed out | 70d8d35 | Web: any call answered 403 `COMPANY_SUSPENDED` signs out (cookies cleared through logout) and goes to `/login?reason=suspended`, which explains the suspension. App: such an answer calls `authLost` (credentials cleared, queued items kept, as for 401), and the sign-in screen says the company is suspended. Also fixed: the app's outbox used to mark queued events answered 403 `COMPANY_SUSPENDED` as *refused*; they are now kept for the next sign-in | admin `signedOutReason` / `signInNotice` (117/117); app `isSuspended` / `signOutNotice`, outbox `classify` (88/88); `tsc` clean in admin, app and API | **W15 PASS**: the platform suspends the company while the dashboard is open, the next page load lands on `/login?reason=suspended` with the notice and no session cookie (e2e-auth-18). The app was tested by unit tests only (no device) |

Test runs for these fixes (specific files, `--maxWorkers=1`): otp-core 24/24, otp-flows + otp-sms + auth-recovery-reset 55/55,
otp-core + permission-matrix + isolation 73/73, security + deploy-config 58/58; admin `npm test` 117/117; app `npm test`
88/88. The full suite was not run (the integrator runs it).

Note on commit order: 6c8259f's web forgot page uses `recoveryChannels` from `apps/admin/lib/auth-flow.ts`, which arrives in
70d8d35. Take both commits together.

## Remaining notes

1. **Connections reset by the API (low; not fixed, as agreed).** About 1 in 40 POSTs from Node's fetch got `ECONNRESET` on a
   reused keep-alive connection, mostly right after a 4xx answer. The request never reached the API log, and the harness retried
   once. Phones (OkHttp/NSURLSession) usually retry this on their own, but it is worth checking Express 5 keep-alive after error
   answers. Owner: integrator.
2. **What the per-source lock leaves open (documented trade-off).** People behind one shared address (an office NAT) are one
   source, so one of them guessing can block the others' codes for that address for an hour. They can still use the link, or
   another network or the app's own device. The issue limit per address (`OTP_MAX_PER_DESTINATION_HOUR`, 5 codes an hour) still
   lets someone use up a person's reset **codes** for an hour by requesting 5. The reset link has its own per-address limit
   (5 an hour, in memory). With e-mail that remains a way back; with a mobile-only account there is no link. If that matters,
   count issued codes per destination + source as well (a later change).
3. **Environment notes:** in this worktree layout, `next dev` needs `--webpack`. A company that signs up inside a `*_demo`
   database shows the "Sample company" banner. That is an artefact of the demo database, not of auth.
## Not testable here
- **Real SMS** (MSG91/Twilio, DLT templates) and **real e-mail delivery**: no credentials. The `log` SMS provider and a local SMTP
  sink were used. The mail agent's outbox (migration 053) is not on this branch.
- **iOS**: needs macOS/Xcode or an EAS build. `oneTimeCode` autofill not tested.
- **Android device/emulator**: none on this PC. The app's flows were tested at the API level with the app's exact requests, and
  the app's own unit tests and typecheck were run. SMS Retriever/`sms-otp` autofill not tested.
- Rate limits across real distinct client networks (simulated with `X-Forwarded-For` behind `TRUST_PROXY=loopback`).

## Screenshots (docs/billing/screens/)
`e2e-auth-01-signup-code-step`, `-02-signup-wrong-code`, `-03-signup-done-signed-in`, `-04-login-code-step`,
`-05-account-sessions-sms-available`, `-06-account-change-email-code`, `-07-account-sign-out-all-confirm`, `-08-after-sign-out-all`,
`-09-forgot-mobile-code-and-new-password`, `-10-forgot-done-back-to-sign-in`, `-11-forgot-tries-used-up`,
`-12-forgot-too-many-wrong-codes`, `-13-settings-deletion-request-open`, `-14-settings-deletion-acknowledged`,
`-15-account-no-sms-provider`, `-16-signup-code-length-8`, `-17-account-sign-out-wording`, `-18-signed-out-company-suspended`,
`-19-forgot-with-sms`, `-20-forgot-without-sms`.
