# Password recovery and account management — report (phase 16, auth-api)

Branch `bl-auth`. Contract: [API-CONTRACT-AUTH.md](API-CONTRACT-AUTH.md). OTP details (hashing, limits, decoys,
env vars, SMS status): [OTP_AUTHENTICATION_REPORT.md](OTP_AUTHENTICATION_REPORT.md).

## Completed

| Flow | Routes (under `/api/v1/auth`) | Behaviour |
|---|---|---|
| Reset by e-mail link (existing) | `POST /forgot-password`, `POST /reset-password` | Unchanged request/response. Now also: sets `email_verified_at`, supersedes open codes, sends `password_changed` |
| Reset by e-mail code | `POST /password-reset/request-otp {email}`, `POST /password-reset/confirm-otp` | Code by e-mail. Same 202 answer for unknown, deactivated or suspended accounts (decoy) |
| Reset by mobile code | `POST /password-reset/request-otp {phone}`, same confirm | SMS only to the account's **verified** mobile (`users.phone`). Never to the unverified profile phone. National or international formats accepted |
| Every reset | — | One transaction ends every refresh token (so every access token, via the `sid` check), every open invitation/reset link and every open code. **Never signs in**: no cookie, no token; the answer is `{ ok, role }`. Sends `password_changed` |
| Change password (existing) | `POST /change-password` | Now also sends `password_changed`. The current-password check is shared with the new routes (same lock) |
| Change e-mail | `/account/email/request-change`, `/confirm-change` | Password required. Code to the NEW address; notice (`account_security_notice`, `EMAIL_CHANGED`) to the old. Open links cancelled. A taken address gets a decoy plus a notice to its owner |
| Verify e-mail | `/account/email/request-verify`, `/verify` | — |
| Add / change / remove mobile | `/account/phone/request-change`, `/confirm-change`, `/remove` | Password required. SMS code to the NEW number (first = PHONE_VERIFY, later = SENSITIVE_CHANGE). Notice e-mail |
| Account overview | `GET /account` | E-mail and verified flags, verified mobile, pending changes, deletion request, `smsAvailable` |
| Sessions | `GET /sessions` | Now also `platform`, `model` (registered phone), `userAgent` (from migration 050 on), and last use (later of refresh and phone check-in) |
| Sign out everywhere | `POST /sessions/revoke-all {confirm: true}` | Every sign-in including the current one, push tokens of those phones, open links and codes. Web cookies cleared |
| Deactivation / suspension | existing | Verified: the next request is refused (401 deactivated, 403 suspended) and refresh fails. New tests cover it |
| Account deletion | `POST/GET /account/deletion-request`, `POST /account/deletion-request/cancel`; owner: `GET /deletion-requests`, `POST /deletion-requests/resolve` | **A recorded request, never a hard delete.** Attendance and payroll records have legal retention. Statuses: REQUESTED → ACKNOWLEDGED → COMPLETED / REJECTED, or CANCELLED by the person. The owners are e-mailed. One open request per person. Company-isolated (RLS); another company's owner gets 404. Audited |

### Account deletion: what COMPLETED means

The API never deletes a person. The owner completes a request after acting on it in the existing screens:
deactivate the employee (sessions end at once) and remove optional personal data where the law allows. Payroll,
attendance and audit history stay for their retention period. The note records what was done. An owner's own
request (closing the company) needs TimeSync support (see Handoff).

## Tests and results

`test/auth-recovery-reset.test.ts`, 12 tests:

- reset by link: sessions dead, not signed in, `password_changed`, address verified, new password works;
- reset by e-mail code: same checks, plus the old password refused and open links cancelled;
- an administrator's reset (browser session ends; `role: ADMIN`);
- reset by verified mobile (national format typed, SMS to E.164, all sessions dead, `password_changed`);
- an unverified profile phone or an unknown number: same answer, nothing sent; malformed number → `INVALID_PHONE`;
  e-mail and phone together or neither → 400;
- a suspended company's account: decoy;
- sign out everywhere from the web (2 browsers, cookies cleared, refresh refused) and from a phone;
- the sessions list on web (user agent, platform web, `current`) and on a phone (platform, model);
- a deactivated employee: access and refresh refused at once;
- a suspended company: 403 at once, refresh refused.

The account change and deletion flows are in `test/otp-flows.test.ts` (17 tests). The code mechanics (expiry,
lockout, cooldown, supersede, replay, rate limits, enumeration) are in `test/otp-core.test.ts` (20).

### Full suite

- `npx tsc --noEmit` (apps/api): **clean**.
- `npx vitest run` (apps/api): 1238 tests in 78 files. Last full run (machine shared with other agents' suites): **1191 passed, 18 failed, 28 skipped, 1 todo**. The 18 failures were in 13 files, all concurrency/load-sensitive (pooled connections, parallel jobs, 400 interleaved requests, whole-route sweeps). Rerun alone, all 13 pass: dates 41/41, audit-permission-matrix 15/15, audit-tenant-cross 19/19, audit-tenant-roles 11/11, background-processing 47/47, db-concurrency 12/12, exports 18/18, isolation 33/33, jobs 26/26, monitoring 45/45, penetration 27/27, policies 20/20, tenancy 9/9. An earlier full run also failed migration-rollback-chain, which passes alone (3/3). The new route inventory fixes (permission matrix, public routes, scope) were run together: 7 files, 105/105.

## Blocked / missing

- Reset by mobile needs a real SMS provider and India DLT registration. **BLOCKED: no credentials** (see the OTP
  report). With `SMS_PROVIDER` unset in production, the phone reset answers the same generic 202 and sends nothing.
  `GET /account.smsAvailable` is false, so the UI can hide the option.
- E-mails (codes, `password_changed`, notices) go through `queueEmail`, a stub on this branch. Real delivery comes
  with the mail agent's branch and needs `SMTP_URL`.

## Security notes

- A reset never signs in, so a stolen code alone gives no session. The person still has to sign in, and the
  company may also require a sign-in code.
- Reset answers don't depend on whether the account exists (decoys, background delivery). Wrong-code answers are
  identical for real and decoy challenges.
- A weak new password is rejected before the code is checked, so it does not spend the code.
- `setChosenPassword` sets the hash and ends refresh tokens, links and codes in the same transaction that uses the
  code or link. There is no window where the old sessions still work with the new password.
- Passwords stay scrypt with OWASP parameters (why: see the OTP report).

## Handoff

- **auth-ui:**
  - Reset by code is two calls. After success, send employees to the app's sign-in and administrators to the web
    sign-in.
  - Show a "Sign out of all devices" confirmation, then go to the sign-in screen (`/sessions/revoke-all` also ends
    the current session).
  - Deletion requests: the employee/owner form needs the password. The owner list is
    `GET /deletion-requests` (owner only).
- **mail:** `password_changed` and `account_security_notice` kinds are listed in API-CONTRACT-AUTH.md.
- **platform-ui / billing-core:** a console view of owners' deletion requests (`account_deletion_requests`, owner
  login).
