import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentProblem, fyOf, fySpan, fyTitle, inFy, itStatementPath, payslipFileName, payslipPath, payslipsInFy, shiftFy, ytdFileName, ytdPath } from './my-documents.ts';

test('financial years run April to March', () => {
  assert.equal(fyOf('2026-11-24'), '2026-27');
  assert.equal(fyOf('2027-03'), '2026-27');
  assert.equal(fyOf('2027-04'), '2027-28');
  assert.equal(shiftFy('2026-27', -1), '2025-26');
  assert.equal(shiftFy('1999-00', 1), '2000-01');
  assert.equal(fyTitle('2026-27'), 'FY 2026-27');
  assert.equal(fySpan('2026-27'), 'Apr 2026 – Mar 2027');
  assert.ok(inFy('2027-01', '2026-27') && !inFy('2026-03', '2026-27'));
});

test('payslips of the year, April first', () => {
  const slips = [{ month: '2027-01' }, { month: '2026-03' }, { month: '2026-04' }];
  assert.deepEqual(payslipsInFy(slips, '2026-27').map((s) => s.month), ['2026-04', '2027-01']);
});

test('paths and file names', () => {
  assert.equal(ytdPath('2026-27'), '/me/reports/ytd?fy=2026-27&format=pdf');
  assert.equal(itStatementPath('2026-27'), '/me/reports/it-statement?fy=2026-27&format=pdf');
  assert.equal(payslipPath('a b'), '/me/payslips/a%20b?format=pdf');
  assert.equal(ytdFileName('2026-27', 'E/01'), 'ytd_pay_statement_E_01_2026-27.pdf');
  assert.equal(payslipFileName('2026-10', null), 'payslip_me_2026-10.pdf');
});

test('refusals in plain words', () => {
  assert.match(documentProblem({ status: 429, code: 'RATE_LIMITED', message: 'x' }), /Too many downloads/);
  assert.match(documentProblem({ status: 409, code: 'X', message: 'x' }), /not processed/);
  assert.equal(documentProblem({ status: 400, code: 'VALIDATION_FAILED', message: 'Check fy' }), 'Check fy');
  assert.equal(documentProblem(null), 'Something went wrong.');
});
