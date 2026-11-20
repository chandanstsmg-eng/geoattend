/** Accessibility (axe-core), console/page-error sweep and phone-width (390x844) render checks. */
import { assert, open, phoneCheck, visible } from '../lib/harness.mjs';

const OWNER_PAGES = [
  ['/', 'Workforce Overview'],
  ['/map', 'Live map'],
  ['/employees', 'Employees'],
  ['/workplaces', 'Workplaces'],
  ['/shifts', 'Shifts'],
  ['/roster', 'Rosters'],
  ['/attendance', 'Attendance'],
  ['/leave', 'Leave & holidays'],
  ['/approvals', 'Approvals'],
  ['/overtime', 'Overtime'],
  ['/absences', 'Absence events'],
  ['/reports', 'Reports'],
  ['/payroll', 'Payroll'],
  ['/announcements', 'Announcements'],
  ['/settings', 'Settings'],
  ['/team', 'Supervisors'],
  ['/audit', 'Audit log'],
  ['/notifications', null],
];
const PHONE_PAGES = ['/', '/employees', '/attendance', '/approvals', '/reports', '/payroll', '/map', '/leave'];

export default function qualityFlows(suite) {
  suite.flow('every main page: no uncaught errors, console errors recorded, axe-core', 'owner', async (t) => {
    const summary = [];
    const failures = [];
    for (const [p, heading] of OWNER_PAGES) {
      const page = await t.page();
      try {
        await open(page, p, heading ? { heading } : {});
        const v = await suite.axe(page, `owner ${p}`);
        const serious = v.filter((x) => x.impact === 'critical' || x.impact === 'serious');
        summary.push(`${p}: ${v.length} axe rule(s) (${serious.length} critical/serious), ${page._consoleErrors.length} console error(s)`);
      } catch (e) {
        failures.push(`${p}: ${e.message.split('\n')[0]}`);
        await t.shot(page, `failed-${p}`);
      }
      if (page._pageErrors.length) failures.push(`${p}: uncaught ${page._pageErrors[0].message}`);
      await page.close();
    }
    for (const s of summary) t.note(s);
    assert(!failures.length, failures.join('\n'));
  }, { timeout: 420_000 });

  suite.flow('platform pages: axe-core and errors', 'platform', async (t) => {
    const failures = [];
    for (const [p, heading] of [['/platform', 'Platform overview'], ['/platform/companies', 'Companies'], ['/platform/companies/new', 'New company'], ['/platform/editions', 'Editions'], ['/platform/audit', 'Platform audit log'], ['/platform/settings', 'Platform settings']]) {
      const page = await t.page();
      try {
        await open(page, p, { heading });
        const v = await suite.axe(page, `platform ${p}`);
        t.note(`${p}: ${v.length} axe rule(s), ${page._consoleErrors.length} console error(s)`);
      } catch (e) {
        failures.push(`${p}: ${e.message.split('\n')[0]}`);
      }
      await page.close();
    }
    const login = await suite.browser.newPage({ baseURL: suite.baseURL });
    await login.goto('/login');
    await login.getByRole('button', { name: 'Sign in' }).waitFor();
    await suite.axe(login, 'public /login');
    await login.goto('/platform/login');
    await login.getByRole('button', { name: 'Sign in' }).waitFor();
    await suite.axe(login, 'public /platform/login');
    await login.close();
    assert(!failures.length, failures.join('\n'));
  }, { timeout: 240_000 });

  suite.flow('phone width 390x844: key pages render without sideways scroll', 'owner', async (t) => {
    const page = await t.page({ viewport: { width: 390, height: 844 } });
    const problems = [];
    for (const p of PHONE_PAGES) {
      await open(page, p);
      const h = page.locator('h1').first();
      if (!(await visible(h, 5000))) problems.push(`${p}: no heading visible`);
      const m = await phoneCheck(page);
      if (m.overflow) problems.push(`${p}: page scrolls sideways (scrollWidth ${m.sw} > ${m.w})`);
      await t.shot(page, `phone-${p}`);
    }
    // The phone menu opens and closes
    await open(page, '/');
    await page.getByRole('button', { name: 'Open menu' }).click();
    const drawer = page.getByRole('dialog').filter({ has: page.getByRole('link', { name: 'Employees' }) });
    await drawer.first().waitFor({ timeout: 10_000 });
    await t.shot(page, 'phone-menu');
    await page.keyboard.press('Escape');
    await drawer.first().waitFor({ state: 'hidden', timeout: 10_000 });
    for (const p of problems) t.note(p);
    assert(!problems.length, problems.join('; '));
  }, { timeout: 300_000 });

  suite.flow('phone width 390x844: platform console', 'platform', async (t) => {
    const page = await t.page({ viewport: { width: 390, height: 844 } });
    const problems = [];
    for (const p of ['/platform', '/platform/companies', '/platform/companies/new']) {
      await open(page, p);
      const m = await phoneCheck(page);
      if (m.overflow) problems.push(`${p}: page scrolls sideways (scrollWidth ${m.sw} > ${m.w})`);
      await t.shot(page, `phone-${p}`);
    }
    assert(!problems.length, problems.join('; '));
  });

  suite.flow('phone width 390x844: supervisor overview', 'supervisor', async (t) => {
    const page = await t.page({ viewport: { width: 390, height: 844 } });
    await open(page, '/', { heading: 'Team Overview' });
    const m = await phoneCheck(page);
    await t.shot(page, 'phone-supervisor');
    assert(!m.overflow, `supervisor overview scrolls sideways (scrollWidth ${m.sw} > ${m.w})`);
  });
}
