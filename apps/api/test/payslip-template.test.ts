/**
 * The payslip PDF template (payroll-files.ts drawPayslip), from a fixture: the blocks it prints, loan EMI lines
 * (`lines.loans`, added by the loans module) rendered generically, the YTD column, amount in words, and masking.
 * No database: the text is captured from pdfkit as it is written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { payslipLines } from '../src/modules/payroll/payroll.service.js';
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
