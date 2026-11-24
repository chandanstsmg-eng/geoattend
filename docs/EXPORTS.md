# Report exports: CSV, Excel and PDF, and the monthly statement per employee

Client requests (Nov 2026): "Give export option for all reports (PDF and Excel)" and "Monthly report for each employee".

## One scheme: `format=csv|xlsx|pdf`

Every report export takes a `format` query parameter. The URL path does not change, so existing links and the
pinned CSVs keep working; without `format` (or with `format=csv`) the CSV is byte-for-byte what it was before.

| Report | Route | Default | Who |
|---|---|---|---|
| Hours (pinned: Employee Name, Total Days Worked, Total Hours Worked) | `GET /api/v1/reports/hours.csv?from&to…` | csv | owner, supervisor |
| Overtime (pinned: Employee Name, Total Overtime Hours) | `GET /api/v1/reports/overtime.csv?from&to…` | csv | owner, supervisor |
| Monthly totals (17 columns: the original 15, then Employment type, Agency) | `GET /api/v1/reports/monthly.csv?month…` | csv | owner |
| Daily summary | `GET /api/v1/reports/daily-summary?from&to…` | json (as before) | owner |
| Attendance (27 columns, streamed: the original 25, then Employment type, Agency) | `GET /api/v1/reports/attendance.csv?from&to…` | csv | owner |
| Absences (15 columns, streamed: the original 13, then Employment type, Agency) | `GET /api/v1/reports/absences.csv?from&to…` | csv | owner |
| Shift roster | `GET /api/v1/reports/shift.csv?date…` | csv | owner |
| Dashboard summary | `GET /api/v1/analytics/dashboard?…` | json (as before) | owner, supervisor |
| Salary sheet | `GET /api/v1/payroll/:month/salary.csv` | csv (`xlsx`, `pdf` too) | owner, accountant (payroll module); **only once the month is approved** (409 `NOT_APPROVED` before) |
| Payroll register | `GET /api/v1/payroll/:month/register?format=xlsx\|pdf` | xlsx, pdf | owner, accountant; **only once the month is approved** (the JSON draft stays available) |
| Statement of one employee | `GET /api/v1/reports/employee-month/:employeeId?month=YYYY-MM` | json | owner, supervisor (own team) |
| Statements of everyone in scope | `GET /api/v1/reports/employee-month/all?month=YYYY-MM` | xlsx (`pdf` too) | owner, supervisor (own team) |
| My statement (employee) | `GET /api/v1/me/month-statement?month=YYYY-MM` | json (`pdf` too) | the employee |

Every file is `Content-Disposition: attachment` with `Cache-Control: no-store`. Content types: `text/csv; charset=utf-8`,
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/pdf`.

The rows of the three formats are the same rows: each route builds its table once and hands it to the format.
`hours` and `overtime` keep their pinned columns in every format (`test/exports.test.ts`). Columns added in later releases
are only ever appended after the original ones, in every format, so a spreadsheet or import that reads columns by
position keeps working (`test/export-headers.test.ts` pins the original header sequences).

## Excel (`lib/export.ts`, exceljs)

- A title block (company, report title, filter lines such as "Period", "Workplace", "Supervisor's team",
  "Generated <time> IST"), a blank row, then a bold header row that stays frozen while scrolling.
- Typed cells: numbers stay numbers, hours are numbers with two decimals, dates are dates, money is `₹#,##0.00`,
  percentages are percentages. Columns whose header says ID or code stay text (codes like `007` keep their zeros).
- A bold **Total** row where the report has totals (hours, overtime, monthly, daily summary, salary sheet).
- Auto column widths; the sheet is named after the report; the dashboard and the bulk statements have several sheets.
- **Formula injection:** text is always written as a text cell in a Text-formatted (`@`) column and never as a formula,
  so `=HYPERLINK(…)`, `+91…`, `-…` or `@…` show exactly as typed and cannot run, even after editing the cell. (The CSV keeps
  its own guard: such values are prefixed with an apostrophe.)
- Written as a stream: the long exports (attendance, absences) are read a date range at a time and never held in memory.
  More than 1,000,000 rows is refused (`422 XLSX_TOO_MANY_ROWS`); Excel itself stops at 1,048,576.

## PDF (`lib/export.ts`, pdfkit)

- A4; landscape automatically when the columns do not fit upright.
- Header on the first page of each section: "GeoAttend", company name, report title, filter lines and the generated
  time; on later pages a one-line header. The table header repeats on every page; zebra rows; long text wraps;
  "Page x of y" in the footer.
