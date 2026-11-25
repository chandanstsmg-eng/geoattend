import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalNotYet, describeSettings, formToSettings, monthsBefore, nextMonth, parseAmount, prevMonth, payslipLines, settingsToForm, STATUTORY_DEFAULTS } from './payroll.ts';

test('settings round-trip through the form unchanged', () => {
  const s = { ...STATUTORY_DEFAULTS, pfEnabled: true, esiEnabled: true, ptEnabled: true, ptMonthlyAmount: 150 };
  assert.deepEqual(formToSettings(settingsToForm(s)), { value: s, errors: {} });
});

test('a never-saved company gets the defaults, all off', () => {
  const f = settingsToForm(null);
  assert.equal(f.pfEnabled, false);
  assert.equal(f.pfEmployeeRate, '12');
  assert.equal(f.esiGrossThreshold, '21000');
});

test('numbers are checked only for deductions that are on', () => {
  const f = { ...settingsToForm(null), pfEmployeeRate: '', esiEmployeeRate: 'abc' };
  const off = formToSettings(f);
  assert.deepEqual(off.errors, {});
  assert.equal(off.value!.pfEmployeeRate, 12); // unreadable while off: the default is sent
  const on = formToSettings({ ...f, pfEnabled: true, esiEnabled: true });
  assert.equal(on.value, null);
  assert.ok(on.errors.pfEmployeeRate && on.errors.esiEmployeeRate);
});

test('the PF ceiling is checked only while it applies; basic share must be above 0', () => {
  const f = { ...settingsToForm(null), pfEnabled: true, pfApplyWageCeiling: false, pfWageCeiling: '-1' };
  assert.deepEqual(formToSettings(f).errors, {});
  assert.ok(formToSettings({ ...f, pfApplyWageCeiling: true }).errors.pfWageCeiling);
  assert.ok(formToSettings({ ...f, pfBasicSharePercent: '0' }).errors.pfBasicSharePercent);
  assert.ok(formToSettings({ ...f, pfEmployeeRate: '101' }).errors.pfEmployeeRate);
});

test('the confirmation lists only the deductions that are on', () => {
  assert.deepEqual(describeSettings(STATUTORY_DEFAULTS), []);
  const lines = describeSettings({ ...STATUTORY_DEFAULTS, pfEnabled: true, ptEnabled: true });
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /PF 12%.*capped at ₹15,000/);
  assert.match(lines[1]!, /Professional tax ₹200/);
});

test('payslip lines include statutory and carried-forward deductions', () => {
  const result = { basic: 30000, lossOfPay: 1000, lossOfPayDays: 1, overtimePay: 500, overtimeHours: 2, carriedForwardIn: 700, pf: 1740, esi: 0, professionalTax: 200, tds: 1000 };
  const adjustments = [
    { id: 'a', kind: 'BONUS' as const, amount: 2000, note: 'Diwali', source: 'MANUAL' as const },
    { id: 'b', kind: 'ADVANCE' as const, amount: 3000, source: 'MANUAL' as const },
    { id: 'c', kind: 'DEDUCTION' as const, amount: 700, note: 'Carried forward from Oct 2026', source: 'CARRY_FORWARD' as const },
  ];
  const l = payslipLines(result, adjustments, '₹30,000 per month');
  assert.deepEqual(l.earnings.map((x) => x.key), ['basic', 'lop', 'overtime', 'a']);
  assert.equal(l.earnings[0]!.label, 'Basic pay (₹30,000 per month)');
  assert.deepEqual(l.deductions.map((x) => x.key), ['pf', 'pt', 'tds', 'b', 'carried']); // ESI 0: left out
  assert.equal(l.deductions.find((x) => x.key === 'carried')!.label, 'Carried forward from Oct 2026');
  assert.equal(l.totalEarnings, 30000 - 1000 + 500 + 2000); // = gross
  assert.equal(l.totalDeductions, 1740 + 200 + 1000 + 3000 + 700);
});

test("the API's own lines are used when present", () => {
  const server = {
    earnings: [
      { code: 'BASIC', label: 'Basic pay', amount: 20000 },
      { code: 'LOSS_OF_PAY', label: 'Loss of pay', amount: -1333.33, note: '2 days' },
    ],
    deductions: [
      { code: 'PF', label: 'Provident Fund (employee)', amount: 1120 },
      { code: 'CARRIED_FORWARD', label: 'Carried forward', amount: 300, note: 'Carried forward from Sep 2026' },
    ],
  };
  const l = payslipLines({ basic: 1 }, [], '₹20,000 per month', server);
  assert.deepEqual(l.earnings.map((x) => x.label), ['Basic pay (₹20,000 per month)', 'Loss of pay (2 days)']);
  assert.deepEqual(l.deductions.map((x) => x.label), ['Provident Fund (employee)', 'Carried forward from Sep 2026']);
  assert.equal(l.totalEarnings, 18666.67);
  assert.equal(l.totalDeductions, 1420);
});

test('a payslip approved before the statutory breakdown still shows its lines', () => {
  const old = { basic: 20000, lossOfPay: 0, lossOfPayDays: 0, overtimePay: 0, overtimeHours: 0, deductions: 500, net: 19500 };
  const l = payslipLines(old, [{ kind: 'DEDUCTION', amount: 500, note: null }]);
  assert.deepEqual(l.earnings.map((x) => x.key), ['basic']);
  assert.deepEqual(l.deductions.map((x) => [x.label, x.amount]), [['Deduction', 500]]);
  assert.equal(l.totalEarnings - l.totalDeductions, old.net);
});

