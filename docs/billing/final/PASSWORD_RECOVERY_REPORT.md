# Password recovery and account management — final report (phase 16)

Date: 29 Nov 2026. Branch: `bl-auth`. **Not yet merged into `billing`.**
Sources: `bl-auth:docs/billing/PASSWORD_RECOVERY_REPORT.md`, `AUTH_UI_NOTES.md`, `API-CONTRACT-AUTH.md`,
`bl-docs:docs/billing/PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md` §5. For the code mechanics (hashing, limits, decoys)
see [OTP_AUTHENTICATION_REPORT.md](OTP_AUTHENTICATION_REPORT.md).

**Status: built, tested with mocks and fixtures. NOT verified against any SMS provider (MSG91/Twilio) or e-mail
provider (SES/SMTP/Postmark).**
- Reset by mobile has never sent a real SMS.
- Reset e-mails, `password_changed` and the security notices went only to the `queueEmail` stub.

## Completed features

### API (routes under `/api/v1/auth`)
| Flow | Behaviour |
|---|---|
| Reset by e-mail link (existing): `POST /forgot-password`, `/reset-password` | Request and response are unchanged. It now also sets `email_verified_at`, supersedes open codes and sends `password_changed` |
| Reset by e-mail code: `POST /password-reset/request-otp {email}`, `/password-reset/confirm-otp` | Unknown, deactivated and suspended accounts get the same 202 answer (a decoy) |
| Reset by mobile code: `request-otp {phone}` | SMS goes **only to the verified** mobile (`users.phone`), never to the free-text profile phone. National and international formats are accepted |
| Every reset | One transaction ends every refresh token (so every access token, via the `sid` check), every open invitation/reset link and every open code. **A reset never signs anyone in.** The answer is `{ ok, role }`. Sends `password_changed` |
| Change password (existing) | Now sends `password_changed`. It shares the current-password lock: 8 wrong attempts lock it for 15 min |
| Change e-mail | Needs the password. The code goes to the NEW address, and a notice (`EMAIL_CHANGED`) goes to the old one. Open links are cancelled. A taken address gets a decoy, and its owner gets a notice |
| Verify e-mail; add / change / remove mobile | Needs the password. The SMS code goes to the new number, followed by a notice e-mail |
| `GET /account` | E-mail and verified flags, the verified mobile, pending changes, any deletion request, and `smsAvailable` |
| Sessions: `GET /sessions` | Platform, phone model, user agent and last use |
| Sign out everywhere: `POST /sessions/revoke-all {confirm: true}` | Ends every session including the current one, plus push tokens, links and codes. Web cookies are cleared |
| Deactivation / suspension | The next request is refused (401 / 403) and refresh fails |
| Account deletion: `POST/GET /account/deletion-request`, `/cancel`; owner `GET /deletion-requests`, `POST /deletion-requests/resolve {id,status,note?}` | **A recorded request, never a hard delete.** States: REQUESTED → ACKNOWLEDGED → COMPLETED / REJECTED, or CANCELLED. Owners are e-mailed, there is one open request per person, it is RLS-isolated (another company gets 404) and audited |

### Web dashboard (`apps/admin`)
- **Forgot password** (`app/forgot-password/page.tsx`): choose e-mail or mobile, then enter the code and the new password with its rules on one screen. Every address gets the same "If an account uses …" answer. The flow ends with "Back to sign in" and no automatic sign-in.
- **Reset by link** (`app/reset-password/page.tsx`) uses the same password rules component.
- **Account & security** (`app/(dash)/account/page.tsx`):
  - Verified / Not verified badges;
  - verify or change the e-mail, and add, change or remove the mobile;
  - change the password;
  - the signed-in devices, with sign out one, "Sign out everywhere else" and "Sign out all devices";
  - the deletion request, with its status and a cancel option.
- **Settings → Privacy:** the owner's list of deletion requests (acknowledge, decline, mark completed).

### Mobile app (`apps/mobile`)
- `src/app/forgot-password.tsx`: e-mail or mobile, code and new password, then "Back to sign in".
- `src/app/(app)/security.tsx`: the verified e-mail and mobile, add or change the mobile by SMS code, the devices list, sign out one, and "Sign out of all devices".
  - "Sign out of all devices" first tries to send queued offline items (10 s limit), then clears only the credentials. Queued items stay on the phone.
  - If revoke-all fails, for example offline, the phone stays signed in and shows the error.
- `src/app/(app)/delete-account.tsx`: the in-app deletion request path recommended by the store compliance research, with its status and a cancel option.

## Tests run and results

