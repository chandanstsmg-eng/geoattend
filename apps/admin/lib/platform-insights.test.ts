import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activityFamily,
  allNull,
  areaPath,
  bucketLabel,
  bucketTitle,
  checkState,
  daysText,
  donutArcs,
  editionShares,
  exportPath,
  filterRenewals,
  fmtCount,
  forecastPaise,
  inrTick,
  insightKey,
  jobState,
  mergeActivity,
  moveWidget,
  moveWidgetTo,
  nearestIndex,
  niceTicks,
  normalisePrefs,
  noteList,
  paymentDistribution,
  paymentTone,
  percentages,
  renewalUrgency,
  ringPath,
  samePrefs,
  smoothPath,
  spansYears,
  subscriptionSummary,
  WIDGETS,
} from './platform-insights';

test('inrTick: short rupee axis labels from paise', () => {
  assert.equal(inrTick(0), '₹0');
  assert.equal(inrTick(50_000), '₹500');
  assert.equal(inrTick(1_200_000), '₹12K');
  assert.equal(inrTick(150_000), '₹1.5K');
  assert.equal(inrTick(15_000_000), '₹1.5L');
  assert.equal(inrTick(2_000_000_000), '₹2Cr');
  assert.equal(inrTick(-1_200_000), '−₹12K');
});

test('fmtCount uses Indian grouping and a dash for unknown', () => {
  assert.equal(fmtCount(123456), '1,23,456');
  assert.equal(fmtCount(null), '—');
});

test('niceTicks: round steps covering the max, never a flat axis', () => {
  assert.deepEqual(niceTicks(0), [0, 1]);
  assert.deepEqual(niceTicks(100), [0, 25, 50, 75, 100]);
  assert.deepEqual(niceTicks(7), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(1, 4, true), [0, 1]);
  assert.deepEqual(niceTicks(3, 4, true), [0, 1, 2, 3]);
  const t = niceTicks(123_456);
  assert.ok(t[t.length - 1]! >= 123_456);
});

test('bucket labels for day, week and month', () => {
  assert.equal(bucketLabel('2026-11-30', 'day'), '30 Nov');
  assert.equal(bucketLabel('2026-11-24', 'week'), '24 Nov');
  assert.equal(bucketLabel('2026-11', 'month'), 'Nov');
  assert.equal(bucketLabel('2026-11-01', 'month', { withYear: true }), 'Nov 26');
  assert.equal(bucketTitle('2026-11-30', 'day'), '30 Nov 2026');
  assert.equal(bucketTitle('2026-11-24', 'week'), 'Week of 24 Nov 2026');
  assert.equal(bucketTitle('2026-11', 'month'), 'November 2026');
  assert.equal(bucketLabel('garbage', 'day'), 'garbage');
  assert.equal(spansYears(['2025-12', '2026-01']), true);
  assert.equal(spansYears(['2026-01', '2026-02']), false);
});

test('smoothPath breaks at nulls and areaPath fills only unbroken runs', () => {
  const d = smoothPath([{ x: 0, y: 10 }, { x: 10, y: 20 }, { x: 20, y: null }, { x: 30, y: 5 }, { x: 40, y: 5 }]);
  assert.equal((d.match(/M/g) ?? []).length, 2, 'two runs');
  assert.ok(d.startsWith('M0,10C'));
  assert.equal(smoothPath([{ x: 0, y: null }]), '');
  assert.match(smoothPath([{ x: 5, y: 5 }]), /^M5,5h0\.01$/);
  const a = areaPath([{ x: 0, y: 10 }, { x: 10, y: 20 }, { x: 20, y: null }, { x: 30, y: 5 }], 100);
  assert.equal((a.match(/Z/g) ?? []).length, 1, 'a lone point has no area');
  assert.ok(a.endsWith('L10,100L0,100Z'));
});

test('smoothPath is monotone: a flat run stays flat (no overshoot)', () => {
  const d = smoothPath([{ x: 0, y: 50 }, { x: 10, y: 50 }, { x: 20, y: 0 }]);
  // First segment's control points stay at y=50.
  assert.match(d, /^M0,50C3\.33,50 6\.67,50 10,50/);
});

test('nearestIndex and null detection', () => {
  assert.equal(nearestIndex(14, [0, 10, 20]), 1);
  assert.equal(nearestIndex(16, [0, 10, 20]), 2);
  assert.equal(nearestIndex(1, []), -1);
  assert.equal(allNull([{ a: null }, { a: null }], 'a'), true);
  assert.equal(allNull([{ a: null }, { a: 0 }], 'a'), false);
  assert.equal(allNull([], 'a' as never), false);
});

