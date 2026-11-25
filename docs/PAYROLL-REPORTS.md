# Payroll reports and the payslip template

Server side: `apps/api/src/modules/payroll/`

| File | What |
|---|---|
| `payroll-reports.service.ts` | Figures: financial years, the official payslips, YTD / reimbursement / PF / IT report data, the payslip's YTD |
| `payroll-reports-files.ts` | The same data as PDF, Excel and CSV; bulk payslips (one PDF, or a zip) |
| `payroll-reports.routes.ts` | `/api/v1/payroll/reports/*` (owner, accountant) and `/api/v1/me/reports/*` (the employee's own) |
| `payroll-files.ts` | The payslip PDF template (`drawPayslip`, `renderPayslipPdf`, `renderPayslipsPdf`) |
| `lib/zip.ts` | A small ZIP writer for the bulk payslips (node:zlib, no dependency) |

No migration: everything is read from the frozen payslips (`payslips.data`), the payslip details and pay identity of
migration 036, and the current PF rate.

## Which months count

Only **official** months: the month's current run (`payroll_runs.superseded_at IS NULL`) has a status in
`OFFICIAL_RUN_STATUSES` (`APPROVED`, `PAID`). A month that is still live (draft), waiting for approval, or whose run was
reopened (superseded), never appears in a report. A PROCESSED month is a run still in status `APPROVED` with
`processed_at` set (`approval.ts`), so administrators' reports count approved, processed and paid months alike. Every
report and file says which months it includes ("Approved months included: Apr 2026, May 2026").

**Employees see processed months only.** Their payslips are published when the month is processed (`/me/earnings`,
`/me/payslips`), so their own statements (`/me/reports/ytd`, `/me/reports/it-statement`, every format) and the YTD
column of their own payslip PDF (`/me/payslips/:id?format=pdf`) count only months with `processed_at` set
(`EMPLOYEE_SCOPE` in the service). An approved month that is not yet processed appears for the owner and accountant only.

Each payslip is read through `payslipLines` / `registerRow` (the code the payslip and the register use), so a report can
never disagree with the payslips it adds up. Loan EMIs (`lines.loans`, from the loans module, present only when
non-empty and already in `totalDeductions`) are read generically: on a payslip as their own deduction lines
(`<label> (3/12)`, principal and interest under it), in the YTD statement as one `LOAN_EMI` deduction column.

## Financial year

April to March, written `fy=2026-27`. Default: the year containing the company's today. `fyMonths`, `fyOf` in the service.

## Access

| Route | OWNER | ACCOUNTANT | SUPERVISOR / MANAGER | Employee |
|---|---|---|---|---|
| `/payroll/reports/*` | ✓ company-wide | ✓ company-wide | 403 `OWNER_ONLY` | 403 |
| `/me/reports/ytd`, `/me/reports/it-statement` | — (403) | — (403) | — (403) | own only |
| `/payroll/payslips/:id?format=pdf` | ✓ | ✓ | 403 | 403 |
| `/me/payslips/:id?format=pdf` | — | — | — | own only |

Payroll off on the server: 403 `PAYROLL_DISABLED`. Not in the plan: 403 `FEATURE_NOT_IN_PLAN` (admin) or 404 (employee).
Every route uses the per-user export limiter (`report-files.ts exportLimiter`, 60 a minute) and every file is audited
(`report.export`; `payroll_ytd_<format>`, `payroll_reimbursements_<format>`, `payroll_pf_statement_<format>`,
`payroll_it_statement_<format>`, `payslips_bulk_pdf|zip`, `payslip_pdf`). An `employeeId` of another company is 404.

## Masking

No document holds a full Aadhaar or bank account number: only the last 4 digits of either are ever stored or read.
Aadhaar prints as `XXXX XXXX 1234`, an account as `XXXXXX1234`, and bank details only when the company's
`showBankOnPayslip` is on and the employee is paid by bank. Reports never include bank details at all. PAN, UAN, PF and
ESI numbers print as saved. `test/payroll-reports.test.ts` scans the text written into every PDF, every Excel cell and
every CSV for the full numbers.

## 1. Payslip (A4 portrait)

Header: company legal name (else the company name), registered address, PF establishment code, ESI employer code, TAN,
PAN; on the right "PAYSLIP", the month and its status (Approved, Paid on …, Superseded).
Employee block: name, code, designation, department, workplace (current), date of joining | PAN, UAN,
PF number, ESI number, Aadhaar (masked), bank / IFSC / account (masked) or how they are paid. The salary rate ("Pay:
Monthly · ₹33,000 / month") is **not** printed (client requirement, Nov 2026); the earnings show what was paid. The
dashboard payslip no longer adds the rate to the basic line either.
Strip: pay period, days in month, paid days, LOP days, present days, overtime hours.
Earnings | Deductions side by side, each line with **This month** and **YTD**; then **How deductions were calculated**
(below); then reimbursements (not taxed),
gross, total deductions, reimbursements, **NET PAY** with the amount in words (Indian numbering: lakh, crore), and the
footer "This is a computer-generated payslip and does not require a signature."

### How deductions were calculated

`statutoryBasis(data)` (payroll.service.ts) turns what the calculation recorded (`result.statutory`, calc.ts) into one
line per statutory deduction. The PDF, the dashboard payslip and the phone show the same text; the API sends it as
`basis` next to `lines` (`GET /payroll/payslips/:id`, `GET /payroll/:month` rows, `GET /me/payslips/:id`, the
`/me/earnings` estimate). A deduction the company has off is left out, as is TDS in manual mode when none is set.

| Deduction | Applied | Not applied |
|---|---|---|
| PF | `PF wages ₹15,000 (basic share 50% of ₹33,000 earned, capped at ₹15,000) × 12% = ₹1,800`; with a separate basic: `PF wages ₹12,000 (basic) × 12% = ₹1,440` | `PF not applied: opted out` / `no earnings this month` |
| ESI | `ESI wages ₹18,000 (gross) × 0.75% = ₹135` | `ESI not applicable: gross ₹33,000 above ₹21,000` |
| PT | `Gross ₹33,000 above ₹25,000 → ₹200` (threshold 0: `Fixed monthly amount → ₹200`) | `PT not applied: gross ₹24,000 not above ₹25,000` / `opted out` |
| TDS (automatic) | `New regime, FY 2026-27: projected annual taxable income ₹17,25,000 (after standard deduction ₹75,000) → annual tax ₹1,50,800, deducted so far ₹87,969, this month ₹12,566 (5 months left)` | `No TDS: projected annual taxable income ₹90,000 (after standard deduction ₹75,000) is not above ₹12,00,000`; `No TDS this month: … already deducted` |
| TDS (manual) | `Manual TDS ₹2,500 a month` (`, set for this employee` for an override in automatic mode) | — |

A capped line adds `; ₹X withheld (capped at this month's earnings)`. Payslips frozen before Nov 2026 lack the new basis
fields and are explained as far as their data goes (PF wages × rate; PT as a fixed amount; TDS as manual). Approved
payslips are never recalculated: their basis is the one frozen at approval.

YTD = the official payslips of the same financial year before this month, plus this payslip itself (a superseded or
reprinted payslip counts its own figures, never another revision's); on the employee's own copy, processed months only.
Loan lines are summed by loan id.

Bulk: `GET /payroll/reports/payslips/2026-10.pdf` (one PDF, a payslip per page, by name) or `.zip` (one PDF per
employee, `payslip_<code>_<month>.pdf`); `?employeeIds=a,b` for some of them. 404 `NOT_APPROVED` when the month has no
official run.

## 2. YTD pay statement — `/payroll/reports/ytd`, `/me/reports/ytd`

Month by month: paid days, LOP days, each earning (loss of pay negative), gross, each deduction, total deductions,
reimbursements (not taxed), net pay; FY total per employee and for everyone. Only codes that occur in the year are
columns. PDF: a summary row per employee first (several employees), then each employee's months; Excel / CSV: one flat
table (Employee ID, Employee, Month, …) with an `FY total` row per employee and a `Total / All employees` row.

## 3. Reimbursement report — `/payroll/reports/reimbursements?from&to`

Each reimbursement of an approved month (its note as the label), with totals by employee and by month. `from`/`to`
(YYYY-MM; a date YYYY-MM-DD counts as its month) default to this FY's April and the current month. CSV holds the items; PDF and Excel add
the two summaries (Excel as their own sheets).

## 4. PF statement — `/payroll/reports/pf-statement`

Per employee (UAN and PF number shown): month, PF wages, employee share, employer EPF, employer EPS, employer total,
total; FY totals. PF wages and the employee share are the payslip's (what was withheld). The employer shares are worked
out **for the statement only** (pay is not changed): employer total = PF wages × the company's PF rate
(`pfEmployeeRate`, normally 12%); EPS = 8.33% of PF wages up to ₹15,000 (at most ₹1,250); EPF = the rest
(3.67% under the ceiling). EDLI and administration charges are not included, nor the EPS age limit (58). The PDF says:
"Statement of PF contributions for information. It is not an ECR or a challan; employer shares are worked out for this
statement from the PF rate in payroll settings." The rate used is today's setting, not the one of each month.

## 5. IT statement — `/payroll/reports/it-statement`, `/me/reports/it-statement`

Per employee (PAN shown): month, taxable gross salary (the payslip's gross: reimbursements are never part of it),
professional tax, TDS deducted, reimbursements (excluded); FY totals. The PDF says it is a salary and TDS statement for
information and not Form 16 / Form 16A. Exemptions, deductions under chapter VI-A and the tax itself are not computed.

## Formats

`format=json` (default) `| pdf | xlsx | csv`. PDF and Excel are `lib/export.ts` (₹ columns, header with the company's
legal name, filters, generated time; 2,000-row PDF limit, 422 `PDF_TOO_MANY_ROWS`). CSV is `lib/csv.ts` as every other
export: UTF-8 with BOM, CRLF, formula-injection protection; months as `YYYY-MM`, money as plain numbers.

## Samples

`REPORT_SAMPLES_DIR=<folder> npx vitest run test/payroll-reports.test.ts` writes a sample of every PDF / Excel file
from the test data. Render a PDF to PNG with `python -I -c "import pymupdf; ..."` to look at it.

## Open points

- The PF employer rate is the current setting; a statement for a past year uses today's rate.
- Workplace and date of joining on a payslip are the current values (as the payslip details of migration 036).
- No Form 16, ECR or challan files.
