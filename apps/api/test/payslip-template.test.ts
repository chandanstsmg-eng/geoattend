/**
 * The payslip PDF template (payroll-files.ts drawPayslip), from a fixture: the blocks it prints, loan EMI lines
 * (`lines.loans`, added by the loans module) rendered generically, the YTD column, amount in words, and masking.
 * No database: the text is captured from pdfkit as it is written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { calculatePay, EMPLOYEE_STATUTORY_DEFAULT, NEW_COMPANY_SETTINGS, STATUTORY_OFF } from '../src/modules/payroll/calc.js';
import { payslipLines, statutoryBasis } from '../src/modules/payroll/payroll.service.js';
import { renderPayslipPdf, renderPayslipsPdf, rupeesInWords } from '../src/modules/payroll/payroll-files.js';
import { slipFigures } from '../src/modules/payroll/payroll-reports.service.js';
import { FIXTURE_LOANS, fixturePayslipData } from './fixtures/payslip-fixture.js';

let written: string[] = [];
beforeEach(() => {
  written = [];
  const original = PDFDocument.prototype.text;
  vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (this: any, ...args: any[]) {
    if (typeof args[0] === 'string' || typeof args[0] === 'number') written.push(String(args[0]));
    return (original as any).apply(this, args);
  });
});
afterEach(() => vi.restoreAllMocks());

const details = {
  company: { legalName: 'Acme Facilities Pvt Ltd', registeredAddress: '12 MG Road, Bengaluru', pfEstablishmentCode: 'KNBLR0012345000', esiEmployerCode: '53000123450001001', tan: 'BLRA12345B', companyPan: 'AABCA1234C' },
  showBankOnPayslip: true,
  employee: { pfNumber: 'KNBLR00123450000000123', uan: '100123456789', esiNumber: '3100123456', pan: 'ABCDE1234F', paymentMode: 'BANK', bankName: 'HDFC Bank', bankIfsc: 'HDFC0001234', bankAccountMasked: 'XXXXXX8391' },
};
const info = { id: 'e', fullName: 'Asha Rao', employeeCode: 'E-101', department: 'Security', designation: 'Guard', joinedOn: '2024-06-17', workplaceName: 'Whitefield', pan: 'ABCDE1234F', uan: '100123456789', pfNumber: null, esiNumber: null, aadhaarLast4: '4321' };

function withLoans() {
  const data = fixturePayslipData();
  const base = payslipLines(data)!;
  const sum = FIXTURE_LOANS.reduce((n, l) => n + l.amount, 0);
  // As the loans module returns them: loans included in total deductions, net reduced by them.
  return { data, lines: { ...base, loans: FIXTURE_LOANS, totalDeductions: base.totalDeductions + sum, netPay: base.netPay - sum } };
}

describe('payslip template', () => {
  it('prints the company and employee blocks, days, earnings | deductions with YTD, loan EMIs, reimbursements, net pay in words', async () => {
    const { data, lines } = withLoans();
    const ytd = { fy: '2026-27', earnings: { BASIC: 140000 }, deductions: { PF: 8400 }, loans: { 'loan-1': 3000 }, reimbursements: 4250, gross: 144129.03, totalDeductions: 17950, netPay: 130429.03 };
    const pdf = await renderPayslipPdf({ id: 'p', month: '2026-10', status: 'APPROVED', companyName: 'Acme', data, details, employee: info, ytd, lines }, 'Asia/Kolkata');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = written.join('\n');
    for (const s of ['Acme Facilities Pvt Ltd', '12 MG Road, Bengaluru', 'KNBLR0012345000', '53000123450001001', 'BLRA12345B', 'AABCA1234C', 'PAYSLIP', 'October 2026',
      'Asha Rao', 'E-101', 'Guard', 'Security', 'Whitefield', '17 Jun 2024', 'ABCDE1234F', '100123456789', '3100123456', 'XXXX XXXX 4321', 'HDFC Bank', 'HDFC0001234', 'XXXXXX8391',
      'Paid days', 'LOP days', 'Earnings', 'Deductions', 'YTD', 'Basic pay', 'Provident Fund (employee)', 'Professional Tax', 'TDS (income tax)', 'Advance recovery',
      'Loan EMI 3/12', 'Salary advance 1/3', 'principal ₹900 · interest ₹100', 'Reimbursements', 'Gross earnings', 'Total deductions', 'NET PAY',
      'This is a computer-generated payslip and does not require a signature.']) {
      expect(text, s).toContain(s);
    }
    expect(text).toContain('₹1,40,000.00'); // YTD of basic, Indian grouping
    expect(text).toContain('₹3,000.00'); // YTD of the first loan, by loan id
    expect(text).not.toContain('3/12 (3/12)'); // the instalment number is in the label already
    expect(text).toContain(rupeesInWords(lines.netPay));
    expect(text).toContain(`₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 }).format(lines.totalDeductions)}`); // loans in total deductions
  });

  it('never prints a full Aadhaar or bank account number, and leaves bank details out when the company hides them', async () => {
    const data = fixturePayslipData();
    await renderPayslipPdf({ id: 'p', month: '2026-10', status: 'PAID', companyName: 'Acme', data, details: { ...details, showBankOnPayslip: false, employee: { ...details.employee, bankName: null, bankIfsc: null, bankAccountMasked: null } }, employee: info, ytd: null });
    const text = written.join('\n');
    // No 12-digit number (an Aadhaar or account) besides the identifiers that are printed as saved (UAN, codes).
    const known = ['100123456789', '53000123450001001', 'KNBLR00123450000000123'];
    expect(written.filter((w) => /\d{12}/.test(w) && !known.some((k) => w.includes(k)))).toEqual([]);
    expect(text).not.toContain('HDFC');
    expect(text).not.toContain('XXXXXX');
    expect(text).toContain('XXXX XXXX 4321');
    expect(text).not.toContain('YTD'); // no YTD column without the figures
  });

  it('bulk: several payslips in one PDF, one per page', async () => {
    const a = fixturePayslipData();
    const b = { ...fixturePayslipData({ amount: 15000 }), employee: { ...a.employee, id: 'b', fullName: 'Ben Das', employeeCode: 'E-102' } };
    const pdf = await renderPayslipsPdf([a, b].map((data, i) => ({ id: `p${i}`, month: '2026-10', status: 'APPROVED', companyName: 'Acme', data, details: null, employee: null, ytd: null })), 'Payslips October 2026');
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(2);
    expect(written).toContain('Asha Rao');
    expect(written).toContain('Ben Das');
  });

  it('figures: loan EMIs count once as LOAN_EMI, deductions add up to the total, reimbursements stay out of gross', () => {
    const { data, lines } = withLoans();
    const f = slipFigures(data, '2026-10', 'APPROVED', 'p', lines)!;
    expect(f.deductions.LOAN_EMI).toBe(1500);
    expect(Object.values(f.deductions).reduce((n, v) => n + v, 0)).toBeCloseTo(f.totalDeductions, 2);
    expect(Object.values(f.earnings).reduce((n, v) => n + v, 0)).toBeCloseTo(f.gross, 2);
    expect(f.reimbursements).toBe(1250);
    expect(f.netPay).toBeCloseTo(f.gross - f.totalDeductions + f.reimbursements, 0);
    expect(f.reimbursementItems).toEqual([{ label: 'Fuel', note: 'Fuel', amount: 1250 }]);
    // Without loans: no LOAN_EMI column.
    expect(slipFigures(data, '2026-10', 'APPROVED')!.deductions.LOAN_EMI).toBeUndefined();
  });

  it('amount in words: Indian numbering', () => {
    expect(rupeesInWords(18750)).toBe('Rupees Eighteen Thousand Seven Hundred Fifty Only');
    expect(rupeesInWords(100000)).toBe('Rupees One Lakh Only');
    expect(rupeesInWords(1234567.89)).toBe('Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only');
    expect(rupeesInWords(12_34_56_789)).toBe('Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine Only');
    expect(rupeesInWords(101)).toBe('Rupees One Hundred One Only');
  });
});

describe('how deductions were calculated (statutoryBasis) and the employee block', () => {
  const monthly = (amount: number) => ({ payType: 'MONTHLY' as const, amount, otMultiplier: 1, hoursPerDay: 8 });
  const att = { daysInMonth: 30, scheduled: 26, present: 26, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 0, workedMinutes: 26 * 480, overtimeMinutes: 0 };
  const none = { advance: 0, bonus: 0, allowance: 0, deduction: 0 };
  const slip = (amount: number, month: string, emp: Partial<typeof EMPLOYEE_STATUTORY_DEFAULT> = {}, ytd?: { taxableGross: number; tds: number; months: number }, settings = NEW_COMPANY_SETTINGS) => {
    const employeeStatutory = { ...EMPLOYEE_STATUTORY_DEFAULT, ...emp };
    const result = calculatePay(monthly(amount), att, none, settings, employeeStatutory, { month, ytd });
    return { employee: { id: 'e', fullName: 'Asha Rao', employeeCode: 'E-101' }, pay: monthly(amount), attendance: att, adjustments: [], statutorySettings: settings, employeeStatutory, result, month };
  };

  it('₹33,000 a month: PF on capped wages, PT above ₹25,000, no TDS below ₹12 lakh', () => {
    expect(statutoryBasis(slip(33000, '2026-11'))).toEqual([
      { code: 'PF', label: 'Provident Fund', applied: true, amount: 1800, text: 'PF wages ₹15,000 (basic share 50% of ₹33,000 earned, capped at ₹15,000) × 12% = ₹1,800' },
      { code: 'PROFESSIONAL_TAX', label: 'Professional Tax', applied: true, amount: 200, text: 'Gross ₹33,000 above ₹25,000 → ₹200' },
      { code: 'TDS', label: 'TDS (income tax)', applied: false, amount: 0, text: 'No TDS: projected annual taxable income ₹90,000 (after standard deduction ₹75,000) is not above ₹12,00,000' },
    ]);
    const opted = statutoryBasis(slip(24000, '2026-11', { pfOptOut: true, basicMonthly: 10000 }))!;
    expect(opted.map((b) => b.text)).toEqual([
      'PF not applied: opted out',
      'PT not applied: gross ₹24,000 not above ₹25,000',
      'No TDS: projected annual taxable income ₹45,000 (after standard deduction ₹75,000) is not above ₹12,00,000',
    ]);
    expect(statutoryBasis(slip(33000, '2026-11', { basicMonthly: 12000 }))![0]!.text).toBe('PF wages ₹12,000 (basic) × 12% = ₹1,440');
  });

  it('amounts with paise always print two decimals', () => {
    // A year-to-date figure with 90 paise: printed ₹…,…​.90, not ₹…​.9.
    const b = statutoryBasis(slip(33000, '2026-11', {}, { taxableGross: 100_000.9, tds: 0, months: 7 }))!;
    expect(b.at(-1)!.text).toMatch(/₹[\d,]+\.90 \(after standard deduction/);
    expect(b.at(-1)!.text).not.toMatch(/\.9 /);
  });

  it('₹1,50,000 a month: TDS from the projected year; ESI above its threshold; manual TDS', () => {
    const b = statutoryBasis(slip(150000, '2026-11', {}, { taxableGross: 1_050_000, tds: 87_969, months: 7 }, { ...NEW_COMPANY_SETTINGS, esiEnabled: true }))!;
    expect(b.map((x) => x.code)).toEqual(['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS']);
    expect(b[1]!.text).toBe('ESI not applicable: gross ₹1,50,000 above ₹21,000');
    expect(b[3]).toEqual({
      code: 'TDS', label: 'TDS (income tax)', applied: true, amount: 12566,
      text: 'New regime, FY 2026-27: projected annual taxable income ₹17,25,000 (after standard deduction ₹75,000) → annual tax ₹1,50,800, deducted so far ₹87,969, this month ₹12,566 (5 months left)',
    });
    expect(statutoryBasis(slip(150000, '2026-11', { tdsManual: true, tdsMonthly: 4000 }))!.at(-1)!.text).toBe('Manual TDS ₹4,000 a month, set for this employee');
    expect(statutoryBasis(slip(150000, '2026-11', { tdsMonthly: 2500 }, undefined, { ...NEW_COMPANY_SETTINGS, tdsMode: 'MANUAL' }))!.at(-1)!.text).toBe('Manual TDS ₹2,500 a month');
    // Manual mode with no TDS set, and every deduction off: nothing to explain.
    expect(statutoryBasis(slip(150000, '2026-11', {}, undefined, STATUTORY_OFF))).toBeNull();
  });

  it('explains a payslip frozen before the basis was recorded as far as it can', () => {
    const old = fixturePayslipData(); // PF / ESI / PT on, ₹300 TDS: the earlier release's fields only
    for (const k of ['source', 'basicShare', 'wagesBeforeCeiling', 'ceilingApplied']) delete (old.result.statutory.pf as any)[k];
    for (const k of ['threshold', 'amount']) delete (old.result.statutory.professionalTax as any)[k];
    for (const k of ['mode', 'basis']) delete (old.result.statutory.tds as any)[k];
    const b = statutoryBasis(old)!;
    expect(b.map((x) => x.text)).toEqual([
      'PF wages ₹9,677.42 × 12% = ₹1,161',
      'ESI not applicable: gross ₹21,161.29 above ₹21,000',
      'Fixed monthly amount → ₹200',
      'Manual TDS ₹300 a month',
    ]);
    expect(statutoryBasis({ result: { net: 100 } })).toBeNull();
  });

  it('the PDF prints the basis and not the salary rate', async () => {
    const data = slip(33000, '2026-11');
    await renderPayslipPdf({ id: 'p', month: '2026-11', status: 'APPROVED', companyName: 'Acme', data, details, employee: info, ytd: null });
    const text = written.join('\n');
    expect(text).toContain('How deductions were calculated');
    expect(text).toContain('PF wages ₹15,000 (basic share 50% of ₹33,000 earned, capped at ₹15,000) × 12% = ₹1,800');
    expect(text).toContain('Gross ₹33,000 above ₹25,000 → ₹200');
    expect(text).not.toMatch(/\/ month|Monthly ·|₹33,000\.00 \//);
    expect(written).not.toContain('Pay');
    // On one page.
    const pdf = await renderPayslipPdf({ id: 'p', month: '2026-11', status: 'APPROVED', companyName: 'Acme', data: fixturePayslipData(), details, employee: info, ytd: { fy: '2026-27', earnings: {}, deductions: {}, loans: {}, reimbursements: 0, gross: 0, totalDeductions: 0, netPay: 0 }, lines: withLoans().lines });
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
  });
});
