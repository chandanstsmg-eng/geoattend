import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayStatus, hoursText, isQuietDay, shiftMonth, statementFileName } from './month-statement.ts';

test('a pending day always says it is waiting, whatever the text', () => {
  assert.deepEqual(dayStatus({ status: 'PENDING_VERIFICATION', statusText: 'Present' }), { label: 'Waiting for manager check', tone: 'warning' });
});

test("the server's wording names the leave type or holiday", () => {
  assert.deepEqual(dayStatus({ status: 'LEAVE', statusText: 'Leave (Sick)' }), { label: 'Leave (Sick)', tone: 'info' });
  assert.deepEqual(dayStatus({ status: 'ABSENT', statusText: '' }), { label: 'Absent', tone: 'danger' });
});

test('an unknown status is not shown as fine', () => {
  assert.equal(dayStatus({ status: 'NEW_THING' as never, statusText: '' }).tone, 'warning');
});

test('hours read naturally', () => {
  assert.equal(hoursText(535), '8 h 55 min');
  assert.equal(hoursText(480), '8 h');
  assert.equal(hoursText(45), '45 min');
  assert.equal(hoursText(0), '—');
});

test('months move across year ends; quiet days; file names are safe', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.ok(isQuietDay('WEEK_OFF') && !isQuietDay('ABSENT'));
  assert.equal(statementFileName('2026-11', 'EMP/001'), 'statement_EMP_001_2026-11.pdf');
  assert.equal(statementFileName('2026-11', null), 'statement_me_2026-11.pdf');
});
