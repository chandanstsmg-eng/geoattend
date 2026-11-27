import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from './api.ts';
import { amountInWords, integerInWords } from './amount-words.ts';
import { defaultReimbursementPeriod, fyFrom, fyLabel, fyMonths, fyOf, fyOptions, fyTo, isFy } from './financial-year.ts';
import { bulkPayslipsUrl, downloadProblem, isReportKey, itUrl, lineCode, payslipYtd, pfUrl, reimbursementsUrl, reportFileName, reportsHref, ytdByLine, ytdUrl } from './payroll-reports.ts';

test('the financial year runs April to March', () => {
  assert.equal(fyOf('2026-11-24'), '2026-27');
  assert.equal(fyOf('2026-04'), '2026-27');
  assert.equal(fyOf('2026-03'), '2025-26');
  assert.equal(fyOf('2000-01-01'), '1999-00');
  assert.equal(fyFrom('2026-27'), '2026-04');
  assert.equal(fyTo('2026-27'), '2027-03');
  assert.deepEqual(fyMonths('2026-27').slice(0, 2), ['2026-04', '2026-05']);
  assert.deepEqual(fyMonths('2026-27').slice(-3), ['2027-01', '2027-02', '2027-03']);
  assert.equal(fyMonths('2026-27').length, 12);
  assert.equal(fyLabel('2026-27'), 'FY 2026-27 (Apr 2026 – Mar 2027)');
  assert.deepEqual(fyOptions('2026-27', 3), ['2026-27', '2025-26', '2024-25']);
  assert.ok(isFy('2026-27') && isFy('1999-00') && !isFy('2026-28') && !isFy('2026') && !isFy(null));
  assert.deepEqual(defaultReimbursementPeriod('2027-02'), { from: '2026-04', to: '2027-02' });
});

test('amounts in words use lakh and crore', () => {
  assert.equal(integerInWords(0), 'Zero');
  assert.equal(integerInWords(105), 'One Hundred Five');
  assert.equal(integerInWords(21_000), 'Twenty One Thousand');
  assert.equal(integerInWords(1_23_456), 'One Lakh Twenty Three Thousand Four Hundred Fifty Six');
  assert.equal(integerInWords(12_00_00_000), 'Twelve Crore');
  assert.equal(amountInWords(25_430.5), 'Rupees Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only');
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(null), 'Rupees Zero Only');
});

test('report URLs follow the contract; empty employee means all employees', () => {
  assert.equal(ytdUrl('2026-27', '', 'pdf'), '/api/v1/payroll/reports/ytd?fy=2026-27&format=pdf');
  assert.equal(ytdUrl('2026-27', 'e1', 'xlsx', '2026-11'), '/api/v1/payroll/reports/ytd?fy=2026-27&employeeId=e1&month=2026-11&format=xlsx');
  assert.equal(pfUrl('2026-27', 'e1', 'xlsx'), '/api/v1/payroll/reports/pf-statement?fy=2026-27&employeeId=e1&format=xlsx');
  assert.equal(itUrl('2025-26', '', 'csv'), '/api/v1/payroll/reports/it-statement?fy=2025-26&format=csv');
  assert.equal(reimbursementsUrl('2026-04', '2026-11', '', 'pdf'), '/api/v1/payroll/reports/reimbursements?from=2026-04&to=2026-11&format=pdf');
  assert.equal(bulkPayslipsUrl('2026-10', 'pdf'), '/api/v1/payroll/reports/payslips/2026-10.pdf');
  assert.equal(bulkPayslipsUrl('2026-10', 'zip', ['a', 'b']), '/api/v1/payroll/reports/payslips/2026-10.zip?employeeIds=a,b');
  assert.equal(reportFileName('pf', '2026-27', 'E 01'), 'pf_statement_E_01_2026-27');
  assert.equal(reportFileName('ytd', '2026-27'), 'ytd_pay_statement_2026-27');
});

test('deep links open one report with its filters', () => {
  assert.equal(reportsHref(), '/payroll/reports');
  assert.equal(reportsHref('it', { fy: '2026-27', employeeId: 'e1' }), '/payroll/reports?report=it&fy=2026-27&employeeId=e1#report-it');
  assert.ok(isReportKey('pf') && !isReportKey('x') && !isReportKey(null));
});

test('refusals get a plain reason', () => {
  assert.match(downloadProblem(new ApiError(404, 'NOT_APPROVED', 'x')), /not approved yet/);
  assert.match(downloadProblem(new ApiError(409, 'PAYROLL_NOT_APPROVED', 'x')), /not approved yet/);
  assert.match(downloadProblem(new ApiError(429, 'RATE_LIMITED', 'Too many requests')), /Too many downloads/);
  assert.match(downloadProblem(new ApiError(403, 'OWNER_ONLY', 'x')), /owner and the accountant/);
  assert.equal(downloadProblem(new ApiError(400, 'VALIDATION_FAILED', 'Check fy')), 'Check fy');
});

test('payslip YTD: the API figures when sent, else the statement up to this month', () => {
  const statement = {
    fy: '2026-27',
    employees: [{ months: [
      { month: '2026-04', earnings: { BASIC: 20000, BONUS: 500 }, deductions: { PF: 1800 }, gross: 20500, totalDeductions: 1800, reimbursements: 0, netPay: 18700 },
      { month: '2026-05', earnings: { BASIC: 20000 }, deductions: { PF: 1800, TDS: 100 }, gross: 20000, totalDeductions: 1900, reimbursements: 250, netPay: 18350 },
      { month: '2026-06', earnings: { BASIC: 20000 }, deductions: { PF: 1800 }, gross: 20000, totalDeductions: 1800, reimbursements: 0, netPay: 18200 },
    ] }],
  };
  const y = payslipYtd('2026-05', null, statement)!;
  assert.deepEqual(y.earnings, { BASIC: 40000, BONUS: 500 });
  assert.deepEqual(y.deductions, { PF: 3600, TDS: 100 });
  assert.equal(y.gross, 40500);
  assert.equal(y.reimbursements, 250);
  assert.equal(y.netPay, 37050);
  assert.equal(payslipYtd('2027-05', null, statement), null); // another FY
  assert.equal(payslipYtd('2026-05', null, null), null);
  const own = payslipYtd('2026-05', { earnings: { BASIC: 1 }, deductions: {}, gross: 1, totalDeductions: 0, reimbursements: 0, netPay: 1 }, statement)!;
  assert.deepEqual(own.earnings, { BASIC: 1 });
  assert.equal(lineCode('LOSS_OF_PAY-1'), 'LOSS_OF_PAY');
  assert.equal(lineCode('pt'), 'PROFESSIONAL_TAX');
  assert.deepEqual(ytdByLine([{ key: 'BASIC-0' }, { key: 'BONUS-1' }, { key: 'BONUS-2' }, { key: 'OVERTIME-3' }], { BASIC: 40000, BONUS: 500 }), [40000, 500, null, null]);
  assert.deepEqual(ytdByLine([{ key: 'BASIC-0' }], null), [null]);
});
