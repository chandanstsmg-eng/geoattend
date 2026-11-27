/**
 * Payroll report files (docs/PAYROLL-REPORTS.md): the YTD pay statement, reimbursements, PF statement and IT statement as
 * PDF, Excel and CSV, built from the report data of payroll-reports.service.ts (so a file holds exactly what the JSON
 * holds), and the bulk payslips of a month (one PDF, or a zip of PDFs).
 *
 *   PDF   one section per employee (their details above their months, the FY total under them), lib/export.ts renderPdf.
 *   Excel / CSV  one flat table: employee columns, a row per employee-month, an "FY total" row per employee and, for
 *         several employees, a grand total. CSV is lib/csv.ts (UTF-8 BOM, CRLF, formula-injection protection) as every export.
 * Audit: `report.export`, resourceType `<base>_<format>`, with the filters, the format and the row count.
 */
import { DateTime } from 'luxon';
import { one } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { toCsv } from '../../lib/csv.js';
import { orgTimezone } from '../../lib/dates.js';
import { sendReport, type Column, type Section } from '../../lib/export.js';
import { zip } from '../../lib/zip.js';
import { companyName, type Ctx } from '../reports/report-files.js';
import { completePayslipDoc, payslipFileName, renderPayslipPdf, renderPayslipsPdf, type PayslipDoc } from './payroll-files.js';
import type { ItStatement, PfStatement, ReimbursementReport, YtdStatement } from './payroll-reports.service.js';

export type StatementFormat = 'pdf' | 'xlsx' | 'csv';

const monthLabel = (m: string) => DateTime.fromISO(`${m}-01`).toFormat('LLL yyyy');
const fyLabel = (fy: string) => `Financial year ${fy.replace('-', '–')} (April ${fy.slice(0, 4)} – March ${Number(fy.slice(0, 4)) + 1})`;
const money = (key: string, header: string): Column => ({ key, header, type: 'currency' });
const text = (key: string, header: string): Column => ({ key, header, type: 'text' });
const num = (key: string, header: string): Column => ({ key, header, type: 'number' });

type Cells = Record<string, unknown>;
interface Block { title: string; lines: string[]; rows: Cells[]; total: Cells; employee: Cells }

interface StatementSpec {
  base: string;
  format: StatementFormat;
  query: Record<string, unknown>;
  filename: string;
  title: string;
  lines: string[];
  /** Columns of the month rows; `month` is the first. */
  columns: Column[];
  /** Columns identifying the employee in the flat (Excel / CSV) table. */
  employeeColumns: Column[];
  blocks: Block[];
  /** All employees together (shown when there is more than one). */
  grand?: Cells;
  /** Extra PDF / Excel sections after the main table (not in the CSV). */
  more?: Section[];
  /** Whether the flat table names the employee on each row (false: one employee, named in the lines). */
  flatEmployee: boolean;
  /** PDF with several employees: a first table with a row per employee (their FY totals) and the grand total. */
  summary?: { columns: Column[]; rows: Cells[]; totals: Cells };
}

/** The name printed on payroll documents: the legal name from the payslip details, else the company name. */
const documentCompany = async (orgId: string) => (await one(`SELECT legal_name FROM payroll_settings WHERE org_id = $1`, [orgId]))?.legal_name || (await companyName(orgId));

