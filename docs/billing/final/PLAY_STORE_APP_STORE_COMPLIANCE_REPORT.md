# Play Store / App Store compliance — final report (phase 25)

Date: 29 Nov 2026. Research: `bl-docs:docs/billing/PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md`, merged into `billing`
(c1bb853). Related: `COMPANY_BILLING_UI_NOTES.md` › Mobile, `AUTH_UI_NOTES.md` (in-app deletion request, `bl-auth`),
`PASSWORD_RECOVERY_REPORT.md`. **This is a research summary, not legal advice. Items marked [LAWYER] need counsel.**
All store pages were read on 29 Nov 2026.

**Status:**
- The research and the product decision are done.
- **The apps have NOT been submitted to or reviewed by Apple or Google.**
- How reviewers treat employer-provisioned accounts is **not verified**.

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
- **In-app account deletion request** (`bl-auth`, `apps/mobile/src/app/(app)/delete-account.tsx`): request, status and cancel. The research recommends it even though neither store strictly requires it, since our apps do not create accounts. **It is not yet merged into `billing`.**
- **Payment reminder and invoice e-mails link to the web.** Communication outside the app is allowed by both stores.

## Tests run and results

- **No store tests exist; this phase is research only.** No app build was submitted, and there was no TestFlight or Play internal testing track.
- **Desk check by the reports editor (29 Nov 2026).** I grepped `apps/mobile/src` on `billing` and `bl-auth` for `razorpay|checkout|pricing|upgrade|subscribe|₹|price|pay now|/billing`, as checklist §7 suggests:
  - **No billing, Razorpay, pricing, upgrade or pay-now UI was found.**
  - The hits are payroll content (loan request amounts, payslip and EMI lines, which are allowed), attendance "checkOut", and an internal store `subscribe` function.
  - This is a text search, not a review of the running app.
- **Mobile auth tests:** `npm test` in apps/mobile gave 83 / 83 on `bl-auth`, including the deletion-request screen's shared logic. The app has not been run on a device.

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
  - This must be decided **[LAWYER]** and built before submission.
- **The owner's own deletion request** must not require a support flow (Apple: no phone, e-mail or chat support flows outside regulated industries). Today it relies on "TimeSync support via the platform", and that platform screen is not built.
- **Location:** check-in depends on location. Explain the purpose, ask for consent first, and keep the non-location parts working when location is denied (history, payslips, profile) (Apple 5.1.2(i), 5.1.5). **[LAWYER]/product**: not verified in the app.
- **Push notifications** must not carry payment calls to action.

## Remaining implementation work

1. Merge `bl-auth` (the in-app deletion request) into `billing`.
2. Add the automatic deletion or anonymisation outcome and the stated period, after the [LAWYER] retention list.
3. From the owner deletion path, add a direct link to the web company-closure page. That page must carry no billing calls to action, and outstanding invoices must not block the deletion request.
4. Publish `/privacy` and `/account-deletion`, and link the privacy policy inside the app.
5. Check the location consent and purpose strings, and that non-location features work when location is denied.
6. Optional owner-only neutral status text in the app ("Subscription: Active until …", "Billing is managed on the TimeSync web dashboard"), with no link, button, URL or amount. Not built. The mobile app is employee-focused.
7. Before submission, go through the checklist in the research report §7: grep the app, store metadata wording, demo account, App Privacy and Data safety answers.
8. Never add US-only link-outs without a [LAWYER] review.

## Source notes

- **The research is out of date on the deletion screen.** It says the mobile app has no account-deletion screens, because it read `bl-docs`. `bl-auth` has since added `delete-account.tsx`. The recommendation is partly implemented (the request path), but the outcome the research recommends, actual deletion or anonymisation within a stated period, is not.
- **Owner status line.** The research describes a neutral status line for an owner signed in on mobile. The company billing UI notes say the app is the employee app with no owner screens, and nothing was built. That is consistent with "status optional".
