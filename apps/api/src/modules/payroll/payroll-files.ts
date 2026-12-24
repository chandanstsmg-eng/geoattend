/**
 * Payroll files, all built from the register (buildRegister) and the payslip lines (payslipLines), so a file can
 * never disagree with the screens:
 *   salarySheet      the salary sheet's columns and rows (CSV, Excel and PDF of GET /payroll/:month/salary.csv)
 *   sendRegisterFile the payroll register as Excel or PDF (GET /payroll/:month/register?format=xlsx|pdf): ₹ money
 *                    columns, a totals row, landscape PDF (lib/export.ts sendTable)
 *   sendPayslipPdf   one payslip, A4 portrait (GET /payroll/payslips/:id?format=pdf, GET /me/payslips/:id?format=pdf):
 *                    company and employee blocks (identity masked; the salary rate is not printed), earnings | deductions
 *                    with FY-to-date, loan EMIs (lines.loans), how each statutory deduction was worked out
 *                    (statutoryBasis), reimbursements, net pay in words; renderPayslipsPdf: many in one PDF (bulk)
 * Every file is audited as the other exports: action `report.export`, resourceType payroll_register_<format> or payslip_pdf.
 */
import PDFDocument from 'pdfkit';
import { DateTime } from 'luxon';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { orgTimezone } from '../../lib/dates.js';
import { PDF_FONTS, generatedLine, sendTable, type Column } from '../../lib/export.js';
import { companyName } from '../reports/report-files.js';
import { payslipLines, registerRow, statutoryBasis, type BasisLine, type RegisterRow, type RegisterTotals, type RunStatus, type PayslipDetails, type PayslipLines } from './payroll.service.js';
import { EMPLOYEE_SCOPE, employeeInfo, maskedAadhaar, payslipYtd, slipFigures, type EmployeeInfo, type LoanLine, type PayslipYtd, type ReportScope } from './payroll-reports.service.js';

const r2 = (n: number) => Math.round(n * 100) / 100;

type Register = { month: string; status: RunStatus; run: { revision: number } | null; rows: RegisterRow[]; totals: RegisterTotals };

/**
 * The salary sheet. The first 16 columns keep the headers, order and meaning of earlier releases (people's
 * spreadsheets read them by position): "Advances + deductions" is every deduction together, statutory and
 * carried-forward included, so Gross − "Advances + deductions" = "Net pay" as before. New columns only follow them.
 */
