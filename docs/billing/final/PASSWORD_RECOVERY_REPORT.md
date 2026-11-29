# Password recovery and account management — final report (phase 16)

Date: 29 Nov 2026. Code: `bl-auth`, merged into `billing` (bafd6d3), with the integration and `bl-e2ea` fixes. State:
`billing` @ 8e36454.
Sources: `PASSWORD_RECOVERY_REPORT.md`, `API-CONTRACT-AUTH.md`, `AUTH_UI_NOTES.md`, `AUTH_END_TO_END_TEST_REPORT.md`,
`PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md` §5, the integration run. Code mechanics: [OTP_AUTHENTICATION_REPORT.md](OTP_AUTHENTICATION_REPORT.md).

**Status: built, tested with mocks and fixtures. NOT verified against any SMS provider (MSG91, Twilio) or e-mail provider
(SES, SMTP, Postmark).** Reset e-mails and notices are queued through the real mail module and recorded as SENT, but only to
the outbox or a local SMTP sink.

## Completed features

### API (routes under `/api/v1/auth`)
| Flow | Behaviour |
|---|---|
| Reset by e-mail link: `POST /forgot-password`, `/reset-password` | The link mail now goes through **`queueEmail('password_reset')`**, sent at once and never stored (cc8f684). The same applies to the platform's owner reset |
| Reset by e-mail code: `POST /password-reset/request-otp {email}`, `/confirm-otp` | Unknown, deactivated and suspended accounts get the same 202 (a decoy) |
| Reset by mobile code: `request-otp {phone}` | Only to the **verified** mobile, never to the free-text profile phone. National and international formats are accepted |
| Every reset | One transaction ends every refresh token (and through it every access token), every open link and every open code. **It never signs anyone in** (`{ ok, role }`). `password_changed` is sent |
| Change password | Sends `password_changed`. Shares the lock: 8 wrong current passwords → `423 ACCOUNT_LOCKED`, which also locks sign-in |
| Change e-mail / mobile | Needs the password. The code goes to the NEW address or number, and a notice goes to the old e-mail. A taken address gets a decoy and its owner a notice |
| `GET /account`, `GET /options` (public) | Verified flags and `smsAvailable`. Before sign-in, `/options` tells the screens whether to offer "Mobile number" |
| Sessions, sign out one, sign out everywhere (`{confirm:true}`) | The device list shows the phone model from sign-in (05a0943). Signing one out ends it at once. Sign out everywhere ends every session including this one, and clears cookies |
| Deactivation / suspension | Deactivated → 401. Suspended → **403 `COMPANY_SUSPENDED`**, which web and app treat as signed out, with the reason on the sign-in screen |
| Account deletion requests | **A recorded request, never a hard delete.** REQUESTED → ACKNOWLEDGED → COMPLETED / REJECTED, or CANCELLED. One open request per person. RLS-isolated and audited. **An owner's own request** never appears in their own list: resolving it is refused (403 `SELF_APPROVAL`), and every active platform administrator is e-mailed (`account_security_notice`, `OWNER_DELETION_REQUESTED`, sent without the company's org_id) (7c88cf9) |

### Screens
- **Web:**
  - forgot password: e-mail, or mobile only when SMS is available, then code + new password, then "Back to sign in";
  - reset by link;
  - Account & security: badges, change e-mail and mobile, password, the devices list, sign out one / everywhere else / all, deletion request;
  - Settings → Privacy: the owner's list of other people's requests.
- **App:**
  - forgot password;
  - Sign-in & security;
  - **in-app deletion request** with its status and cancel (`delete-account.tsx`);
  - "Sign out of all devices" keeps queued offline items;
  - a suspended company signs out with its reason.

## Tests run and results

| Run | Result |
|---|---|
| Integration full API suite (`billing` @ 8e36454) | 88 files, 1,415 passed, 1 failure (load, unrelated; see the OTP report) |
| Integration admin / mobile | 158 / 158 and 88 / 88 |
| **Auth end-to-end** (`bl-e2ea`) recovery checks | all PASS; see the table below |
| `auth-recovery-reset.test.ts` (with the session-model fix, and the tests that reset mail and `password_changed` reach `email_messages` as SENT with no stored body) | 13 / 13 on `bl-e2ea`; included in the 55/55 run of otp-flows + otp-sms + auth-recovery-reset |