/** Writes a statement as PDF (a section per employee) or Excel / CSV (one flat table), with its audit entry. */
async function sendStatement({ user, req, res }: Ctx, s: StatementSpec) {
  const record = (rows: number) => audit({ actor: user, action: 'report.export', resourceType: `${s.base}_${s.format}`, after: { ...s.query, format: s.format, rows }, req });
  const several = s.blocks.length > 1;
  if (s.format === 'pdf') {
    // Several employees: the summary first (titled as the report), then each employee under it; one employee: their months.
    const summary: Section[] = several && s.summary ? [{ title: s.title, columns: s.summary.columns, rows: s.summary.rows, totals: s.summary.totals }] : [];
    const sections: Section[] = [
      ...summary,
      ...s.blocks.map((b, i): Section => ({ title: several ? b.title : s.title, lines: several ? b.lines : [], columns: s.columns, rows: b.rows, totals: b.total, newPage: i === 0 && !summary.length ? undefined : false })),
    ];
    if (!sections.length) sections.push({ title: s.title, columns: s.columns, rows: [] });
    for (const m of s.more ?? []) sections.push({ ...m, newPage: false });
    return sendReport(res, { format: 'pdf', filename: s.filename, title: s.title, company: await documentCompany(user.orgId), timezone: await orgTimezone(user.orgId).catch(() => undefined), lines: s.lines, sections, record });
  }
  const columns = s.flatEmployee ? [...s.employeeColumns, ...s.columns] : s.columns;
  const rows: Cells[] = s.blocks.flatMap((b) => [...b.rows.map((r) => ({ ...b.employee, ...r })), { ...b.employee, ...b.total }]);
  if (several && s.grand) rows.push({ ...Object.fromEntries(s.employeeColumns.map((c, i) => [c.key!, i === 0 ? 'Total' : i === 1 ? 'All employees' : ''])), ...s.grand });
  if (s.format === 'csv') {
    await record(rows.length);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${s.filename.replace(/[^A-Za-z0-9._-]+/g, '_')}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(toCsv(columns.map((c) => c.header), rows.map((r) => columns.map((c) => r[c.key!] ?? ''))));
    return rows.length;
  }
  return sendReport(res, {
    format: 'xlsx', filename: s.filename, title: s.title, company: await documentCompany(user.orgId), timezone: await orgTimezone(user.orgId).catch(() => undefined), lines: s.lines,
    sections: [{ title: s.title, columns, rows }, ...(s.more ?? [])],
    record,
  });
}

const fileMonth = (format: StatementFormat) => (m: string) => (format === 'pdf' ? monthLabel(m) : m);
const who = (e: { employeeCode: string | null; fullName: string }) => `${e.fullName}${e.employeeCode ? ` (${e.employeeCode})` : ''}`;
const slug = (e: { employeeCode: string | null; fullName: string } | undefined) => (e ? `_${String(e.employeeCode ?? e.fullName).replace(/[^A-Za-z0-9_-]+/g, '_')}` : '');
/** `own`: the employee's copy (/me), which counts processed months only (those whose payslips are published). */
const scopeLines = (fy: string, official: string[], own = false) => [
  fyLabel(fy),
  `${own ? 'Processed' : 'Approved'} months included: ${official.length ? official.map(monthLabel).join(', ') : 'none yet'}`,
];

// ───────────────────────────── YTD pay statement ─────────────────────────────

export function ytdColumns(st: YtdStatement) {
  return [
    text('month', 'Month'),
    num('paidDays', 'Paid days'),
    num('lopDays', 'LOP days'),
    ...st.columns.earnings.map((c) => money(`e_${c.code}`, c.label)),
    money('gross', 'Gross earnings'),
    ...st.columns.deductions.map((c) => money(`d_${c.code}`, c.label)),
    money('totalDeductions', 'Total deductions'),
    money('reimbursements', 'Reimbursements (not taxed)'),
    money('netPay', 'Net pay'),
  ];
}

const ytdCells = (st: YtdStatement, t: { earnings: Record<string, number>; gross: number; deductions: Record<string, number>; totalDeductions: number; reimbursements: number; netPay: number }) => ({
  ...Object.fromEntries(st.columns.earnings.map((c) => [`e_${c.code}`, t.earnings[c.code] ?? 0])),
  gross: t.gross,
  ...Object.fromEntries(st.columns.deductions.map((c) => [`d_${c.code}`, t.deductions[c.code] ?? 0])),
  totalDeductions: t.totalDeductions,
  reimbursements: t.reimbursements,
  netPay: t.netPay,
});