| Suite | Result |
|---|---|
| `test/auth-recovery-reset.test.ts` | 12 / 12 passed |
| `test/otp-flows.test.ts` (account change and deletion flows) | 17 / 17 passed |
| `test/otp-core.test.ts` (code mechanics) | 20 / 20 passed |
| `npx tsc --noEmit` (apps/api) | clean |
| Admin `npm test` / mobile `npm test` | 114 / 114 and 83 / 83 passed |
| Browser check (Edge) | Screenshots 05–09 (forgot password), 12–20 (account, deletion, sign out all) and 21 (decoy: an unknown account looks identical) |

`auth-recovery-reset.test.ts` covers:
- reset by link: sessions end, nobody is signed in, `password_changed` is sent, the address is verified;
- reset by e-mail code: the old password is refused and open links are cancelled;
- an administrator's reset;
- reset by verified mobile, typed in national format and sent to E.164;
- an unverified profile phone or an unknown number: same answer, nothing sent;
- a malformed number;
- e-mail and phone together, or neither;
- a suspended company: decoy;
- sign out everywhere from the web (2 browsers) and from a phone;
- the sessions list on web and on a phone;
- a deactivated employee and a suspended company: refused at once.

## Failed tests

- Full API suite on `bl-auth`: **1191 passed, 18 failed, 28 skipped, 1 todo (1238)**. All the failures were load sensitive, and the 13 failing files pass when run alone. Details are in the OTP report.
- No recovery-specific test failed.
- Not tested:
  - the mobile screens on a real iOS or Android device (they were typechecked and unit-tested only);
  - real e-mail and SMS delivery.

## Blocked integrations

- **Reset by mobile: BLOCKED. There is no SMS provider and no DLT registration.** With `SMS_PROVIDER` unset in production, the request answers the same generic 202 and sends nothing. `smsAvailable: false` lets the UI hide the option.
- **Reset and notice e-mails: BLOCKED.**
  - On this branch they go to the `queueEmail` stub.
  - The existing link reset and invitations in `lib/account-tokens.ts` (`sendAccountMail` / `resetText`) still send plain text through nodemailer directly, not through `queueEmail` (noted by the mail report).
  - Neither path has been verified against a real provider.

## Missing credentials

- SMS: the DLT entity, header and template, and the MSG91 credentials. The exact list is in the OTP report: `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_SENDER_ID`.
- E-mail: `EMAIL_PROVIDER` with either the SES variables or `SMTP_URL`, plus the DNS records SPF, DKIM and DMARC. See the e-mail report.
- `DASHBOARD_URL` must be the public HTTPS dashboard address, because reset links point to it.
- **[LAWYER]** The retention list and period for an employee who asks for deletion: Indian wage, PF, ESI and tax records, and the DPDP Act 2023 split between data fiduciary and processor.

## External provider dependencies

- An SMS provider (MSG91) and DLT, for reset by mobile.
- An e-mail provider (SES recommended), for codes, `password_changed` and `account_security_notice`.
- Apple App Review 5.1.1(v) and Google Play's account deletion policy, for the in-app deletion path.

## Security concerns

- **A reset never signs in**, so a stolen code alone gives no session. Answers do not depend on whether the account exists. A weak new password is refused before the code is checked, so it does not spend the code.
- **No window for old sessions:** `setChosenPassword` sets the hash and ends tokens, links and codes in the same transaction.
- **The owner's own deletion request has nobody to review it.**
  - The contract says it is handled by TimeSync support through the platform, but no platform screen exists.
  - The browser run showed the owner's own request in the owner list (screenshot 18). Either filter it out or confirm this is intended.
- **Store compliance gap.** The deletion flow only records a request; the owner then deactivates the person and removes optional personal data where the law allows. Apple says "only offering to temporarily deactivate or disable an account is insufficient". The compliance research recommends deleting or irreversibly anonymising login, devices, push tokens, photo and personal contact data within a stated period (for example 30 days), and keeping only records the law requires. Today COMPLETED depends on manual owner action and no period is stated, so this needs a product and **[LAWYER]** decision before store submission.

## Remaining implementation work

1. Merge `bl-auth` into `billing`. Move the link reset and invitations in `lib/account-tokens.ts` to `queueEmail` (using the `password_reset` template). Re-run the full suite.
2. Build a platform console view of owners' deletion requests (`account_deletion_requests`, owner login), and decide whether an owner's own request should appear in their own list.
3. Decide the deletion outcome to meet Apple 5.1.1(v) and Google:
   - automatic anonymisation of login and contact data after a stated period;
   - the retention list;
   - a public `/account-deletion` page, and the direct link to it from the owner path.
4. With real credentials, verify on staging: reset by e-mail code and by SMS, `password_changed` received, notice to the old address.
5. Test the mobile screens on iOS and Android builds.
