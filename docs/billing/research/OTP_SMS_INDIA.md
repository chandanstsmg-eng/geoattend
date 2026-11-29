# SMS OTP in India, email OTP, and OWASP/NIST OTP rules

Research for the auth agent (`lib/otp*.ts`, `lib/sms/**`, migration 050). This is research, not legal advice.
All sources were read on **2026-11-29** unless marked otherwise. "Secondary" marks a vendor page that reports
a TRAI rule; the TRAI primary PDF could not be machine-read (see "Could not verify").

---

## What the user must do / provide

1. **Register TimeSync's legal entity as a Principal Entity (PE) on one operator DLT portal** (Jio TrueConnect,
   Airtel, Vi "Vilpower", BSNL, Tata, Videocon/SmartPing). One registration gives a PE ID usable with all
   operators. You need PAN, GSTIN, and (for a company) CIN/TAN, plus a letter of authorisation. AWS lists PAN,
   TAN, GSTIN, CIN and the authorisation letter. The portal charges a fee. Vendors report about ₹5,000–₹5,900
   (+/- GST, one-time or yearly). **Confirm the fee on the portal before paying.**
2. **Register a header (sender ID).** Use 6 letters, e.g. `TMSYNC` (pick your own and check availability),
   in the **Service Implicit** category. Carriers show it with a 2-letter prefix and, under the 2025 TCCCPR
   amendment, a `-S` suffix (e.g. `VM-TMSYNC-S`).
3. **Register the content templates** below on DLT, in category *Service Implicit*. Add **no URL, APK link or
   call-back number** so you avoid CTA whitelisting. Send us the **DLT template ID** for each.
4. **Pick one SMS provider** (recommended: **MSG91**, see section 4). Create an account, complete its KYC, and
   link the DLT chain (PE → telemarketer). Map each DLT template ID in the provider's panel. Send us the
   credentials in section 6.
5. **Decide the policy points** in section 7. The defaults below are recommended.

Until all of this is done, SMS stays on `SMS_PROVIDER=log` (dev/test only). Production must use **email OTP
only**, with SMS disabled. The real adapter is **BLOCKED: missing credentials**.

---

## 1. TRAI DLT framework (TCCCPR 2018 and its amendments)

| Rule | What it means for us | Source |
|---|---|---|
| Domestic A2P SMS in India must come from a DLT-registered entity, header and template. The PE ID and Template ID are checked on every send | Every OTP SMS must carry our PE ID and the template ID, and the text must match the template | AWS: https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india.html ; https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india-specify-ids.html |
| The text must match the registered template **exactly**. AWS: "If you include additional character returns, spaces, punctuation, or mismatched sentence case, carriers will block your SMS messages." | Render the SMS from a constant string with the same punctuation and spacing. Only `{#var#}` slots vary | AWS specify-ids page (above) |
| Register one PE on one DLT portal. Entity and Template IDs are interchangeable across portals | One registration is enough | AWS: https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india-register.html |
| Telemarketer (TM) chain: the PE must create and approve a chain to the provider's telemarketer entities | The provider gives its TM IDs (AWS publishes its own, e.g. Karix `110200001000`, Sinch `1102502720000073897`) | AWS register page (above) |
| Template categories are Transactional (banks only), Service Implicit (e.g. "OTPs for logins"), Service Explicit (needs a consent template), and Promotional | Our OTP and security templates are **Service Implicit** | Infobip (secondary): https://www.infobip.com/docs/essentials/asia-registration/dlt-templates |
| DLT variable syntax is `{#var#}` (MSG91 maps it to its own `##name##`) | Code, minutes and app name go in variables | Infobip (above); MSG91: https://msg91.com/help/map-approved-dlt-template-id-with-respective-flow-id-on-msg91-panel |
| **CTA whitelisting (Direction of 20-08-2024; deadline extended to 1-10-2024 by Direction of 30-08-2024).** Operators block SMS with URLs, APK links or OTT links that are not pre-whitelisted on DLT. Call-back numbers had a separate, later deadline (reported as 31-10-2024) | Keep OTP templates **free of links and phone numbers**. A future template with a link (e.g. a payment reminder SMS) needs the domain whitelisted first. MSG91: "Any message containing non-whitelisted CTA will be REJECTED by Telecos", and whitelisting "is only needed if you're including any of the above" | TRAI Directions index: https://www.trai.gov.in/release-publication/directions (lists Direction_20082024 and Direction_30082024); MSG91 FAQ (secondary): https://msg91.com/help/cta-whitelisting-faqs ; Zoho (secondary) for the call-back date: https://help.zoho.com/portal/en/kb/campaigns/user-guide/sms-campaigns/articles/how-to-whitelist-urls-and-phone-numbers-in-the-dlt-portal-24-9-2024 |
| **Variable pre-tagging (Direction of 18-11-2025, TRAI press release no. 133/2025).** Each template variable must be tagged with its type (e.g. numeric, `#url#`, `#cbn#` call-back number, OTT/APK). Operators validate tagged values against the CTA whitelist within 30 days of the direction. Numeric variables must be digits only | Register the code variable as a **numeric** tag. Our 6-digit code fits. Do not put text in a numeric variable | TRAI press release page: https://trai.gov.in/notifications/press-release/trai-issues-direction-mandate-pre-tagging-variables-sms-content (body text not readable); tag details from search summaries of https://trai.gov.in/sites/default/files/2025-11/Directions_18112025_0.PDF (scanned image, **not machine-read**) |
| TCCCPR amendment 2025 (gazette 12-02-2025): header suffixes `-T`/`-S`/`-P`/`-G`. Templates are generally limited in how many variables they have (search results mention a 2023 limit of 2 variables, a 3rd "in exigency") | Use at most 2–3 variables per template | Search summary of https://www.trai.gov.in/sites/default/files/2025-02/Regulation_12022025.pdf and PR 11/2025 (both scanned, **not machine-read**). **Needs confirmation on the DLT portal** |

