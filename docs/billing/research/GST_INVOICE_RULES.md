# GST invoice rules for TimeSync subscription invoices

Research note for billing-core (invoice PDFs, `invoices`, `invoice_sequences`, `payment_receipts`) and
platform-ui (seller profile). **This is not tax advice.** Items marked **[CA]** must be confirmed by the
user's chartered accountant before the first live invoice is issued.

All sources were read on **2026-11-29**. Where a page could not be fetched, that is stated.

Abbreviations: CGST Act = Central Goods and Services Tax Act, 2017. IGST Act = Integrated GST Act, 2017.
Rules = CGST Rules, 2017. AATO = aggregate annual turnover. IRN = Invoice Reference Number. IRP = Invoice Registration Portal.

---

## What the user must do / provide

1. **Confirm GST registration.** Provide the seller **legal name, trade name (if any), registered address,
   GSTIN, state name and state code, and PAN**. These go in `platform_settings.billing`. Until a GSTIN is
   configured, TimeSync **must not** charge or show GST (section 32, below).
2. **CA confirms the SAC code and rate** for "TimeSync subscription (GPS attendance + payroll SaaS)". Candidates
   are listed in §6. We will not pick one. `billing_plans.sac_code` stays empty until the CA chooses.
3. **CA confirms the invoice timing model** for annual plans paid in monthly instalments: one tax invoice per
   instalment on or before its due date (continuous supply, section 31(5)(a)), or one invoice for the full term.
   This decides whether `invoices` are created per instalment (current DESIGN.md) or per subscription. See §4.
4. **Tell us your AATO band.** Has the business's aggregate turnover exceeded ₹5 crore in **any** financial
   year since 2017-18? If so, e-invoicing (IRN + QR) is mandatory for B2B invoices, and we need an IRP/GSP
   integration that is **not built yet**. See §8.
5. **Approve the invoice number format** (§3). Our proposal: `TS/2627/000001` for tax invoices and
   `TSCN/2627/00001` for credit notes. Both are under 16 characters.
6. **Choose how amounts are rounded** on the invoice (§9). Our default is tax computed to the paisa per
   tax head. Approve it or give your CA's preferred rule.
7. **Provide signatory details** only if invoices will also be printed or signed manually. Electronic invoices
   do not need a signature (rule 46 proviso).

---

## 1. When a tax invoice is required (section 31, rule 47)

| Rule | What it says | Source |
|---|---|---|
| s.31(2) | A registered person supplying taxable **services** must issue a tax invoice "before or after the provision of service but within a prescribed period", showing description, value and tax charged, plus other prescribed particulars. | CBIC, CGST Act s.31: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section31_v1.00.html (read 2026-11-29) |
| Rule 47 | For services, the invoice must be issued **within 30 days from the date of supply** of the service. Banks and insurers get 45 days, which does not apply to us. | https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule47_v1.00.html (read 2026-11-29) |
| s.31(5) | **Continuous supply of services**: (a) if the due date of payment is ascertainable from the contract, issue the invoice **on or before the due date of payment**; (b) if it is not, issue it before or when payment is received; (c) if payment is tied to an event, issue it on or before the event is completed. | s.31 URL above |
| s.2(33) | "Continuous supply of services" means a service provided, or agreed to be provided, continuously or on a recurrent basis under a contract **for more than three months** with periodic payment obligations. | CGST Act s.2: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter1/section2_v1.00.html (read 2026-11-29) |
| s.31(6) | If the service stops under the contract before completion, the invoice is issued when supply stops, for the part supplied. | s.31 URL above |
| s.31(3)(d) | On **receipt of an advance payment**, the registered person must issue a **receipt voucher** (rule 50). | s.31 URL above |
| s.31(3)(e) | If an advance was received, a receipt voucher issued, and no supply is then made and no invoice issued, a **refund voucher** may be issued (rule 51). | s.31 URL above |
| s.31(3)(c) | A registered person supplying **exempt** services, or paying tax under the composition scheme (s.10), issues a **bill of supply** (rule 49) instead of a tax invoice. | s.31 URL above |
| s.13(2) | Time of supply of services is the **earliest** of: invoice date (if issued in time) or date of receipt of payment; or date of provision of service (if the invoice is late); or the date the recipient books it. Date of receipt of payment is the earlier of the date it is entered in the supplier's books and the date it is credited to the bank. | CGST Act s.13: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter4/section13_v1.00.html (read 2026-11-29) |

**What this means for TimeSync [CA]:**

- An annual subscription with monthly instalments (DESIGN.md: `ANNUAL_MONTHLY_INSTALMENTS`) appears to be a
  continuous supply: a contract of more than 3 months with periodic payments. Under s.31(5)(a), each
  instalment's invoice is then due **on or before that instalment's due date**. The current design creates the
  invoice per instalment, ahead of the due date, so that payment reminders can attach it. That fits the rule.
