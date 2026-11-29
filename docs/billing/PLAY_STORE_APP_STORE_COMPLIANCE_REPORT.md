# Play Store / App Store compliance report: subscriptions, billing status and links

Scope: TimeSync mobile apps (Android + iOS, Expo, `apps/mobile`) used by **employees** of a customer company,
plus owners/admins who mostly use the **web dashboard** (`apps/admin`). The **organisation** buys the
subscription on the web (Razorpay, see `research/PAYMENT_GATEWAY_RESEARCH.md`). This report says what the
store rules allow for (a) paying in the app, (b) showing billing status in the app, (c) linking from the app to
web checkout, and gives a recommended flow per platform and region.

All sources were read on **2026-11-29** unless stated otherwise. Quotes are verbatim from the fetched page.
This is a research summary, **not legal advice**. Items marked **[LAWYER]** need review by counsel before
store submission.

Current state checked in this repository (branch `bl-docs`, `apps/mobile/src`): the mobile app has **no**
sign-up, purchase, pricing, billing or account-deletion screens. Accounts are created by the employer on the
web dashboard. This is the compliant baseline; the recommendations below are mostly about keeping it that way.

---

## What the user must do / provide

1. **Decide and keep the rule: no purchasing, prices, plan upgrades or "pay now" in the mobile apps, in every
   region.** That keeps both apps outside Apple In-App Purchase and Google Play Billing with no entitlement
   programmes, no store commissions and no store server notifications.
2. **Publish two public web pages** (on the marketing site, no login needed to read):
   - `/privacy` (privacy policy, required in App Store Connect, Play Console and inside the app);
   - `/account-deletion` (how an employee or owner deletes an account, what is kept and for how long).
3. **Provide a review demo account** (an employee login in a demo company, plus a short note that accounts are
   created by the employer and the organisation is billed outside the app). Apple 2.1 requires this.
4. **Answer the store forms** with the wording in section 7 (App Store "Sign-in required", App Privacy, Play
   Data safety incl. the data-deletion questions, Play "App access" credentials).
5. **[LAWYER]** confirm: retention periods for attendance/payroll data after an employee asks for deletion
   (Indian labour, PF/ESI and tax record-keeping, and the DPDP Act 2023 role split where the employer is the
   data fiduciary and we are the processor); and whether any plan we sell could be seen as a "consumer, single
   user" sale under Apple 3.1.3(c).
6. Only if you later want a "Subscribe" or "Pay" button in the US iOS/Android apps: tell us first. The US
   rules are in active litigation (section 3.3) and that option is **not** part of the recommended v1.

---

## 1. Summary of the recommendation

| Question | iOS (Apple) | Android (Google Play) |
|---|---|---|
| (a) Buy/pay inside the app | **No.** Not needed under 3.1.3(c) Enterprise Services if the app only gives access to what the organisation bought outside the app. Selling inside would require IAP. | **No.** Run the app as "consumption-only" (allowed by Google). Selling inside would require Play Billing (or user choice billing in India / US programmes). |
| (b) Show billing status | **Yes, neutral status only** to the owner role (e.g. "Plan active until 31 Mar 2027", "Payment overdue: manage billing on the web dashboard") with **no price, no button, no link** outside the US. Employees see only "Your organisation's account needs attention, contact your administrator" when read-only. | Same. Google allows linking to "administrative information" (account management) only if it does not lead to a payment method; safest is text-only. |
| (c) Link to web checkout | **Outside the US: no** (3.1.3: "cannot, within the app, encourage users to use a purchasing method other than in-app purchase"). **US storefront: allowed by the current guideline text** but not recommended for v1. | **Outside the US: no** ("apps may not lead users to a payment method other than Google Play's billing system", unless enrolled in a programme). **US: allowed via the external content links programme, with reporting and service fees from 1 Oct 2026**; not recommended for v1. |
| Store server notifications needed? | **No** (no IAP). | **No** (no Play Billing, no RTDN). Entitlement comes from our own API (`subscriptions.status`). |
| Account deletion in app | Strictly required when the app "supports account creation"; ours does not. **Recommended anyway:** an in-app "Delete my account" request path + the web page. | Required when the app lets users create an account in the app; ours does not. **Recommended anyway** + the web link in the Data safety form. |

---