export function sendYtdFile(ctx: Ctx, format: StatementFormat, st: YtdStatement, query: Record<string, unknown>) {
  const mf = fileMonth(format);
  const one = query.employeeId ? st.employees[0]?.employee : undefined;
  // Up to a chosen month: the period is said in the header, the total row and the file name.
  const upTo = st.throughMonth;
  const totalLabel = upTo ? `Total to ${monthLabel(upTo)}` : 'FY total';
  const periodLines = upTo ? [`Year to date: ${monthLabel(st.from)} – ${monthLabel(upTo)}`] : [];
  const blocks: Block[] = st.employees.map((e) => ({
    title: who(e.employee),
    lines: [[e.employee.designation, e.employee.department].filter(Boolean).join(' · '), `PAN: ${e.employee.pan ?? '—'}   UAN: ${e.employee.uan ?? '—'}`].filter(Boolean),
    employee: { code: e.employee.employeeCode ?? '', name: e.employee.fullName },
    rows: e.months.map((m) => ({ month: mf(m.month), paidDays: m.paidDays ?? '', lopDays: m.lopDays, ...ytdCells(st, m) })),
    total: { month: totalLabel, paidDays: '', lopDays: e.totals.lopDays, ...ytdCells(st, e.totals) },
  }));
  return sendStatement(ctx, {
    base: 'payroll_ytd', format, query, filename: `ytd_pay_${st.fy}${upTo ? `_to_${upTo}` : ''}${slug(one)}`, title: 'Year-to-date pay statement',
    lines: [...scopeLines(st.fy, st.officialMonths, query.own === true), ...periodLines, ...(one ? [`Employee: ${who(one)}${[one.designation, one.department].filter(Boolean).map((v) => ` · ${v}`).join('')}`, `PAN: ${one.pan ?? '—'}   UAN: ${one.uan ?? '—'}`] : [`Employees: ${st.employees.length}`]), 'Reimbursements are paid with salary and are not part of gross earnings.'],
    columns: ytdColumns(st), employeeColumns: [text('code', 'Employee ID'), text('name', 'Employee')], blocks, flatEmployee: !one,
    grand: { month: totalLabel, paidDays: '', lopDays: st.totals.lopDays, ...ytdCells(st, st.totals) },
    summary: {
      columns: [text('code', 'Employee ID'), text('name', 'Employee'), num('months', 'Months'), num('lopDays', 'LOP days'), money('gross', 'Gross earnings'), money('totalDeductions', 'Total deductions'), money('reimbursements', 'Reimbursements (not taxed)'), money('netPay', 'Net pay')],
      rows: st.employees.map((e) => ({ code: e.employee.employeeCode ?? '', name: e.employee.fullName, months: e.months.length, lopDays: e.totals.lopDays, gross: e.totals.gross, totalDeductions: e.totals.totalDeductions, reimbursements: e.totals.reimbursements, netPay: e.totals.netPay })),
      totals: { code: 'Total', name: `${st.employees.length} employees`, months: '', lopDays: st.totals.lopDays, gross: st.totals.gross, totalDeductions: st.totals.totalDeductions, reimbursements: st.totals.reimbursements, netPay: st.totals.netPay },
    },
  });
}

// ───────────────────────────── reimbursements ─────────────────────────────

