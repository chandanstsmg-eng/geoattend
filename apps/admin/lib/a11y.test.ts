/**
 * Accessibility regressions found by axe in the end-to-end run (label-content-name-mismatch, region,
 * empty-table-header). The header controls are named by their visible content, not by an aria-label
 * that leaves the visible text out; the sample-company notice is a landmark; a column without a
 * heading is not an empty header cell.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Th } from '../components/ui.tsx';

const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

test('a column without a heading renders as a plain cell, a heading as a column header', () => {
  assert.equal(renderToStaticMarkup(createElement(Th, { label: 'Actions' })).startsWith('<td'), true);
  assert.equal(renderToStaticMarkup(createElement(Th, null)).startsWith('<td'), true);
  const th = renderToStaticMarkup(createElement(Th, null, 'Name'));
  assert.match(th, /^<th scope="col"/);
  assert.match(th, />Name<\/th>$/);
});

test('the notifications bell and account menu are named by what they show', () => {
  const layout = src('app/(dash)/layout.tsx');
  const bell = between(layout, 'function BellButton', '\n}\n');
  assert.doesNotMatch(bell, /aria-label=/);
  assert.match(bell, /sr-only">Notifications/);
  // The visible count is not hidden from the name.
  assert.doesNotMatch(between(bell, "n > 99 ? '99+'", '</span>'), /aria-hidden/);
  const menu = between(layout, 'function UserMenu', 'items={[');
  assert.doesNotMatch(menu, /label=\{`Account menu/);
  assert.match(menu, /account menu<\/span>/);
});

test('the sample-company notice sits in a landmark', () => {
  const banner = between(src('app/(dash)/layout.tsx'), 'function SampleBanner', '\n}\n');
  assert.match(banner, /<aside aria-label="Sample company notice"/);
  assert.match(banner, /<\/aside>/);
});

test('the platform console logo link is named by its visible text', () => {
  // The console's logo link now lives in the sidebar (components/platform-shell).
  const link = between(src('components/platform-shell/sidebar.tsx'), '<Link href="/platform"', '</Link>');
  assert.doesNotMatch(link, /aria-label=/);
  assert.match(link, /Platform<\/span>/);
});

test('no empty header cells are written by hand in the tables axe flagged', () => {
  for (const page of ['app/(dash)/shifts/page.tsx', 'app/(dash)/payroll/page.tsx', 'app/(dash)/team/page.tsx', 'components/charts.tsx', 'app/(dash)/settings/page.tsx']) {
    assert.doesNotMatch(src(page), /<th[^>]*\/>/, page);
  }
});