## 2. Apple App Store rules (read 2026-11-29)

Source for all quotes in this section unless noted: **App Review Guidelines**,
https://developer.apple.com/app-store/review/guidelines/ (no "last updated" date shown on the page; the
Apple developer news page lists an update of **16 Oct 2026** that changed 3.1.1(a), see 2.4).

### 2.1 3.1.1 In-App Purchase

> "If you want to unlock features or functionality within your app, (by way of example: subscriptions, in-game
> currencies, game levels, access to premium content, or unlocking a full version), you must use in-app
> purchase. Apps may not use their own mechanisms to unlock content or functionality, such as license keys,
> augmented reality markers, QR codes, cryptocurrencies and cryptocurrency wallets, etc."

Effect for us: the default rule would capture a subscription sold in the app. We rely on the exception in
3.1.3(c) below, which only covers *access* to what the organisation already bought.

### 2.2 3.1.3 Other Purchase Methods and 3.1.3(c) Enterprise Services

> "The following apps may use purchase methods other than in-app purchase. Apps in this section cannot, within
> the app, encourage users to use a purchasing method other than in-app purchase, except for apps on the
> United States storefront and as set forth in 3.1.1(a) and 3.1.3(a). Developers can send communications
> outside of the app to their user base about purchasing methods other than in-app purchase."

> **3.1.3(c) Enterprise Services:** "If your app is only sold directly by you to organizations or groups for
> their employees or students (for example professional databases and classroom management tools), you may
> allow enterprise users to access previously-purchased content or subscriptions. Consumer, single user, or
> family sales must use in-app purchase."

Effect for us:
- TimeSync is sold to companies for their employees: this is the 3.1.3(c) case. The app may let employees use
  what their employer bought on the web.
- "Consumer, single user" sales are excluded. **[LAWYER]/product:** keep plans clearly organisational (a
  company profile, an owner plus employees), and do not market a plan to individuals for personal use.
- Outside the US the app must not *encourage* web purchase: no "Upgrade", "Buy", "Renew", "Pay now", prices,
  or links to pricing/checkout, including in a WebView.
- Communications **outside** the app (email reminders, invoice emails, web dashboard banners) may tell the
  owner to pay on the web. Our reminder emails (`payment_reminder`, `payment_overdue`) are fine.

### 2.3 Reader apps and multiplatform rules (why they are not our basis)

> **3.1.3(a) "Reader" Apps:** "Apps may allow a user to access previously purchased content or content
> subscriptions (specifically: magazines, newspapers, books, audio, music, and video). ... Reader app
> developers may apply for the External Link Account Entitlement to provide an informational link in their app
> to a web site ... This entitlement is not required for developers to include buttons, external links, or
> other calls to action in their United States storefront apps."

> **3.1.3(b) Multiplatform Services:** "Apps that operate across multiple platforms may allow users to access
> content, subscriptions, or features they have acquired in your app on other platforms or your web site ...
> provided those items are also available as in-app purchases within the app."

Effect for us: TimeSync is not a reader app (the list of content types is closed), so the External Link Account
Entitlement does not apply. 3.1.3(b) would require offering the same items as IAP too, which we do not want.
**Our basis is 3.1.3(c) only.**

### 2.4 Links to other purchase methods, and the US storefront changes (2025-2026)

> **3.1.1(a) Link to Other Purchase Methods:** "Developers may apply for entitlements to provide a link in
> their app to a permitted destination in order to purchase digital content or services. These entitlements
> are not required for developers to include buttons, external links, or other calls to action in their United
> States storefront apps. ... In all other storefronts, except for the United States storefront, where this
> prohibition does not apply, apps and their metadata may not include buttons, external links, or other calls
> to action that direct customers to purchasing mechanisms other than in-app purchase."

Note the words **"and their metadata"**: the store listing (description, screenshots) outside the US must not
say "buy at timesync…" either. Saying "Requires an organisation account set up by your employer" is fine.

Background (dates from search results and secondary reports; court documents were not fetched in full):
- 30 Apr 2025: the US District Court (N.D. Cal., Epic v. Apple) held Apple in contempt and enjoined its
  anti-steering restrictions and the commission on US link-outs. Apple changed 3.1.1, 3.1.1(a), 3.1.3 and
  3.1.3(a) on **1 May 2025** to exempt the US storefront (MacRumors,
  https://www.macrumors.com/2025/05/01/apple-updates-u-s-app-review-guidelines-epic/ ; 9to5Mac,
  https://9to5mac.com/2025/05/01/apple-app-store-guidelines-external-links/ ; read 2026-11-29 via search
  summary).
