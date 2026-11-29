# Invoices and GST — final report (phase 19)

Date: 29 Nov 2026. Code: `bl-core`, merged into `billing`. Seller profile and invoice screens: `bl-ui`, merged.
Sources: `INVOICE_AND_GST_REPORT.md` (bl-core), `research/GST_INVOICE_RULES.md` (bl-docs), `PLATFORM_UI_NOTES.md`,
`COMPANY_BILLING_UI_NOTES.md`, `AUTOMATED_BILLING_REPORT.md` › Test results.

**Not tax advice.** Every item marked **[CA]** needs the chartered accountant's confirmation before the first live invoice.
**Status: built and tested on throw-away databases.**
- No live invoice has been issued.
- The seller profile is empty, so every document produced so far is a plain "Invoice" with no GST.
- The tax-invoice path (with a GSTIN) is tested in the API only.
- Invoice e-mails are NOT verified against a real e-mail provider.

## Completed features

- **One invoice per instalment.** It is issued on the due date, or `issueAdvanceDays` before it (default 7).
  - **The whole schedule is never invoiced up front.** An issued tax invoice creates the GST liability whether or not it is paid (CGST Act s.13(2)).
  - Continuous supply is invoiced on or before each payment due date (s.31(5)(a)).
- **Numbering:** `TS/2627/000001` (prefix / FY / 6-digit counter).
  - Numbers are ≤ 16 characters and use only letters, digits, `-` and `/` (rule 46(b)). They are checked at every issue.
  - Separate series: `TS` for tax invoices, `TSCN` for credit notes, `TSRC` for receipts. Prefixes are ≤ 4 characters, editable and validated.
  - The counter is taken inside the issuing transaction, so numbers are gap-free and never duplicated (20 parallel issues plus 2 rollbacks give 000001…000020).
- **Seller:** `platform_settings.billing`.
  - **All fields are empty by default.** They are copied onto each invoice at issue, so later edits never change an issued invoice.
  - `GET /platform/billing/settings` lists `missingSellerFields`.
  - The GSTIN is validated: shape, state code, check character, and a match with the PAN.
- **Buyer:** `company_billing_profiles`, edited by the owner and audited. Otherwise the company's registration details are used, and nothing is invented. The GSTIN's state prefix must match the chosen state.
- **GST:**
  - **Charged only when a seller GSTIN is configured** (s.32).
  - Same state: CGST + SGST at half the rate each. Different state: IGST.
  - Place of supply is the buyer's state; when that is unknown, the supplier's state (IGST s.12(2)).
  - Each tax head is rounded half-up to the paisa, and total = taxable + heads exactly (enforced by a database check).
- **Title:**
  - With a GSTIN: "TAX INVOICE" and "ORIGINAL FOR RECIPIENT".
  - Without one: "INVOICE", no GST lines, no GSTIN field, and the note "GST not charged: the supplier's GSTIN is not configured. This is not a tax invoice."
- **SAC and rate:**
  - Set per plan. **The SAC is empty by default.**
  - **A tax invoice is refused (`SAC_REQUIRED`) while a seller GSTIN is set and the plan has no SAC.**
  - SAC and rate are read from the plan when the invoice is issued.
- **PDF** (A4, DejaVu font for ₹):
  - **Rule 46 particulars:**
    - supplier and recipient, with GSTIN or "Unregistered";
    - state and state code, and place of supply;
    - number and date;
    - SAC, description with the period and "instalment n of N";
    - quantity, rate, taxable value, and rate and amount per tax head;
    - the total in figures and words;
    - "Reverse charge: No";
    - the signatory, or "not configured". Electronic invoices need no signature.
  - **Also on the PDF:** payment status, amount paid, credited and remaining, the last reference, payment instructions, bank details and the pay link.
- **Immutability:**
  - The trigger `invoices_immutable` stops anyone, even the owner login, from changing the number, dates, parties, lines or amounts of an issued document, or deleting it. This is tested.
  - Only the paid, credited, status and void fields can change. Receipts and the ledger are append-only.
- **Corrections:**
  - `POST …/invoices/:id/void` (unpaid invoices only) issues a credit note for the full value. `reissue: true` re-invoices the instalment with a new number.
  - A paid invoice is corrected by a refund, which issues a credit note.
- **Credit notes** have their own series and cite the original invoice's number and date, with a reason. The credited amount is split over the same tax heads, in proportion.
- **Receipts** are titled "PAYMENT RECEIPT", not a GST receipt voucher (rule 50 vouchers are for advances).
- **Audit:** issue, payment, refund, void and download are recorded in the company log, and platform actions also in the platform log.
- **UI:**
  - **Platform seller profile form:** the 13 fields, the warning "No GSTIN is set: invoices will not show GST…", the missing-fields list, GSTIN checks, prefixes with a live preview, and issue-advance days.
  - **Platform:** invoice tables with the GST breakdown or "No GST", PDF and Void…, and Outstanding and Overdue reports as CSV, Excel or PDF.
  - **Company `/billing`:** invoices with CGST+SGST or IGST, PDF download, and highlighted overdue rows.

