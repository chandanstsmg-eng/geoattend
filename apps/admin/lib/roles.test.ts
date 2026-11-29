import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asRole, canOpen, canSeePay, homeFor, needsSites, pageRoles } from './roles.ts';

test('an accountant opens pay pages only', () => {
  for (const p of ['/accountant', '/payroll', '/payroll/payslip/abc', '/employees', '/reports', '/notifications', '/privacy', '/account']) assert.ok(canOpen('ACCOUNTANT', p), p);
  for (const p of ['/', '/map', '/attendance', '/approvals', '/roster', '/team', '/settings', '/audit', '/reports/employee-month', '/workplaces/1', '/announcements', '/something-new']) assert.ok(!canOpen('ACCOUNTANT', p), p);
});

test('managers and supervisors keep the day-to-day pages; owner-only pages stay closed', () => {
  for (const r of ['MANAGER', 'SUPERVISOR'] as const) {
    for (const p of ['/', '/map', '/attendance', '/employees', '/roster', '/reports', '/reports/employee-month', '/leave']) assert.ok(canOpen(r, p), `${r} ${p}`);
    for (const p of ['/team', '/settings', '/payroll', '/accountant', '/shifts', '/workplaces', '/workplaces/x', '/audit', '/operations']) assert.ok(!canOpen(r, p), `${r} ${p}`);
  }
});

test('payroll reports: owner and accountant only', () => {
  assert.ok(canOpen('OWNER', '/payroll/reports') && canOpen('ACCOUNTANT', '/payroll/reports'));
  assert.ok(!canOpen('MANAGER', '/payroll/reports') && !canOpen('SUPERVISOR', '/payroll/reports'));
});

test('every role opens advances and loans (each acts at its own step)', () => {
  for (const r of ['OWNER', 'MANAGER', 'SUPERVISOR', 'ACCOUNTANT'] as const) {
    assert.ok(canOpen(r, '/loans'), r);
    assert.ok(canOpen(r, '/loans/abc'), r);
  }
});

test('the owner opens everything, including the accountant dashboard', () => {
  for (const p of ['/', '/team', '/payroll', '/accountant', '/reports/employee-month', '/demo']) assert.ok(canOpen('OWNER', p), p);
});

test('the longest prefix wins and a prefix is not a partial word', () => {
  assert.deepEqual(pageRoles('/reports/employee-month'), ['OWNER', 'MANAGER', 'SUPERVISOR']);
  assert.ok(pageRoles('/payrollx').includes('SUPERVISOR')); // not /payroll
});

test('unknown roles are never owners; pay and sites by role; homes', () => {
  assert.equal(asRole('ADMIN'), 'SUPERVISOR');
  assert.equal(asRole(undefined), 'SUPERVISOR');
  assert.ok(canSeePay('ACCOUNTANT') && canSeePay('OWNER') && !canSeePay('MANAGER') && !canSeePay('SUPERVISOR'));
  assert.ok(needsSites('MANAGER') && needsSites('SUPERVISOR') && !needsSites('ACCOUNTANT') && !needsSites('OWNER'));
  assert.equal(homeFor('ACCOUNTANT'), '/accountant');
  assert.equal(homeFor('MANAGER'), '/');
});

test('billing: owner and accountant (read-only) only', () => {
  assert.ok(canOpen('OWNER', '/billing') && canOpen('ACCOUNTANT', '/billing'));
  assert.ok(!canOpen('MANAGER', '/billing') && !canOpen('SUPERVISOR', '/billing'));
});
