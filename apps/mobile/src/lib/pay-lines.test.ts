import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basisLines, payLines, statutoryTotal } from './pay-lines.ts';

test('statutory and carried-forward deductions are lines of their own', () => {
  const lines = payLines(
    { basic: 30000, lossOfPay: 1000, lossOfPayDays: 1, overtimePay: 500, carriedForwardIn: 700, pf: 1740, esi: 0, professionalTax: 200, tds: 1000 },
    [
      { id: 'a', kind: 'BONUS', amount: 2000, note: 'Diwali', source: 'MANUAL' },
      { id: 'b', kind: 'ADVANCE', amount: 3000, source: 'MANUAL' },
      { id: 'c', kind: 'DEDUCTION', amount: 700, note: 'Carried forward from Oct 2026', source: 'CARRY_FORWARD' },
    ],
  );
  assert.deepEqual(
    lines.map((l) => [l.key, l.amount]),
    [['lop', -1000], ['overtime', 500], ['a', 2000], ['pf', -1740], ['pt', -200], ['tds', -1000], ['b', -3000], ['carried', -700]],
  );
  assert.equal(lines.find((l) => l.key === 'carried')!.label, 'Carried forward from Oct 2026');
  assert.equal(lines.find((l) => l.key === 'a')!.label, 'Bonus (Diwali)');
});

test("the API's lines are used when sent: basic left out, deductions negative", () => {
  const lines = payLines({ basic: 1 }, [], {
    earnings: [
      { code: 'BASIC', label: 'Basic pay', amount: 20000 },
      { code: 'LOSS_OF_PAY', label: 'Loss of pay', amount: -1333.33, note: '2 days' },
    ],
    deductions: [
      { code: 'ESI', label: 'ESI (employee)', amount: 151 },
      { code: 'CARRIED_FORWARD', label: 'Carried forward', amount: 300, note: 'Carried forward from Sep 2026' },
    ],
  });
  assert.deepEqual(lines.map((l) => [l.label, l.amount]), [['Loss of pay (2 days)', -1333.33], ['ESI (employee)', -151], ['Carried forward from Sep 2026', -300]]);
});

test('an older payslip without the new fields shows only what it has', () => {
  const lines = payLines({ basic: 20000, lossOfPay: 0, overtimePay: 0, deductions: 500, net: 19500 }, [{ id: 'x', kind: 'DEDUCTION', amount: 500, note: null }]);
  assert.deepEqual(lines, [{ key: 'x', label: 'Deduction', amount: -500 }]);
  assert.equal(statutoryTotal({ basic: 1 }), 0);
});

test('missing result, adjustments or malformed lines do not throw', () => {
  assert.deepEqual(payLines(undefined, undefined), []);
  assert.deepEqual(payLines(null, null, null), []);
  assert.deepEqual(payLines(null, null, { earnings: undefined, deductions: [] } as never), []);
  assert.equal(statutoryTotal(null), 0);
  assert.equal(statutoryTotal({ pf: 100, esi: 20, professionalTax: 200, tds: 0 }), 320);
});

test('reimbursements are added after the deductions', () => {
  const l = payLines({ pf: 100 }, [{ kind: 'REIMBURSEMENT', amount: 400, note: 'Travel' }]);
  assert.deepEqual(l.map((x) => [x.label, x.amount]), [['Provident Fund (employee)', -100], ['Reimbursement (not taxed) (Travel)', 400]]);
  const s = payLines(null, null, { earnings: [], deductions: [], reimbursements: [{ code: 'REIMBURSEMENT', label: 'Reimbursement', amount: 250 }] });
  assert.deepEqual(s.map((x) => x.amount), [250]);
});

test('loan instalments are taken after the statutory lines, interest shown', () => {
  const lines = payLines(null, [], {
    earnings: [{ code: 'BASIC', label: 'Basic pay', amount: 20000 }],
    deductions: [
      { code: 'PF', label: 'Provident Fund (employee)', amount: 1200 },
      { code: 'DEDUCTION', label: 'Deduction', amount: 100 },
    ],
    loans: [
      { loanId: 'a', type: 'LOAN', label: 'Loan EMI 3/12', instalmentNo: 3, instalments: 12, principal: 7884.88, interest: 1000, amount: 8884.88, deferred: 0 },
      { loanId: 'b', type: 'ADVANCE', label: 'Salary advance 1/1', instalmentNo: 1, instalments: 1, principal: 5000, interest: 0, amount: 5000, deferred: 0 },
    ],
  });
  assert.deepEqual(lines.map((l) => [l.label, l.amount]), [
    ['Provident Fund (employee)', -1200],
    ['Loan EMI 3/12 (incl. ₹1,000 interest)', -8884.88],
    ['Salary advance 1/1', -5000],
    ['Deduction', -100],
  ]);
});

test('basis lines: the API’s explanations, malformed ones and older APIs left out', () => {
  assert.deepEqual(basisLines(undefined), []);
  assert.deepEqual(basisLines([{ code: 'PF', label: 'Provident Fund', applied: true, amount: 1800, text: 'PF wages ₹15,000 × 12% = ₹1,800' }, { code: 'X' }, null]), [
    { code: 'PF', label: 'Provident Fund', applied: true, amount: 1800, text: 'PF wages ₹15,000 × 12% = ₹1,800' },
  ]);
});