export const SALARY_SHEET_LEGACY_HEAD = ['Month', 'Status', 'Employee ID', 'Employee', 'Pay type', 'Rate', 'Payable days', 'Loss-of-pay days', 'Hours worked', 'Overtime hours', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay'] as const;

export function salarySheet(month: string, register: Register) {
  // A month with reimbursements gets one more column at the end (Net pay = Gross − "Advances + deductions" + Reimbursement);
  // other months keep exactly the columns of earlier releases.
  const reimbursed = register.rows.some((r) => (r.reimbursement ?? 0) > 0);
  // Likewise loan and advance instalments (already inside "Advances + deductions" and "Total deductions"): a column at the end.
  const loans = register.rows.some((r) => (r.loans ?? 0) > 0);
  // And PF wages (what PF was worked out on), when anyone had PF taken.
  const pfWages = register.rows.some((r) => (r.pfWages ?? 0) > 0);
  const head = [
    ...SALARY_SHEET_LEGACY_HEAD,
    'Department', 'Gross earnings', 'Carried forward from last month', 'PF (employee)', 'ESI (employee)', 'Professional tax', 'TDS', 'Total deductions', 'Carried forward to next month',
    ...(pfWages ? ['PF wages'] : []),
    ...(reimbursed ? ['Reimbursement'] : []),
    ...(loans ? ['Loan EMI'] : []),
  ];
  const table = register.rows.map((r) => [
    month, register.status, r.employeeCode, r.fullName, r.payType, r.rate, r.daysPayable ?? '', r.lossOfPayDays,
    r.hoursWorked.toFixed(2), r.overtimeHours, r.earnings.basic, r.earnings.lossOfPay, r.earnings.overtime, r2(r.earnings.bonus + r.earnings.allowance), r.deductions.total, r.netPay,
    r.department ?? '', r.earnings.gross, r.deductions.carriedForward, r.deductions.pf, r.deductions.esi, r.deductions.professionalTax, r.deductions.tds, r.deductions.total, r.carryForwardToNextMonth,
    ...(pfWages ? [r.pfWages ?? 0] : []),
    ...(reimbursed ? [r.reimbursement ?? 0] : []),
    ...(loans ? [r.loans ?? 0] : []),
  ]);
  return { head, table };
}

const monthText = (month: string) => DateTime.fromISO(`${month}-01`).toFormat('LLLL yyyy');
const statusText = (s: RunStatus) => (s === 'PAID' ? 'Paid' : s === 'APPROVED' ? 'Approved' : 'Draft — not approved');

const money = (key: string, header: string): Column => ({ key, header, type: 'currency' });
const REGISTER_COLUMNS: Column[] = [
  { key: 'code', header: 'Employee ID', type: 'text' },
  { key: 'name', header: 'Employee', type: 'text' },
  { key: 'department', header: 'Department', type: 'text' },
  { key: 'payType', header: 'Pay type', type: 'text' },
  money('rate', 'Rate'),
  { key: 'daysPayable', header: 'Payable days', type: 'number' },
  { key: 'lop', header: 'LOP days', type: 'number' },
  { key: 'hours', header: 'Hours worked', type: 'hours' },
  { key: 'otHours', header: 'Overtime hours', type: 'hours' },
  money('basic', 'Basic'),
  money('lossOfPay', 'Loss of pay'),
  money('overtime', 'Overtime pay'),
  money('bonus', 'Bonus'),
  money('allowance', 'Allowance'),
  money('gross', 'Gross earnings'),
  money('pf', 'PF (employee)'),
  money('esi', 'ESI (employee)'),
  money('pt', 'Professional tax'),
  money('tds', 'TDS'),
  money('advance', 'Advance recovery'),
  money('other', 'Other deductions'),
  money('carriedIn', 'Carried forward in'),
  money('deductions', 'Total deductions'),
  money('net', 'Net pay'),
  money('carryOut', 'Carry forward to next month'),
];

const registerCells = (e: RegisterRow['earnings'], d: RegisterRow['deductions']) => ({
  basic: e.basic, lossOfPay: e.lossOfPay, overtime: e.overtime, bonus: e.bonus, allowance: e.allowance, gross: e.gross,
  pf: d.pf, esi: d.esi, pt: d.professionalTax, tds: d.tds, advance: d.advance, other: d.other, carriedIn: d.carriedForward, deductions: d.total,
});

/**
 * The register as rows keyed by REGISTER_COLUMNS, and its totals row (the register's own totals). A month with
 * reimbursements adds that column before Net pay; a month with loan instalments adds "Loan EMI" before Advance recovery;
 * a month with PF taken adds "PF wages" before PF (employee).
 */
export function registerTable(register: Register) {
  const reimbursed = register.rows.some((r) => (r.reimbursement ?? 0) > 0);
  const loaned = register.rows.some((r) => (r.loans ?? 0) > 0);
  const pfTaken = register.rows.some((r) => (r.pfWages ?? 0) > 0);
  const columns = REGISTER_COLUMNS.flatMap((c) =>
    c.key === 'net' && reimbursed ? [money('reimbursement', 'Reimbursement'), c]
      : c.key === 'advance' && loaned ? [money('loans', 'Loan EMI'), c]
        : c.key === 'pf' && pfTaken ? [money('pfWages', 'PF wages'), c]
          : [c],
  );
  const rows = register.rows.map((r) => ({
    code: r.employeeCode ?? '', name: r.fullName, department: r.department ?? '', payType: r.payType, rate: r.rate, daysPayable: r.daysPayable ?? '', lop: r.lossOfPayDays,
    hours: r.hoursWorked, otHours: r.overtimeHours, ...registerCells(r.earnings, r.deductions), ...(pfTaken ? { pfWages: r.pfWages ?? 0 } : {}), ...(loaned ? { loans: r.loans ?? 0 } : {}), ...(reimbursed ? { reimbursement: r.reimbursement ?? 0 } : {}), net: r.netPay, carryOut: r.carryForwardToNextMonth,
  }));
  const t = register.totals;
  const totals = {
    code: 'Total', name: `${t.employees} employee${t.employees === 1 ? '' : 's'}`, department: '', payType: '', rate: '', daysPayable: '', lop: r2(register.rows.reduce((n, r) => n + r.lossOfPayDays, 0)),
    hours: r2(register.rows.reduce((n, r) => n + r.hoursWorked, 0)), otHours: r2(register.rows.reduce((n, r) => n + r.overtimeHours, 0)),
    ...registerCells(t.earnings, t.deductions), ...(pfTaken ? { pfWages: t.pfWages ?? 0 } : {}), ...(loaned ? { loans: t.loans ?? 0 } : {}), ...(reimbursed ? { reimbursement: t.reimbursement ?? 0 } : {}), net: t.netPay, carryOut: t.carryForwardToNextMonth,
  };
  return { columns, rows, totals };
}

interface Ctx { user: AuthUser; req: any; res: any }

/** The payroll register as Excel or PDF. A month not yet approved is a draft, and its file says so. */
export async function sendRegisterFile({ user, req, res }: Ctx, format: 'xlsx' | 'pdf', register: Register) {
  const { columns, rows, totals } = registerTable(register);
  const draft = register.status === 'DRAFT';
  return sendTable(res, {
    format,
    filename: `payroll_register_${register.month}${draft ? '_draft' : ''}`,
    title: `Payroll register${draft ? ' (draft — not approved)' : ''}`,
    company: await companyName(user.orgId),
    timezone: await orgTimezone(user.orgId).catch(() => undefined),
    lines: [`Month: ${monthText(register.month)}`, `Status: ${statusText(register.status)}${register.run && register.run.revision > 1 ? ` (revision ${register.run.revision})` : ''}`, `Employees: ${register.totals.employees}`],
    columns,
    rows,
    totals,
    record: (n) => audit({ actor: user, action: 'report.export', resourceType: `payroll_register_${format}`, after: { month: register.month, format, rows: n, approved: !draft }, req }),
  });
}

// ───────────────────────────── payslip PDF ─────────────────────────────

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n: number) => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const below1000 = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? below100(n % 100) : ''].filter(Boolean).join(' ');