- **Issuing a tax invoice creates the GST liability whether or not the customer pays** (s.13(2)(a)). If a
  company never pays an instalment that was already invoiced, the tax stays payable. The only way to reduce it
  is a credit note within the s.34 time limit (§5), and only if the recipient has reversed any input tax
  credit it took. **[CA]** The CA must decide whether TimeSync issues the tax invoice at the due date, or
  sends a non-tax "payment request / proforma" first and issues the tax invoice only when payment arrives.
  That second option is allowed only within the s.31(5) and rule 47 limits.
- If a company **pays before a tax invoice exists** (for example, prepaying next year), GST law treats that
  as an advance. A **receipt voucher** (rule 50) is then required, and GST is payable on the advance.
  Simplest rule for the code: **always issue the tax invoice first, then take payment against it.** The
  payments agent must not accept a payment that has no invoice behind it.

---

## 2. Mandatory contents of a tax invoice (rule 46)

Source: CBIC, CGST Rules rule 46 (current consolidated text with amendments up to Notification 20/2024-CT):
https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html
(read 2026-11-29). WebFetch was refused with a certificate error, so the page was fetched with curl and read in full.

Rule 46 requires these particulars ("Subject to rule 54, a tax invoice referred to in section 31 shall be issued by the registered person containing ..."):

| Clause | Particular | Applies to TimeSync? |
|---|---|---|
| (a) | Name, address and **GSTIN of the supplier** | Yes |
| (b) | **Consecutive serial number, max 16 characters**, one or multiple series, letters, numerals, hyphen `-` and slash `/` only, **unique for a financial year** | Yes, see §3 |
| (c) | Date of issue | Yes |
| (d) | Name, address and **GSTIN or UIN of the recipient, if registered** | Yes, for B2B buyers with a GSTIN |
| (e) | For an **unregistered** recipient and taxable value **₹50,000 or more**: name, address, address of delivery, **name of State and its code** | Yes, for buyers without a GSTIN |
| (f) | Same details for an unregistered recipient below ₹50,000 **if the recipient asks**. Proviso: for online information and database access or retrieval (OIDAR) services to an unregistered recipient, whatever the value, the invoice must carry the **name of the recipient's State**, which is treated as the address on record | Yes (see the OIDAR note below) |
| (g) | HSN code for goods or services, i.e. the **SAC** for services. The number of digits is set by notification (§6) | Yes |
| (h) | Description of goods or services | Yes |
| (i) | Quantity and unit (UQC), **for goods** | No (services). Optional "1 subscription" or seats |
| (j) | Total value of supply | Yes |
| (k) | **Taxable value** after discount or abatement, if any | Yes. Show the discount before the taxable value |
| (l) | **Rate of tax**: central tax, State tax, integrated tax, UT tax, cess | Yes, per tax head |
| (m) | **Amount of tax** per head (CGST/SGST/IGST/UTGST/cess) | Yes |
| (n) | **Place of supply with the name of the State**, for inter-State supplies | Yes. Show it always (recommended) |
| (o) | Address of delivery, if different from the place of supply | Not applicable (services) |
| (p) | **Whether tax is payable on reverse charge** | Yes. Print "Tax payable on reverse charge: No" |
| (q) | Signature or digital signature of the supplier or authorised representative | **Not required for an electronic invoice** issued under the IT Act, 2000 (proviso inserted by Notification 74/2018-CT) |
| (r) | **QR code with embedded IRN**, if the invoice is issued under rule 48(4) (e-invoicing) | Only if e-invoicing applies (§8) |
| (s) | If AATO in any year since 2017-18 exceeded the e-invoice threshold but the invoice is legitimately not an e-invoice, a set **declaration** ("I/We hereby declare that though our aggregate turnover ... we are not required to prepare an invoice in terms of the provisions of the said sub-rule.") | Only for exempted classes. Unlikely for us **[CA]** |

Other provisos in the same rule:

- **Export of services** must carry the endorsement "SUPPLY MEANT FOR EXPORT/SUPPLY TO SEZ UNIT OR SEZ
  DEVELOPER FOR AUTHORISED OPERATIONS ON PAYMENT OF INTEGRATED TAX" or "... UNDER BOND OR LETTER OF UNDERTAKING
  WITHOUT PAYMENT OF INTEGRATED TAX", and show the recipient's name and address, the delivery address and the
  country of destination. This applies only if we bill foreign or SEZ customers. **[CA]** before doing so.
- The Government may require a **dynamic QR code** on tax invoices by notification (proviso inserted by Notification 31/2019-CT).
  That notification targets B2C invoices of large taxpayers. Not verified for our case. **[CA]**