**Proposed DLT templates.** These are drafts. Submit the exact text and keep the code constant in sync.

| Key (`sendSms` template) | Text to register | Variables |
|---|---|---|
| `otp` | `{#var#} is your TimeSync verification code. It is valid for {#var#} minutes. Do not share it with anyone.` | code (numeric), minutes (numeric) |
| (optional) `otp_login` | `{#var#} is your TimeSync login code. Valid for {#var#} minutes. Never share it. If you did not try to sign in, change your password.` | same |

Optional Android auto-fill: Google's SMS Retriever API needs an 11-character app hash in the SMS. That hash
would be part of the **registered static text**, so each app signing key needs its own template.
**Not researched here.** It is a later enhancement.

## 2. International route (no DLT): do not rely on it

Twilio says India can also be reached over the International (ILDO) gateway without DLT, but "Sender IDs are
overwritten with a random short number". It also says messages "bypass India's Do-Not-Disturb (DND)
database". AWS: "the default route to India is via ILDO routes", and "To qualify for the local route price,
you must comply with India specific regulations." Sources: https://www.twilio.com/en-us/guidelines/in/sms ;
https://aws.amazon.com/end-user-messaging/pricing/ . We send from an Indian business to Indian employees, so
use the registered domestic route. The ILDO route is a fallback at best, with an unbranded sender and higher
price. **Ask a lawyer** whether sending OTP traffic from an Indian entity over ILDO is acceptable.

## 3. Providers: API shape

### MSG91 (recommended)
- **Send via Flow** (we generate and verify the code ourselves, which fits `otp_challenges`):
  `POST https://control.msg91.com/api/v5/flow/`, headers `authkey: <MSG91_AUTHKEY>`, `Content-Type: application/json`.
  Body: `{"flow_id": "<flow/template id>", "sender": "<HEADER>", "recipients": [{"mobiles": "919XXXXXXXXX", "VAR1": "483920", "VAR2": "5"}]}`.
  Variable names must match the flow. Source: https://control.msg91.com/apidoc/textsms/send-sms-flow.php .
  Secondary sources say newer accounts name the field `template_id` instead of `flow_id`. **Confirm against the
  account's panel or a sandbox call.**
- The DLT template ID is mapped to the flow in the MSG91 panel. Source: https://msg91.com/help/map-approved-dlt-template-id-with-respective-flow-id-on-msg91-panel
- MSG91 also has a SendOTP API (`POST /api/v5/otp`, verify `GET /api/v5/otp/verify`, resend). There MSG91 can
  generate and verify the code itself. The index page https://docs.msg91.com/otp lists them, but the
  parameter pages could not be fetched. **Do not use it.** It would move code generation, expiry and attempt
  counting outside our audited `otp_challenges` design.
