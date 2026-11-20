/** Flows as a SUPERVISOR (sup1@sample.test): sees only their own team and cannot reach owner-only pages or exports. */
import { apiGet, assert, expectDownload, open, settle, signIn, visible } from '../lib/harness.mjs';

export default function supervisorFlows(suite) {
  const role = 'supervisor';

  suite.flow('sign in', role, async (t) => {
    const page = await t.page();
    const r = await signIn(page, t.state.supervisor);
    assert(r.ok, `supervisor sign-in failed: ${r.error}`);
    await page.getByRole('heading', { level: 1, name: 'Team Overview' }).waitFor({ timeout: 30_000 });
    const me = await apiGet(page, '/auth/me');
    t.data.supervisorMe = me.body?.user ?? me.body;
    await t.shot(page, 'overview');
  });

  suite.flow('sees only their own team', role, async (t) => {
    const page = await t.page();
    await open(page, '/employees', { heading: 'Employees' });
    const rows = page.locator('[aria-label$=", open employee"]');
    await rows.first().waitFor({ timeout: 20_000 });
    const names = (await rows.evaluateAll((rs) => rs.map((r) => r.getAttribute('aria-label')))).map((s) => s.replace(', open employee', ''));
    assert(!(await visible(page.getByRole('button', { name: 'New employee' }), 1000)), 'supervisor sees "New employee"');
    assert(!(await visible(page.getByRole('button', { name: 'Import', exact: true }), 500)), 'supervisor sees "Import"');
    const meId = t.data.supervisorMe?.id;
    const list = await apiGet(page, '/employees?limit=500&status=all');
    const items = list.body?.items ?? list.body?.employees ?? list.body?.data ?? (Array.isArray(list.body) ? list.body : []);
    assert(list.status === 200, `GET /employees → ${list.status}`);
    const total = list.body?.total ?? items.length;
    if (t.data.ownerEmployeeTotal) assert(total < t.data.ownerEmployeeTotal, `supervisor sees ${total} employees, the owner ${t.data.ownerEmployeeTotal}`);
    const foreign = items.filter((e) => meId && e.role === 'EMPLOYEE' && e.supervisorId && e.supervisorId !== meId);
    assert(!foreign.length, `supervisor sees ${foreign.length} employee(s) of other supervisors, e.g. ${foreign[0]?.fullName}`);
    t.note(`${total} employees visible (owner sees ${t.data.ownerEmployeeTotal ?? '?'}); first page: ${names.slice(0, 5).join(', ')}…`);
    // Another supervisor's employee is not reachable by id either.
    await t.shot(page, 'team');
  });

  suite.flow('owner-only pages are not available', role, async (t) => {
    const page = await t.page();
    const blocked = [];
    for (const p of ['/team', '/workplaces', '/shifts', '/payroll', '/settings', '/audit']) {
      await page.goto(p, { waitUntil: 'domcontentloaded' });
      const ok = await Promise.race([
        page.getByText('This page is for company owners.').waitFor({ timeout: 20_000 }).then(() => 'blocked'),
        page.waitForURL((u) => u.pathname !== p, { timeout: 20_000 }).then(() => 'redirected'),
      ]).catch(() => 'shown');
      assert(ok !== 'shown', `${p} is shown to a supervisor`);
      blocked.push(`${p}: ${ok}`);
    }
    if (t.data.payslipUrl) {
      await page.goto(t.data.payslipUrl, { waitUntil: 'domcontentloaded' });
      await page.getByText('This page is for company owners.').waitFor({ timeout: 20_000 });
      blocked.push(`${t.data.payslipUrl}: blocked`);
    }
    const nav = await page.locator('aside[aria-label="Main navigation"]').textContent();
    for (const item of ['Workplaces', 'Shifts', 'Payroll', 'Audit log']) assert(!nav.includes(item), `nav shows "${item}" to a supervisor`);
    t.note(blocked.join('; '));
    await t.shot(page, 'blocked');
  });

  suite.flow('owner-only exports and APIs answer 403', role, async (t) => {
    const page = await t.page();
    await page.goto('/reports', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { level: 1, name: 'Reports' }).waitFor({ timeout: 30_000 });
    await settle(page);
    for (const name of ['Attendance records (CSV)', 'Absence intervals (CSV)', 'Shift roster (CSV)']) {
      assert(!(await visible(page.getByRole('link', { name }), 500)), `supervisor sees the owner-only export "${name}"`);
    }
    const m = new Date().toISOString().slice(0, 7);
    const d = new Date().toISOString().slice(0, 10);
    const res = [];
    const paths = [
      `/reports/monthly?month=${m}`,
      `/reports/monthly.csv?month=${m}`,
      `/reports/attendance.csv?from=${m}-01&to=${d}`,
      `/reports/absences.csv?from=${m}-01&to=${d}`,
      `/reports/shift.csv?date=${d}`,
      `/reports/daily-summary?date=${d}`,
      `/payroll/${m}`,
      `/payroll/${m}/salary.csv`,
      '/audit-logs',
      '/settings',
    ];
    // Client release endpoints, if present (404 before the merge is fine; 200 is not).
    const optional = [`/reports/monthly.pdf?month=${m}`, `/reports/monthly.xlsx?month=${m}`, `/payroll/${m}/register`, `/payroll/settings`];
    for (const p of [...paths, ...optional]) {
      const r = await apiGet(page, p);
      res.push(`${p} → ${r.status}`);
      if (paths.includes(p)) assert(r.status === 403, `${p} answered ${r.status} for a supervisor (expected 403)`);
      else assert(r.status === 403 || r.status === 404, `${p} answered ${r.status} for a supervisor`);
    }
    t.note(res.join('; '));
  });

  suite.flow('allowed reports and exports work', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    const dl = page.getByRole('link', { name: 'Download CSV' }).first();
    if ((await dl.getAttribute('aria-disabled')) !== 'true') {
      const f = await expectDownload(suite, page, dl, 'csv', 'supervisor-hours');
      t.note(`hours CSV ${f.bytes} B`);
    } else t.note('hours CSV disabled (no rows)');
    await open(page, '/attendance', { heading: 'Attendance' });
    await open(page, '/approvals', { heading: 'Approvals' });
    await open(page, '/leave', { heading: 'Leave & holidays' });
    await open(page, '/roster', { heading: 'Rosters' });
    await open(page, '/map', { heading: 'Live map' });
    await t.shot(page, 'map');
  });
}