End-to-end recovery checks:

| Checks | What they covered |
|---|---|
| G1–G8 | Reset by mobile code, with a weak password refused without spending the code. No automatic sign-in. All old sessions end (access and refresh 401). The `password_changed` mail. New password works and the old one does not. A code cannot be used twice. Employee reset by e-mail code, through the app's requests |
| H1–H4 | Reset by link. A reused link → `LINK_INVALID`. An expired link → `LINK_INVALID`. A refused link leaves the password unchanged |
| I1–I3 | No enumeration for reset by e-mail, by mobile or by link |
| K1, K3, Q1 | E-mail change, with the notice to the old address. Mobile change. App "Sign-in & security" |
| L1–L3, Q2 | Sessions, sign out one, sign out all (400 without `confirm`) |
| M1–M3, Q4 | Deactivated, suspended, reactivated, account lock |
| N1, N2, W11, Q3 | Deletion request, duplicate (409), owner e-mailed, resolve. **Nothing deleted.** RLS. App request, status and cancel |
| W14–W17 | Sign-out wording, suspended → signed out, forgot password with and without SMS |

## Failed tests

- **Integration full suite:** `audit-tenant-cross` C5a `EADDRINUSE` under load. It passes 19/19 alone.
- **End to end:** Q2 (no phone model in the sessions list) and O6 (device id on the app's forgot-password request) failed, were fixed and passed on re-test.
- **Not tested:**
  - the app on a real iOS or Android device;
  - real SMS or e-mail delivery.

## Blocked integrations

- **Reset by mobile: BLOCKED.** There is no SMS provider and no DLT registration. With `SMS_PROVIDER` unset, `/options` and `/account` say `smsAvailable: false`, and the screens offer e-mail only.
- **Delivery of reset and notice mail: BLOCKED.** Queued and recorded, but not delivered by any provider.
- **Invitations** have no template yet. They are sent as plain text through the configured provider, and are not stored.

## Missing credentials

- **SMS:** DLT registration and MSG91 (`SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_SENDER_ID`). See the OTP report.
- **E-mail:** `EMAIL_PROVIDER` and its settings, plus SPF, DKIM and DMARC. These are required in production. See report 7.
- **`DASHBOARD_URL`:** the public HTTPS address used in reset links.
- **[LAWYER] and owner decision:** what account deletion should actually remove, and when (see Security concerns).

## External provider dependencies

- An SMS provider and DLT, for reset by mobile.
- An e-mail provider, for codes, links, `password_changed` and notices.
- Apple App Review 5.1.1(v) and Google Play's account deletion requirements.

## Security concerns

- **Reset protections:**
  - A reset never signs in, so a stolen code alone gives no session.
  - Reset answers do not depend on whether an account exists.
  - The new password and the end of all sessions happen in one transaction.
- **Account deletion is request-only. This needs the owner's decision before store submission.**
  - Today nothing is deleted. The owner (or, for an owner, TimeSync support) acts by hand.
  - Apple says deactivation alone is not enough, and expects a stated time frame.
  - The choice is between:
    - **(a)** automatic anonymisation of the login, devices, push tokens, photo and personal contact data after N days, keeping the records the law requires (the [LAWYER] retention list);
    - **(b)** keeping the manual process, with a stated period and a confirmation to the person.
- **Mobile-only accounts:** someone can use up the 5 reset codes per hour for a number. With no e-mail on the account there is no link fallback.
- **Shared office address (NAT):** one person's wrong guesses can block colleagues' codes for an hour. The link still works.
- **An owner's deletion request reaches support only by e-mail.** There is no platform-console list. If platform admins have no working mailbox, the request can go unseen. It is still recorded in `account_deletion_requests`.

## Remaining implementation work

1. **Decide and build the deletion outcome:** automatic anonymisation after N days, or the manual process with a stated period. Publish `/account-deletion` and link it from the owner's in-app path.
2. **Optional:** a platform-console list of owners' deletion requests, alongside the e-mail.
3. **With real credentials, verify on staging:** reset by e-mail code and by SMS, the reset link e-mail, `password_changed`, and the notice to the old address.
4. **An invitation e-mail template** (today plain text).
5. **iOS and Android device runs** of the app's recovery and security screens.
