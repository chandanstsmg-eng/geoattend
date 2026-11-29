# Invoices and GST — billing-core report (phase 19)

Branch `bl-core`. Code: `apps/api/src/modules/billing/{invoices,money,pdf,documents,ledger}.ts`, migration
`051_billing_core.sql`. Research it follows: `bl-docs:docs/billing/research/GST_INVOICE_RULES.md`. **Not tax advice:
every item marked [CA] needs the chartered accountant's confirmation before the first live invoice.**

## What is built

| Item | How |
|---|---|
| Invoice per instalment | Issued when the instalment is due, or `issueAdvanceDays` (default 7, platform setting) before. **Never the whole schedule up front**: an issued tax invoice creates the GST liability whether or not it is paid (CGST Act s.13(2)); continuous supply → invoice on/before each payment due date (s.31(5)(a)). |
| Numbering | `TS/2627/000001` (prefix / FY as 4 digits / 6-digit counter) — ≤ 16 characters, letters, digits, `-`, `/` only (rule 46(b)); checked again at every issue. Separate series: tax invoices `TS`, credit notes `TSCN`, receipts `TSRC` (prefixes ≤ 4 chars, editable, validated). Counter row per (kind, FY) in `invoice_sequences`, taken **inside the issuing transaction** — concurrent issuers wait for each other; a rolled-back issue gives its number back (test: 20 parallel issues + 2 rollbacks → 000001…000020, no gap, no duplicate). |
| Seller | `platform_settings.billing`, **all empty by default**. Copied onto each invoice at issue (later changes never alter an issued invoice). Missing fields are listed by `GET /platform/billing/settings` (`missingSellerFields`). GSTIN validated (shape, state code, check character, PAN match). |
| Buyer | `company_billing_profiles` (owner edits; audited), falling back to the company's registration details (never invented). GSTIN validated; its state prefix must match the state chosen. |
| GST | Charged **only when a seller GSTIN is configured** (s.32). Same state (seller state = place of supply) → CGST + SGST at half the rate each; other state → IGST. Place of supply = buyer's state (GSTIN prefix or billing address), else the supplier's state (IGST Act s.12(2)). Each head rounded half-up to the paisa on the taxable value; total = taxable + heads exactly (DB check). |
| Title | Seller GSTIN set → "TAX INVOICE", "ORIGINAL FOR RECIPIENT". Not set → "INVOICE", no GST lines, **no GSTIN field**, and the line "GST not charged: the supplier's GSTIN is not configured. This is not a tax invoice." |
| SAC / rate | On the plan, **empty SAC by default**; GST rate entered by the platform per plan. A tax invoice is **refused (`SAC_REQUIRED`) while a seller GSTIN is set and the plan has no SAC**. SAC and rate are read from the plan **at issue time** (so a CA-confirmed SAC applies to existing subscriptions); price and term stay as subscribed. |
| PDF (A4, DejaVu for ₹) | Rule 46 particulars when configured: supplier name/address/GSTIN/state, number, date, recipient name/address/GSTIN or "Unregistered", state name + code, SAC, description with service period and "instalment n of N", quantity, rate, taxable value, rate and amount per tax head, total in figures and words, place of supply (state name + code), "Tax payable on reverse charge: No", authorised signatory (or "not configured"; electronic invoices need no signature — rule 46 proviso). Plus **payment status** (Paid / Partially paid / Unpaid — overdue / Void), amount paid, credited, remaining, last payment reference, payment instructions, bank details, pay link. |
| Immutability | Trigger `invoices_immutable`: number, dates, parties, lines and amounts of an issued invoice or credit note cannot change and rows cannot be deleted — even by the owner login (tested). Only paid / credited / status / void fields move. Receipts and ledger entries are append-only. |
| Corrections | `POST …/invoices/:id/void` (unpaid only): credit note for the full value, invoice VOID; `reissue: true` re-invoices the instalment with a **new** number (e.g. after the buyer's GSTIN is fixed). Paid invoices: refund → credit note. |
| Credit notes | `kind = CREDIT_NOTE`, `related_invoice_id`, own series; the PDF prints the original number **and date** and the reason. The credited amount is split into taxable value + the **same tax heads** as the original (proportional). |
| Receipts | One per verified payment, titled **"PAYMENT RECEIPT"** (not a GST receipt voucher — rule 50 vouchers are for advances); footer says the tax invoice is the GST document. |
| Audit | `billing.invoice.issued`, `billing.payment.applied`, `billing.refund.applied`, `platform.billing.invoice.void`, download audit (`billing.invoice.download`), in the company log and (platform actions) the platform log. |

## Seller data missing (must be provided before live invoicing)

All of: legal name, trade name (if any), registered address, **GSTIN**, state name/code, PAN, authorised signatory (only
for printed copies), support e-mail/phone, payment instructions and bank details. Until the GSTIN is entered, documents
are plain "Invoice"s with no GST — correct for an unregistered supplier, but **[CA] must confirm whether the business is
already required to register** (₹20 lakh services threshold; inter-State / OIDAR supply can force registration, s.24).

## Needs CA review [CA]

1. **SAC and rate** — 998315 at 18 % is only the likely choice; nothing is defaulted (plans carry no SAC until entered).
2. **Invoice timing** for annual-commitment-paid-monthly: one tax invoice per instalment on/before its due date (built), or
   a non-tax payment request first and the tax invoice on payment. If the CA prefers the latter, the change is in
   `job.ts` step 2 (issue on payment instead of `issueAdvanceDays` before due).
3. **Rounding**: per tax head to the paisa, no rupee round-off line. Approve or give the preferred rule.
4. **Credit-note proration** of partial refunds (proportional taxable + tax, as built) and the **s.34(2) deadline**: a credit
   note after 30 November following the end of the invoice's FY cannot reduce GST. Not blocked in code yet — handoff below.
5. **Place of supply** when the buyer has neither GSTIN nor address (supplier's state is used).
6. **E-invoicing (IRN/QR)** is not built; required only above ₹5 crore AATO. Invoices never show an IRN placeholder.
7. **Discount presentation**: the discount is spread over the instalments; each invoice shows the net taxable value. If the
   CA wants "gross value, discount, taxable value" per line (rule 46(j),(k)), the line shape needs a discount column.
8. **Export / SEZ / foreign customers** — not supported (no endorsement text); do not bill them yet.
9. **Unpaid invoiced instalments**: tax stays payable unless credited within s.34 limits; dunning → void/credit note is a
   business + CA decision, not automatic.

## Blocked / not done

- e-invoicing (IRN), GSTR-1 document-series export (rule 48(3)) — the data is there (`invoice_sequences`, `invoices`), no export yet.
- s.34(2) credit-note deadline check (warn/block) — see Handoff.

## Handoff

- **payments**: never take a payment without an invoice behind it (advance → receipt voucher rules). Call the ledger on an
  owner-login transaction. Refunds after the s.34(2) date: still call `applyRefund` (it issues a credit note) and flag to
  the platform; billing-core will add the deadline warning in a follow-up.
- **platform-ui**: seller profile form must show `missingSellerFields` and the "[CA] to confirm" note next to SAC / rate.