- 11 Dec 2025: the Ninth Circuit affirmed the contempt finding but vacated the total ban on a commission for
  linked-out purchases and remanded (opinion: https://cases.justia.com/federal/appellate-courts/ca9/25-2935/25-2935-2025-12-11.pdf ,
  not read in full; summary from Fenwick, https://www.fenwick.com/insights/publications/ninth-circuit-largely-upholds-ruling-in-epic-v-apple ,
  via search, read 2026-11-29).
- 30 Jun 2026: the US Supreme Court granted certiorari in Apple's challenge, No. 25-1311 (IPWatchdog,
  https://ipwatchdog.com/2026/06/30/high-court-grants-cert-in-apples-challenge-to-ninth-circuit-contempt-ruling-in-app-store-dispute/ ,
  read 2026-11-29). Merits briefs were filed in Sept 2026 (supremecourt.gov docket, seen in search results).
  **No decision was found as of 2026-11-29.**
- Apple developer news (https://developer.apple.com/news/ , read 2026-11-29): 16 Oct 2026 guideline update
  consolidated the music-streaming entitlement into the StoreKit External Purchase Link entitlement bullet; an
  18 Aug 2026 item concerns EU business terms. These do not change our recommendation.

Effect for us: a US-only "Manage billing on the web" button is permitted by today's guideline text, but the
commission question is open (the Ninth Circuit allowed Apple to seek a cost-based commission) and the
Supreme Court case may change the rules again. Because our buyers are organisations who already use the web
dashboard, **the benefit is small and the risk is a moving target. Do not ship it in v1.** **[LAWYER]** before
ever enabling it.

### 2.5 EU (Apple)

The EU (Digital Markets Act) terms let developers use alternative payment or link-out under separate business
terms; the Apple news page lists an 18 Aug 2026 update to those terms. I did not read the EU terms in full and
**do not rely on them**. With no in-app purchase and no link-outs, the EU app is the same as the India app.

### 2.6 Other Apple guidelines that affect submission

- **2.1(a)**: "include demo account info (and turn on your back-end service!) if your app includes a login."
  Before You Submit: "provide either an active demo account or fully-featured demo mode".
- **5.1.1(i)**: "All apps must include a link to their privacy policy in the App Store Connect metadata field
  and within the app in an easily accessible manner." The policy must "Explain its data retention/deletion
  policies and describe how a user can revoke consent and/or request deletion of the user's data."
- **5.1.5 Location Services**: "Ensure that you notify and obtain consent before collecting, transmitting, or
  using location data. If your app uses Location Services, be sure to explain the purpose in your app".
- **5.1.2(i)**: "Your app may not require users to enable system functionalities (such as push notifications,
  location services, tracking) in order to access functionality ..." **[LAWYER]/product:** our attendance
  check-in depends on location; the app should explain why and keep non-location parts (history, payslips,
  profile) usable when location is denied.

---

## 3. Google Play rules (read 2026-11-29)

### 3.1 Payments policy

Source: **Payments – Play Console Help**, https://support.google.com/googleplay/android-developer/answer/9858738?hl=en
(no effective date shown).