/** A rupee amount in words, Indian numbering (lakh, crore): 12345.5 → "Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only". */
export function rupeesInWords(amount: number) {
  const paise = Math.round(Math.abs(amount) * 100) % 100;
  let n = Math.floor(Math.round(Math.abs(amount) * 100) / 100);
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  n %= 10_000_000;
  if (crore) parts.push(`${crore >= 1000 ? rupeesInWords(crore).replace(/^Rupees | Only$/g, '') : below1000(crore)} Crore`);
  const lakh = Math.floor(n / 100_000);
  n %= 100_000;
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  const rupees = parts.join(' ') || 'Zero';
  return `Rupees ${rupees}${paise ? ` and ${below100(paise)} Paise` : ''} Only`;
}

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupee = (n: number) => `${n < 0 ? '−' : ''}₹${inr.format(Math.abs(n))}`;

export interface PayslipDoc {
  id: string;
  month: string;
  status: string;
  paidAt?: Date | string | null;
  superseded?: boolean;
  companyName: string | null;
  data: any;
  /** Company details and the employee's statutory numbers (payroll.service.ts payslipDetailsFor); printed when set. */
  details?: PayslipDetails | null;
  /** Current employee details (workplace, date of joining, Aadhaar last 4); loaded by sendPayslipPdf when not given. */
  employee?: EmployeeInfo | null;
  /** FY-to-date figures by line; loaded by sendPayslipPdf when not given (no YTD column without it). */
  ytd?: PayslipYtd | null;
  /** The payslip's lines when already worked out (payslipLines(data) otherwise). */
  lines?: PayslipLines | null;
  /** The employee's own copy (/me): its YTD counts processed months only, and its footnote says so. */
  ownCopy?: boolean;
  /** How the statutory deductions were worked out (statutoryBasis(data) otherwise). */
  basis?: BasisLine[] | null;
}

const MODE = { BANK: 'Bank transfer', CASH: 'Cash', CHEQUE: 'Cheque' } as Record<string, string>;

/** A new A4 portrait document with the bundled fonts, and a promise of its bytes. */
function payslipDocument(title: string) {
  const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margins: { top: 36, bottom: 36, left: 36, right: 36 }, autoFirstPage: false, info: { Title: title, Author: 'iamin365', Creator: 'iamin365' } });
  doc.registerFont('body', PDF_FONTS.body);
  doc.registerFont('bold', PDF_FONTS.bold);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

const dayText = (iso: string | null | undefined) => (iso ? DateTime.fromISO(iso.slice(0, 10)).toFormat('d LLL yyyy') : null);