**OIDAR note [CA]:** IGST Act s.2(17) defines "online information and database access or retrieval services"
as services whose delivery is mediated by IT over the internet, and which cannot be supplied without IT. It
includes "(ii) providing cloud services" and "(iv) providing data or information ... in electronic form
through a computer network". Source: IGST Act s.2,
https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_IGST_Act/active/chapteri/section2_v1.00.html
(read 2026-11-29). TimeSync may fall within OIDAR. In practice this matters for:

- the rule 46(f) proviso (State name for every unregistered buyer), and
- cross-border supplies.

For B2B supplies inside India, the normal rules in this document apply. The CA should confirm the classification.

### Rule 48: manner of issue (services)

Source: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule48_v1.00.html (read 2026-11-29)

- 48(2): for services, the invoice is prepared **in duplicate**, marked "ORIGINAL FOR RECIPIENT" and
  "DUPLICATE FOR SUPPLIER". Our PDF should print **"ORIGINAL FOR RECIPIENT"**. The stored copy is the supplier copy.
  48(6) says (1)–(2) do not apply to e-invoices prepared under 48(4).
- 48(3): invoice serial numbers issued in a tax period are reported in **GSTR-1** (and GSTR-1A).
  Our sequences must be exportable for that, covering the document series summary.
- 48(4)/(5): if a registered person is notified for e-invoicing, an invoice issued any other way
  **"shall not be treated as an invoice"**.

### Rule 46 does not list a document title

Rule 46 does not require the words "Tax Invoice". Rule 53 requires "Revised Invoice" on revised invoices, and
rule 53(1A)(b) requires the **nature of the document** on credit and debit notes. Titling the document
**"Tax Invoice"** is standard practice and recommended. It must be used **only** when the seller is GST-registered (§10).

---

## 3. Invoice numbering

**Rule (rules 46(b), 49(b), 50(b), 51(b), 52(b), 53(1A)(c), all identical wording):**

> "a consecutive serial number not exceeding sixteen characters, in one or multiple series, containing
> alphabets or numerals or special characters - hyphen or dash and slash symbolised as "-" and "/"
> respectively, and any combination thereof, unique for a financial year"

Sources: rule 46 URL above, plus rules 49–53 at
`https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule{49..53}_v1.00.html` (read 2026-11-29).

Implementation rules for `invoice_sequences`:

| Requirement | Implementation |
|---|---|
| ≤ 16 characters total | Validate at sequence creation. Refuse any format that can exceed 16 characters at its maximum counter. |
| Allowed characters: A–Z, a–z, 0–9, `-`, `/` | Validate with the regex `^[A-Za-z0-9/-]{1,16}$`. No spaces, `_`, `#` or `.`. |
| Consecutive | Gap-free allocation inside the issuing transaction (already in DESIGN.md). A failed transaction must not consume a number. |
| Unique for a financial year (1 April – 31 March) | Sequence keyed by (FY, kind). Reset per FY. Include the FY in the prefix so numbers stay unique across years. |
| One or multiple series allowed | Separate series per document kind: tax invoice, credit note, receipt voucher, refund voucher. |
| Never reuse or renumber | Issued numbers are immutable. A VOID invoice keeps its number. Cancellation is done with a credit note, or as the CA advises (§5). |

**Proposed formats (user to approve):**

| Kind | Format | Example | Length |
|---|---|---|---|
| Tax invoice | `TS/<yy><yy+1>/<6 digits>` | `TS/2627/000123` | 14 |
| Credit note | `TSCN/<yy><yy+1>/<5 digits>` | `TSCN/2627/00012` | 15 |
| Receipt voucher (only if advances are taken) | `TSRV/<yy><yy+1>/<5 digits>` | `TSRV/2627/00001` | 15 |

Note that `TS/2026-27/000123` would be **17 characters, which breaks the limit**.

**Payment receipts are not GST documents.** The `payment_receipts` in DESIGN.md acknowledge payment against
an invoice that already exists. They are not "receipt vouchers" under rule 50. Rule 50 vouchers are only for
**advances received before an invoice is issued**. Title them "Payment Receipt", and keep them in their own
series so they never share the tax-invoice series.

---

## 4. CGST + SGST vs IGST: place of supply for B2B services (IGST Act s.12)

Source: IGST Act s.12,
https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_IGST_Act/active/chapterv/section12_v1.00.html
(read 2026-11-29). The first attempt at a different URL path returned "Request Rejected". The correct path above worked.

- s.12(1) applies when **both supplier and recipient are located in India**.
- s.12(2) is the general rule, used unless one of the specific cases in s.12(3)–(14) applies:
  - **(a) supplied to a registered person: place of supply = the location of that person.**
  - (b) supplied to an unregistered person: (i) the recipient's location **where the address on record exists**;
    (ii) otherwise, the location of the supplier.