- Section 2: apps that require or accept payment for in-app features must use Play billing "unless Section 3, 8,
  or 9 applies". The examples explicitly include cloud software and services such as "data storage services,
  business productivity software, and financial management software". **There is no B2B/enterprise
  exemption in the policy text.** A Google FAQ (Google India blog, 29 Sep 2020,
  https://blog.google/intl/en-in/products/platforms/answering-your-faqs-about-google-play/) says: "Business or
  consumer apps, and verticals like music or email are all treated the same on Google Play."
- Section 4 (steering): "apps may not lead users to a payment method other than Google Play's billing system."
  This covers store listings, in-app promotions, webviews, buttons and sign-up flows (per the page).
- Sections 8 and 9: alternative billing inside the app, or leading users outside the app, only for developers
  "serving users in eligible countries/regions" who enrol in the relevant programme.

### 3.2 Consumption-only apps (our basis)

Source: **Understanding Google Play's Payments policy**, https://support.google.com/googleplay/android-developer/answer/10281818?hl=en

- "Yes. Google Play allows any app to be consumption-only, even if it is part of a paid service."
  Consumption-only means no product or service can be purchased from within the app.
- Developers may refer users to "administrative information" such as an account management page, as long as
  that page does not eventually lead to a prohibited alternative payment method.
- "Yes. Outside of your app, you are free to communicate with your users about alternative purchase options."

Effect for us: the TimeSync Android app is consumption-only. It must not sell, show prices or link to any web
page that leads to checkout. Linking to an "account management" page that eventually reaches the billing page
on the web dashboard **would** lead to a payment method, so **do not link to the dashboard billing area**.

### 3.3 United States (Google)

Source: **An update regarding Google Play's policies for developers serving users in the US**,
https://support.google.com/googleplay/android-developer/answer/15582165?hl=en

- For "apps on mobile and tablet form factors when serving users in the United States", Google will not
  require Play Billing or prohibit links to transactions; developers may link users to external content or offer
  alternative billing "by complying with" the Payments policy and the external content links / alternative
  billing programmes (as launched 9 Dec 2025).
- Notice of 22 Jul 2026: enrolled developers must report transactions and successful downloads and pay the
  relevant service fees **starting 1 Oct 2026**; an update of 21 Oct 2026 gives external-content-links developers
  until **1 Feb 2027** to report and pay. **The page does not state the fee rates.**

Effect for us: possible, but needs programme enrolment, reporting and fees. Not worth it for v1.

### 3.4 India: user choice billing and the CCI decisions

Source: **Understanding user choice billing on Google Play**,
https://support.google.com/googleplay/android-developer/answer/13821247?hl=en

- India has a user choice billing programme for "Gaming & non-gaming mobile or tablet apps with users in
  India": an alternative billing system **alongside** Play Billing, with the Play service fee "Reduced by 4% for
  transactions where users pay with an alternative billing system". Alternative billing APIs available for India
  as of 14 Nov 2023.
- User choice billing is only relevant if we **sell inside the app**. We do not, so it does not apply.

CCI / courts (from news reports found by search on 2026-11-29; the CCI order and NCLAT judgment PDFs were not
fetched):
- 25 Oct 2022: the Competition Commission of India (Play Store billing case) imposed a penalty of
  ₹936.44 crore and directed Google not to restrict developers from using third-party billing/payment
  processing for in-app purchases and not to discriminate against such apps (e.g. The Print,
  https://theprint.in/economy/cci-slaps-rs-936-44-cr-penalty-on-google-over-play-store-policies/1181988 ;
  Fone Arena, https://www.fonearena.com/blog/377325/google-fined-rs-936-44-crore-by-cci.html).
- Mar 2025: NCLAT partly upheld the finding of abuse and cut the penalty to ₹216.69 crore, setting aside some
  directions (Inc42, https://inc42.com/buzz/nclat-cuts-ccis-penalty-on-google-in-play-store-case-to-inr-216-cr/ ;
  LiveLaw, https://www.livelaw.in/ibc-cases/google-abused-its-dominant-position-restrictive-app-store-billing-policy-for-developers-didnt-deny-market-access-nclat-upholds-ccis-decision-287915).
- 2025: Google and the CCI both appealed to the Supreme Court of India (Bar & Bench, Moneylife via search).
  **No Supreme Court decision was found as of 2026-11-29.**

Effect for us: none of this *requires* us to change anything. It is the reason India has user choice billing.
Google's current Payments policy (no in-app steering outside programmes) is what Play reviewers enforce in
India today. Our consumption-only design is compliant regardless of how the appeals end.

---

## 4. Recommended purchase flow per platform and region

### 4.1 India (first launch) — iOS and Android identical

1. **Purchase happens only on the web.** The owner signs up and pays on the web dashboard (Razorpay
   Checkout / Payment Link). Reminder and invoice emails link to the web dashboard (allowed: communication
   outside the app).
2. **The owner creates employees** on the web dashboard; employees get credentials or an invite by email/SMS,
   then download the app and **sign in**. The app has no sign-up.
3. **App entitlement comes from our API**: on sign-in and on app foreground, the app reads the company
   standing (`subscriptions.status` → `lib/company.ts` standing). No store receipts.
4. **Status shown in the app**:
   - Employee: nothing about billing. When the company is read-only, attendance still records (DESIGN.md
     rule); if an action is blocked, show "Your organisation's TimeSync account needs attention. Please contact
     your administrator." No price, no link.
   - Owner/admin signed in on mobile (if allowed): a neutral line such as "Subscription: Active until 31 Mar
     2027" or "Payment overdue since 3 Dec 2026. Billing is managed on the TimeSync web dashboard." **Plain
     text, not a link, no button, no URL, no amount.**
5. **No billing WebView** in the app, and no "open dashboard" deep link that lands on billing pages.

### 4.2 United States

Same as India for v1. Optional later (**[LAWYER]** first, and re-check the Supreme Court case No. 25-1311 and
Google's US fee terms): a "Manage billing on the web" link for the owner role only, US storefront/US users only.
On Android that requires the external content links programme and fee reporting from 1 Oct 2026.

### 4.3 EU / EEA and rest of world

Same as India. Do not use Apple's EU alternative terms or Google's EEA programmes; we do not need them.

### 4.4 Must NOT be shown in the apps (all regions in v1, and in store metadata outside the US)

- Prices, plan names with prices, discounts, "per employee" rates, trial countdowns with a buy prompt.
- Buttons or links: Buy, Subscribe, Upgrade, Renew, Pay now, Pay invoice, Add payment method, Choose plan.
- URLs or QR codes to the pricing page, checkout, Razorpay Payment Links, invoices or the billing section of the
  dashboard; WebViews that can navigate there; push notifications from the app that say "pay now" with a link.
  (Payment reminder **emails** are fine; mobile **push** notifications are part of the app experience — keep them
  free of payment calls to action. **[LAWYER]** if unsure.)
- Store listing text such as "Subscribe at timesync…" or "Cheaper on our website".
- Invoice PDFs inside the app (they carry amounts and payment instructions). Payslips for employees are fine —
  they are payroll content, not our billing.
- A sign-up/"create company" flow in the app (it would turn the app into a sales channel and bring the
  account-creation deletion rule into play).

---

## 5. Account deletion when accounts are created by the employer

### 5.1 Apple 5.1.1(v)

> "If your app supports account creation, you must also offer account deletion within the app."
(App Review Guidelines, read 2026-11-29)

Source: **Offering account deletion in your app**,
https://developer.apple.com/support/offering-account-deletion-in-your-app/ (read 2026-11-29):
- "Apps submitted to the App Store that support account creation must also let people initiate deletion of their
  account within the app."
- "Offer to delete the entire account record, along with associated personal data. ... only offering to
  temporarily deactivate or disable an account is insufficient."
- "If people need to visit a website to finish deleting their account, include a link directly to the page on your
  website where they can complete the process."
- "If your process for account deletion is manual or otherwise takes a reasonable amount of time to complete,
  this is acceptable. Inform the person how long it will take to delete the account and provide a confirmation
  when the deletion is complete."
- "Apps not operating in highly regulated industries should not require people to make a phone call, send an
  email, use a chat support flow, or go through other support flows."
- "If local laws or regulations require you to maintain some data, let people know."
- The page **does not address** accounts created by an organisation/employer.

### 5.2 Google Play

Source: **Understanding Google Play's app account deletion requirements**,
https://support.google.com/googleplay/android-developer/answer/13327111?hl=en (read 2026-11-29):
- Applies "If your app allows users to create an account from within your app": then an in-app path **and** "a
  web link resource where users can request app account deletion and associated data deletion".
- "you must also delete the user data associated with that app account"; data may be retained "for legitimate
  reasons such as security, fraud prevention or regulatory compliance", and you "must clearly inform users".
- "Permanently private and enterprise device management apps are exempt". All developers must still answer the
  Data safety form's data-deletion questions.
- The page **does not address** employer-created accounts.

### 5.3 Analysis and recommendation

Strictly, neither store's trigger is met (our apps do not let users create accounts). Both pages are silent on
employer-provisioned accounts, so reviewers' interpretation is unknown (**not verified**). The cheap, safe path:

1. **In the app (employee and owner): Settings → "Delete my account"** with a short explanation and a
   confirmation step. It creates a deletion request on our API (no email/phone support flow required).
2. **What happens**: the employee's login, devices, push tokens, profile photo and personal contact data are
   deleted (or irreversibly anonymised) within a stated period (e.g. 30 days); the employer admin is notified
   and the person is removed from active rosters. **Attendance, location-at-check-in and payroll records that the
   employer must keep by law are retained under the employer's control**, and the app says so.
   **[LAWYER]**: the exact retention list and period (Indian wage/PF/ESI/tax record-keeping; DPDP Act 2023
   — employer as data fiduciary, TimeSync as data processor) and whether deletion must be approved by the employer.
3. **Owner account**: deleting the owner means closing the company. In the app, show the request button plus a
   **direct link to the web page where the owner completes company closure** (Apple explicitly allows a direct
   link for this). This page must not contain billing calls to action. Outstanding invoices are a separate
   matter and must not block the deletion request (avoid "unnecessarily difficult").
4. **Public web page** `/account-deletion` describing the same, linked in Play Data safety and the privacy policy.
5. No auto-renewable IAP exists, so Apple's "billing will continue through Apple" warning is not needed.

---

## 6. Entitlement sync: are store server notifications needed?

**No.** App Store Server Notifications and Google Play Real-time Developer Notifications only report
purchases made through IAP / Play Billing. We make none. Entitlement is the company's subscription standing in
our database, changed by verified Razorpay payments (`applyVerifiedPayment`) and the overdue jobs; the apps
read it from our API. Revisit only if a future version sells inside the app (then IAP/Play Billing, their server
notifications and a reconciliation of two billing sources become necessary).

---

## 7. Checklist before store submission

App content
- [ ] No price, plan purchase, upgrade, renew, pay, add-card or checkout UI anywhere in the app (grep the app for
      `₹`, `price`, `upgrade`, `subscribe`, `pay`, `razorpay`, `checkout`, `pricing`).
- [ ] No URL, QR code or WebView that reaches pricing, checkout, payment links, invoices or dashboard billing.
- [ ] Billing status (if shown) is plain text for owners only; employees see only "contact your administrator".
- [ ] Read-only company still lets employees sign in and record attendance (DESIGN.md), with a neutral message.
- [ ] Push notification texts contain no payment calls to action.
- [ ] No in-app sign-up / create-company flow.
- [ ] In-app "Delete my account" path works for employee and owner; owner path links directly to the web closure page.
- [ ] Privacy policy link inside the app (Apple 5.1.1(i)).
- [ ] Location purpose strings explain attendance use; consent asked before collecting; non-location features still work when denied.

Store metadata
- [ ] Description says "For organisations using TimeSync. Your employer creates your account." No web prices
      or "buy on our website" outside the US (Apple 3.1.1(a) covers metadata; Google section 4 covers store listings).
- [ ] App Store Connect: privacy policy URL, App Privacy answers (location, contact info, identifiers), sign-in
      required, demo account (employee in the demo company) + review note: "Accounts are provisioned by the
      customer organisation. The organisation purchases TimeSync directly from us on the web (Guideline
      3.1.3(c) Enterprise Services). The app contains no purchasing."
- [ ] Play Console: App access credentials, Data safety (incl. data deletion questions and the `/account-deletion`
      URL), location permission declaration for background location if used, target audience = adults/workplace.
- [ ] Demo backend is up during review (Apple 2.1(a)).

Legal / ops
- [ ] **[LAWYER]** retention list for deleted employees; DPDP processor terms with customers.
- [ ] **[LAWYER]** confirm no plan is marketed as consumer/single-user (Apple 3.1.3(c)).
- [ ] Re-check Apple guidelines, Google Payments policy and US pages on the day of submission (they changed
      several times in 2025-2026).

---

## 8. Could not verify

- Full text of the CCI order (25 Oct 2022), the NCLAT judgment (Mar 2025) and current Supreme Court of India
  status: only news reports were read.
- Ninth Circuit opinion and Supreme Court (US) No. 25-1311: only summaries; no merits decision found.
- Google's US service fee rates (not stated on the fetched page).
- Apple EU alternative business terms (not read).
- How reviewers treat employer-provisioned accounts for the account-deletion rules (both official pages are silent).
- The remaining ~14% of the Apple guidelines page was not loaded, but every section quoted above was returned verbatim.