/** Draws one payslip from a new page of `doc` (a long payslip continues on further pages). */
function drawPayslip(doc: PDFKit.PDFDocument, p: PayslipDoc, timezone?: string) {
  const lines: any = p.lines ?? payslipLines(p.data);
  const row = registerRow(p.data, (['APPROVED', 'PAID'].includes(p.status) ? p.status : 'DRAFT') as RunStatus, p.id);
  const e = p.data.employee ?? {};
  const info = p.employee ?? null;
  const ytd = p.ytd ?? null;
  doc.addPage();
  const L = 36;
  const W = doc.page.width - 72;
  const BOTTOM = doc.page.height - 36 - 30; // above the footer
  const BLUE = '#1F4E79';
  let y = 36;
  const ensure = (h: number) => {
    if (y + h <= BOTTOM) return;
    footer();
    doc.addPage();
    y = 36;
    doc.font('body').fontSize(8).fillColor('#555555').text(`Payslip for ${monthText(p.month)} — ${e.fullName ?? ''} (continued)`, L, y, { width: W, lineBreak: false });
    y += 16;
  };
  const footer = () => {
    const fy = doc.page.height - 36 - 18;
    doc.moveTo(L, fy).lineTo(L + W, fy).lineWidth(0.4).strokeColor('#999999').stroke();
    doc.font('body').fontSize(7.5).fillColor('#666666').text('This is a computer-generated payslip and does not require a signature.', L, fy + 5, { width: W, align: 'center', lineBreak: false });
  };

  // ── header: company on the left, the payslip's month and status on the right ──
  doc.font('bold').fontSize(8).fillColor('#083E5A').text('iamin365', L, y, { lineBreak: false });
  doc.font('body').fontSize(7.5).fillColor('#555555').text(generatedLine({ format: 'pdf', filename: '', title: '', sections: [], timezone }), L, y, { width: W, align: 'right', lineBreak: false });
  y += 16;
  const co = p.details?.company;
  const leftW = W * 0.64;
  const rightX = L + leftW + 8;
  const rightW = W - leftW - 8;
  const top = y;
  doc.font('bold').fontSize(14).fillColor('#000000').text(co?.legalName || p.companyName || p.data.companyName || '', L, y, { width: leftW });
  y = doc.y + 1;
  if (co?.registeredAddress) {
    doc.font('body').fontSize(8.5).fillColor('#333333').text(co.registeredAddress, L, y, { width: leftW });
    y = doc.y + 2;
  }
  const codes: Array<[string, string | null | undefined]> = [['PF establishment code', co?.pfEstablishmentCode], ['ESI employer code', co?.esiEmployerCode], ['TAN', co?.tan], ['PAN', co?.companyPan]];
  // Two codes a line ("PF establishment code: …   ESI employer code: …", then TAN and PAN), each pair kept whole.
  const set = codes.filter(([, v]) => v) as Array<[string, string]>;
  for (let i = 0; i < set.length; i += 2) {
    let x = L;
    for (const [label, value] of set.slice(i, i + 2)) {
      doc.font('body').fontSize(8);
      const lw = doc.widthOfString(`${label}: `);
      doc.font('bold');
      const vw = doc.widthOfString(value);
      if (x > L && x + lw + vw > L + leftW) {
        x = L;
        y += 11;
      }
      doc.font('body').fillColor('#555555').text(`${label}: `, x, y, { lineBreak: false });
      doc.font('bold').fillColor('#222222').text(value, x + lw, y, { lineBreak: false });
      x += lw + vw + 16;
    }
    y += 11;
  }
  let ry = top;
  doc.font('bold').fontSize(16).fillColor(BLUE).text('PAYSLIP', rightX, ry, { width: rightW, align: 'right' });
  ry = doc.y;
  doc.font('bold').fontSize(11).fillColor('#000000').text(monthText(p.month), rightX, ry, { width: rightW, align: 'right' });
  ry = doc.y + 1;
  const state = p.superseded
    ? 'Superseded: the month was reopened and a later payslip replaces this one'
    : p.status === 'PAID'
      ? `Paid${p.paidAt ? ` on ${DateTime.fromJSDate(new Date(p.paidAt), { zone: timezone ?? 'Asia/Kolkata' }).toFormat('d LLL yyyy')}` : ''}`
      : p.status === 'APPROVED' ? 'Approved' : p.status.charAt(0) + p.status.slice(1).toLowerCase().replace(/_/g, ' ');
  doc.font('body').fontSize(8.5).fillColor(p.superseded ? '#8A1F11' : '#333333').text(state, rightX, ry, { width: rightW, align: 'right' });
  y = Math.max(y, doc.y) + 8;
  doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(BLUE).stroke();
  y += 8;

  // ── employee: two columns of label / value ──
  const pi = p.details?.employee;
  const aadhaar = maskedAadhaar(info?.aadhaarLast4);
  const left: Array<[string, string]> = [
    ['Employee name', e.fullName ?? info?.fullName ?? '—'],
    ['Employee code', e.employeeCode ?? info?.employeeCode ?? '—'],
    ['Designation', e.designation ?? info?.designation ?? '—'],
    ['Department', e.department ?? info?.department ?? '—'],
    ['Workplace', info?.workplaceName ?? '—'],
    ['Date of joining', dayText(info?.joinedOn) ?? '—'],
    // The salary rate is deliberately not printed (client requirement): the earnings show what was paid.
  ];
  const right: Array<[string, string]> = [
    ['PAN', pi?.pan ?? info?.pan ?? '—'],
    ['UAN', pi?.uan ?? info?.uan ?? '—'],
    ['PF number', pi?.pfNumber ?? info?.pfNumber ?? '—'],
    ['ESI number', pi?.esiNumber ?? info?.esiNumber ?? '—'],
    ['Aadhaar', aadhaar ?? '—'],
  ];
  // Bank details only when the company prints them (account masked); otherwise how the employee is paid.
  if (pi?.paymentMode && pi.paymentMode !== 'BANK') right.push(['Paid by', MODE[pi.paymentMode] ?? pi.paymentMode]);
  else if (p.details?.showBankOnPayslip && (pi?.bankName || pi?.bankIfsc || pi?.bankAccountMasked)) {
    right.push(['Bank', pi?.bankName ?? '—'], ['IFSC', pi?.bankIfsc ?? '—'], ['Account', pi?.bankAccountMasked ?? '—']);
  }
  const colW = (W - 16) / 2;
  const boxTop = y;
  const column = (x: number, items: Array<[string, string]>) => {
    let cy = boxTop + 7;
    for (const [label, value] of items) {
      doc.font('body').fontSize(8).fillColor('#555555').text(label, x + 8, cy, { width: 86 });
      doc.font('bold').fontSize(8.5).fillColor('#000000').text(value, x + 96, cy, { width: colW - 104 });
      cy = Math.max(doc.y, cy + 11) + 2.5;
    }
    return cy;
  };
  const endL = column(L, left);
  const endR = column(L + colW + 16, right);
  const boxBottom = Math.max(endL, endR) + 4;
  doc.rect(L, boxTop, W, boxBottom - boxTop).lineWidth(0.6).strokeColor('#B7C4D4').stroke();
  doc.moveTo(L + colW + 8, boxTop + 6).lineTo(L + colW + 8, boxBottom - 6).lineWidth(0.4).strokeColor('#D5DDE7').stroke();
  y = boxBottom + 8;

  // ── pay period and days ──
  const att = p.data.attendance ?? {};
  const first = DateTime.fromISO(`${p.month}-01`);
  const cells: Array<[string, string]> = [
    ['Pay period', `${first.toFormat('d LLL')} – ${first.endOf('month').toFormat('d LLL yyyy')}`],
    ['Days in month', String(row.daysInMonth ?? '—')],
    ['Paid days', row.daysPayable == null ? (row.payType === 'HOURLY' ? `${row.hoursWorked.toFixed(2)} h` : '—') : String(row.daysPayable)],
    ['LOP days', String(row.lossOfPayDays ?? 0)],
    ['Present days', String(att.present ?? '—')],
    ['Overtime hours', String(row.overtimeHours ?? 0)],
  ];
  const widths = [1.7, 1, 1, 1, 1, 1];
  const unit = W / widths.reduce((a, b) => a + b, 0);
  let cx = L;
  doc.rect(L, y, W, 30).fill('#F3F6FA');
  cells.forEach(([label, value], i) => {
    const w = widths[i]! * unit;
    doc.font('body').fontSize(7.5).fillColor('#555555').text(label, cx + 8, y + 5, { width: w - 12, lineBreak: false });
    doc.font('bold').fontSize(9.5).fillColor('#000000').text(value, cx + 8, y + 15, { width: w - 12, lineBreak: false });
    cx += w;
  });
  y += 38;

  // ── earnings and deductions side by side: this month and FY to date ──
  type Item = { label: string; amount: number; note?: string; ytd?: number | null };
  const earnings: Item[] = (lines?.earnings ?? []).map((it: any) => ({ ...it, ytd: ytd ? ytd.earnings[it.code] ?? null : null }));
  const deductions: Item[] = (lines?.deductions ?? []).map((it: any) => ({ ...it, ytd: ytd ? ytd.deductions[it.code] ?? null : null }));
  // Loan and advance instalments (`lines.loans`, modules/loans): after the statutory lines, before the other deductions
  // (the order they are collected in). "Loan EMI 3/12"; principal and interest below when it carries interest, and any
  // part deferred to a later month.
  const short = (v: number) => (Number.isInteger(v) ? `₹${inr.format(v).replace(/\.00$/, '')}` : rupee(v));
  const loanItems: Item[] = ((lines?.loans ?? []) as LoanLine[]).map((l) => {
    const n = l.instalmentNo && l.instalments && !String(l.label ?? '').includes(`${l.instalmentNo}/${l.instalments}`) ? ` (${l.instalmentNo}/${l.instalments})` : '';
    const note = [
      l.interest ? `principal ${short(Number(l.principal ?? 0))} · interest ${short(Number(l.interest))}` : '',
      l.deferred ? `${short(Number(l.deferred))} deferred to a later month` : '',
    ].filter(Boolean).join('; ');
    return { label: `${l.label || 'Loan EMI'}${n}`, amount: Number(l.amount), note: note || undefined, ytd: ytd ? ytd.loans[l.loanId] ?? null : null };
  });
  const STATUTORY = ['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS'];
  const firstOther = deductions.findIndex((d: any) => !STATUTORY.includes(d.code));
  deductions.splice(firstOther < 0 ? deductions.length : firstOther, 0, ...loanItems);
  const tableW = (W - 12) / 2;
  const amountW = 68;
  const labelW = tableW - amountW * (ytd ? 2 : 1) - 10;
  const head = (x: number, title: string) => {
    doc.rect(x, y, tableW, 18).fill('#E8EEF5');
    doc.font('bold').fontSize(9).fillColor('#000000').text(title, x + 6, y + 5, { width: labelW, lineBreak: false });
    doc.font('bold').fontSize(7.5).fillColor('#333333').text('This month', x + 6 + labelW, y + 6, { width: amountW, align: 'right', lineBreak: false });
    if (ytd) doc.text('YTD', x + 6 + labelW + amountW, y + 6, { width: amountW - 2, align: 'right', lineBreak: false });
  };
  const itemHeight = (it: Item) => {
    doc.font('body').fontSize(8.5);
    let h = doc.heightOfString(it.label, { width: labelW });
    if (it.note) h += doc.fontSize(7).heightOfString(it.note, { width: labelW });
    return h + 6;
  };
  const body = (x: number, items: Item[], from: number) => {
    let ty = from;
    if (!items.length) {
      doc.font('body').fontSize(8.5).fillColor('#777777').text('None', x + 6, ty + 4, { width: labelW });
      return ty + 18;
    }
    for (const it of items) {
      const top = ty + 3;
      doc.font('body').fontSize(8.5).fillColor('#000000').text(it.label, x + 6, top, { width: labelW });
      if (it.note) doc.fontSize(7).fillColor('#666666').text(it.note, x + 6, doc.y, { width: labelW });
      doc.font('body').fontSize(8.5).fillColor('#000000').text(rupee(it.amount), x + 6 + labelW, top, { width: amountW, align: 'right', lineBreak: false });
      if (ytd) doc.fillColor('#444444').text(it.ytd == null ? '—' : rupee(it.ytd), x + 6 + labelW + amountW, top, { width: amountW - 2, align: 'right', lineBreak: false });
      ty += itemHeight(it);
      doc.moveTo(x, ty).lineTo(x + tableW, ty).lineWidth(0.3).strokeColor('#D5D5D5').stroke();
    }
    return ty;
  };
  const totalRow = (x: number, label: string, amount: number, ytdAmount: number | null, at: number) => {
    doc.rect(x, at, tableW, 18).fill('#EEF2E6');
    doc.font('bold').fontSize(9).fillColor('#000000').text(label, x + 6, at + 5, { width: labelW, lineBreak: false });
    doc.fontSize(8.5).text(rupee(amount), x + 6 + labelW, at + 5.5, { width: amountW, align: 'right', lineBreak: false });
    if (ytd) doc.font('bold').fontSize(8.5).fillColor('#333333').text(ytdAmount == null ? '—' : rupee(ytdAmount), x + 6 + labelW + amountW, at + 5.5, { width: amountW - 2, align: 'right', lineBreak: false });
  };
  const xA = L;
  const xB = L + tableW + 12;
  const needed = Math.max(earnings.reduce((n, it) => n + itemHeight(it), 0), deductions.reduce((n, it) => n + itemHeight(it), 0)) + 40;
  ensure(Math.min(needed, BOTTOM - 36 - 40));
  head(xA, 'Earnings');
  head(xB, 'Deductions');
  y += 18;
  const endA = body(xA, earnings, y);
  const endB = body(xB, deductions, y);
  y = Math.max(endA, endB) + 2;
  if (y > BOTTOM - 20) ensure(40);
  totalRow(xA, 'Gross earnings', lines?.gross ?? row.earnings.gross, ytd?.gross ?? null, y);
  totalRow(xB, 'Total deductions', lines?.totalDeductions ?? row.deductions.total, ytd?.totalDeductions ?? null, y);
  y += 28;

  // ── how the statutory deductions were worked out: one line each (label | basis) ──
  const basis = p.basis !== undefined ? p.basis : statutoryBasis(p.data);
  if (basis?.length) {
    const labelCol = 92;
    const textW = W - 12 - labelCol;
    doc.font('body').fontSize(7.8);
    const heights = basis.map((b) => Math.max(11, doc.heightOfString(b.text, { width: textW })) + 3);
    ensure(20 + heights.reduce((a, b) => a + b, 0) + 6);
    doc.rect(L, y, W, 16).fill('#F3F6FA');
    doc.font('bold').fontSize(8.5).fillColor('#000000').text('How deductions were calculated', L + 6, y + 4.5, { width: W - 12, lineBreak: false });
    y += 19;
    basis.forEach((b, i) => {
      doc.font('bold').fontSize(7.8).fillColor(b.applied ? '#000000' : '#666666').text(b.label, L + 6, y, { width: labelCol - 6, lineBreak: false });
      doc.font('body').fontSize(7.8).fillColor(b.applied ? '#222222' : '#666666').text(b.text, L + 6 + labelCol, y, { width: textW });
      y += heights[i]!;
    });
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.3).strokeColor('#D5D5D5').stroke();
    y += 8;
  }

  // ── reimbursements: paid with salary, not earnings (no PF / ESI / PT / TDS) ──
  const reimb: any[] = lines?.reimbursements ?? [];
  if (reimb.length) {
    ensure(36 + reimb.length * 14);
    const rw = W;
    doc.rect(L, y, rw, 18).fill('#F6F1E6');
    doc.font('bold').fontSize(9).fillColor('#000000').text('Reimbursements', L + 6, y + 5, { continued: true }).font('body').fontSize(8).fillColor('#555555').text('  (not taxed: paid with salary, not part of gross earnings)', { lineBreak: false });
    doc.font('bold').fontSize(7.5).fillColor('#333333').text('This month', L + rw - 6 - amountW * (ytd ? 2 : 1), y + 6, { width: amountW, align: 'right', lineBreak: false });
    if (ytd) doc.text('YTD', L + rw - 6 - amountW, y + 6, { width: amountW, align: 'right', lineBreak: false });
    y += 18;
    reimb.forEach((it, i) => {
      doc.font('body').fontSize(8.5).fillColor('#000000').text(`${it.label}${it.note ? ` — ${it.note}` : ''}`, L + 6, y + 3, { width: rw - 12 - amountW * 2, lineBreak: false, ellipsis: true });
      doc.text(rupee(it.amount), L + rw - 6 - amountW * (ytd ? 2 : 1), y + 3, { width: amountW, align: 'right', lineBreak: false });
      if (ytd && i === reimb.length - 1) doc.fillColor('#444444').text(rupee(ytd.reimbursements), L + rw - 6 - amountW, y + 3, { width: amountW, align: 'right', lineBreak: false });
      y += 14;
      doc.moveTo(L, y).lineTo(L + rw, y).lineWidth(0.3).strokeColor('#D5D5D5').stroke();
    });
    y += 8;
  }

  // ── summary and net pay ──
  const net = lines?.netPay ?? row.netPay;
  const reimbTotal = reimb.reduce((n: number, it: any) => n + it.amount, 0);
  const summary: Array<[string, string]> = [
    ['Gross earnings', rupee(lines?.gross ?? row.earnings.gross)],
    ['Less: total deductions', rupee(-(lines?.totalDeductions ?? row.deductions.total))],
    ...(reimbTotal ? ([['Add: reimbursements', rupee(reimbTotal)]] as Array<[string, string]>) : []),
  ];
  ensure(summary.length * 13 + 62);
  const sx = L + W * 0.5;
  for (const [label, value] of summary) {
    doc.font('body').fontSize(8.5).fillColor('#333333').text(label, sx, y, { width: W * 0.3, lineBreak: false });
    doc.text(value, sx + W * 0.3, y, { width: W * 0.2 - 10, align: 'right', lineBreak: false });
    y += 13;
  }
  y += 3;
  doc.rect(L, y, W, 44).fill('#1F4E79');
  doc.font('bold').fontSize(12).fillColor('#FFFFFF').text('NET PAY', L + 10, y + 8, { width: W / 2, lineBreak: false });
  doc.fontSize(14).text(rupee(net), L + W / 2, y + 7, { width: W / 2 - 10, align: 'right', lineBreak: false });
  doc.font('body').fontSize(8.5).fillColor('#E8EEF5').text(rupeesInWords(net), L + 10, y + 27, { width: W - 20, lineBreak: false, ellipsis: true });
  y += 52;
  const carry = lines?.carryForwardToNextMonth ?? row.carryForwardToNextMonth;
  if (carry > 0) {
    ensure(20);
    doc.font('body').fontSize(8.5).fillColor('#8A4B00').text(`${rupee(carry)} of this month's deductions could not be recovered and is carried into next month.`, L, y, { width: W });
    y = doc.y + 4;
  }
  if (ytd) {
    ensure(14);
    doc.font('body').fontSize(7.5).fillColor('#666666').text(`YTD: financial year ${ytd.fy.replace('-', '–')} to date (April to this month, ${p.ownCopy ? 'processed' : 'approved'} months).`, L, y, { width: W });
  }
  footer();
}