- s.12(3)–(14) cover specific services: immovable property, hotels, events, transport and others. None
  obviously applies to a SaaS subscription. **[CA]** to confirm that the general rule s.12(2) applies.

Tax heads (the standard reading of IGST Act ss.7–8; the IGST s.7/s.8 pages could not be fetched, see §12):

| Supplier state vs place of supply | Tax |
|---|---|
| Same State (intra-State) | **CGST + SGST**, each half of the rate (UTGST instead of SGST for a Union Territory without a legislature) **[CA]** |
| Different State (inter-State) | **IGST** at the full rate |
| Recipient outside India (export) | IGST s.13 applies, not s.12. Export rules apply. **[CA]** before any foreign customer is billed. |

**Implementation:**

- Place of supply = `company_billing_profiles.state_code` when the buyer has a GSTIN. By convention, the first
  2 digits of a GSTIN are the State code. Validate that `gstin[0:2] == state_code`, and record the place of
  supply on the invoice as "<State name> (<code>)".
- An unregistered buyer with an address on record uses its `state_code`. With no address, the supplier's
  State applies (s.12(2)(b)(ii)). Require a billing state for every company so this never happens.
- Intra-State when `seller.state_code == place_of_supply`. Otherwise inter-State.
- Store and print **the rate and amount for each tax head**: CGST x% ₹…, SGST x% ₹… or IGST y% ₹…
  (rule 46(l),(m)). `gst_rate_bp` is the total rate. CGST and SGST are each half.

---

## 5. Credit notes (CGST Act s.34, rule 53(1A))

**s.34(1)**: if the taxable value or tax on one or more tax invoices is found to **exceed** what is payable,
or the services are found to be **deficient**, or a discount under s.15(3)(b) is given, the supplier **may**
issue "one or more credit notes for supplies made in a financial year". The s.15(3)(b) discount wording was
inserted w.e.f. 01.11.2026 by s.154 of the Finance Act, 2026, as stated on the CBIC page.

**s.34(2) time limit**: the credit note must be declared in the return for the month in which it was issued,
and **not later than 30 November following the end of the FY of the supply, or the date of filing the
annual return, whichever is earlier**. Proviso (substituted w.e.f. 01.10.2025): **no reduction in output tax
is allowed** unless the input tax credit attributable to the credit note has been **reversed by the recipient**,
where the recipient is registered.

**s.34(3)–(4)**: if the value or tax was **understated**, the supplier must issue a **debit note**. A
"debit note" includes a supplementary invoice.

Source: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section34_v1.00.html (read 2026-11-29)

**Rule 53(1A): contents of a credit or debit note**

Source: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule53_v1.00.html (read 2026-11-29)

| Clause | Particular |
|---|---|
| (a) | Supplier name, address, GSTIN |
| (b) | **Nature of the document** ("Credit Note") |
| (c) | Consecutive serial number, ≤16 characters, same character rules, unique per FY |
| (d) | Date of issue |
| (e) | Recipient name, address, GSTIN or UIN if registered |
| (f) | For an unregistered recipient: name, address, delivery address, State name and code |
| (g) | **Serial number(s) and date(s) of the original tax invoice(s)** |
| (h) | Value of taxable supply, rate of tax, and **amount of tax credited** to the recipient |
| (i) | Signature or digital signature (rule 54 and the IT Act proviso make it unnecessary for electronic documents **[CA]**) |

**Implementation (maps to `applyRefund`):**

- `invoices.kind = CREDIT_NOTE`, `related_invoice_id` set. The PDF prints the original number **and date**.
- The credit note **splits the credited amount into taxable value plus the same tax heads and rates** as the
  original invoice. It never mixes IGST with CGST/SGST from a different place of supply.
- A refund of the whole invoice gets a credit note for the full amount. A partial refund gets a credit
  note for the proportional taxable value and tax. **[CA]** confirms the proration method.
- Block or warn on credit notes issued after the s.34(2) deadline for the original invoice's FY. A late refund
  is still paid to the customer, but GST cannot be reduced. Flag it for the CA instead of issuing a GST credit note.
- If e-invoicing applies, credit notes also need an IRN (§8).

**Revised invoices (rule 53(1))** carry "Revised Invoice" prominently. They are only for the window between the
effective date of registration and the issue of the certificate (s.31(3)(a), rule 53(2)). They are **not** a
way to correct a normal invoice. Our corrections use credit notes, as DESIGN.md already says.

---

## 6. GST rate and SAC code for SaaS **[CA, all of it]**

### SAC codes that plausibly fit