## Tests run and results

| Suite | Result |
|---|---|
| `test/billing-schedule.test.ts`: GST split, numbers, GSTIN, rupees in words | 13 / 13 passed |
| `test/billing-core.test.ts`: 20 concurrent numbers + 2 rollbacks gap-free; GST none / intra / inter; `SAC_REQUIRED`; immutability; void + reissue; refund → credit note; CSV/XLSX/PDF report | 17 / 17 passed |
| Full API suite on `bl-core` | 1181 passed, 1 failed (unrelated timeout), 11 skipped, 1 todo (1194) |
| Admin `lib/platform-billing.test.ts`: GSTIN check character and seller rules, prefixes and number preview, CSV quoting and formula neutralising | 22 / 22 passed; admin suite 144 / 144 |
| Browser (platform-ui) | invoices `TS/2627/000001…3` and receipt `TSRC/2627/000001` issued with no seller GSTIN, so plain "Invoice". The invoice-number preview was fixed to match the API (`PREFIX/YYZZ/NNNNNN`) |

## Failed tests

- **No invoice or GST test failed.** The only full-suite failure on `bl-core` is the unrelated `vercel-production` start-up timeout.
- **Not tested:**
  - a tax invoice PDF printed with a **real** seller GSTIN and CA-approved SAC;
  - the PDF's appearance in real e-mail clients;
  - a GSTR-1 filing.

## Blocked integrations

- **Live GST invoicing: BLOCKED.** It is waiting for the seller's details and CA approval, not for code. There is no provider integration.
- **E-invoicing (IRN/QR): not built.** It is required only above ₹5 crore AATO. Invoices never show an IRN placeholder.
- **Invoice e-mail with the PDF: BLOCKED** by e-mail credentials (report 7).

## Missing credentials

The owner must provide the following, entered in `/platform/settings` → Billing:
- **Seller details:** legal name, trade name (if any), registered address, **GSTIN**, state name and code, **PAN**, support e-mail and phone, payment instructions, bank details. An authorised signatory is needed only for printed copies.
- **The AATO band:** has turnover exceeded ₹5 crore in any FY since 2017-18? If yes, e-invoicing is mandatory and must be built.
- **[CA] decisions:**
  1. **The SAC and rate.** 998315 at 18 % is only the likely choice. Nothing is defaulted.
  2. **Invoice timing** for an annual commitment paid monthly. Either one tax invoice per instalment on or before its due date (built), or a payment request first and the tax invoice on payment (the change would be in `job.ts` step 2).
  3. **Rounding:** per tax head to the paisa, with no rupee round-off line.
  4. **Credit-note proration** of partial refunds, and the **s.34(2) deadline**: a credit note issued after 30 November following the invoice's FY cannot reduce GST.
  5. **Place of supply** when the buyer has neither a GSTIN nor an address.
  6. **Whether registration is already required:** the ₹20 lakh services threshold, and inter-State or OIDAR supply (s.24).
  7. **Discount presentation:** today each invoice shows the net taxable value. Rule 46(j),(k) may need gross, discount and taxable columns.
  8. **Export, SEZ and foreign customers** are not supported. Do not bill them yet.
  9. **Unpaid invoiced instalments:** the tax stays payable unless credited in time. Whether to void or issue a credit note is a business and CA decision.
- **Number format approval:** `TS/2627/000001` and `TSCN/2627/000001`.

## External provider dependencies

- None in code.
- The GST portal and an IRP/GSP, only if e-invoicing becomes mandatory.
- A chartered accountant, for the [CA] items.

## Security concerns

- **Tampering:** issued documents are protected by a database trigger, even from the owner login. Corrections are always new credit notes, with an audit trail.
- **Seller and buyer data are copied at issue,** so later profile edits, including a malicious one, cannot rewrite past invoices.
- **Invoice data:** the company login can read only its own invoices (RLS). PDF downloads are audited.
- **Legal risk, not security:** issuing "TAX INVOICE" documents before the CA confirms the SAC, rate and timing. The `SAC_REQUIRED` guard prevents this only when no SAC has been entered.

## Remaining implementation work

1. A warning or block when a credit note would fall after the s.34(2) deadline. The payments handoff says to still call `applyRefund` and flag it to the platform.
2. The GSTR-1 document-series export (rule 48(3)). The data is already in `invoice_sequences` and `invoices`.
3. E-invoicing (IRN/QR) through an IRP, only if AATO exceeds ₹5 crore.
4. A discount column on invoice lines, if the CA asks for it.
5. Export and SEZ endorsements, if those customers are ever billed.
6. Show the "[CA] to confirm" note next to SAC and rate in the platform seller and plan forms. The handoff asks for it, but the platform UI notes do not confirm it was done.

## Source notes

- **Credit-note numbering.** Research proposes `TSCN/2627/00001` (5-digit counter). The implementation uses a 6-digit counter for every series (`TSCN/2627/000001`). Both are within 16 characters; the owner only needs to approve one.
- **Timing decision.** Research left open whether to invoice per instalment or per subscription. The code chose per instalment, so the [CA] decision is still required.
