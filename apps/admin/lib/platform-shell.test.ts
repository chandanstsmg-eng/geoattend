import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  customRangeError,
  firstName,
  greeting,
  healthLevel,
  initials,
  isIsoDay,
  matchesQuery,
  normaliseNotifications,
  normaliseRange,
  normaliseSearch,
  rangeFromSearch,
  rangeLabel,
  rangeQuery,
  relativeTime,
  safeConsoleHref,
  searchWithRange,
} from './platform-shell.ts';

// 00:00 UTC = 05:30 IST
const ist = (hh: number, mm = 0) => new Date(Date.UTC(2026, 10, 30, hh, mm) - 330 * 60_000);

test('greeting follows the hour in India, not the machine', () => {
  assert.equal(greeting(ist(4, 59)), 'Working late');
  assert.equal(greeting(ist(5)), 'Good morning');
  assert.equal(greeting(ist(11, 59)), 'Good morning');
  assert.equal(greeting(ist(12)), 'Good afternoon');
  assert.equal(greeting(ist(17)), 'Good evening');
  assert.equal(greeting(ist(22)), 'Working late');
});

test('names and initials', () => {
  assert.equal(firstName('  Asha  Rao '), 'Asha');
  assert.equal(firstName(null), '');
  assert.equal(initials('Asha Devi Rao'), 'AR');
  assert.equal(initials('Asha'), 'AS');
  assert.equal(initials('', 'ops@x.in'), 'O');
});

test('ranges: presets, custom, invalid', () => {
  assert.deepEqual(normaliseRange({ range: '90d' }), { range: '90d' });
  assert.equal(normaliseRange({ range: '1y' }), null);
  assert.equal(normaliseRange(null), null);
  assert.deepEqual(normaliseRange({ range: 'custom', from: '2026-01-01', to: '2026-03-31' }), { range: 'custom', from: '2026-01-01', to: '2026-03-31' });
  assert.equal(normaliseRange({ range: 'custom', from: '2026-03-31', to: '2026-01-01' }), null);
  assert.equal(normaliseRange({ range: 'custom', from: '2026-02-30', to: '2026-03-01' }), null);
  assert.equal(isIsoDay('2028-02-29'), true);
  assert.equal(isIsoDay('2026-02-29'), false);
  assert.match(customRangeError('2020-01-01', '2026-01-01') ?? '', /3 years/);
  assert.equal(customRangeError('2023-12-01', '2026-11-30'), null);
});

test('ranges round-trip through the URL and the API query', () => {
  assert.deepEqual(rangeFromSearch('?range=6m&x=1'), { range: '6m' });
  assert.deepEqual(rangeFromSearch('?from=2026-01-01&to=2026-01-31'), { range: 'custom', from: '2026-01-01', to: '2026-01-31' });
  assert.equal(rangeFromSearch('?x=1'), null);
  assert.equal(rangeFromSearch('?range=bogus'), null);
  assert.equal(rangeQuery({ range: '12m' }), 'range=12m');
  assert.equal(rangeQuery({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }), 'from=2026-01-01&to=2026-01-31');
  assert.equal(searchWithRange('?edition=PRO&range=7d', { range: '30d' }), '?edition=PRO&range=30d');
  assert.equal(searchWithRange('', { range: 'custom', from: '2026-01-01', to: '2026-01-31' }), '?range=custom&from=2026-01-01&to=2026-01-31');
  assert.equal(rangeLabel({ range: '90d' }), 'Last 90 days');
  assert.equal(rangeLabel({ range: 'custom', from: '2026-01-01', to: '2026-03-31' }), '1 Jan 2026 – 31 Mar 2026');
});

test('relative times', () => {
  const now = new Date('2026-11-30T10:00:00Z');
  assert.equal(relativeTime('2026-11-30T09:59:30Z', now), 'just now');
  assert.equal(relativeTime('2026-11-30T09:56:00Z', now), '4 min ago');
  assert.equal(relativeTime('2026-11-30T07:00:00Z', now), '3 h ago');
  assert.equal(relativeTime('2026-11-29T10:00:00Z', now), '1 day ago');
  assert.equal(relativeTime('2026-11-01T10:00:00Z', now), null);
  assert.equal(relativeTime('nonsense', now), null);
});

