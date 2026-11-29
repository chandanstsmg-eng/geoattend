import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from './safe-next.ts';

test('a path on the dashboard is kept, with its query and hash', () => {
  assert.equal(safeNext('/attendance', '/'), '/attendance');
  assert.equal(safeNext('/payroll?month=2026-10#approve', '/'), '/payroll?month=2026-10#approve');
  assert.equal(safeNext('/reports/../map', '/'), '/map');
});

test('anything that would leave the site falls back', () => {
  for (const bad of [
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'https://evil.example/',
    'javascript:alert(1)',
    'evil.example',
    '',
    null,
    undefined,
  ]) {
    assert.equal(safeNext(bad as string | null | undefined, '/'), '/', String(bad));
  }
});

test('every accepted value stays on this origin when the browser resolves it', () => {
  for (const v of ['/a', '/\\x', '//x', '/./\\x', '/%5c%5cx', '/%2f%2fx', '/a?next=//x']) {
    const out = safeNext(v, '/');
    assert.equal(new URL(out, 'https://dash.example').origin, 'https://dash.example', v);
  }
});

test('the platform console only returns to its own pages', () => {
  assert.equal(safeNext('/platform/companies', '/platform', '/platform'), '/platform/companies');
  assert.equal(safeNext('/platform', '/platform', '/platform'), '/platform');
  assert.equal(safeNext('/attendance', '/platform', '/platform'), '/platform');
  assert.equal(safeNext('/platformx', '/platform', '/platform'), '/platform');
  assert.equal(safeNext('/platform/../attendance', '/platform', '/platform'), '/platform');
  assert.equal(safeNext('/platform\\..\\evil', '/platform', '/platform'), '/platform');
});