These come from the official Scheme of Classification of Services (the annexure to Notification 11/2017-CT(Rate)):
https://gstcouncil.gov.in/sites/default/files/2024-05/notification11-cgst-annexure.pdf (read 2026-11-29).
Explanatory notes: https://gstcouncil.gov.in/sites/default/files/2024-02/explanatory_notes_01oct19.pdf (read 2026-11-29).

| SAC | Official description | Fit for TimeSync |
|---|---|---|
| **998315** | Hosting and information technology infrastructure provisioning services. The explanatory note includes "(ii) provision of leased software applications from a centralized, hosted, and managed computing environment ... where the leased application is not customized ... (The application is usually accessed over the World Wide Web ...)" | **Closest literal match for multi-tenant SaaS** |
| 998314 | Information technology design and development services: custom applications, customisation and integration, "software originals" | For custom development or implementation fees, not the subscription |
| 998313 | Information technology consulting and support services | Possibly for paid onboarding or support |
| 998316 | IT infrastructure and network management services | Unlikely |
| 998319 | Other information technology services n.e.c. (project management, etc.) | Fallback only |
| 998431 | On-line text based information such as online books, newspapers, periodicals, directories and the like (Group 99843 On-line content services) | Unlikely fit for SaaS |
| 998434 | Software downloads (Group 99843) | Not our model (no download sale) |

The SAC lives in `billing_plans.sac_code`, set per plan by a platform admin. A separate SAC may apply to one-off
implementation or training lines, so the SAC belongs **on the line item**, not just the plan. **Never default it in code.**

### How many SAC digits to print

Notification 78/2020-CT (w.e.f. 01.04.2021): a business with AATO up to ₹5 crore in the preceding FY prints **4 digits**.
A business above ₹5 crore prints **6 digits**. Businesses up to ₹5 crore may omit the code on invoices to unregistered persons.
Source: https://www.gstcouncil.gov.in/sites/default/files/2024-05/notfctn-78-central-tax-english-2020.pdf (read 2026-11-29).
**Recommendation:** always print the full 6-digit SAC. More digits is never non-compliant.

### Rate

- Notification 11/2017-CT(Rate), Table serial 21, **Heading 9983 item (ii)** "Other professional, technical and
  business services other than (i) above": **CGST 9%**, which with SGST 9% makes **18%**, or IGST 18%. Serial 22,
  **Heading 9984** (telecommunications, broadcasting and information supply services): **9%** as well.
  - Read from the State-tax mirror (Goa Official Gazette, Series I No. 13, 30.06.2017, Notification
    38/1/2017-Fin(R&C)(11/2017-Rate)), which lists the State tax rate as 9:
    https://statetax.goa.gov.in/PDF/state_notif/Rate/11_2017_Rate.pdf (read 2026-11-29). The central CBIC
    copy was not fetched.
- **GST rate rationalisation, September 2025:** Notification 15/2025-CT(Rate), dated 17.09.2025, w.e.f.
  22.09.2025, changed serial 21 only by **omitting item (ia) and re-wording item (ii)**. The new wording is
  "... other than (i) above and serial number 38 below". **The rate entry for item (ii) was not changed.**
  Serial 22 (Heading 9984) was not amended.
  - Read from a copy of the gazette text: https://bcasonline.org/wp-content/uploads/2025/09/No.15-2025-Central-Tax-Rate.pdf
    (read 2026-11-29; a professional-body copy, not the CBIC original).
- **Conclusion (to be confirmed by the CA):** SaaS under SAC 9983xx is generally taxed at **18%**
  (9% + 9% or 18% IGST). Store it as `gst_rate_bp = 1800`. It is configurable and never hard-coded.
  The GST Council website's CGST-rate listing stops at notifications from January 2025, so **any rate change
  after September 2025 could not be ruled out from official sources. The CA must confirm the rate in force
  on the invoice date.**

---

## 7. Receipt, refund and payment vouchers (rules 50, 51, 52)

| Rule | Used when | Key contents beyond supplier, number, date, recipient | Source (read 2026-11-29) |
|---|---|---|---|
| 50 Receipt voucher | An advance is received before the tax invoice (s.31(3)(d)) | description, **amount of advance**, rate and amount of tax per head, place of supply (State name and code) for inter-State, reverse charge yes/no, signature. Proviso: if the rate cannot be determined, tax at **18%**. If the nature of supply cannot be determined, treat it as **inter-State** | …/chapter6/rule50_v1.00.html |
| 51 Refund voucher | Advance received, receipt voucher issued, then no supply made (s.31(3)(e)) | **number and date of the receipt voucher**, description, amount refunded, rate, tax paid, reverse charge, signature | …/chapter6/rule51_v1.00.html |
| 52 Payment voucher | **Reverse charge** purchases (s.31(3)(g)), paid by the recipient to the supplier | Not relevant to our sales | …/chapter6/rule52_v1.00.html |

Base URL: `https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active`.