test('health is green only when the checks themselves said ok', () => {
  assert.equal(healthLevel(null), 'unknown');
  assert.equal(healthLevel({ api: 'ok', database: null }), 'unknown');
  assert.equal(healthLevel({ api: 'ok', database: { ok: false } }), 'down');
  assert.equal(healthLevel({ api: 'ok', database: { ok: true }, jobs: [{ lastStatus: 'succeeded', overdue: false }], email: { configured: true, failures24h: 0 } }), 'ok');
  assert.equal(healthLevel({ api: 'ok', database: { ok: true }, jobs: [{ lastStatus: 'failed', overdue: false }] }), 'degraded');
  assert.equal(healthLevel({ api: 'ok', database: { ok: true }, jobs: [{ lastStatus: null, overdue: true }] }), 'degraded');
  assert.equal(healthLevel({ api: 'ok', database: { ok: true }, email: { configured: true, failures24h: 3 } }), 'degraded');
  assert.equal(healthLevel({ api: 'down', database: { ok: true } }), 'unknown');
  // The current API: api is an object and it sends its own verdict.
  const live = { api: { ok: true, uptimeSeconds: 9 }, database: { ok: true }, jobs: [{ lastStatus: 'RUNNING', overdue: false, consecutiveFailures: 0 }], email: { configured: true, failures24h: 0 } };
  assert.equal(healthLevel({ ...live, status: 'ok' }), 'ok');
  assert.equal(healthLevel({ ...live, status: 'warn' }), 'degraded');
  assert.equal(healthLevel({ ...live, status: 'unknown' }), 'unknown');
  assert.equal(healthLevel({ ...live, status: 'fail', database: { ok: false } }), 'down');
  assert.equal(healthLevel({ ...live, api: { ok: false }, status: 'ok' }), 'unknown');
});

test('only console links are followed', () => {
  assert.equal(safeConsoleHref('/platform/companies/1'), '/platform/companies/1');
  assert.equal(safeConsoleHref('https://evil.test/platform'), null);
  assert.equal(safeConsoleHref('//evil.test'), null);
  assert.equal(safeConsoleHref('/billing'), null);
});

test('notifications: shape, order, unread and severity', () => {
  const r = normaliseNotifications({
    notifications: [
      { id: 'renewal:1', kind: 'renewal', title: 'Acme renews in 3 days', at: '2026-11-29T10:00:00Z', href: '/platform/companies/1', readAt: '2026-11-29T11:00:00Z' },
      { id: 'failed_payment:9', title: 'Payment failed', at: '2026-11-30T08:00:00Z', href: 'https://x.test', readAt: null },
      { title: 'no id' },
    ],
  });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0]!.id, 'failed_payment:9');
  assert.equal(r.items[0]!.severity, 'critical');
  assert.equal(r.items[0]!.href, null);
  assert.equal(r.items[1]!.severity, 'warning');
  assert.equal(r.unread, 1);
  assert.equal(normaliseNotifications({ items: [], unread: 4 }).unread, 4);
  assert.deepEqual(normaliseNotifications('garbage'), { items: [], unread: 0 });
});

test('search: groups flattened, records without a console link dropped', () => {
  const hits = normaliseSearch({
    companies: [{ id: 'c1', name: 'Acme Ltd', edition: { code: 'PRO', name: 'Pro' }, status: 'ACTIVE', href: '/platform/companies/c1' }],
    admins: [{ id: 'u1', fullName: 'Ravi', email: 'ravi@acme.in', companyName: 'Acme Ltd', href: '/platform/companies/c1' }],
    invoices: [{ id: 'i1', number: 'TS/26-27/0007', companyName: 'Acme Ltd', href: 'javascript:alert(1)' }],
    subscriptions: 'nope',
  });
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], { group: 'companies', id: 'companies:c1', title: 'Acme Ltd', subtitle: 'Pro · Active', href: '/platform/companies/c1' });
  assert.equal(hits[1]!.subtitle, 'ravi@acme.in · Acme Ltd');
});

test('local matching ignores case, accents and word order', () => {
  assert.ok(matchesQuery('Overdue invoices billing', 'BILL over'));
  assert.ok(matchesQuery('Café Noir', 'cafe'));
  assert.ok(!matchesQuery('Companies', 'billing'));
});