test('percentages add up to exactly 100 (largest remainder)', () => {
  assert.deepEqual(percentages([1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(percentages([0, 0]), [0, 0]);
  assert.deepEqual(percentages([5, 0, 15]), [25, 0, 75]);
  const p = percentages([7, 3, 2, 1, 1, 0]);
  assert.equal(p.reduce((a, b) => a + b, 0), 100);
  assert.equal(p[5], 0, 'a zero count never gets a rounding point');
});

test('donutArcs: clockwise segments, gaps only with two or more, zero values skipped', () => {
  assert.deepEqual(donutArcs([{ key: 'a', value: 0 }]), []);
  const one = donutArcs([{ key: 'a', value: 4 }, { key: 'b', value: 0 }]);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.start, 0);
  assert.ok(Math.abs(one[0]!.end - Math.PI * 2) < 1e-9);
  assert.equal(one[0]!.pct, 100);
  const two = donutArcs([{ key: 'a', value: 1 }, { key: 'b', value: 3 }], 0.1);
  assert.equal(two.length, 2);
  assert.ok(Math.abs(two[0]!.start - 0.05) < 1e-9);
  assert.ok(Math.abs(two[1]!.start - (Math.PI / 2 + 0.05)) < 1e-9);
  assert.deepEqual(two.map((a) => a.pct), [25, 75]);
  assert.match(ringPath(50, 50, 30, 40, 0, Math.PI), /^M50,10A40,40 0 0 1 50,90L50,80A30,30 0 0 0 50,20Z$/);
  assert.match(ringPath(50, 50, 30, 40, 0, Math.PI * 2), /A40,40 0 1 1/, 'a full ring still draws');
});

test('subscriptionSummary reads only the counts given', () => {
  assert.deepEqual(subscriptionSummary({ active: 0, trial: 0, endingSoon: 0, grace: 0, expired: 0, suspended: 0, total: 0 }), { goodPct: 0, attention: 0, total: 0, tone: 'none' });
  const s = subscriptionSummary({ active: 6, trial: 2, endingSoon: 1, grace: 0, expired: 1, suspended: 0, total: 10 });
  assert.equal(s.goodPct, 80);
  assert.equal(s.attention, 2);
  assert.equal(s.tone, 'watch');
  assert.equal(subscriptionSummary({ active: 1, trial: 0, endingSoon: 0, grace: 1, expired: 1, suspended: 1, total: 4 }).tone, 'risk');
  assert.equal(subscriptionSummary({ active: 3, trial: 1, endingSoon: 0, grace: 0, expired: 0, suspended: 0, total: 4 }).tone, 'good');
});

test('paymentDistribution fills every status and accepts either key', () => {
  const d = paymentDistribution({ status: { successful: { count: 2, paise: 500 }, failed: { count: 1, amountPaise: 9 } } });
  assert.deepEqual(d.successful, { count: 2, paise: 500 });
  assert.deepEqual(d.failed, { count: 1, paise: 9 });
  assert.deepEqual(d.pending, { count: 0, paise: 0 });
  assert.deepEqual(paymentDistribution({ distribution: { refunded: { count: 1, paise: 3 } } }).refunded, { count: 1, paise: 3 });
});

test('paymentTone maps API statuses to the five tones', () => {
  assert.equal(paymentTone('VERIFIED'), 'successful');
  assert.equal(paymentTone('paid'), 'successful');
  assert.equal(paymentTone('PENDING_VERIFICATION'), 'pending');
  assert.equal(paymentTone('FAILED'), 'failed');
  assert.equal(paymentTone('REFUNDED'), 'refunded');
  assert.equal(paymentTone('overdue'), 'overdue');
  assert.equal(paymentTone(null), 'neutral');
});

test('renewals: urgency, quick filters, day text', () => {
  assert.equal(renewalUrgency({ status: 'GRACE', daysLeft: -2 }), 'critical');
  assert.equal(renewalUrgency({ status: 'ACTIVE', daysLeft: 3 }), 'soon');
  assert.equal(renewalUrgency({ status: 'ACTIVE', daysLeft: 20 }), 'upcoming');
  assert.equal(renewalUrgency({ status: 'ACTIVE', daysLeft: 50 }), 'later');
  const list = [
    { status: 'ACTIVE', daysLeft: 20 },
    { status: 'EXPIRED', daysLeft: -10 },
    { status: 'ACTIVE', daysLeft: 3 },
    { status: 'ACTIVE', daysLeft: 45 },
  ];
  assert.deepEqual(filterRenewals(list, 'all').map((r) => r.daysLeft), [-10, 3, 20, 45]);
  assert.deepEqual(filterRenewals(list, 'week').map((r) => r.daysLeft), [3]);
  assert.deepEqual(filterRenewals(list, 'month').map((r) => r.daysLeft), [3, 20]);
  assert.deepEqual(filterRenewals(list, 'attention').map((r) => r.daysLeft), [-10]);
  assert.equal(daysText(0), 'Today');
  assert.equal(daysText(1), 'Tomorrow');
  assert.equal(daysText(12), 'in 12 days');
  assert.equal(daysText(-3), '3 days ago');
  assert.equal(daysText(null), '—');
});

test('editionShares: sorted, shares add to 100, bar ratio against the largest', () => {
  const e = editionShares([{ code: 'B', name: 'Basic', count: 1 }, { code: 'P', name: 'Pro', count: 3 }, { code: 'X', name: 'Ent', count: 0 }]);
  assert.deepEqual(e.map((x) => x.code), ['P', 'B', 'X']);
  assert.deepEqual(e.map((x) => x.pct), [75, 25, 0]);
  assert.deepEqual(e.map((x) => x.ratio), [1, 1 / 3, 0]);
  assert.deepEqual(editionShares([]), []);
});

test('normalisePrefs: drops unknown and duplicate ids, restores missing widgets at their default place', () => {
  assert.deepEqual(normalisePrefs(null).order, [...WIDGETS]);
  const p = normalisePrefs({ order: ['activity', 'kpis', 'nope', 'kpis', 'revenue'], hidden: ['growth', 'zzz', 'growth'] });
  assert.equal(p.order.length, WIDGETS.length);
  assert.deepEqual(p.order.filter((x) => ['activity', 'kpis', 'revenue'].includes(x)), ['activity', 'kpis', 'revenue'], 'saved order kept');
  assert.ok(p.order.indexOf('subscriptions') === p.order.indexOf('revenue') + 1, 'missing widget goes after its default neighbour');
  assert.deepEqual(p.hidden, ['growth']);
  assert.equal(new Set(p.order).size, p.order.length);
});

test('moveWidget / moveWidgetTo / samePrefs', () => {
  assert.deepEqual(moveWidget(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(moveWidget(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c']);
  assert.deepEqual(moveWidget(['a', 'b', 'c'], 'z', 1), ['a', 'b', 'c']);
  assert.deepEqual(moveWidgetTo(['a', 'b', 'c', 'd'], 'a', 'c'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveWidgetTo(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c']);
  assert.equal(samePrefs({ order: ['a', 'b'], hidden: ['x', 'y'] }, { order: ['a', 'b'], hidden: ['y', 'x'] }), true);
  assert.equal(samePrefs({ order: ['a', 'b'], hidden: [] }, { order: ['b', 'a'], hidden: [] }), false);
});

test('activity: icon family and merging pages without duplicates', () => {
  assert.equal(activityFamily('company.signup'), 'company');
  assert.equal(activityFamily('payment_verified'), 'payment');
  assert.equal(activityFamily('subscription.suspended'), 'suspend');
  assert.equal(activityFamily('subscription.renewed'), 'subscription');
  assert.equal(activityFamily('invoice.issued'), 'invoice');
  assert.equal(activityFamily('something'), 'other');
  const a = { id: '1', at: '2026-11-30T10:00:00Z', kind: 'x', title: 'a', companyId: null, companyName: null, actor: null, status: null };
  const b = { ...a, id: '2', at: '2026-11-30T11:00:00Z' };
  assert.deepEqual(mergeActivity([[b, a], [a]]).map((x) => x.id), ['2', '1']);
});

test('health checks are never assumed ok', () => {
  assert.equal(checkState(true), 'ok');
  assert.equal(checkState(false), 'fail');
  assert.equal(checkState(null), 'unknown');
  assert.equal(checkState(undefined), 'unknown');
  assert.equal(jobState({ lastStatus: null, overdue: null, lastRunAt: null }), 'unknown');
  assert.equal(jobState({ lastStatus: 'ok', overdue: false, lastRunAt: '2026-11-30T00:00:00Z' }), 'ok');
  assert.equal(jobState({ lastStatus: 'ok', overdue: true, lastRunAt: '2026-11-30T00:00:00Z' }), 'warn');
  assert.equal(jobState({ lastStatus: 'failed', overdue: false, lastRunAt: '2026-11-30T00:00:00Z' }), 'fail');
});

test('forecastPaise reads the API field (scheduledPaise) first', () => {
  assert.equal(forecastPaise({ month: '2026-12', instalments: 2, scheduledPaise: 500 }), 500);
  assert.equal(forecastPaise({ month: '2026-12', paise: 7 }), 7);
  assert.equal(forecastPaise({ month: '2026-12' }), 0);
});

test('query keys and export paths carry the range', () => {
  assert.deepEqual(insightKey('revenue', { range: '90d' }), ['platform', 'insights', 'revenue', 'range=90d']);
  assert.deepEqual(insightKey('revenue', { range: 'custom', from: '2026-01-01', to: '2026-03-31' }), ['platform', 'insights', 'revenue', 'from=2026-01-01&to=2026-03-31']);
  assert.deepEqual(insightKey('health'), ['platform', 'insights', 'health']);
  assert.equal(exportPath('overdue', { range: '30d' }), '/api/v1/platform/exports/overdue.csv?range=30d');
  assert.deepEqual(noteList('x'), ['x']);
  assert.deepEqual(noteList(['a', '']), ['a']);
  assert.deepEqual(noteList(null), []);
});