test('a carried-forward amount without its adjustment list still shows', () => {
  const l = payslipLines({ basic: 100, carriedForwardIn: 40 }, undefined);
  assert.deepEqual(l.deductions, [{ key: 'carried', label: 'Carried forward from last month', amount: 40 }]);
  assert.deepEqual(payslipLines(null).earnings, [{ key: 'basic', label: 'Basic pay', amount: 0 }]);
});

test('month and amount helpers', () => {
  assert.equal(nextMonth('2026-12'), '2027-01');
  assert.equal(nextMonth('2026-09'), '2026-10');
  assert.equal(parseAmount(''), 0);
  assert.equal(parseAmount(' 1500 '), 1500);
  assert.equal(parseAmount('-1'), null);
  assert.equal(parseAmount('x'), null);
});

test('Approve month waits until the month has ended, saying when', () => {
  assert.equal(approvalNotYet('2026-10', { ended: false, today: '2026-10-20', approvableFrom: '2026-11-01' }), 'You can approve October after it ends on 31 Oct.');
  assert.equal(approvalNotYet('2028-02', { ended: false, today: '2028-02-10', approvableFrom: '2028-03-01' }), 'You can approve February after it ends on 29 Feb.');
  assert.equal(approvalNotYet('2026-10', { ended: true, today: '2026-11-01', approvableFrom: '2026-11-01' }), null);
  assert.equal(approvalNotYet('2026-10', undefined), null);
});

test('months before a month, across a year end', () => {
  assert.equal(prevMonth('2026-01'), '2025-12');
  assert.equal(prevMonth('2026-11'), '2026-10');
  assert.deepEqual(monthsBefore('2026-02', 3), ['2026-01', '2025-12', '2025-11']);
});

test('reimbursements are their own lines: not earnings, not deductions', () => {
  const l = payslipLines({ basic: 20000 }, [{ kind: 'REIMBURSEMENT', amount: 1500, note: 'Travel' }, { kind: 'BONUS', amount: 500 }]);
  assert.deepEqual(l.reimbursements.map((x) => [x.label, x.amount]), [['Reimbursement (Travel)', 1500]]);
  assert.equal(l.totalEarnings, 20500);
  assert.equal(l.totalReimbursements, 1500);
  const server = payslipLines(null, [], undefined, { earnings: [], deductions: [], reimbursements: [{ code: 'REIMBURSEMENT', label: 'Reimbursement', amount: 300 }] });
  assert.equal(server.totalReimbursements, 300);
  assert.deepEqual(payslipLines(null, [], undefined, { earnings: [], deductions: [] }).reimbursements, []);
});

test('loan instalments are deductions after the statutory lines, with principal and interest', () => {
  const l = payslipLines(null, [], undefined, {
    earnings: [{ code: 'BASIC', label: 'Basic pay', amount: 30000 }],
    deductions: [
      { code: 'PF', label: 'Provident Fund (employee)', amount: 1800 },
      { code: 'DEDUCTION', label: 'Deduction', amount: 100 },
    ],
    loans: [
      { loanId: 'a', type: 'LOAN', label: 'Loan EMI 3/12', instalmentNo: 3, instalments: 12, principal: 7884.88, interest: 1000, amount: 8884.88, deferred: 0 },
      { loanId: 'b', type: 'ADVANCE', label: 'Salary advance 1/1', instalmentNo: 1, instalments: 1, principal: 5000, interest: 0, amount: 4000, deferred: 1000 },
    ],
  });
  assert.deepEqual(l.deductions.map((x) => x.label), ['Provident Fund (employee)', 'Loan EMI 3/12 (₹7,884.88 principal + ₹1,000 interest)', 'Salary advance 1/1 · ₹1,000 deferred', 'Deduction']);
  assert.equal(l.totalDeductions, 1800 + 8884.88 + 4000 + 100);
  assert.equal(payslipLines(null, [], undefined, { earnings: [], deductions: [{ code: 'TDS', label: 'TDS', amount: 5 }] }).deductions.length, 1);
});

test("the client's rules: PT threshold and TDS mode round-trip, checked only when they apply, and are described", () => {
  const s = { ...STATUTORY_DEFAULTS, pfEnabled: true, ptEnabled: true, ptGrossThreshold: 25000, tdsMode: 'AUTO' as const, tdsStandardDeduction: 75000 };
  assert.deepEqual(formToSettings(settingsToForm(s)), { value: s, errors: {} });
  assert.equal(settingsToForm(null).ptGrossThreshold, '25000');
  assert.ok(formToSettings({ ...settingsToForm(s), ptGrossThreshold: '-5' }).errors.ptGrossThreshold);
  assert.ok(formToSettings({ ...settingsToForm(s), tdsStandardDeduction: 'x' }).errors.tdsStandardDeduction);
  assert.deepEqual(formToSettings({ ...settingsToForm({ ...s, tdsMode: 'MANUAL' }), tdsStandardDeduction: 'x' }).errors, {});
  const lines = describeSettings(s);
  assert.match(lines[1]!, /Professional tax ₹200 a month when gross is above ₹25,000/);
  assert.match(lines[2]!, /TDS worked out automatically/);
  assert.match(describeSettings({ ...s, ptGrossThreshold: 0 })[1]!, /for everyone with earnings/);
});