**For TimeSync:** if payments are always taken against an invoice that already exists (§1), receipt and refund
vouchers are never needed. Refunds of invoiced payments go through **credit notes** (§5), not refund vouchers.

---

## 8. E-invoicing (IRN)

- **Legal basis:** rule 48(4). Notified persons must prepare the invoice with the FORM GST INV-01 particulars
  after obtaining an **IRN** by uploading to the common portal. An invoice issued otherwise "shall not be
  treated as an invoice" (rule 48(5)). Rule 46(r) adds the **QR code with the embedded IRN** to the invoice.
  Source: rule 48 URL above (read 2026-11-29).
- **Threshold: ₹5 crore.** Notification 10/2023-Central Tax, dated 10.05.2023, substitutes "five crore rupees" for
  "ten crore rupees" in principal Notification 13/2020-CT, **w.e.f. 01.08.2023**.
  Source: https://gstcouncil.gov.in/sites/default/files/2024-05/10ct_eng.pdf (read 2026-11-29).
  - The test is aggregate turnover **in any preceding financial year from 2017-18 onwards** above ₹5 crore
    (rule 46(s) wording and secondary sources). Aggregate turnover is computed on an **all-India PAN basis**
    (CGST Act s.2(6), read 2026-11-29).
  - No later notification lowering the threshold below ₹5 crore was found. Secondary sources mention a proposed
    ₹2 crore threshold, but **no notification was found. Re-check before go-live [CA].**
  - The principal Notification 13/2020-CT was **not fetched**, including its list of exempt classes (insurers,
    banks, SEZ units, etc.) and its scope (supplies to registered persons, i.e. B2B, and exports).
    Its B2B scope comes from secondary sources. **[CA]**
- **30-day reporting limit:** GSTN advisory of 05.11.2024. **From 01.04.2025, taxpayers with AATO of ₹10 crore and
  above cannot report e-invoices older than 30 days** to the IRP. This applies to invoices, credit notes and debit notes.
  It does not apply to AATO below ₹10 crore "as of now". The IRP rejects late uploads. Source: the GSTN advisory,
  "Downloaded from Goods & Services Tax Portal", as mirrored by Maharashtra GST:
  https://www.mahagst.gov.in/public/uploads/gstnadvisory/1760531580_293%20Advisory%20Time%20Limit%20for%20Reporting%20e%20Invoice%20on%20the%20IRP%20Portal%20%20Lowering%20of%20Threshold%20to%20AATO%2010%20Crores%20and%20Above.pdf
  (read 2026-11-29 via curl; WebFetch rejected the certificate). The original link it cites,
  https://einvoice.gst.gov.in/einvoice/newsandupdates/read-602, was not fetched.
- https://einvoice1.gst.gov.in/ (read 2026-11-29) shows only an HSN-digit advisory. That page's footer says
  "Last Updated: 15-12-2022".

**For TimeSync:**

- A start-up below ₹5 crore AATO does **not** need IRNs. The invoice must **not** show an IRN or QR placeholder.
- Add a platform setting `einvoice_required` (default false). If the user ever crosses ₹5 crore, invoices
  **cannot be issued** until an IRP/GSP integration exists. When the setting is true, the code must refuse
  to issue invoices without an IRN rather than issue invalid ones.
- Above ₹10 crore AATO, IRN generation must happen within 30 days of the invoice date. Credit notes have the same limit.

---

## 9. Rounding (CGST Act s.170)

> "The amount of tax, interest, penalty, fine or any other sum payable, and the amount of refund or any other
> sum due, under the provisions of this Act shall be rounded off to the nearest rupee and, for this purpose,
> where such amount contains a part of a rupee consisting of paise, then, if such part is fifty paise or more,
> it shall be increased to one rupee and if such part is less than fifty paise it shall be ignored."

Source: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter21/section170_v1.00.html (read 2026-11-29)

s.170 governs amounts **payable to or refundable by the Government**, such as the tax in returns. It does not
expressly govern how each invoice line is presented. **[CA]** Recommended implementation, consistent with
integer paise in DESIGN.md:

1. Compute the taxable value per line in paise, net of discount.
2. Compute each tax head (CGST, SGST, IGST) on the invoice's total taxable value, **rounded half-up to the
   paisa**: `round(taxable_paise * rate_bp / 10000)`. For intra-State supplies, compute CGST and SGST
   separately at half the rate each, so they are always equal.
3. `total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise`.
4. Optionally round the invoice total to the nearest rupee with an explicit "Round off" line (±₹0.50 max).
   If used, the gateway amount must equal the rounded total. **[CA] to choose. Default: no round-off line**
   (the total is exact in paise).
5. Never change tax amounts after issue. Return-level rounding is the CA's job in GSTR-1/3B.

---

