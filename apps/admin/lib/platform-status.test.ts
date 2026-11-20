import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeSummary, platformRefusal, consoleStatus, countByStatus, endingWithin, recoveryCodesText, renewPreview, secondFactorInput, sortCompanies, statusFilterQuery, svgDataUri, type CompanyLike } from './platform-status.ts';

const co = (name: string, o: { status?: CompanyLike['status']; sub?: Partial<CompanyLike['subscription']> } = {}): CompanyLike => ({
  name,
  status: o.status ?? 'ACTIVE',
  subscription: { status: 'ACTIVE', endsOn: '2027-01-31', state: 'ACTIVE', daysLeft: 72, readOnly: false, ...o.sub },
});

test('one status per company, the most serious first', () => {
  assert.equal(consoleStatus(co('a')), 'ACTIVE');
  assert.equal(consoleStatus(co('a', { sub: { status: 'TRIAL', state: 'TRIAL' } })), 'TRIAL');
  assert.equal(consoleStatus(co('a', { sub: { state: 'EXPIRING' } })), 'EXPIRING');
  assert.equal(consoleStatus(co('a', { sub: { state: 'GRACE' } })), 'GRACE');
  assert.equal(consoleStatus(co('a', { sub: { state: 'EXPIRED', readOnly: true } })), 'EXPIRED');
  assert.equal(consoleStatus(co('a', { status: 'SUSPENDED', sub: { state: 'EXPIRED', readOnly: true } })), 'SUSPENDED');
});

test('counts include every status, zero when none', () => {
  const c = countByStatus([co('a'), co('b'), co('c', { status: 'SUSPENDED' }), co('d', { sub: { state: 'EXPIRED', readOnly: true } })]);
  assert.deepEqual(c, { ACTIVE: 2, TRIAL: 0, EXPIRING: 0, GRACE: 0, EXPIRED: 1, SUSPENDED: 1 });
});

test('the status filter becomes the API query', () => {
  assert.deepEqual(statusFilterQuery(''), {});
  assert.deepEqual(statusFilterQuery('SUSPENDED'), { status: 'SUSPENDED' });
  assert.deepEqual(statusFilterQuery('EXPIRED'), { status: 'ACTIVE', subscription: 'EXPIRED' });
  assert.deepEqual(statusFilterQuery('TRIAL'), { status: 'ACTIVE', subscription: 'TRIAL' });
});

test('ending within 30 days: not suspended, not ended, no end date left out, soonest first', () => {
  const list = [
    co('later', { sub: { daysLeft: 45 } }),
    co('soon', { sub: { daysLeft: 3 } }),
    co('today', { sub: { daysLeft: 0 } }),
    co('ended', { sub: { daysLeft: -2 } }),
    co('never', { sub: { endsOn: null, daysLeft: null } }),
    co('suspended', { status: 'SUSPENDED', sub: { daysLeft: 5 } }),
    co('edge', { sub: { daysLeft: 30 } }),
  ];
  assert.deepEqual(endingWithin(list, 30).map((c) => c.name), ['today', 'soon', 'edge']);
});

test('sorting by renewal date puts no end date last in both directions', () => {
  const list = [co('B', { sub: { endsOn: '2027-03-01' } }), co('A', { sub: { endsOn: null } }), co('C', { sub: { endsOn: '2026-12-01' } }), co('a2', { sub: { endsOn: '2027-03-01' } })];
  assert.deepEqual(sortCompanies(list, { key: 'endsOn', dir: 'asc' }).map((c) => c.name), ['C', 'a2', 'B', 'A']);
  assert.deepEqual(sortCompanies(list, { key: 'endsOn', dir: 'desc' }).map((c) => c.name), ['a2', 'B', 'C', 'A']);
  assert.deepEqual(sortCompanies(list, { key: 'name', dir: 'asc' }).map((c) => c.name), ['A', 'a2', 'B', 'C']);
  assert.equal(list[0]!.name, 'B', 'the input is not changed');
});

test('renewal preview matches the API: from the renewal date, or from yesterday once it has passed', () => {
  assert.equal(renewPreview('2026-12-31', '2026-11-20', { days: 365 }), '2027-12-31');
  assert.equal(renewPreview('2026-11-01', '2026-11-20', { days: 30 }), '2026-12-19');
  assert.equal(renewPreview('2026-11-20', '2026-11-20', { days: 1 }), '2026-11-21');
  assert.equal(renewPreview(null, '2026-11-20', { days: 30 }), null);
  assert.equal(renewPreview(null, '2026-11-20', { until: '2027-06-30' }), '2027-06-30');
  assert.equal(renewPreview('2026-12-31', '2026-11-20', { days: 0 }), null);
});

test('second-step input: six digits (spaces allowed) or a recovery code', () => {
  assert.deepEqual(secondFactorInput(' 123 456 ', 'code'), { code: '123456' });
  assert.equal(secondFactorInput('12345', 'code'), null);
  assert.equal(secondFactorInput('12a456', 'code'), null);
  assert.deepEqual(secondFactorInput(' abcd-efgh-ij ', 'recovery'), { recoveryCode: 'abcd-efgh-ij' });
  assert.equal(secondFactorInput('short', 'recovery'), null);
});

test('recovery codes file lists every code and the account', () => {
  const t = recoveryCodesText('ops@example.com', ['aaaa-bbbb', 'cccc-dddd'], new Date('2026-11-20T10:00:00Z'));
  assert.match(t, /ops@example\.com/);
  assert.match(t, /2026-11-20/);
  assert.match(t, /^aaaa-bbbb$/m);
  assert.match(t, /^cccc-dddd$/m);
});

test('the QR code is used as an image, never as markup', () => {
  const uri = svgDataUri('<svg onload="x()"><rect/></svg>');
  assert.match(uri, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.doesNotMatch(uri, /</);
});

test('audit change summary pairs the two ways fields are named', () => {
  const lines = changeSummary(
    { edition: 'STANDARD', limits: { employees: 25, supervisors: 2 }, features: { payroll: false, tasks: true }, subscription: { endsOn: '2026-12-31', state: 'EXPIRING', daysLeft: 41 } },
    { editionCode: 'PRO', employeeLimit: 50, supervisorLimit: 2, features: { payroll: true, tasks: true }, endsOn: '2027-12-31' },
  );
  assert.deepEqual(lines, ['Edition: STANDARD → PRO', 'Employee limit: 25 → 50', 'Module payroll: off → on', 'Renewal date: 2026-12-31 → 2027-12-31']);
  assert.deepEqual(changeSummary({ status: 'ACTIVE' }, { status: 'SUSPENDED' }), ['Status: ACTIVE → SUSPENDED']);
  assert.deepEqual(changeSummary(null, null), []);
});

test('technical refusals get plain wording; the API’s own messages are kept', () => {
  assert.match(platformRefusal(403, 'CSRF_FAILED', 'Missing or invalid CSRF token'), /Reload the page/);
  assert.match(platformRefusal(403, 'TWO_FACTOR_SETUP_REQUIRED', 'x'), /two-step sign-in/);
  assert.match(platformRefusal(403, 'HTTP_403', 'Request failed (403)'), /not allowed/);
  assert.match(platformRefusal(409, 'HTTP_409', 'Request failed (409)'), /at the same time/);
  assert.equal(platformRefusal(409, 'NO_CHANGE', 'This company is already active.'), 'This company is already active.');
  assert.equal(platformRefusal(429, 'RATE_LIMITED', 'Too many attempts. Try again in a few minutes.'), 'Too many attempts. Try again in a few minutes.');
});