export function sendReimbursementFile(ctx: Ctx, format: StatementFormat, r: ReimbursementReport, query: Record<string, unknown>) {
  const mf = fileMonth(format);
  const columns = [text('month', 'Month'), text('code', 'Employee ID'), text('name', 'Employee'), text('label', 'Reimbursement'), money('amount', 'Amount')];
  const rows = r.items.map((i) => ({ month: mf(i.month), code: i.employeeCode ?? '', name: i.fullName, label: i.label, amount: i.amount }));
  const total = { month: 'Total', code: '', name: '', label: `${r.items.length} item${r.items.length === 1 ? '' : 's'}`, amount: r.total };
  const more: Section[] = [
    { title: 'By employee', columns: [text('code', 'Employee ID'), text('name', 'Employee'), num('count', 'Items'), money('amount', 'Amount')], rows: r.byEmployee.map((e) => ({ code: e.employeeCode ?? '', name: e.fullName, count: e.count, amount: e.amount })), totals: { code: 'Total', name: '', count: r.items.length, amount: r.total } },
    { title: 'By month', columns: [text('month', 'Month'), num('count', 'Items'), money('amount', 'Amount')], rows: r.byMonth.map((m) => ({ month: mf(m.month), count: m.count, amount: m.amount })), totals: { month: 'Total', count: r.items.length, amount: r.total } },
  ];
  const lines = [`Period: ${monthLabel(r.from)} – ${monthLabel(r.to)} (approved months only)`, ...(query.employeeId && r.items[0] ? [`Employee: ${who(r.items[0])}`] : []), 'Reimbursements are paid with salary; they are not earnings and are not taxed through payroll.'];
  const filename = `reimbursements_${r.from}_${r.to}`;
  if (format === 'csv' || format === 'xlsx') {
    // One table (items and their total); Excel adds the two summaries as their own sheets.
    return sendStatement(ctx, { base: 'payroll_reimbursements', format, query, filename, title: 'Reimbursement report', lines, columns, employeeColumns: [], blocks: [{ title: '', lines: [], employee: {}, rows, total }], flatEmployee: false, more: format === 'xlsx' ? more : undefined });
  }
  return sendStatement(ctx, { base: 'payroll_reimbursements', format, query, filename, title: 'Reimbursement report', lines, columns, employeeColumns: [], blocks: [{ title: 'Reimbursement report', lines: [], employee: {}, rows, total }], flatEmployee: false, more });
}

// ───────────────────────────── PF statement ─────────────────────────────

export const PF_NOTE = 'Statement of PF contributions for information. It is not an ECR or a challan; employer shares are worked out for this statement from the PF rate in payroll settings.';

export function sendPfFile(ctx: Ctx, format: StatementFormat, st: PfStatement, query: Record<string, unknown>) {
  const mf = fileMonth(format);
  const b = st.basis;
  const columns = [
    text('month', 'Month'),
    money('pfWages', 'PF wages'),
    money('employeeShare', `Employee share (${b.employerRate}%)`),
    money('employerEpf', `Employer EPF (${Math.round((b.employerRate - b.epsRate) * 100) / 100}%)`),
    money('employerEps', `Employer EPS (${b.epsRate}% up to ₹${b.epsWageCeiling.toLocaleString('en-IN')})`),
    money('employerTotal', 'Employer total'),
    money('total', 'Total contribution'),
  ];
  const cells = (t: Omit<PfStatement['totals'], never>) => ({ pfWages: t.pfWages, employeeShare: t.employeeShare, employerEpf: t.employerEpf, employerEps: t.employerEps, employerTotal: t.employerTotal, total: t.total });
  const one = query.employeeId ? st.employees[0]?.employee : undefined;
  const blocks: Block[] = st.employees.map((e) => ({
    title: who(e.employee),
    lines: [`UAN: ${e.employee.uan ?? '—'}   PF number: ${e.employee.pfNumber ?? '—'}`],
    employee: { code: e.employee.employeeCode ?? '', name: e.employee.fullName, uan: e.employee.uan ?? '', pfNumber: e.employee.pfNumber ?? '' },
    rows: e.months.map((m) => ({ month: mf(m.month), ...cells(m) })),
    total: { month: 'FY total', ...cells(e.totals) },
  }));
  return sendStatement(ctx, {
    base: 'payroll_pf_statement', format, query, filename: `pf_statement_${st.fy}${slug(one)}`, title: 'PF statement (year to date)',
    lines: [...scopeLines(st.fy, st.officialMonths), ...(one ? [`Employee: ${who(one)}`, `UAN: ${one.uan ?? '—'}   PF number: ${one.pfNumber ?? '—'}`] : [`Employees: ${st.employees.length}`]), PF_NOTE],
    columns, employeeColumns: [text('code', 'Employee ID'), text('name', 'Employee'), text('uan', 'UAN'), text('pfNumber', 'PF number')], blocks, flatEmployee: !one,
    grand: { month: 'FY total', ...cells(st.totals) },
    summary: {
      columns: [text('code', 'Employee ID'), text('name', 'Employee'), text('uan', 'UAN'), ...columns.slice(1)],
      rows: st.employees.map((e) => ({ code: e.employee.employeeCode ?? '', name: e.employee.fullName, uan: e.employee.uan ?? '', ...cells(e.totals) })),
      totals: { code: 'Total', name: `${st.employees.length} employees`, uan: '', ...cells(st.totals) },
    },
  });
}

