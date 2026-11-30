import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupNoticesByDay, highlightParts, markRawRead, noticeKind, parseRecent, pushRecent, recentKey } from './platform-shell-search.ts';
import { normaliseNotifications } from './platform-shell.ts';

test('noticeKind maps API kinds and id prefixes', () => {
  assert.equal(noticeKind('failed_payment'), 'failed_payment');
  assert.equal(noticeKind('payment_failed'), 'failed_payment');
  assert.equal(noticeKind('overdue_invoice'), 'overdue_invoice');
  assert.equal(noticeKind('suspended'), 'suspended');
  assert.equal(noticeKind('expired'), 'expired');
  assert.equal(noticeKind('renewal'), 'renewal');
  assert.equal(noticeKind('job_failing'), 'system');
  assert.equal(noticeKind('email_failures'), 'system');
  assert.equal(noticeKind('whatever'), 'other');
});

test('markRawRead: ids or all on the raw answer, already-read rows keep their time, unread recounted', () => {
  const body = {
    unread: 2,
    notifications: [
      { id: 'a', title: 'A', readAt: null },
      { id: 'b', title: 'B', readAt: null },
      { id: 'c', title: 'C', readAt: '2026-01-01T00:00:00Z' },
    ],
  };
  const one = markRawRead(body, { ids: ['a'] }, 'T');
  assert.equal(one.unread, 1);
  assert.equal(one.notifications[0]!.readAt, 'T');
  assert.equal(body.notifications[0]!.readAt, null, 'input untouched');
  assert.equal(normaliseNotifications(one).unread, 1);
  assert.equal(markRawRead({ ...body, unread: 9 }, { ids: ['a', 'c'] }, 'T').unread, 8, 'total beyond the page kept');
  const all = markRawRead(body, { all: true }, 'T');
  assert.equal(all.unread, 0);
  assert.equal(all.notifications[2]!.readAt, '2026-01-01T00:00:00Z');
  assert.deepEqual(markRawRead([{ id: 'x', readAt: null }], { all: true }, 'T'), [{ id: 'x', readAt: 'T' }]);
  assert.equal(markRawRead(undefined, { all: true }, 'T'), undefined);
});

test('groupNoticesByDay uses the day in India', () => {
  const now = new Date('2026-11-30T05:00:00Z'); // 10:30 IST, 30 Nov
  const g = groupNoticesByDay([{ at: '2026-11-29T19:00:00Z' }, { at: '2026-11-29T10:00:00Z' }, { at: '2026-11-20T10:00:00Z' }, { at: null }], now);
  assert.deepEqual(
    g.map((x) => [x.label, x.items.length]),
    [
      ['Today', 1],
      ['Yesterday', 1],
      ['Earlier', 2],
    ],
  );
});

test('highlightParts: every word, case and accent insensitive, overlaps merged, text preserved', () => {
  assert.deepEqual(highlightParts('Café Acme Pvt', 'cafe pvt'), [
    { text: 'Café', match: true },
    { text: ' Acme ', match: false },
    { text: 'Pvt', match: true },
  ]);
  assert.deepEqual(highlightParts('Banana', 'ana'), [
    { text: 'B', match: false },
    { text: 'anana', match: true },
  ]);
  assert.deepEqual(highlightParts('Acme', ''), [{ text: 'Acme', match: false }]);
  assert.deepEqual(highlightParts('', 'x'), []);
});

test('recent searches: dedupe, cap, validation', () => {
  let r: string[] = [];
  for (const q of ['acme', 'Beta', 'x', 'ACME ', 'c1', 'd1', 'e1', 'f1']) r = pushRecent(r, q);
  assert.deepEqual(r, ['f1', 'e1', 'd1', 'c1', 'ACME']);
  assert.deepEqual(parseRecent('{bad'), []);
  assert.deepEqual(parseRecent(JSON.stringify(['ok', 3, 'a'])), ['ok']);
  assert.equal(recentKey(null), 'ts.platform.recentSearches.anon');
});
