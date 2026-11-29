# TimeSync billing, payments, sign-in codes and e-mail — summary for the owner

29 Nov 2026. This page covers the new work (phases 16–25). The detailed reports are next to this file.

## In one sentence

All the software is built, combined into one version, and has passed its tests, including 116 billing checks and 81
sign-in checks run end to end. **None of the outside services (Razorpay payments, SMS codes, e-mail sending) has been
connected yet**, because we have no accounts or keys for them. Nothing has been charged, sent or published.

## What is ready (built and tested here)

- **Plans and subscriptions.** In the super-admin console you can create plans, assign them (discounts need a reason), extend, renew, suspend and cancel.
  - An annual ₹24,000 plan paid monthly becomes 12 payments of ₹2,000.
  - Renewing a lapsed subscription keeps it view-only until the renewal invoice is paid.
- **Super-admin dashboard.** Companies, users, MRR, ARR, payments, outstanding and overdue amounts, renewals and failed payments. The figures were checked against the database.
- **Invoices.** Numbered without gaps (`TS/2627/000001`), PDFs, never changed after issue; corrections are credit notes. GST is added only once your GSTIN is entered.
- **Automatic billing.**
  - Invoices are issued and reminders sent (7, 3 and 1 days before, on the day, and after), each only once.
  - After the grace period the dashboard becomes view-only. Data is kept and employees can still mark attendance.
  - Paying restores everything at once.
- **Company billing page.** A "Pay now" button, bank transfer details and a payment banner.
- **Bank transfers and refunds** can be recorded by the super admin. The same bank reference cannot be used twice anywhere.
- **Sign-in security.**
  - An e-mail code at sign-up, and an optional sign-in code for admins or everyone.
  - Password reset by e-mail code, by link, or by mobile code.
  - Changing e-mail or mobile, "sign out of all devices", and deletion requests.
- **E-mail system.** 17 designs, a delivery log, retries, and bounce handling. One serious bug was found and fixed during testing: **no billing e-mail was being sent at all.** All billing e-mails are now produced.
- **Mobile apps.** They contain no prices or payment buttons, which keeps them within Apple and Google rules.

## What is blocked, and exactly what we need from you

| To switch on | What you must provide |
|---|---|
| **Online payments (Razorpay)** | A Razorpay account in **Test mode**:<br>• test API keys: Key Id `rzp_test_…` and Key Secret<br>• a webhook to `https://<our API address>/api/v1/payments/webhooks/razorpay` with a secret you choose (16 or more random characters, different from the key secret), for these events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`, `refund.failed`<br><br>The dashboard must also be built with `PAYMENT_GATEWAY=razorpay`.<br><br>Later, for real money: Razorpay KYC (business PAN, signatory PAN, GST certificate, bank account) and website pages: Contact, Pricing, Terms, Privacy, Refund policy. |
| **SMS sign-in and reset codes** | • **DLT registration**: your company as a Principal Entity (PAN, GSTIN, CIN/TAN, authorisation letter; about ₹5,000–5,900, confirm on the portal)<br>• a 6-letter sender name, e.g. `TMSYNC`<br>• this exact template under "Service Implicit": `{#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.`<br>• then an **MSG91** account linked to DLT, and send us the auth key, the template/flow id and the sender id |
| **E-mail sending (needed before the next live deploy)** | • A sending domain, e.g. `mail.<your domain>`, and someone with **DNS access**<br>• **Amazon SES** (Mumbai region) with production access, IAM keys and a bounce notification topic; or SMTP login details instead<br>• DNS records: **SPF, DKIM (3 records from SES), DMARC** and a bounce MAIL FROM<br>• mailboxes for support replies and DMARC reports<br><br>**The live server will now refuse to start without an e-mail provider.** |
| **GST invoices** | • Your **legal name, trade name, registered address, GSTIN, PAN, state**, support e-mail and phone, and bank details<br>• **Your CA must confirm**: the SAC code and GST rate (likely 998315 at 18 %, not set by us), invoicing per monthly instalment, rounding, credit-note rules, whether turnover has ever passed ₹5 crore (then e-invoicing must be built), and whether GST registration is already required |
| **Play Store / App Store** | • Apple Developer and Google Play Console accounts, and a Mac or EAS for iOS builds<br>• public **/privacy** and **/account-deletion** pages<br>• a demo employee login for reviewers<br>• a **lawyer's** view on what employee data must be kept after a deletion request (PF, ESI, tax, DPDP Act)<br>• the apps have **not yet been tested on real phones** |

## Decisions we need from you

1. **Account deletion (before the store submission).** Today a deletion request is only *recorded*, and nothing is deleted automatically. Apple expects real deletion within a stated time. Choose one:
   - **(a)** personal data is anonymised automatically after N days, keeping what the law requires; or
   - **(b)** keep it manual, with a stated period and a confirmation to the person.
2. **Automatic monthly debit** (UPI Autopay / e-mandate) is **not** in this version. Tell us if you want it added later.
3. **Two known limits of the sign-in codes.** These are acceptable trade-offs, but you should know them:
   - People sharing one office internet connection can block each other's codes for an hour by entering wrong codes. The e-mail reset link still works.
   - Someone can use up a person's 5 reset codes per hour. For an account with only a mobile number, that means waiting an hour.

## What needs your approval before it happens

1. **Production credentials:** live Razorpay keys, live MSG91 and SES, set only on the live servers.
2. **Real charges:** taking any real customer money.
3. **Deployment:** pushing this code and deploying it to the live site, API and database (Vercel and Neon). The live API needs the e-mail settings first.
4. **The first live tax invoice:** only after your CA has signed off.
5. **Store submission** of the mobile apps.

## Still open on our side

- A test against each provider's sandbox, as soon as you provide the keys.
- Rotation of the Razorpay webhook secret (not built yet).
- Device testing of the apps.
- A retention period for stored e-mail history.

## The detailed reports

1. [OTP authentication](OTP_AUTHENTICATION_REPORT.md)
2. [Password recovery](PASSWORD_RECOVERY_REPORT.md)
3. [Payment gateway (Razorpay)](PAYMENT_GATEWAY_REPORT.md)
4. [Subscription management](SUBSCRIPTION_MANAGEMENT_REPORT.md)
5. [Automated billing](AUTOMATED_BILLING_REPORT.md)
6. [Invoices and GST](INVOICE_AND_GST_REPORT.md)
7. [E-mail delivery](EMAIL_DELIVERY_REPORT.md)
8. [Play Store / App Store compliance](PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md)
9. [End-to-end tests](BILLING_END_TO_END_TEST_REPORT.md)
