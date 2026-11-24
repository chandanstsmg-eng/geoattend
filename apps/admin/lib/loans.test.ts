import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveBody, canCancel, monthAfter, requestErrors, rupees, scheduleTotals, skippableMonths, statusText, timeline, totalOutstanding, type LoanStep, type ScheduleRow } from './loans.ts';

const step = (p: Partial<LoanStep>): LoanStep => ({ id: Math.random().toString(36), stage: null, action: 'REQUESTED', actor: null, amount: null, instalments: null, annualRate: null, month: null, comment: null, at: '2026-11-01T10:00:00Z', ...p });

test('the chain shows skipped levels, the current step and the levels ahead', () => {
  const t = timeline({
    status: 'PENDING',
    stage: 'ACCOUNTANT',
    steps: [
      step({ action: 'REQUESTED', actor: { id: 'e', fullName: 'Ravi', role: 'EMPLOYEE' }, amount: 50000, instalments: 10 }),
      step({ action: 'APPROVED', stage: 'SUPERVISOR', actor: { id: 's', fullName: 'Sunita', role: 'SUPERVISOR' }, amount: 40000, comment: 'Lowered' }),
      step({ action: 'SKIPPED', stage: 'MANAGER' }),
    ],
  });
  assert.deepEqual(t.map((i) => i.title), ['Requested', 'Supervisor — approved', 'Manager — skipped, no manager', 'Accountant — waiting for a decision']);
  assert.equal(t[1]!.who, 'Sunita');
  assert.equal(t[1]!.terms, '₹40,000');
  assert.equal(t[2]!.tone, 'skipped');
  const early = timeline({ status: 'PENDING', stage: 'SUPERVISOR', steps: [step({})] });
  assert.deepEqual(early.slice(-2).map((i) => i.tone), ['upcoming', 'upcoming']);
});

test("an accountant's own request: their level is skipped as raised by them, the owner's step is next", () => {
  const t = timeline({ status: 'PENDING', stage: 'OWNER', steps: [step({ actor: { id: 'a', fullName: 'Anil', role: 'ACCOUNTANT' } }), step({ action: 'SKIPPED', stage: 'ACCOUNTANT', comment: 'Raised by the accountant: the owner gives the final approval' })] });
  assert.deepEqual(t.map((i) => i.title), ['Requested on the employee’s behalf', 'Accountant — skipped, raised by them', 'Owner — waiting for a decision']);
});

test('an owner acting at another level is named as owner; requests by an admin say so', () => {
  const t = timeline({ status: 'REJECTED', stage: null, steps: [step({ actor: { id: 'm', fullName: 'Meena', role: 'MANAGER' } }), step({ action: 'REJECTED', stage: 'ACCOUNTANT', actor: { id: 'o', fullName: 'Asha', role: 'OWNER' }, comment: 'Too soon' })] });
  assert.equal(t[0]!.title, 'Requested on the employee’s behalf');
  assert.equal(t[1]!.who, 'Asha (owner)');
  assert.equal(t[1]!.tone, 'rejected');
  assert.equal(t.length, 2);
});

test('approve: amount and instalments may only be lowered; unchanged values are not sent', () => {
  const loan = { type: 'LOAN' as const, amount: 50000, instalments: 10, stage: 'SUPERVISOR' as const };
  const f = { amount: '', instalments: '', comment: ' ok ', annualRate: '', disbursedOn: '', firstDeductionMonth: '' };
  assert.deepEqual(approveBody(f, loan, '2026-11-24'), { body: { comment: 'ok' }, errors: {} });
  assert.deepEqual(approveBody({ ...f, amount: '40000', instalments: '8' }, loan, '2026-11-24').body, { amount: 40000, instalments: 8, comment: 'ok' });
  assert.ok(approveBody({ ...f, amount: '60000' }, loan, '2026-11-24').errors.amount);
  assert.ok(approveBody({ ...f, instalments: '12' }, loan, '2026-11-24').errors.instalments);
  assert.ok(approveBody({ ...f, instalments: '2.5' }, loan, '2026-11-24').errors.instalments);
});