## 10. What our invoice must NOT do or claim

| Don't | Why | Source |
|---|---|---|
| Charge, show or collect any amount "by way of tax" when **no seller GSTIN is configured** | s.32(1): "A person who is not a registered person shall not collect in respect of any supply ... any amount by way of tax" | https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section32_v1.00.html (read 2026-11-29) |
| Title a document **"Tax Invoice"** without a seller GSTIN | A tax invoice is issued "by the registered person" (s.31, rule 46). Unregistered: issue a plain "Invoice" with no GST lines and no GSTIN field **[CA]** | s.31, rule 46 |
| Collect tax other than as the Act provides (wrong rate or wrong head) | s.32(2) | s.32 URL |
| Show a "bill of supply" with tax | Rule 49: a bill of supply is for exempt or composition supplies and has no tax amount fields | rule 49 URL (…/rule49_v1.00.html, read 2026-11-29) |
| Show an IRN/QR, or claim to be an e-invoice, unless it was actually registered on an IRP | Rule 46(r), rule 48(4) | §8 |
| Invent or default the SAC, rate, GSTIN, PAN, address or state code | DESIGN.md rule; every value comes from configuration | DESIGN.md |
| Edit or renumber an issued invoice, or reuse a number in the FY | Rule 46(b) "consecutive ... unique for a financial year". Corrections use credit notes (s.34) | §3, §5 |
| Use numbers over 16 characters or with characters other than letters, digits, `-` and `/` | Rule 46(b) | §3 |
| Call a payment acknowledgement a "Receipt Voucher" | Rule 50 vouchers are for advances and carry tax fields | §7 |
| Say "Tax payable on reverse charge: Yes" | Forward charge applies for our supply **[CA]** | Rule 46(p) |
| Claim "GST exempt", "zero-rated" or "export" without CA sign-off | Export and SEZ supplies need a rule 46 endorsement and an LUT/bond | §2 |
| Claim that the buyer is entitled to input tax credit | ITC eligibility belongs to the buyer and the law, not a statement on the invoice **[CA]** | — |

**Unregistered seller (no GSTIN):** the system issues an "Invoice" or "Bill" with no tax lines, no GSTIN, and
no "Tax Invoice" title. The registration threshold is ₹20 lakh aggregate turnover for services (₹10 lakh for
special category States) (s.22(1), https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter6/section22_v1.00.html,
read 2026-11-29). An OIDAR classification or inter-State supply can trigger compulsory registration under s.24
(not fetched). **[CA] must confirm whether the user is already required to register.**

---

## 11. Field checklist for the invoice PDF (mapped to DESIGN.md)

✅ = DESIGN.md already has a field. ➕ = billing-core must add or derive it.

### Tax invoice (`invoices.kind = TAX_INVOICE`)

| # | Field on PDF | Rule | DESIGN.md source |
|---|---|---|---|
| 1 | Title "Tax Invoice", plus "ORIGINAL FOR RECIPIENT" | Practice; rule 48(2) | ➕ static. Only when the seller GSTIN is set |
| 2 | Seller legal name (and trade name), full address | 46(a) | ✅ `invoices.seller` (snapshot of `platform_settings.billing`) |
| 3 | Seller GSTIN | 46(a) | ✅ `seller.gstin` |
| 4 | Seller State name and code | 46(n) context | ✅ `seller.state_code` + ➕ name lookup |
| 5 | Seller PAN, support contact (optional) | Not mandatory | ✅ `seller` |
| 6 | Invoice number (≤16 chars, `[A-Za-z0-9/-]`) | 46(b) | ✅ `invoices.number` via `invoice_sequences` |
| 7 | Invoice date | 46(c) | ✅ `issue_date` |
| 8 | Buyer name and billing address | 46(d)/(e) | ✅ `invoices.buyer` (snapshot of `company_billing_profiles`) |
| 9 | Buyer GSTIN (if registered) | 46(d) | ✅ `buyer.gstin` (validate format and state prefix) |
| 10 | Buyer State name and code (always; mandatory if unregistered ≥ ₹50,000, or for OIDAR to unregistered) | 46(e)/(f) | ✅ `buyer.state_code` + ➕ name |
| 11 | **Place of supply: State name and code** | 46(n) | ✅ `place_of_supply` + ➕ name |
| 12 | Line description, e.g. "TimeSync <plan> subscription, <period_from>–<period_to>, instalment n of 12" | 46(h) | ✅ `lines`, `period_from`, `period_to` |
| 13 | SAC per line (6 digits) | 46(g); Notf. 78/2020 | ✅ `billing_plans.sac_code` → ➕ copy into each `lines[]` item. **Refuse to issue if empty while a GSTIN is set** |
| 14 | Quantity/unit (optional for services) | 46(i) is for goods | ➕ optional |
| 15 | Gross value, discount, **taxable value** | 46(j),(k) | ✅ `lines`, `taxable_paise`, `subscriptions.discount_paise` |
| 16 | Rate per tax head (CGST x% / SGST x% or IGST y%) | 46(l) | ✅ `gst_rate_bp` → ➕ store the per-head rate in the invoice snapshot |
| 17 | Tax amount per head | 46(m) | ✅ `cgst_paise`, `sgst_paise`, `igst_paise` |
| 18 | Invoice total (figures; amount in words is customary, not mandatory) | 46(j) | ✅ `total_paise` |
| 19 | "Tax payable on reverse charge: No" | 46(p) | ➕ static (or a flag) |
| 20 | Signature: not required for an electronic invoice. Print "This is a computer-generated invoice" (practice) | 46 proviso | ➕ static |
| 21 | IRN + signed QR code: **only if e-invoicing applies** | 46(r) | ➕ future (`einvoice_required`) |
| 22 | Due date, amount paid, balance, payment instructions (commercial, not GST) | — | ✅ `due_date`, `paid_paise`, `seller.payment instructions` |
| 23 | Export/SEZ endorsement: only for such supplies | 46 proviso | ➕ not supported. Block foreign or SEZ buyers until the CA approves |

