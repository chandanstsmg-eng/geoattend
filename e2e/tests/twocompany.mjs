/**
 * Two-company isolation in the dashboard (production-readiness audit, Phase 10).
 *
 * Needs two synthetic companies made through the API by D:\au-e2e-run\setup-companies.mjs (path in E2E_COMPANIES,
 * default D:\au-e2e-run\companies.json). Every name in company A carries the marker "ZQA", every name in company B
 * "ZQB", so a leak is a marker of the other company anywhere on a page or in an API answer the page can make.
 * Without that file every flow here is skipped.
 */
import fs from 'node:fs';
import { apiGet, assert, open, settle, signIn, skip, visible } from '../lib/harness.mjs';

const FILE = process.env.E2E_COMPANIES || 'D:\\au-e2e-run\\companies.json';
const NOT_FOR_ROLE = /Not available for your role|This page is for company owners/;
const load = () => {
  if (!fs.existsSync(FILE)) skip(`no two-company data (${FILE}); run setup-companies.mjs first`);
  return JSON.parse(fs.readFileSync(FILE, 'utf8'));
};
const OWNER_PAGES = ['/', '/employees', '/attendance', '/map', '/reports', '/approvals', '/overtime', '/leave', '/roster', '/team', '/workplaces', '/shifts', '/notifications', '/audit', '/payroll'];

async function pageText(page) {
  return (await page.locator('body').innerText({ timeout: 15_000 }).catch(() => '')) ?? '';
}

/** Opens each page and fails on any marker of the other company; returns per-page notes. */
async function scanPages(t, page, pages, foreign, own) {
  const seen = [];
  for (const p of pages) {
    await open(page, p).catch(() => undefined);
    await settle(page, 10_000);
    await page.waitForTimeout(600);
    const text = await pageText(page);
    assert(!text.includes(foreign), `${p} shows a "${foreign}" record of the other company`);
    seen.push(`${p}${text.includes(own) ? ' (own data shown)' : ''}`);
  }
  return seen;
}