// ───────────────────────────── IT statement ─────────────────────────────

export const IT_NOTE = 'Salary and TDS statement for information. It is not Form 16 or Form 16A; TDS is as deducted on the payslips. Reimbursements are not part of taxable gross.';

export function sendItFile(ctx: Ctx, format: StatementFormat, st: ItStatement, query: Record<string, unknown>) {
  const mf = fileMonth(format);
  const columns = [text('month', 'Month'), money('taxableGross', 'Taxable gross salary'), money('professionalTax', 'Professional tax'), money('tds', 'TDS deducted'), money('reimbursementsExcluded', 'Reimbursements (excluded)')];
  const cells = (t: ItStatement['totals']) => ({ taxableGross: t.taxableGross, professionalTax: t.professionalTax, tds: t.tds, reimbursementsExcluded: t.reimbursementsExcluded });
  const one = query.employeeId ? st.employees[0]?.employee : undefined;
  const blocks: Block[] = st.employees.map((e) => ({
    title: who(e.employee),
    lines: [`PAN: ${e.employee.pan ?? '—'}`],
    employee: { code: e.employee.employeeCode ?? '', name: e.employee.fullName, pan: e.employee.pan ?? '' },
    rows: e.months.map((m) => ({ month: mf(m.month), ...cells(m) })),
    total: { month: 'FY total', ...cells(e.totals) },
  }));
  return sendStatement(ctx, {
    base: 'payroll_it_statement', format, query, filename: `it_statement_${st.fy}${slug(one)}`, title: 'Income tax statement (salary and TDS)',
    lines: [...scopeLines(st.fy, st.officialMonths, query.own === true), ...(one ? [`Employee: ${who(one)}`, `PAN: ${one.pan ?? '—'}`] : [`Employees: ${st.employees.length}`]), IT_NOTE],
    columns, employeeColumns: [text('code', 'Employee ID'), text('name', 'Employee'), text('pan', 'PAN')], blocks, flatEmployee: !one,
    grand: { month: 'FY total', ...cells(st.totals) },
    summary: {
      columns: [text('code', 'Employee ID'), text('name', 'Employee'), text('pan', 'PAN'), ...columns.slice(1)],
      rows: st.employees.map((e) => ({ code: e.employee.employeeCode ?? '', name: e.employee.fullName, pan: e.employee.pan ?? '', ...cells(e.totals) })),
      totals: { code: 'Total', name: `${st.employees.length} employees`, pan: '', ...cells(st.totals) },
    },
  });
}

// ───────────────────────────── bulk payslips ─────────────────────────────

/** Every payslip of a month as one PDF (a page or more each) or a zip of one PDF per employee, audited once. */
export async function sendBulkPayslips({ user, req, res }: Ctx, format: 'pdf' | 'zip', month: string, docs: PayslipDoc[]) {
  const timezone = await orgTimezone(user.orgId).catch(() => undefined);
  const full: PayslipDoc[] = [];
  for (const d of docs) full.push(await completePayslipDoc(user.orgId, d));
  let body: Buffer;
  if (format === 'pdf') body = await renderPayslipsPdf(full, `Payslips ${monthLabel(month)}`, timezone);
  else {
    const files = [];
    for (const d of full) files.push({ name: payslipFileName(d), data: await renderPayslipPdf(d, timezone) });
    body = zip(files);
  }
  await audit({ actor: user, action: 'report.export', resourceType: `payslips_bulk_${format}`, after: { month, format, rows: docs.length }, req });
  res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="payslips_${month}.${format}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', body.length);
  res.end(body);
}
