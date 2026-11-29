# Play Store / App Store compliance — final report (phase 25)

Date: 29 Nov 2026. Research: `bl-docs:docs/billing/PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md`, merged into `billing`
(c1bb853). Code state: `billing` @ 8e36454, which includes `bl-auth` and `bl-e2ea`. Related: `COMPANY_BILLING_UI_NOTES.md` › Mobile,
`AUTH_UI_NOTES.md`, `API-CONTRACT-AUTH.md`, `AUTH_END_TO_END_TEST_REPORT.md`, `PASSWORD_RECOVERY_REPORT.md`.
**This is a research summary, not legal advice. Items marked [LAWYER] need counsel.** All store pages were read on 29 Nov 2026.

**Status:**
- The research and the product decision are done.
- The code follows the decision: no billing in the apps, and an in-app deletion request path.
- **The apps have NOT been built for or submitted to Apple or Google, and have not been run on a device.**
- How reviewers treat employer-provisioned accounts is **not verified**.
- **Account deletion is request-only and needs the owner's decision before submission.**

## Completed features

### Decision, applied to all regions in v1
**No purchasing, prices, plan upgrades, "pay now", or links to web checkout or billing in either mobile app or its store
metadata.** The organisation buys and pays on the web dashboard, using Razorpay.

| Question | iOS (Apple) | Android (Google Play) |
|---|---|---|
| Buy or pay in the app | No. Basis: **3.1.3(c) Enterprise Services** (sold to organisations for their employees) | No. Basis: the app is **consumption-only**, which Google allows "even if it is part of a paid service" |
| Show billing status | Neutral text only, for the owner role, with no price, button or link. Employees see only "contact your administrator" | Same. Do not link to dashboard billing, because it leads to a payment method |
| Link to web checkout | Outside the US: not allowed (3.1.1(a) / 3.1.3, including metadata). US: allowed by today's text, but **not in v1** (Epic v. Apple is at the US Supreme Court, No. 25-1311, with no decision found) | Outside the US: not allowed (Payments policy §4). US: the external content links programme with fees from 1 Oct 2026. **Not in v1** |
| Store server notifications | Not needed (no IAP) | Not needed (no Play Billing, no RTDN). Entitlement comes from our API |

### What is in the code
- **No billing in the mobile app.** billing-ui changed nothing in `apps/mobile`, and owners manage billing on the web (company billing UI notes).
- **No sign-up or create-company flow** in the mobile app. Accounts are created by the employer.
- **In-app account deletion request** (`apps/mobile/src/app/(app)/delete-account.tsx`, now on `billing`): request, status and cancel.
  - The research recommends this path even though neither store strictly requires it, since our apps do not create accounts.
  - **The request is recorded and nothing is deleted** (end-to-end check N1: the user row still exists and is active after COMPLETED).
  - An owner's own request goes to TimeSync support: every platform administrator is e-mailed, and the owner cannot approve their own request (403 `SELF_APPROVAL`).
- **A suspended company is signed out with its reason** in the app (70d8d35). Queued attendance is kept.
- **Payment reminder and invoice e-mails link to the web,** or to a Razorpay payment link. Communication outside the app is allowed by both stores.

## Tests run and results

- **No store tests exist.** No app build was submitted, and there was no TestFlight or Play internal track.
- **Desk check by the reports editor**, re-run on the final `billing` @ 8e36454. I grepped `apps/mobile/src` for `razorpay|pricing|upgrade|pay now|/billing|invoice`, leaving out payroll and loan files:
  - **0 billing or payment hits.** The only hit is a code comment naming `API-CONTRACT-AUTH.md`.
  - An earlier wider search (`₹|price|subscribe|checkout`) found only payroll content (loan amounts, payslip and EMI lines, which are allowed), attendance "checkOut", and an internal store `subscribe`.
  - This is a text search, not a review of the running app.
- **Integration:** mobile `npm test` gave 88 / 88. Mobile `tsc` could not be run in the integration worktree; it was clean on `bl-e2ea`.
- **Auth end-to-end:** the app's flows (deletion request, status and cancel Q3; sign-in and security Q1–Q2) were run at API level with the app's exact requests. There is no device.

## Failed tests

- None recorded.
- Not done:
  - device builds (iOS needs macOS or EAS; Android has no SDK or emulator on this PC);
  - a review submission;
  - a check of the privacy-policy link inside the app.

## Blocked integrations

- **Store submission: BLOCKED.** It is waiting for the owner's store accounts, the public web pages, a demo account and the legal review (below).
- **Not verified:**
  - **how reviewers treat employer-provisioned accounts** under Apple 5.1.1(v) and Google's account deletion policy (both official pages are silent);
  - the full CCI and NCLAT texts and the Supreme Court of India status;
  - the Ninth Circuit opinion;
  - Google's US fee rates;
  - Apple's EU terms;
  - about 14 % of the Apple guidelines page.