/** One payslip as an A4 portrait PDF. */
export async function renderPayslipPdf(p: PayslipDoc, timezone?: string): Promise<Buffer> {
  const { doc, done } = payslipDocument(`Payslip ${monthText(p.month)}`);
  drawPayslip(doc, p, timezone);
  doc.end();
  return done;
}

/** Several payslips in one PDF, each starting on a new page. */
export async function renderPayslipsPdf(slips: PayslipDoc[], title: string, timezone?: string): Promise<Buffer> {
  const { doc, done } = payslipDocument(title);
  for (const p of slips) drawPayslip(doc, p, timezone);
  if (!slips.length) doc.addPage();
  doc.end();
  return done;
}

/** Fills in the employee details and the YTD figures a payslip prints (when the caller has not); `scope`: whose copy it is. */
export async function completePayslipDoc(orgId: string, p: PayslipDoc, scope: ReportScope = {}): Promise<PayslipDoc> {
  const employeeId = p.data?.employee?.id as string | undefined;
  if (!employeeId) return p;
  const own = slipFigures(p.data, p.month, p.status, p.id, p.lines ?? undefined);
  const [info, ytd] = await Promise.all([
    p.employee !== undefined ? p.employee : employeeInfo(orgId, [employeeId]).then((m) => m.get(employeeId) ?? null),
    p.ytd !== undefined || !own ? p.ytd ?? null : payslipYtd(orgId, employeeId, p.month, own, undefined, scope),
  ]);
  return { ...p, employee: info, ytd };
}

export const payslipFileName = (p: Pick<PayslipDoc, 'data' | 'month'>) =>
  `payslip_${String(p.data?.employee?.employeeCode ?? p.data?.employee?.fullName ?? 'employee').replace(/[^A-Za-z0-9_-]+/g, '_')}_${p.month}.pdf`;

/** Sends a payslip PDF with its audit entry (the entry first: a download never completes unaudited). */
export async function sendPayslipPdf({ user, req, res }: Ctx, p: PayslipDoc) {
  const timezone = await orgTimezone(user.orgId).catch(() => undefined);
  // The employee's own copy: its YTD counts processed months only (what they can see).
  const own = user.role === 'EMPLOYEE';
  const pdf = await renderPayslipPdf({ ...(await completePayslipDoc(user.orgId, p, own ? EMPLOYEE_SCOPE : {})), ownCopy: own }, timezone);
  await audit({ actor: user, action: 'report.export', resourceType: 'payslip_pdf', resourceId: p.id, after: { month: p.month, employeeId: p.data?.employee?.id ?? null, format: 'pdf' }, req });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${payslipFileName(p)}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', pdf.length);
  res.end(pdf);
}
