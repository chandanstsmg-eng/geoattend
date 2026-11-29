# TimeSync billing, payments, sign-in codes and e-mail — summary for the owner

29 Nov 2026. This page covers the new work (phases 16–25). The detailed reports are next to this file.

## In one sentence

All the software is built and passes its tests on our machines. **None of the outside services (Razorpay payments, SMS
codes, e-mail sending) has been connected yet**, because we have no accounts or keys for them. Nothing has been charged,
sent or published.

## What is ready (built and tested here)

- **Plans and subscriptions.** In the super-admin console you can create plans, assign them to companies (discounts need a reason), extend, renew, suspend and cancel. An annual ₹24,000 plan paid monthly becomes 12 payments of ₹2,000.
- **Super-admin dashboard.** Companies, users, MRR, ARR, payments received, outstanding and overdue amounts, renewals and failed payments.
- **Invoices.**
  - Numbered without gaps (`TS/2627/000001`) and never changed after issue; corrections are credit notes.
  - PDFs are produced.
  - GST (CGST+SGST or IGST) is added only once your GSTIN is entered. Until then they say "Invoice", with no GST.
- **Automatic billing.** Every hour the system issues invoices, sends reminders (7, 3 and 1 days before, on the day, and 1, 3 and 7 days after, each only once) and marks unpaid instalments overdue. After the grace period the company dashboard becomes view-only: data is kept and employees can still mark attendance. Paying restores everything at once.
- **Company billing page.** Amounts, schedule, invoices, receipts, a "Pay now" button, bank transfer details and a payment-due banner.
- **Bank transfers and refunds** can be recorded by the super admin.
- **Sign-in security.**
  - E-mail code at sign-up.
  - An optional sign-in code for admins or for everyone.
  - Password reset by e-mail code, by link, or by verified mobile.
  - Changing e-mail or mobile, "sign out of all devices", and account-deletion requests.
- **E-mail system.** 17 e-mail designs, a delivery log, retries, and bounce handling.
- **Mobile apps.** They contain no prices or payment buttons, which keeps them within Apple and Google rules.

## What is blocked, and exactly what we need from you

| To switch on | What you must provide |
|---|---|
| **Online payments (Razorpay)** | A Razorpay account in **Test mode**:<br>• test API keys: Key Id `rzp_test_…` and Key Secret<br>• a webhook to `https://<our API address>/api/v1/payments/webhooks/razorpay` with a secret you choose (16 or more random characters, different from the key secret), for these events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `payment_link.paid`, `refund.processed`, `refund.failed`<br><br>Later, for real money: Razorpay KYC (business PAN, signatory PAN, GST certificate, bank account) and website pages: Contact, Pricing, Terms, Privacy, Refund policy. |
| **SMS sign-in and reset codes** | • **DLT registration**: your company as a Principal Entity (PAN, GSTIN, CIN/TAN, authorisation letter; about ₹5,000–5,900, confirm on the portal)<br>• a 6-letter sender name, e.g. `TMSYNC`<br>• this exact message template under "Service Implicit": `{#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.`<br>• then an **MSG91** account linked to DLT, and send us the auth key, the template/flow id and the sender id |
| **E-mail sending** | • A sending domain, e.g. `mail.<your domain>`, and someone with **DNS access**<br>• **Amazon SES** (Mumbai region) with production access, plus IAM keys and a bounce notification topic; or SMTP login details instead<br>• DNS records: **SPF, DKIM (3 records from SES), DMARC** and a bounce MAIL FROM<br>• mailboxes for support replies and DMARC reports |
| **GST invoices** | • Your **legal name, trade name, registered address, GSTIN, PAN, state**, support e-mail and phone, and bank details<br>• **Your CA must confirm**: the SAC code and GST rate (likely 998315 at 18 %, not set by us), invoicing per monthly instalment, rounding, credit-note rules, whether turnover has ever passed ₹5 crore (then e-invoicing must be built), and whether GST registration is already required |
| **Play Store / App Store** | • Apple Developer and Google Play Console accounts<br>• public **/privacy** and **/account-deletion** pages<br>• a demo employee login for reviewers<br>• a **lawyer's** view on what employee data must be kept after a deletion request (PF, ESI, tax, DPDP Act)<br>• the apps must keep showing no prices or payment links |

Two items also need your decision:
- **Account deletion.** Today the app only *records* a deletion request. Apple expects the account and its personal data to be actually deleted within a stated time. Tell us, after the lawyer's review, what to delete and when.
- **Automatic monthly debit** (UPI Autopay / e-mandate) is **not** in this version. Every instalment is paid by the owner or by bank transfer. Tell us if you want automatic debit added later.

## What needs your approval before it happens

1. **Production credentials:** live Razorpay keys, live MSG91 and SES, set only on the live servers.
2. **Real charges:** taking any real customer money, including test payments with live keys.
3. **Deployment:** pushing this code and deploying it to the live site, API and database (Vercel and Neon).
4. **The first live tax invoice:** only after your CA has signed off the items above.
5. **Store submission** of the mobile apps.

## Still being checked

The joined-up "everything together" tests are still running (report 9). The sign-in code work is also not yet combined
with the billing work. We will update report 9 with the results.

## The detailed reports

1. [OTP authentication](OTP_AUTHENTICATION_REPORT.md)
2. [Password recovery](PASSWORD_RECOVERY_REPORT.md)
3. [Payment gateway (Razorpay)](PAYMENT_GATEWAY_REPORT.md)
4. [Subscription management](SUBSCRIPTION_MANAGEMENT_REPORT.md)
5. [Automated billing](AUTOMATED_BILLING_REPORT.md)
6. [Invoices and GST](INVOICE_AND_GST_REPORT.md)
7. [E-mail delivery](EMAIL_DELIVERY_REPORT.md)
8. [Play Store / App Store compliance](PLAY_STORE_APP_STORE_COMPLIANCE_REPORT.md)
9. [End-to-end tests](BILLING_END_TO_END_TEST_REPORT.md) (results pending)