export default function twoCompanyFlows(suite) {
  suite.flow('company A owner sees only company A on every page', 'coA-owner', async (t) => {
    const { companies: { A } } = load();
    const page = await t.page();
    const r = await signIn(page, { email: A.owner.email, password: A.owner.password });
    assert(r.ok, `owner A sign-in: ${r.error}`);
    const seen = await scanPages(t, page, OWNER_PAGES, 'ZQB', 'ZQA');
    await open(page, '/employees', { heading: 'Employees' });
    await settle(page);
    const text = await pageText(page);
    assert(text.includes(A.workers.W1.name), `owner A's employee list does not show ${A.workers.W1.name}`);
    await t.shot(page, 'employees');
    for (const api of ['/employees?status=all', '/tracking/live', '/analytics/dashboard', '/attendance', '/notifications?limit=200', '/audit-logs?limit=200']) {
      const res = await apiGet(page, api);
      assert(!JSON.stringify(res.body ?? '').includes('ZQB'), `GET ${api} (${res.status}) contains company B data`);
    }
    t.note(`pages checked: ${seen.join(', ')}`);
  });

  suite.flow('company A owner cannot open company B records by URL or id', 'coA-owner', async (t) => {
    const { companies: { A, B } } = load();
    const page = await t.page();
    await page.goto(`/workplaces/${B.wp1.id}`, { waitUntil: 'domcontentloaded' });
    await settle(page, 10_000);
    await page.waitForTimeout(1000);
    const text = await pageText(page);
    assert(!text.includes(B.wp1.name), `/workplaces/<B id> shows company B's workplace "${B.wp1.name}"`);
    const checks = [`/workplaces/${B.wp1.id}`, `/employees/${B.workers.W1.id}`, `/employees/${B.workers.W1.id}/location-history?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z`];
    const out = [];
    for (const c of checks) {
      const res = await apiGet(page, c);
      out.push(`${c.split('?')[0]} → ${res.status}`);
      assert([403, 404].includes(res.status), `GET ${c} as owner A → ${res.status}`);
    }
    await t.shot(page, 'b-workplace-by-url');
    t.note(out.join('; '));
    void A;
  });

  suite.flow('company A supervisor sees only their own team', 'coA-sup', async (t) => {
    const { companies: { A } } = load();
    const page = await t.page();
    const r = await signIn(page, { email: A.sup1.email, password: A.sup1.password });
    assert(r.ok, `supervisor A sign-in: ${r.error}`);
    await open(page, '/employees', { heading: 'Employees' });
    await settle(page);
    await page.waitForTimeout(800);
    const text = await pageText(page);
    assert(!text.includes('ZQB'), 'supervisor A sees company B');
    // W1 stays in S1's team for the whole audit run; W3 and W4 are S2's, W7 has no supervisor (owner only).
    assert(text.includes(A.workers.W1.name), `own team member ${A.workers.W1.name} missing`);
    for (const k of ['W3', 'W4', 'W7']) assert(!text.includes(A.workers[k].name), `supervisor A sees ${A.workers[k].name}, who is not in their team`);
    const live = await apiGet(page, '/tracking/live');
    for (const k of ['W3', 'W4', 'W7']) assert(!JSON.stringify(live.body ?? '').includes(A.workers[k].id), `live map API shows ${k}`);
    await t.shot(page, 'team');
    const blocked = [];
    for (const p of ['/team', '/payroll', '/settings', '/audit', '/workplaces']) {
      await page.goto(p, { waitUntil: 'domcontentloaded' });
      const how = await Promise.race([
        page.getByText(NOT_FOR_ROLE).first().waitFor({ timeout: 20_000 }).then(() => 'blocked'),
        page.waitForURL((u) => u.pathname !== p, { timeout: 20_000 }).then(() => 'redirected'),
      ]).catch(() => 'shown');
      assert(how !== 'shown', `${p} is shown to a supervisor`);
      blocked.push(`${p}: ${how}`);
    }
    t.note(blocked.join('; '));
  });

  suite.flow('a worker cannot use the dashboard', 'coA-worker', async (t) => {
    const { companies: { A }, password } = load();
    const page = await t.page();
    const w = A.workers.W2;
    let r = await signIn(page, { email: w.email, password: `${password}-w` });
    if (r.ok === false && /incorrect/i.test(r.error ?? '')) r = await signIn(page, { email: w.email, password: w.tempPassword });
    assert(!r.ok, 'a worker signed in to the dashboard');
    for (const p of ['/employees', '/payroll', '/reports']) {
      await page.goto(p, { waitUntil: 'domcontentloaded' });
      await page.waitForURL((u) => /\/login/.test(u.pathname), { timeout: 20_000 }).catch(() => undefined);
      assert(/\/login/.test(new URL(page.url()).pathname) || !(await visible(page.getByRole('heading', { level: 1, name: 'Employees' }), 2000)), `${p} opened for a worker without a dashboard sign-in`);
    }
    const api = await apiGet(page, '/employees');
    assert(api.status === 401 || api.status === 403, `GET /employees without a dashboard sign-in → ${api.status}`);
    await t.shot(page, 'refused');
    t.note(`sign-in refused: ${r.error}`);
  });

  suite.flow('company B owner sees only company B on every page', 'coB-owner', async (t) => {
    const { companies: { A, B } } = load();
    const page = await t.page();
    const r = await signIn(page, { email: B.owner.email, password: B.owner.password });
    assert(r.ok, `owner B sign-in: ${r.error}`);
    const seen = await scanPages(t, page, OWNER_PAGES, 'ZQA', 'ZQB');
    const res = await apiGet(page, `/employees/${A.workers.W1.id}`);
    assert([403, 404].includes(res.status), `owner B GET company A employee → ${res.status}`);
    await open(page, '/employees', { heading: 'Employees' });
    await settle(page);
    await t.shot(page, 'employees');
    t.note(`pages checked: ${seen.join(', ')}`);
  });
}