- Font: DejaVu Sans Condensed, bundled at `apps/api/assets/fonts` with its licence (`DejaVu-LICENSE.txt`, Bitstream Vera
  licence + public domain changes: free to use, embed and redistribute). The PDF built-in Helvetica cannot print `₹`:
  pdfkit measures U+20B9 as 0 wide and prints nothing (checked 20 Nov 2026). Only the glyphs used are embedded.
  Not covered: Indian scripts (Devanagari, Tamil, …) — a name written in them prints as empty boxes; adding a Noto font
  per script is the fix if needed.
- Readability: the attendance, absences and shift roster PDFs leave out the UTC copies of times that they also show in
  local time (Excel and CSV keep every column).
- **Size limit: 2,000 table rows per PDF** (`PDF_MAX_ROWS`, about 70 landscape pages). Above it the request is refused
  before anything is written: `422 PDF_TOO_MANY_ROWS`, message "This report has N rows. A PDF holds at most 2,000 —
  download Excel instead, or choose a shorter period." No audit entry is written for a refused file.

## Audit

Every download writes `audit_logs.action = 'report.export'` with `resource_type = '<report>_<format>'` (`hours_csv`,
`hours_xlsx`, `hours_pdf`, `attendance_xlsx`, `employee_month_pdf`, `employee_month_all_xlsx`, `dashboard_pdf`,
`salary_xlsx`, …) and the filters, `format` and row count in `after_data`. As for the streamed CSVs, the entry is written
once the rows are known and before the file completes, so a download never finishes without its entry.

Payroll reports (YTD pay, reimbursements, PF and IT statements, bulk payslips) use the same scheme; see
docs/PAYROLL-REPORTS.md.

## Monthly statement per employee (`modules/reports/statement.ts`)

One row per calendar day: date, weekday, shift name and times, status, check-in, check-out (local time at the shift's
time zone; `(+1)` when the next day), worked hours, late minutes, early-leave minutes, overtime hours, pending hours
(not counted) and notes (late, left early, manually approved, corrected, disputed, no check-out, worked on a holiday,
missed shift, several shifts). Statuses: Present, Absent, Leave (type), Half-day leave (type), Holiday (name), Week off
(no shift rostered), Pending verification, Not recorded yet (today), Upcoming (after today, not counted), Before
joining / After leaving.

The header holds the employee's name, code, department, designation, workplace, supervisor and the month, with the
month's totals: days present / absent / on leave / holidays / week offs / pending, late days, left-early days, hours,
overtime and attendance % (present ÷ (present + absent)).

**The numbers are the monthly report's**: the totals are the employee's row of `monthlySummary` (the function behind
`GET /reports/monthly`), the days are judged from the same roster with the same leave, holiday and no-show rules, and
the hours come from the same engine (`loadWorkRecords` + `splitRecords`), so the days add up to the totals. A record
waiting for verification appears on its day as "Pending verification" with its time apart and is never counted.
`test/exports.test.ts` checks equality with `/reports/monthly` (filtered by the employee and for the whole company).

Access: owners see any employee of their company; supervisors only their own team at their sites (the route declares
`scope: 'employee'`, so other ids answer 404, exactly like every other `:id` route); another company's id answers 404.
Employees read their own statement at `/api/v1/me/month-statement` (json or pdf).

**Bulk:** `employee-month/all` makes one Excel file with a "Summary" sheet and one sheet per employee, or one PDF with a
summary and each employee starting on a new page. At most **300 employees per file** (`STATEMENT_MAX_EMPLOYEES`);
above it `422 TOO_MANY_EMPLOYEES` — filter by workplace or supervisor. The PDF row limit applies too (a month is ~31
rows per employee, so a PDF holds about 60 employees; Excel has no such limit).

## Dependencies

| Package | Version | Licence | Why |
|---|---|---|---|
| `exceljs` | 4.4.0 | MIT | Real .xlsx with styles, number formats, frozen panes and a streaming writer; the de-facto Node library. SheetJS's free build cannot write styles and is no longer published on npm. |
| `pdfkit` | 0.20.2 | MIT | Programmatic PDF with embedded TrueType subsets (₹), page buffering for "Page x of y"; no headless browser. |
| DejaVu Sans Condensed | 2.37 | Bitstream Vera + public domain | Unicode font with ₹, compact enough for wide tables. |

The 188 packages they add (checked from package-lock.json, 20 Nov 2026): 169 MIT, 9 ISC, 2 BSD-3-Clause
(duplexer2, ieee754), 3 Apache-2.0 (crc-32, readdir-glob, @swc/helpers), 1 Unlicense (big-integer), MIT/X11 (chainsaw),
`MIT AND Zlib` (pako), `MIT OR GPL-3.0-or-later` (jszip, used under MIT), png-js (MIT in its LICENSE file) and
`buffers@0.1.1` (no licence field; by the author of chainsaw, an old dependency of exceljs's xlsx reader `unzipper`).
None is copyleft-only. Open item: confirm `buffers` with legal or accept it as it is only used to read .xlsx files,
which the API never does (it only writes them).