- Secondary (withone.ai summary): a new authkey has **IP whitelisting on by default**, so Vercel egress IPs
  vary. Disable it or use a fixed egress. Some errors return HTTP 200 with an error body, so parse the body.
- **Price:** ₹0.25/SMS at 5,000 down to ₹0.16 at 9.6 lakh, "+18% GST". A "₹0.13" custom price is offered via
  sales. Source: https://msg91.com/pricing/sms . At 5,000 SMS that is ₹1,250 + GST.

### Twilio (Programmable Messaging or Verify)
- Verify start: `POST https://verify.twilio.com/v2/Services/{ServiceSid}/Verifications`, params `To` (E.164),
  `Channel=sms` (or `email`, `whatsapp`, `call`). Optional `CustomCode` (4–10 chars). Check:
  `POST .../Services/{ServiceSid}/VerificationCheck` with `To` or `VerificationSid` plus `Code`. Status is one of `pending`,
  `approved`, `canceled`, `max_attempts_reached`, `deleted`, `failed`, `expired`. A verification expires
  "after 10 minutes". Sources: https://www.twilio.com/docs/verify/api/verification ; https://www.twilio.com/docs/verify/api/verification-check
- India: "Completion of company and Sender ID registration within the mobile operators' DLT portal is necessary
  before submitting a registration request to Twilio". Domestic alphanumeric provisioning takes 10 business days.
  Source: https://www.twilio.com/en-us/guidelines/in/sms . Twilio error 30018 suggests Verify "will
  automatically take care of all applicable registrations". **Not confirmed for India.** Twilio's India
  sender-ID support article returned 403.
