import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hm, hoursDecimal, isMonth, shiftMonth, STATUS_META, statusMeta, type DayStatus } from './employee-month.ts';

test('every day status has a text label and a tone, so colour is never the only signal', () => {
  const all: DayStatus[] = ['PRESENT', 'ABSENT', 'LEAVE', 'HALF_DAY_LEAVE', 'HOLIDAY', 'WEEK_OFF', 'PENDING_VERIFICATION', 'UPCOMING', 'NOT_RECORDED', 'NOT_EMPLOYED'];
  for (const s of all) {
    assert.ok(STATUS_META[s].label.length > 0, s);
    assert.ok(STATUS_META[s].tone, s);
  }
  assert.equal(STATUS_META.PENDING_VERIFICATION.label, 'Pending verification');
});

test("the API's status text wins (it names the leave type or holiday); the fallback covers blanks and unknowns", () => {
  assert.deepEqual(statusMeta({ status: 'LEAVE', statusText: 'Leave (Sick)' }), { tone: 'blue', label: 'Leave (Sick)' });
  assert.deepEqual(statusMeta({ status: 'ABSENT', statusText: '' }), { tone: 'red', label: 'Absent' });
  assert.deepEqual(statusMeta({ status: 'SOMETHING_NEW' as DayStatus, statusText: '' }), { tone: 'gray', label: 'SOMETHING_NEW' });
});

test('minutes read as hours:minutes', () => {
  assert.equal(hm(535), '8:55');
  assert.equal(hm(60), '1:00');
  assert.equal(hm(5), '0:05');
  assert.equal(hm(0), '—');
  assert.equal(hm(null), '—');
  assert.equal(hm(8100), '135:00');
  assert.equal(hoursDecimal(535), '8.92');
});

test('months move across year ends', () => {
  assert.equal(shiftMonth('2026-11', 1), '2026-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-03', -14), '2025-01');
});

test('only YYYY-MM is a month', () => {
  assert.ok(isMonth('2026-11'));
  assert.ok(!isMonth('2026-13'));
  assert.ok(!isMonth('2026-1'));
  assert.ok(!isMonth(''));
  assert.ok(!isMonth(null));
});
