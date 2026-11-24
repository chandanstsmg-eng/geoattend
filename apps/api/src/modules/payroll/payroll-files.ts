/**
 * Payroll files, all built from the register (buildRegister) and the payslip lines (payslipLines), so a file can
 * never disagree with the screens:
 *   salarySheet      the salary sheet's columns and rows (CSV, Excel and PDF of GET /payroll/:month/salary.csv)
 *   sendRegisterFile the payroll register as Excel or PDF (GET /payroll/:month/register?format=xlsx|pdf): ₹ money
 *                    columns, a totals row, landscape PDF (lib/export.ts sendTable)
 *   sendPayslipPdf   one payslip, A4 portrait (GET /payroll/payslips/:id?format=pdf, GET /me/payslips/:id?format=pdf)
 * Every file is audited as the other exports: action `report.export`, resourceType payroll_register_<format> or payslip_pdf.
 */
import PDFDocument from 'pdfkit';
import { DateTime } from 'luxon';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { orgTimezone } from '../../lib/dates.js';
import { PDF_FONTS, generatedLine, sendTable, type Column } from '../../lib/export.js';
import { companyName } from '../reports/report-files.js';
import { payslipLines, registerRow, type RegisterRow, type RegisterTotals, type RunStatus, type PayslipDetails } from './payroll.service.js';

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
  const head = [
    ...SALARY_SHEET_LEGACY_HEAD,
    'Department', 'Gross earnings', 'Carried forward from last month', 'PF (employee)', 'ESI (employee)', 'Professional tax', 'TDS', 'Total deductions', 'Carried forward to next month',
    ...(reimbursed ? ['Reimbursement'] : []),
    ...(loans ? ['Loan EMI'] : []),
  ];
  const table = register.rows.map((r) => [
    month, register.status, r.employeeCode, r.fullName, r.payType, r.rate, r.daysPayable ?? '', r.lossOfPayDays,
    r.hoursWorked.toFixed(2), r.overtimeHours, r.earnings.basic, r.earnings.lossOfPay, r.earnings.overtime, r2(r.earnings.bonus + r.earnings.allowance), r.deductions.total, r.netPay,
    r.department ?? '', r.earnings.gross, r.deductions.carriedForward, r.deductions.pf, r.deductions.esi, r.deductions.professionalTax, r.deductions.tds, r.deductions.total, r.carryForwardToNextMonth,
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
 * reimbursements adds that column before Net pay; a month with loan instalments adds "Loan EMI" before Advance recovery.
 */
export function registerTable(register: Register) {
  const reimbursed = register.rows.some((r) => (r.reimbursement ?? 0) > 0);
  const loaned = register.rows.some((r) => (r.loans ?? 0) > 0);
  const columns = REGISTER_COLUMNS.flatMap((c) =>
    c.key === 'net' && reimbursed ? [money('reimbursement', 'Reimbursement'), c] : c.key === 'advance' && loaned ? [money('loans', 'Loan EMI'), c] : [c],
  );
  const rows = register.rows.map((r) => ({
    code: r.employeeCode ?? '', name: r.fullName, department: r.department ?? '', payType: r.payType, rate: r.rate, daysPayable: r.daysPayable ?? '', lop: r.lossOfPayDays,
    hours: r.hoursWorked, otHours: r.overtimeHours, ...registerCells(r.earnings, r.deductions), ...(loaned ? { loans: r.loans ?? 0 } : {}), ...(reimbursed ? { reimbursement: r.reimbursement ?? 0 } : {}), net: r.netPay, carryOut: r.carryForwardToNextMonth,
  }));
  const t = register.totals;
  const totals = {
    code: 'Total', name: `${t.employees} employee${t.employees === 1 ? '' : 's'}`, department: '', payType: '', rate: '', daysPayable: '', lop: r2(register.rows.reduce((n, r) => n + r.lossOfPayDays, 0)),
    hours: r2(register.rows.reduce((n, r) => n + r.hoursWorked, 0)), otHours: r2(register.rows.reduce((n, r) => n + r.overtimeHours, 0)),
    ...registerCells(t.earnings, t.deductions), ...(loaned ? { loans: t.loans ?? 0 } : {}), ...(reimbursed ? { reimbursement: t.reimbursement ?? 0 } : {}), net: t.netPay, carryOut: t.carryForwardToNextMonth,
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
}

const PAY_TYPE = { MONTHLY: 'Monthly salary', DAILY: 'Daily wage', HOURLY: 'Hourly wage' } as Record<string, string>;

/** One payslip as an A4 portrait PDF. */
export async function renderPayslipPdf(p: PayslipDoc, timezone?: string): Promise<Buffer> {
  const lines = payslipLines(p.data);
  const row = registerRow(p.data, (['APPROVED', 'PAID'].includes(p.status) ? p.status : 'DRAFT') as RunStatus, p.id);
  const e = p.data.employee ?? {};
  const doc = new PDFDocument({ size: 'A4', layout: 'portrait', margins: { top: 40, bottom: 40, left: 44, right: 44 }, info: { Title: `Payslip ${monthText(p.month)}`, Author: 'GeoAttend', Creator: 'GeoAttend' } });
  doc.registerFont('body', PDF_FONTS.body);
  doc.registerFont('bold', PDF_FONTS.bold);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const L = 44;
  const W = doc.page.width - 88;
  let y = 40;

  doc.font('bold').fontSize(9).fillColor('#1F4E79').text('GeoAttend', L, y, { lineBreak: false });
  doc.font('body').fontSize(8).fillColor('#555555').text(generatedLine({ format: 'pdf', filename: '', title: '', sections: [], timezone }), L, y, { width: W, align: 'right', lineBreak: false });
  y += 18;
  const co = p.details?.company;
  doc.font('bold').fontSize(15).fillColor('#000000').text(co?.legalName || p.companyName || p.data.companyName || '', L, y, { width: W });
  y = doc.y + 2;
  const codes = [co?.pfEstablishmentCode && `PF code ${co.pfEstablishmentCode}`, co?.esiEmployerCode && `ESI code ${co.esiEmployerCode}`, co?.tan && `TAN ${co.tan}`, co?.companyPan && `PAN ${co.companyPan}`].filter(Boolean).join('   ·   ');
  for (const extra of [co?.registeredAddress, codes]) {
    if (!extra) continue;
    doc.font('body').fontSize(8.5).fillColor('#333333').text(extra, L, y, { width: W });
    y = doc.y + 2;
  }
  doc.font('bold').fontSize(12).text(`Payslip for ${monthText(p.month)}`, L, y, { width: W });
  y = doc.y + 2;
  const state = p.superseded ? 'Superseded (the month was reopened; a later payslip replaces this one)' : p.status === 'PAID' ? `Paid${p.paidAt ? ` on ${DateTime.fromJSDate(new Date(p.paidAt), { zone: timezone ?? 'Asia/Kolkata' }).toFormat('d LLL yyyy')}` : ''}` : 'Approved';
  doc.font('body').fontSize(9).fillColor('#333333').text(`Status: ${state}`, L, y, { width: W });
  y = doc.y + 8;
  doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.8).strokeColor('#1F4E79').stroke();
  y += 10;

  // Employee details: two columns of label / value.
  const att = p.data.attendance ?? {};
  const details: Array<[string, string]> = [
    ['Employee', e.fullName ?? '—'],
    ['Employee ID', e.employeeCode ?? '—'],
    ['Department', e.department ?? '—'],
    ['Designation', e.designation ?? '—'],
    ['Pay type', PAY_TYPE[row.payType] ?? row.payType],
    ['Rate', `${rupee(row.rate)}${row.payType === 'DAILY' ? ' / day' : row.payType === 'HOURLY' ? ' / hour' : ' / month'}`],
    ['Days in month', String(row.daysInMonth ?? '—')],
    ['Payable days', row.daysPayable == null ? '—' : String(row.daysPayable)],
    ['Present days', String(att.present ?? '—')],
    ['Loss-of-pay days', String(row.lossOfPayDays)],
    ['Hours worked', row.hoursWorked.toFixed(2)],
    ['Overtime hours', String(row.overtimeHours ?? 0)],
  ];
  // Statutory numbers and (when the company shows them) bank details, account masked; only what is recorded.
  const pi = p.details?.employee;
  const MODE = { BANK: 'Bank transfer', CASH: 'Cash', CHEQUE: 'Cheque' } as Record<string, string>;
  for (const [label, value] of [['PAN', pi?.pan], ['UAN', pi?.uan], ['PF number', pi?.pfNumber], ['ESI number', pi?.esiNumber], ['Paid by', pi?.paymentMode && MODE[pi.paymentMode]], ['Bank', pi?.bankName], ['IFSC', pi?.bankIfsc], ['Account', pi?.bankAccountMasked]] as Array<[string, string | null | undefined]>) {
    if (value) details.push([label, value]);
  }
  const colW = W / 2;
  for (let i = 0; i < details.length; i += 2) {
    let h = 0;
    for (const [j, [label, value]] of details.slice(i, i + 2).entries()) {
      const x = L + j * colW;
      doc.font('body').fontSize(8.5).fillColor('#555555').text(label, x, y, { width: 95 });
      doc.font('bold').fontSize(9).fillColor('#000000').text(value, x + 98, y, { width: colW - 104 });
      h = Math.max(h, doc.y - y);
    }
    y += Math.max(h, 12) + 3;
  }
  y += 8;

  // Earnings and deductions side by side.
  const tableW = (W - 16) / 2;
  const table = (x: number, title: string, items: Array<{ label: string; amount: number; note?: string }>, totalLabel: string, total: number) => {
    let ty = y;
    doc.rect(x, ty, tableW, 18).fill('#E8EEF5');
    doc.font('bold').fontSize(9.5).fillColor('#000000').text(title, x + 6, ty + 5, { width: tableW / 2 });
    doc.text('Amount', x + tableW / 2, ty + 5, { width: tableW / 2 - 6, align: 'right' });
    ty += 18;
    if (!items.length) {
      doc.font('body').fontSize(9).fillColor('#555555').text('None', x + 6, ty + 5, { width: tableW - 12 });
      ty = doc.y + 4;
    }
    for (const it of items) {
      const top = ty + 4;
      doc.font('body').fontSize(9).fillColor('#000000').text(it.label, x + 6, top, { width: tableW * 0.62 });
      let bottom = doc.y;
      if (it.note) {
        doc.fontSize(7.5).fillColor('#666666').text(it.note, x + 6, bottom, { width: tableW * 0.62 });
        bottom = doc.y;
      }
      doc.font('body').fontSize(9).fillColor('#000000').text(rupee(it.amount), x + tableW * 0.6, top, { width: tableW * 0.4 - 6, align: 'right' });
      ty = Math.max(bottom, doc.y) + 3;
      doc.moveTo(x, ty).lineTo(x + tableW, ty).lineWidth(0.3).strokeColor('#CCCCCC').stroke();
    }
    doc.rect(x, ty + 2, tableW, 18).fill('#EEF2E6');
    doc.font('bold').fontSize(9.5).fillColor('#000000').text(totalLabel, x + 6, ty + 7, { width: tableW / 2 });
    doc.text(rupee(total), x + tableW / 2, ty + 7, { width: tableW / 2 - 6, align: 'right' });
    return ty + 20;
  };
  const endA = table(L, 'Earnings', lines?.earnings ?? [], 'Gross earnings', lines?.gross ?? row.earnings.gross);
  // Loan and advance instalments after the statutory lines, before the other deductions (the order they are taken in).
  const STATUTORY = ['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS'];
  const ded = lines?.deductions ?? [];
  const loanItems = (lines?.loans ?? []).map((l) => ({
    label: l.label,
    amount: l.amount,
    note: [l.interest ? `Principal ${rupee(l.principal)} + interest ${rupee(l.interest)}` : '', l.deferred ? `${rupee(l.deferred)} deferred to a later month` : ''].filter(Boolean).join('; ') || undefined,
  }));
  const deductionItems = [...ded.filter((d) => STATUTORY.includes(d.code)), ...loanItems, ...ded.filter((d) => !STATUTORY.includes(d.code))];
  const endB = table(L + tableW + 16, 'Deductions', deductionItems, 'Total deductions', lines?.totalDeductions ?? row.deductions.total);
  y = Math.max(endA, endB) + 14;
  // Reimbursements are paid on top of earnings less deductions (not earnings: no PF / ESI / PT / TDS on them).
  for (const it of lines?.reimbursements ?? []) {
    doc.font('body').fontSize(9).fillColor('#000000').text(`${it.label}${it.note ? ` (${it.note})` : ''}: added to net pay`, L, y, { width: W * 0.7 });
    doc.text(rupee(it.amount), L + W * 0.7, y, { width: W * 0.3, align: 'right' });
    y = doc.y + 6;
  }

  const net = lines?.netPay ?? row.netPay;
  doc.rect(L, y, W, 40).lineWidth(0.8).strokeColor('#1F4E79').stroke();
  doc.font('bold').fontSize(12).fillColor('#000000').text('Net pay', L + 10, y + 8, { width: W / 2 });
  doc.text(rupee(net), L + W / 2, y + 8, { width: W / 2 - 10, align: 'right' });
  doc.font('body').fontSize(8.5).fillColor('#333333').text(rupeesInWords(net), L + 10, y + 25, { width: W - 20 });
  y += 50;
  const carry = lines?.carryForwardToNextMonth ?? row.carryForwardToNextMonth;
  if (carry > 0) {
    doc.font('body').fontSize(8.5).fillColor('#8A4B00').text(`${rupee(carry)} of this month's deductions could not be recovered and is carried into next month.`, L, y, { width: W });
    y = doc.y + 6;
  }

  const footY = doc.page.height - 40 - 24;
  doc.moveTo(L, footY).lineTo(L + W, footY).lineWidth(0.4).strokeColor('#999999').stroke();
  doc.font('body').fontSize(7.5).fillColor('#666666').text('This is a computer-generated payslip and does not require a signature.', L, footY + 6, { width: W, align: 'center', lineBreak: false });
  doc.end();
  return done;
}

/** Sends a payslip PDF with its audit entry (the entry first: a download never completes unaudited). */
export async function sendPayslipPdf({ user, req, res }: Ctx, p: PayslipDoc) {
  const timezone = await orgTimezone(user.orgId).catch(() => undefined);
  const pdf = await renderPayslipPdf(p, timezone);
  await audit({ actor: user, action: 'report.export', resourceType: 'payslip_pdf', resourceId: p.id, after: { month: p.month, employeeId: p.data?.employee?.id ?? null, format: 'pdf' }, req });
  const who = String(p.data?.employee?.employeeCode ?? p.data?.employee?.fullName ?? 'employee').replace(/[^A-Za-z0-9_-]+/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="payslip_${who}_${p.month}.pdf"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', pdf.length);
  res.end(pdf);
}