- **Price:** Verify costs "$0.05 per successful verification" plus channel fees (https://www.twilio.com/en-us/verify/pricing).
  An SMS to India costs **US$0.0832 per segment** list price (https://www.twilio.com/en-us/sms/pricing/in). That is
  far more than MSG91.

### AWS End User Messaging SMS (formerly Pinpoint SMS; SNS SMS sits on top of it)
- `SendTextMessage` (pinpoint-sms-voice-v2) with `DestinationPhoneNumber`, `OriginationIdentity` (sender ID),
  `MessageBody`, `MessageType=TRANSACTIONAL`, and for India **`EntityId`** (PE ID) and **`TemplateId`** (DLT
  template ID). Sources: https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india-specify-ids.html ;
  API reference https://docs.aws.amazon.com/pinpoint/latest/apireference_smsvoicev2/API_SendTextMessage.html (linked, not fetched).
- India: "Registration required. You must use a pre-registered alphabetic Sender ID. Additional registration steps are
  required" (https://docs.aws.amazon.com/sms-voice/latest/userguide/phone-numbers-sms-by-country.html). An AWS
  India sender-ID request is also needed. Chain approval is required with Karix and Sinch.
- SNS `Publish` attribute names `AWS.MM.SMS.EntityId` / `AWS.MM.SMS.TemplateId` **could not be verified**. The
  SNS doc page returned no body. Use the End User Messaging API instead.
- **Price:** not shown on the page (calculator/CSV only), https://aws.amazon.com/end-user-messaging/pricing/ . **Unverified.**

### Gupshup (Enterprise SMS)
- `GET https://enterprise.smsgupshup.com/GatewayAPI/rest?method=SendMessage&send_to=…&msg=…&msg_type=TEXT&userid=…&password=…&auth_scheme=plain&v=1.1&format=json`,
  plus `principalEntityId` (DLT PE ID). You give Gupshup the PE ID, header, `dltTemplateId`, template type and
  content. Parameters can be AES-256 encrypted. Sources: https://docs.gupshup.io/docs/getting-started-with-sms-api ;
  https://docs.gupshup.io/docs/send-message-to-single-number (from search summaries). Whether
  `dltTemplateId` is sent per request is **not confirmed**. The password is a query-string parameter, so you
  must make sure it never reaches logs.
- **Price:** not published. Ask sales.

## 4. Recommendation

**MSG91 Flow API**, with our own code generation and verification.
- It has the lowest published India price (₹0.16–0.25 + GST vs US$0.0832 at Twilio).
- It is an Indian DLT-native provider with panel-side template mapping.
- The API is simple: JSON plus an `authkey` header.
- We keep full control of expiry, attempts, rate limits and audit, as DESIGN.md requires.

Use AWS End User Messaging as a second adapter if we need redundancy. Use Twilio only if we later need
non-India numbers. Do **not** use any provider's hosted "SendOTP/Verify" code generation. It would split the
security logic and break the `otp_challenges` single source of truth.

## 5. `sendSms` mapping (DESIGN.md: `sendSms({ to, template: 'otp', data })`)

- `to`: E.164 `+91XXXXXXXXXX`. MSG91 wants `91XXXXXXXXXX` without `+`. Validate as an Indian mobile (10 digits
  starting 6–9) before sending.
- `data`: `{ code, minutes }`. The adapter renders the registered template verbatim, so the text matches DLT.
- Return `providerMessageId`: MSG91 returns a request id. Never log `data.code` or the full message body. Log
  only the template key, a destination hash and the provider id.
- `log` provider: refuse when `NODE_ENV=production`, as DESIGN.md says.

## 6. Credentials / env vars we will need

| Env var | Provider | Notes |
|---|---|---|
| `SMS_PROVIDER` | all | `log` (dev/test) · `msg91` · `aws` · `twilio` · `gupshup` |
| `DLT_ENTITY_ID` | all | PE ID from the DLT portal (19 digits typical) |
| `DLT_SENDER_ID` | all | Registered header, e.g. `TMSYNC` |
| `DLT_TEMPLATE_OTP` | all | DLT template ID for the `otp` template |
| `MSG91_AUTHKEY` | msg91 | Secret. Turn off authkey IP-whitelisting or allow our egress |
| `MSG91_FLOW_OTP` | msg91 | Flow/template id in MSG91 mapped to `DLT_TEMPLATE_OTP` |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | aws | IAM user limited to `sms-voice:SendTextMessage` (use ap-south-1) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY`, `TWILIO_API_SECRET`, `TWILIO_MESSAGING_SERVICE_SID` | twilio | Only if chosen |
| `GUPSHUP_USERID`, `GUPSHUP_PASSWORD` | gupshup | Only if chosen |
| `OTP_SECRET`, `OTP_TTL_SEC`, `OTP_RESEND_COOLDOWN_SEC` | auth | Already in DESIGN.md |

No real-money or production keys go in the repo. Set them only in the deployment environment.

## 7. OTP rules: OWASP / NIST compared with DESIGN.md defaults

| Topic | Guidance (source) | DESIGN.md default | Verdict |
|---|---|---|---|
| Length / entropy | NIST SP 800-63B-4 §3.1.3.2: OOB secrets "at least six decimal digits". OWASP ASVS 5.0 **6.5.4 (L2)**: OOB codes need "a minimum of 20 bits of entropy". OWASP MFA CS: "Consider 8-digit or longer codes where usability allows". OWASP Forgot-Password CS: PINs "between 6 and 12 digits" | 6 digits, `crypto.randomInt` | Meets NIST. **6 digits = log2(10^6) ≈ 19.93 bits, just under ASVS 5.0's 20 bits.** Recommend keeping 6 for SMS (DLT numeric tag, usability) and documenting the deviation with the compensating rate limits. Or use 7–8 digits for email OTP and password reset. Decision for the user/security owner |
| Expiry | NIST §3.1.3.2: invalid "unless completed within 10 minutes". ASVS 5.0 6.5.5: OOB "maximum lifetime of 10 minutes". NIST §4.2: recovery codes by SMS ≤10 min, by email ≤24 h | 5 min (`OTP_TTL_SEC`) | OK (stricter). Optionally 10 min for email |
| Single use | NIST: "accept a given authentication secret as valid only once". ASVS 6.5.1 "only successfully usable once" | `consumed_at` | OK. Consume atomically (`UPDATE … WHERE consumed_at IS NULL RETURNING`) |
| Bound to request | ASVS 6.6.2: bound to "the original authentication request" | `purpose` + destination + supersede | OK. Also bind to `user_id`/session where known |
| Attempts / brute force | NIST §3.2.2: ≤100 consecutive failures per authenticator. **NIST §3.1.3.2: "Generating a new authentication secret SHALL NOT reset the failed authentication count."** ASVS 6.6.3: rate limiting. OWASP Forgot-Password CS: rate-limit per account. Don't lock accounts as a response to forgotten-password attacks | 5 per challenge, new code supersedes | Per-challenge cap is fine. **Add a cumulative failed-OTP counter per destination/account across challenges** (e.g. 10 in 1 h → block OTP for that destination for 1 h), so resending does not reset guessing. Do not lock the password itself |
| Resend / cost abuse | OWASP MFA CS: SMS "may cost money to send"… "protect against attackers requesting a large number of messages" | 60 s cooldown + limits per destination/account/device/IP | OK. Also add a **daily cap per destination** (e.g. 5 SMS/day) and a global SMS budget alarm (SMS pumping) |
| Enumeration / timing | OWASP Authentication & Forgot-Password CS: consistent message and consistent response time for existent/non-existent accounts | generic answers | OK. Also equalise timing (send asynchronously, or do the same work in both branches) |
| Storage | OWASP Forgot-Password CS: store securely. Generate with a CSPRNG | HMAC-SHA256 hash, `randomInt` | OK. Constant-time compare |
| SMS as a factor | NIST §3.1.3.3: PSTN/SMS is **restricted**. You must offer a non-restricted alternative, give notice of the risks, and have a migration plan (§3.2.9). Consider SIM-swap/porting signals. OWASP MFA CS: "Do not use SMS for high-value or PII-handling applications". ASVS 6.6.1: SMS only after the number is validated, and never at L3 | SMS + email channels | Allowed for verification and convenience login, **but** keep email or password+OTP as the alternative. Do not let SMS alone reset a password **and** take over an owner account that controls payroll PII and billing. Require email confirmation for owner-account recovery and for sensitive changes. Changing the phone number counts as binding a new authenticator (NIST), so require re-auth plus an OTP to the old channel |
| Email OTP | ASVS 5.0 V6.6: "Unsafe out-of-band authentication mechanisms such as e-mail and VOIP are not permitted" (as an MFA factor). ASVS 6.3.6 (L3): email not used as an authentication factor. OWASP MFA CS: email security "relies entirely on the security of the email account" | `EMAIL_VERIFY`, `PASSWORD_RESET`, `LOGIN` via email | Email OTP is fine for **verifying an address** and for **password reset** (OWASP Forgot-Password CS pattern). As a second factor ("login OTP") it is weak MFA. Call it "email verification code", not "2-factor", and plan TOTP later |

Email OTP best practice (same sources plus DESIGN.md):
- Send from the transactional domain with SPF, DKIM and DMARC aligned (see `EMAIL_DELIVERABILITY.md`).
- Put the code in the body, and in the subject only if you accept that lock-screen previews show it.
  Recommended: no code in the subject.
- Say who requested it, the expiry, and "ignore if this wasn't you".
- No links in a code email. A reset link, if used, is a single-use token with the same rules.
- Never store the rendered `otp` email (DESIGN.md: metadata only).
- Exclude OTP mail from open/click tracking, because trackers rewrite links and leak data to the provider.
- After verification, OWASP Forgot-Password CS says to "Create a limited session from that PIN that only
  permits the user to reset their password".

## 8. Could not verify / needs review

- **TRAI primary texts were all scanned images with no text layer** and could not be read:
  Directions 20-08-2024, 30-08-2024, 18-11-2025, PR 133/2025, Regulation 12-02-2025. Their content above comes
  from search-result summaries and vendor pages (MSG91, Zoho, Infobip, AWS). The exact tag list, variable
  limits, deadlines and the call-back-number date need checking on the DLT portal, or by a lawyer or telecom
  consultant. TRAI PR 60/2024 and 67/2024 URLs returned 404.
- A Regulation dated 18-09-2026 is listed by TRAI and may amend TCCCPR again. It was too large to fetch
  (>10 MB). **Have it reviewed before go-live.**
- DLT registration fee: only vendor-reported (~₹5,000–₹5,900). It is unclear whether this includes GST or
  whether it is yearly.
- MSG91 v5 SendOTP parameters and the `flow_id` vs `template_id` naming: the official docs pages did not
  render. AWS India SMS price, Gupshup price and Gupshup per-request DLT fields: not published or not readable.
- Whether Twilio Verify registers DLT on our behalf for India: not confirmed.
- SNS attribute names `AWS.MM.SMS.EntityId` / `AWS.MM.SMS.TemplateId`: not verified (page body empty).
