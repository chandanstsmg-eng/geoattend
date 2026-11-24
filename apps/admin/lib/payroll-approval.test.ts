import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadsBlocked, historyTitle, payPermissions, snapshotChanges, workflowActions, workflowOf, workflowSteps, type Workflow } from './payroll-approval.ts';

const owner = payPermissions({ requestPayrollApproval: true, processPayroll: true, approvePayroll: true, markPayrollPaid: true }, true);
const accountant = payPermissions({ requestPayrollApproval: true, processPayroll: true, editPayroll: true, approvePayroll: false, markPayrollPaid: true }, false);
const snap = { employees: 3, gross: 60000, deductions: 4000, net: 56000, reimbursements: 0 };
const base = (state: Workflow['state'], extra: Partial<Workflow> = {}): Workflow =>
  workflowOf({ workflow: { state, draft: ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'].includes(state), downloadsAllowed: ['APPROVED', 'PROCESSED', 'PAID'].includes(state), accountantRequired: true, request: null, decision: null, processed: null, paid: null, ...extra } });

test('an older server without a workflow is read from its run', () => {
  assert.equal(workflowOf({ run: null }).state, 'DRAFT');
  assert.equal(workflowOf({ run: null }).downloadsAllowed, false);
  const a = workflowOf({ run: { status: 'APPROVED', approved_at: '2026-11-01T10:00:00Z', approved_by_name: 'Asha' } });
  assert.equal(a.state, 'APPROVED');
  assert.equal(a.downloadsAllowed, true);
  assert.equal(workflowSteps(a)[2]!.by, 'Asha');
  assert.equal(workflowOf({ run: { status: 'PAID' } }).state, 'PAID');
});

test('the accountant sends; only the owner approves or rejects', () => {
  const draft = base('DRAFT');
  assert.ok(workflowActions(draft, accountant).send);
  assert.ok(!workflowActions(draft, accountant).approve);
  assert.ok(!workflowActions(draft, owner).approve, 'with an accountant the owner waits for a request');
  const pending = base('PENDING_APPROVAL');
  assert.ok(!workflowActions(pending, accountant).send);
  assert.ok(!workflowActions(pending, accountant).approve && !workflowActions(pending, accountant).reject);
  assert.ok(workflowActions(pending, owner).approve && workflowActions(pending, owner).reject);
  assert.ok(!workflowActions(pending, owner).approveDirect);
  const stale = base('PENDING_APPROVAL', { request: { id: 'r', status: 'PENDING', by: null, at: '2026-11-01T00:00:00Z', note: null, snapshot: snap, changedSinceRequest: true } });
  assert.ok(workflowActions(stale, accountant).send, 'figures changed: the accountant may send again');
});

test('without an accountant the owner may approve a draft directly', () => {
  const a = workflowActions(base('DRAFT', { accountantRequired: false }), owner);
  assert.ok(a.approve && a.approveDirect && a.send);
  assert.ok(!a.reject);
});

test('a rejected month is a draft again: it can be re-sent, and the reason is shown', () => {
  const w = base('REJECTED', { decision: { status: 'REJECTED', by: { id: 'o', fullName: 'Owner' }, at: '2026-11-02T00:00:00Z', reason: 'Check OT' } });
  assert.ok(workflowActions(w, accountant).send);
  const sent = workflowSteps(w)[1]!;
  assert.equal(sent.status, 'rejected');
  assert.equal(sent.note, 'Check OT');
  assert.equal(workflowSteps(w)[0]!.status, 'current');
  assert.ok(downloadsBlocked(w));
});

test('after approval: process, then mark paid; reopen stays with the owner', () => {
  const approved = base('APPROVED');
  assert.ok(workflowActions(approved, accountant).process);
  assert.ok(!workflowActions(approved, accountant).markPaid, 'paid only after processing');
  assert.ok(!workflowActions(approved, accountant).reopen);
  assert.ok(workflowActions(approved, owner).reopen);
  assert.equal(downloadsBlocked(approved), null);
  const processed = base('PROCESSED');
  assert.ok(workflowActions(processed, accountant).markPaid);
  assert.ok(!workflowActions(processed, accountant).process);
  assert.ok(!workflowActions(base('PAID'), owner).markPaid);
});

test('steps follow the state', () => {
  const s = workflowSteps(base('PROCESSED', { request: { id: 'r', status: 'APPROVED', by: { id: 'a', fullName: 'Ravi' }, at: '2026-11-01T00:00:00Z', note: 'Ready', snapshot: snap } }));
  assert.deepEqual(s.map((x) => x.status), ['done', 'done', 'done', 'current', 'upcoming']);
  assert.equal(s[1]!.by, 'Ravi');
  assert.equal(s[1]!.note, 'Ready');
  assert.deepEqual(workflowSteps(base('PENDING_APPROVAL')).map((x) => x.status), ['done', 'current', 'upcoming', 'upcoming', 'upcoming']);
  assert.ok(workflowSteps(base('PAID')).every((x) => x.status === 'done'));
});

test('a direct approval says so', () => {
  const s = workflowSteps(base('APPROVED', { request: { id: 'r', status: 'APPROVED', by: { id: 'o', fullName: 'Owner' }, at: '2026-11-01T00:00:00Z', note: null, direct: true, snapshot: snap } }));
  assert.match(s[1]!.detail ?? '', /directly/);
});

test('snapshot changes list only the lines that differ', () => {
  const totals = { employees: 3, earnings: { gross: 61000 }, deductions: { total: 4000 }, netPay: 57000, reimbursement: 0 };
  assert.deepEqual(snapshotChanges(snap, totals), [
    { label: 'Gross', before: 60000, after: 61000 },
    { label: 'Net pay', before: 56000, after: 57000 },
  ]);
  assert.deepEqual(snapshotChanges(snap, { employees: 3, earnings: { gross: 60000 }, deductions: { total: 4000 }, netPay: 56000 }), []);
  assert.deepEqual(snapshotChanges(null, totals), []);
});

test('permissions from an older server read as owner-only', () => {
  assert.deepEqual(payPermissions(null, false), { requestApproval: false, process: false, approvePayroll: false, markPayrollPaid: false });
  assert.deepEqual(payPermissions({}, true), { requestApproval: true, process: true, approvePayroll: true, markPayrollPaid: true });
  assert.equal(payPermissions({ editPayroll: true }, false).requestApproval, true, 'without the new flags, editing payroll means sending it');
});

test('history steps have a readable title', () => {
  assert.equal(historyTitle({ action: 'APPROVED', at: '', by: null, direct: true }), 'Approved directly (no accountant)');
  assert.equal(historyTitle({ action: 'REJECTED', at: '', by: null }), 'Sent back');
  assert.equal(historyTitle({ action: 'SOMETHING_NEW', at: '', by: null }), 'SOMETHING_NEW');
});