### Credit note (`invoices.kind = CREDIT_NOTE`)

All of rows 2–11, 13, 16–17 and 20 above, plus:

| # | Field | Rule | Source |
|---|---|---|---|
| C1 | Title "Credit Note" (nature of document) | 53(1A)(b) | ➕ static |
| C2 | Own number from the credit-note series | 53(1A)(c) | ✅ `invoice_sequences` (kind CREDIT_NOTE) |
| C3 | **Original invoice number(s) and date(s)** | 53(1A)(g) | ✅ `related_invoice_id` → ➕ print number + date |
| C4 | Taxable value credited, rate, **tax credited per head** | 53(1A)(h) | ✅ `taxable_paise`, `cgst/sgst/igst_paise` |
| C5 | Reason (e.g. "Refund: <reason>") | s.34(1) grounds | ✅ `applyRefund.reason` |
| C6 | Issued by the s.34(2) deadline (30 Nov after FY end / annual return) | s.34(2) | ➕ validation and warning |

### System checks before issuing any GST document

- [ ] Seller GSTIN, legal name, address and state code are set. Otherwise only a non-tax "Invoice" is issued, with zero tax.
- [ ] SAC and `gst_rate_bp` set on the plan or line (CA-approved values).
- [ ] Buyer state code set. If the buyer has a GSTIN, its first 2 digits match the state code.
- [ ] Intra-State gives CGST = SGST = half the rate each. Inter-State gives IGST only. Never both.
- [ ] Number is ≤16 characters, `[A-Za-z0-9/-]`, unique within the FY and series, and allocated in the same transaction.
- [ ] Invoice date is within 30 days of supply. For continuous supply, it is on or before the instalment due date (rule 47, s.31(5)).
- [ ] No IRN or QR shown unless `einvoice_required` is set and an IRN was actually obtained.
- [ ] The PDF and its data are immutable after issue. Corrections are credit notes.
- [ ] Export data (number, date, GSTIN, POS, taxable value, tax per head) is available for GSTR-1, including the document series summary.

---

## 12. Not verified / could not fetch

- `cbic-gst.gov.in/CGST-bill-e.html` gave ECONNRESET. The CBIC "taxinformation" repository was used instead.
  WebFetch rejected its TLS certificate, so pages were fetched with curl. The text was read in full.
- IGST Act s.7 and s.8 (inter-State vs intra-State definitions): the URL guess returned "Request Rejected" or
  no file. The CGST+SGST vs IGST mapping in §4 is the standard reading, not quoted. **[CA]**
- Notification 13/2020-CT (e-invoice principal notification: scope and exempt classes) was not fetched.
- The central CBIC copy of Notification 11/2017-CT(Rate) was not fetched. The rate was read from the Goa
  State-tax mirror (2017) and a professional-body copy of Notification 15/2025-CT(Rate). **No official
  consolidated rate schedule as of November 2026 was found. [CA] must confirm 18%.**
- Whether any rate or e-invoice threshold change was notified between October 2025 and November 2026: the GST
  Council notification listing appears not updated past January 2025. **Not ruled out.**
- s.24 (compulsory registration, e.g. OIDAR or inter-State) was not fetched.
- The dynamic QR code requirement (rule 46 proviso, Notification 14/2020-CT for B2C invoices of large
  taxpayers) was not fetched. It is presumed not to apply to B2B invoices under the threshold. **[CA]**
- The GSTIN structure (first two digits = State code) is a widely documented convention. No official page was fetched for it.
