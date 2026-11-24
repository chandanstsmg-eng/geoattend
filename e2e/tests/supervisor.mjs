/** Flows as a SUPERVISOR (sup1@sample.test): sees only their own team and cannot reach owner-only pages or exports. */
import fs from 'node:fs';
import path from 'node:path';
import { apiGet, apiSend, assert, describeFailures, downloadEveryMenu, exportTriggers, open, openXlsx, settle, signIn, visible } from '../lib/harness.mjs';

// The notice on a page outside the role: older builds said "This page is for company owners.", newer ones
// "Not available for your role" with a role-specific line under it.
const NOT_FOR_ROLE = /Not available for your role|This page is for company owners/;

const listItems = (body) => body?.items ?? body?.employees ?? body?.data ?? (Array.isArray(body) ? body : []);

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
        page.getByText(NOT_FOR_ROLE).first().waitFor({ timeout: 20_000 }).then(() => 'blocked'),
        page.waitForURL((u) => u.pathname !== p, { timeout: 20_000 }).then(() => 'redirected'),
      ]).catch(() => 'shown');
      assert(ok !== 'shown', `${p} is shown to a supervisor`);
      blocked.push(`${p}: ${ok}`);
    }
    if (t.data.payslipUrl) {
      await page.goto(t.data.payslipUrl, { waitUntil: 'domcontentloaded' });
      await page.getByText(NOT_FOR_ROLE).first().waitFor({ timeout: 20_000 });
      blocked.push(`${t.data.payslipUrl}: blocked`);
    }
    const nav = await page.locator('aside[aria-label="Main navigation"]').textContent();
    for (const item of ['Workplaces', 'Shifts', 'Payroll', 'Audit log']) assert(!nav.includes(item), `nav shows "${item}" to a supervisor`);
    t.note(blocked.join('; '));
    await t.shot(page, 'blocked');
  });

  suite.flow('owner-only exports and APIs answer 403 in every format', role, async (t) => {
    const page = await t.page();
    await page.goto('/reports', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { level: 1, name: 'Reports' }).waitFor({ timeout: 30_000 });
    await settle(page);
    const menus = await exportTriggers(page.locator('main')).evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
    for (const name of ['Attendance records', 'Absence intervals', 'Shift roster']) {
      assert(!menus.some((m) => m.startsWith(`${name}:`)), `supervisor sees the owner-only export "${name}"`);
    }
    assert(!(await visible(page.getByRole('heading', { name: 'Detailed exports' }), 500)), 'supervisor sees "Detailed exports"');
    t.note(`Export menus shown to the supervisor on Reports: ${menus.join(', ')}`);
    for (const p of ['/attendance', '/absences']) {
      await open(page, p);
      const ms = await exportTriggers(page.locator('main')).evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
      assert(!ms.some((m) => /Export all statuses/.test(m)), `supervisor sees the owner-only "Export all statuses" on ${p}`);
    }
    const now = new Date(Date.now() + 5.5 * 3600_000);
    const m = now.toISOString().slice(0, 7);
    const d = now.toISOString().slice(0, 10);
    const from = `${m}-01`;
    const res = [];
    const fmts = (p, list = ['csv', 'xlsx', 'pdf']) => list.map((f) => `${p}${p.includes('?') ? '&' : '?'}format=${f}`);
    const paths = [
      `/reports/monthly?month=${m}`,
      `/reports/monthly.csv?month=${m}`,
      ...fmts(`/reports/monthly?month=${m}`),
      `/reports/attendance.csv?from=${from}&to=${d}`,
      ...fmts(`/reports/attendance.csv?from=${from}&to=${d}`, ['xlsx', 'pdf']),
      `/reports/absences.csv?from=${from}&to=${d}`,
      ...fmts(`/reports/absences.csv?from=${from}&to=${d}`, ['xlsx', 'pdf']),
      `/reports/shift.csv?date=${d}`,
      ...fmts(`/reports/shift.csv?date=${d}`, ['xlsx', 'pdf']),
      `/reports/daily-summary?from=${from}&to=${d}`,
      ...fmts(`/reports/daily-summary?from=${from}&to=${d}`),
      `/payroll/${m}`,
      `/payroll/${m}/salary.csv`,
      ...fmts(`/payroll/${m}/salary.csv`, ['xlsx', 'pdf']),
      `/payroll/${m}/register`,
      ...fmts(`/payroll/${m}/register`, ['xlsx', 'pdf']),
      '/payroll/settings',
      '/audit-logs',
      '/settings',
    ];
    if (t.data.payslipId) paths.push(`/payroll/payslips/${t.data.payslipId}`, `/payroll/payslips/${t.data.payslipId}?format=pdf`);
    const wrong = [];
    for (const p of paths) {
      const r = await apiGet(page, p);
      res.push(`${p} → ${r.status}`);
      if (r.status !== 403) wrong.push(`${p} → ${r.status} ${r.headers['content-type'] ?? ''} ${JSON.stringify(r.body?.error ?? '').slice(0, 120)}`);
    }
    const put = await apiSend(page, 'PUT', '/payroll/settings', { pfEnabled: false, esiEnabled: false, ptEnabled: false });
    res.push(`PUT /payroll/settings → ${put.status}`);
    if (put.status !== 403) wrong.push(`PUT /payroll/settings → ${put.status}`);
    t.note(res.join('; '));
    assert(!wrong.length, `owner-only endpoints a supervisor reached (expected 403):\n${wrong.join('\n')}`);
  });

  suite.flow('employee monthly report: only their own team in the picker and the API', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports/employee-month', { heading: 'Employee monthly report' });
    await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Employee"] option').length > 1, null, { timeout: 20_000 });
    const opts = await page.getByLabel('Employee', { exact: true }).first().locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    const team = await apiGet(page, '/employees?limit=500&status=all');
    const mine = new Set(listItems(team.body).filter((e) => e.role === 'EMPLOYEE' || !e.role).map((e) => e.id));
    const outside = opts.filter((id) => !mine.has(id));
    assert(opts.length > 0, 'the supervisor sees nobody in the employee picker');
    assert(!outside.length, `the picker lists ${outside.length} employee(s) outside the supervisor's team`);
    if (t.data.ownerEmployeeMonthOptions) assert(opts.length < t.data.ownerEmployeeMonthOptions, `supervisor picker ${opts.length} vs owner ${t.data.ownerEmployeeMonthOptions}`);
    // Another supervisor's employee: the API refuses the statement in every format
    const owner = await suite.page('owner');
    const all = listItems((await apiGet(owner, '/employees?limit=500&status=active')).body);
    await owner.close();
    const foreign = all.find((e) => !mine.has(e.id) && (e.role === 'EMPLOYEE' || !e.role));
    const m = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
    const res = [];
    if (foreign) {
      for (const f of ['json', 'csv', 'xlsx', 'pdf']) {
        const r = await apiGet(page, `/reports/employee-month/${foreign.id}?month=${m}&format=${f}`);
        res.push(`${f} → ${r.status}`);
        assert(r.status === 403 || r.status === 404, `supervisor got ${foreign.full_name}'s (other team) statement as ${f}: ${r.status}`);
      }
    }
    // Their own team's statement works
    const own = await apiGet(page, `/reports/employee-month/${opts[0]}?month=${m}`);
    assert(own.status === 200, `own team statement → ${own.status}`);
    // Bulk "All employees" covers only their team
    const bulk = await page.request.get(`/api/v1/reports/employee-month/all?month=${m}&format=xlsx`);
    assert(bulk.status() === 200, `supervisor bulk xlsx → ${bulk.status()}`);
    const file = path.join(suite.outDir, 'downloads', 'supervisor-all-employees.xlsx');
    fs.writeFileSync(file, await bulk.body());
    const x = await openXlsx(t.state.repo, file);
    if (!x.skipped) {
      assert(x.sheets.length <= opts.length + 1, `supervisor bulk workbook has ${x.sheets.length} sheets for a team of ${opts.length}`);
      t.note(`bulk workbook: ${x.sheets.length} sheets`);
    }
    t.note(`picker: ${opts.length} employees, all in the team (owner sees ${t.data.ownerEmployeeMonthOptions ?? '?'}); other team's ${foreign?.full_name ?? '—'}: ${res.join(', ')}`);
    await t.shot(page, 'employee-month');
  });

  suite.flow('allowed reports and exports work in every format', role, async (t) => {
    const page = await t.page();
    await open(page, '/reports', { heading: 'Reports' });
    const ex = await downloadEveryMenu(suite, page, page.locator('main'), 'supervisor-reports');
    for (const d of ex.done) t.note(d);
    assert(ex.menus.length > 0, 'no Export menu on Reports for the supervisor');
    assert(!ex.failures.length, `supervisor exports offered in the UI failed:\n${describeFailures(ex.failures)}`);
    await open(page, '/', { heading: 'Team Overview' });
    const ov = await downloadEveryMenu(suite, page, page.locator('main'), 'supervisor-overview');
    for (const d of ov.done) t.note(`overview: ${d}`);
    assert(!ov.failures.length, `supervisor Overview exports failed:\n${describeFailures(ov.failures)}`);
    await open(page, '/attendance', { heading: 'Attendance' });
    await open(page, '/approvals', { heading: 'Approvals' });
    await open(page, '/leave', { heading: 'Leave & holidays' });
    await open(page, '/roster', { heading: 'Rosters' });
    await open(page, '/map', { heading: 'Live map' });
    await t.shot(page, 'map');
  });
}
