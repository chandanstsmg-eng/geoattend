import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chainSteps, estimateText, flatInstalments, parseAmount, requestErrors, statusLine, type LoanStep } from './loans.ts';

const step = (p: Partial<LoanStep>): LoanStep => ({ id: String(Math.random()), stage: null, action: 'REQUESTED', actor: null, amount: null, instalments: null, annualRate: null, month: null, comment: null, at: '2026-11-01T10:00:00Z', ...p });

test('0% instalments split to the paisa and add up exactly', () => {
  assert.deepEqual(flatInstalments(10000, 3), [3333.33, 3333.33, 3333.34]);
  assert.deepEqual(flatInstalments(5000, 1), [5000]);
  assert.deepEqual(flatInstalments(0, 3), []);
  const l = flatInstalments(100000, 7);
  assert.equal(Math.round(l.reduce((a, b) => a + b, 0) * 100), 10000000);
  const inr = (n: number) => `₹${n}`;
  assert.equal(estimateText(12000, 3, inr), '₹4000 a month for 3 months');
  assert.equal(estimateText(10000, 3, inr), '₹3333.33 a month for 3 months (last one ₹3333.34)');
  assert.equal(estimateText(5000, 1, inr), '₹5000 taken from one month’s pay');
});

test('the chain: approved, skipped and the level deciding now, then the ones ahead', () => {
  const c = chainSteps({
    status: 'PENDING',
    stage: 'ACCOUNTANT',
    steps: [step({}), step({ stage: 'SUPERVISOR', action: 'APPROVED', actor: { id: 's', fullName: 'Sunita', role: 'SUPERVISOR' }, comment: 'OK' }), step({ stage: 'MANAGER', action: 'SKIPPED' })],
  });
  assert.deepEqual(c.map((s) => [s.label, s.state, s.detail]), [
    ['Supervisor', 'done', 'Approved by Sunita'],
    ['Manager', 'skipped', 'Skipped – no manager'],
    ['Accountant', 'current', 'Deciding now'],
  ]);
  assert.deepEqual(chainSteps({ status: 'PENDING', stage: 'SUPERVISOR' }).map((s) => s.state), ['current', 'upcoming', 'upcoming']);
  assert.deepEqual(chainSteps({ status: 'REJECTED', stage: null, steps: [step({ stage: 'MANAGER', action: 'REJECTED', comment: 'Not now' })] }).map((s) => s.state), ['rejected']);
});

test('form checks: advance up to 3 months, loan up to 60, reason 3–500, amounts in rupees', () => {
  assert.deepEqual(requestErrors({ type: 'LOAN', amount: '50,000', instalments: 12, reason: 'Wedding' }), {});
  assert.ok(requestErrors({ type: 'ADVANCE', amount: '5000', instalments: 4, reason: 'Rent' }).instalments);
  assert.ok(requestErrors({ type: 'LOAN', amount: 'abc', instalments: 1, reason: 'Rent' }).amount);
  assert.ok(requestErrors({ type: 'LOAN', amount: '100', instalments: 1, reason: 'x' }).reason);
  assert.equal(parseAmount('₹ 12,000.50'), 12000.5);
  assert.equal(parseAmount('1.234'), null);
});

test('status line names whose turn it is', () => {
  assert.equal(statusLine({ status: 'PENDING', stage: 'MANAGER' }), 'Waiting for your manager');
  assert.equal(statusLine({ status: 'PENDING', stage: 'OWNER' }), 'Waiting for the owner');
  assert.equal(statusLine({ status: 'ACTIVE', stage: null }), 'Approved');
});