test('approve at the final step needs rate (loans only) and dates; past months refused', () => {
  const loan = { type: 'LOAN' as const, amount: 50000, instalments: 10, stage: 'ACCOUNTANT' as const };
  const f = { amount: '', instalments: '', comment: '', annualRate: '12', disbursedOn: '2026-11-25', firstDeductionMonth: '2026-12' };
  assert.deepEqual(approveBody(f, loan, '2026-11-24').body, { annualRate: 12, disbursedOn: '2026-11-25', firstDeductionMonth: '2026-12' });
  assert.ok(approveBody({ ...f, annualRate: '61' }, loan, '2026-11-24').errors.annualRate);
  assert.ok(approveBody({ ...f, firstDeductionMonth: '2026-10' }, loan, '2026-11-24').errors.firstDeductionMonth);
  const adv = approveBody({ ...f, annualRate: '' }, { ...loan, type: 'ADVANCE' }, '2026-11-24');
  assert.deepEqual(adv.body, { disbursedOn: '2026-11-25', firstDeductionMonth: '2026-12' });
});

test('request form: advance up to 3 instalments, loan up to 60, reason 3–500', () => {
  assert.deepEqual(requestErrors({ type: 'LOAN', amount: '50000', instalments: '60', reason: 'Wedding' }), {});
  assert.ok(requestErrors({ type: 'ADVANCE', amount: '5000', instalments: '4', reason: 'Rent' }).instalments);
  assert.ok(requestErrors({ type: 'LOAN', amount: '0', instalments: '1', reason: 'x' }).amount);
  assert.ok(requestErrors({ type: 'LOAN', amount: '10.123', instalments: '1', reason: 'Rent' }).amount);
  assert.ok(requestErrors({ type: 'LOAN', amount: '100', instalments: '1', reason: 'x' }).reason);
});

const row = (p: Partial<ScheduleRow>): ScheduleRow => ({ instalmentNo: 1, month: '2026-12', status: 'DUE', openingBalance: 0, principal: 0, interest: 0, emi: 0, paid: null, deferred: 0, closingBalance: 0, ...p });

test('schedule totals add to the paisa; skippable months are upcoming ones from this month on', () => {
  const rows = [row({ month: '2026-10', status: 'PAID', principal: 7884.88, interest: 1000, emi: 8884.88, paid: 8884.88 }), row({ month: '2026-11', status: 'SKIPPED' }), row({ month: '2026-12', principal: 7963.73, interest: 921.15, emi: 8884.88 })];
  assert.deepEqual(scheduleTotals(rows), { principal: 15848.61, interest: 1921.15, emi: 17769.76, paid: 8884.88, deferred: 0 });
  assert.deepEqual(skippableMonths(rows, '2026-11-24'), ['2026-12']);
});

test('labels, months, cancel rule and outstanding', () => {
  assert.equal(statusText({ status: 'PENDING', stage: 'MANAGER' }), 'Waiting for manager');
  assert.equal(statusText({ status: 'ACTIVE', stage: null }), 'Active');
  assert.equal(monthAfter('2026-12-05'), '2027-01');
  assert.equal(monthAfter('2026-11'), '2026-12');
  assert.match(rupees(4223.3), /4,223\.30/);
  assert.doesNotMatch(rupees(40000), /\./);
  assert.ok(canCancel({ status: 'ACTIVE', repayments: [] }));
  assert.ok(!canCancel({ status: 'ACTIVE', repayments: [{} as any] }));
  // Supervisors and managers get no repayments (payHidden); the controls are not theirs anyway.
  assert.ok(canCancel({ status: 'ACTIVE' }));
  assert.equal(totalOutstanding([{ status: 'ACTIVE', outstanding: 100.1 }, { status: 'CLOSED', outstanding: 0 }, { status: 'ACTIVE', outstanding: 0.2 }]), 100.3);
});