## Missing credentials

The owner must provide:
1. **Apple Developer Program** membership and App Store Connect access, plus a way to build iOS (macOS with Xcode, or EAS).
2. **A Google Play Console** developer account.
3. **Two public web pages** on the marketing site, readable without signing in:
   - **`/privacy`**, required in App Store Connect, the Play Console, and inside the app (Apple 5.1.1(i)). It must explain retention and deletion and how to request deletion.
   - **`/account-deletion`**: how an employee or owner deletes an account, what is kept and for how long. Linked from Play Data safety and from the privacy policy.
4. **A review demo account:** an employee login in a demo company, and the demo backend kept up during review (Apple 2.1(a)). Review note: "Accounts are provisioned by the customer organisation. The organisation purchases TimeSync directly from us on the web (Guideline 3.1.3(c) Enterprise Services). The app contains no purchasing."
5. **Store form answers:**
   - App Store "Sign-in required" and App Privacy (location, contact info, identifiers);
   - Play Data safety, including the data-deletion questions, App access credentials, the location permission declaration (including background location if used), and the target audience (adults, workplace).
6. **[LAWYER] decisions:**
   - the retention list and period for attendance, location-at-check-in and payroll records after a deletion request (wage, PF, ESI and tax record-keeping);
   - the DPDP Act 2023 split, with the employer as data fiduciary and TimeSync as processor;
   - whether deletion needs the employer's approval;
   - that no plan is marketed as consumer or single-user (Apple 3.1.3(c));
   - whether push notification wording is safe.

## External provider dependencies

- **Apple App Review Guidelines:** 3.1.1, 3.1.1(a), 3.1.3(c), 2.1(a), 5.1.1(i), 5.1.1(v), 5.1.2(i), 5.1.5. Also App Store Connect and EAS/Xcode builds.
- **Google Play:** the Payments policy (consumption-only), account deletion requirements, Data safety, the US programmes, and India user choice billing (not applicable, because we do not sell in the app).
- **These rules changed several times in 2025–2026.** Re-check them on the day of submission.

## Security concerns

- **Account deletion is the main compliance gap.**
  - Apple: "only offering to temporarily deactivate or disable an account is insufficient". The account must be deletable along with its personal data, with a stated time frame and a confirmation.
  - The current API records a request. The owner then deactivates the person and removes optional data by hand (password recovery report). COMPLETED has no automatic deletion or anonymisation step and states no period.
  - The research recommends deleting or anonymising login, devices, push tokens, photo and personal contact data within a stated period (for example 30 days), while keeping the records the law requires.
  - **The owner must decide before submission:**
    - **(a)** automatic anonymisation after N days, keeping only the legally required records; or
    - **(b)** keep it manual, with a stated period and a confirmation to the person.

    Either way, the [LAWYER] retention list comes first.
- **The owner's own deletion request** is started in the app with no phone, e-mail or chat step, as Apple requires. It then reaches TimeSync support by e-mail to every platform administrator. No platform-console list exists, so a missed e-mail means a missed request; the request itself stays recorded in the database.
- **Location:** check-in depends on location. Explain the purpose, ask for consent first, and keep the non-location parts working when location is denied (history, payslips, profile) (Apple 5.1.2(i), 5.1.5). **[LAWYER]/product**: not verified in the app.
- **Push notifications** must not carry payment calls to action.

## Remaining implementation work

1. **Owner decision:** automatic anonymisation after N days, or manual with a stated period. Then build it, after the [LAWYER] retention list.
2. **Run the apps on iOS and Android builds (EAS)** and test them on devices. No device testing has been done.
3. From the owner deletion path, add a direct link to the web company-closure page. That page must carry no billing calls to action, and outstanding invoices must not block the deletion request.
4. Publish `/privacy` and `/account-deletion`, and link the privacy policy inside the app.
5. Check the location consent and purpose strings, and that non-location features work when location is denied.
6. Optional owner-only neutral status text in the app ("Subscription: Active until …", "Billing is managed on the TimeSync web dashboard"), with no link, button, URL or amount. Not built. The mobile app is employee-focused.
7. Before submission, go through the checklist in the research report §7: grep the app, store metadata wording, demo account, App Privacy and Data safety answers.
8. Never add US-only link-outs without a [LAWYER] review.

## Source notes

- **The research is out of date on the deletion screen.** It says the mobile app has no account-deletion screens, because it read `bl-docs`. `delete-account.tsx` has since been added, and is now on `billing`. The recommendation is partly implemented (the request path), but the outcome the research recommends, actual deletion or anonymisation within a stated period, is not.
- **Owner status line.** The research describes a neutral status line for an owner signed in on mobile. The company billing UI notes say the app is the employee app with no owner screens, and nothing was built. That is consistent with "status optional".
