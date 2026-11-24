/**
 * Roles (docs/ROLES.md): the owner adds a MANAGER for one workplace and an ACCOUNTANT on Team & roles; the manager
 * sees every employee of that workplace (more than its supervisor) and no pay details; the accountant lands on
 * the accountant dashboard, opens pay pages only and is refused approval by the API.
 *
 * Data for later flows: t.data.rel = { site, manager, accountant, teamEmployees, siteEmployees }.
 */
import { apiGet, apiSend, assert, open, settle, signIn, skip, visible } from '../lib/harness.mjs';

const listItems = (body) => body?.items ?? body?.employees ?? body?.data ?? (Array.isArray(body) ? body : []);
const dialog = (page, name) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog')).last();
const toast = (page, text) => page.getByText(text).first().waitFor({ timeout: 20_000 });
const prevMonth = () => {
  const d = new Date(Date.now() + 5.5 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};
export const NOT_FOR_ROLE = /Not available for your role|This page is for company owners/;

/** Waits until a typed address shows the "not for your role" notice (or redirects away). */
export async function expectBlocked(page, p) {
  await page.goto(p, { waitUntil: 'domcontentloaded' });
  const r = await Promise.race([
    page.getByText(NOT_FOR_ROLE).first().waitFor({ timeout: 20_000 }).then(() => 'blocked'),
    page.waitForURL((u) => u.pathname !== p, { timeout: 20_000 }).then(() => 'redirected'),
  ]).catch(() => 'shown');
  return r;
}

export default function roleFlows(suite, run) {
  const rel = () => (suite.data.rel ??= {});

  suite.flow('team & roles: add a manager for one workplace and an accountant', 'owner', async (t) => {
    const page = await t.page();
    await open(page, '/team', { heading: 'Team & roles' });
    // The manager's workplace: the supervisor's (sup1) only workplace, so the manager sees more than sup1.
    const team = await apiGet(page, '/team');
    assert(team.status === 200, `GET /team → ${team.status}`);
    const sup = team.body.find((a) => a.email === t.state.supervisor.email);
    assert(sup?.site_ids?.length, `${t.state.supervisor.email} has no workplaces`);
    const site = { id: sup.site_ids[0], name: sup.site_names[0] };
    const emps = listItems((await apiGet(page, '/employees?limit=500&status=active')).body);
    const siteEmployees = emps.filter((e) => e.workplace_id === site.id);
    assert(siteEmployees.some((e) => e.supervisor_id !== sup.id), `every employee at ${site.name} is in ${sup.full_name}'s team; the manager check needs others there`);
    Object.assign(rel(), { site, supervisorId: sup.id, siteEmployees: siteEmployees.map((e) => ({ id: e.id, email: e.email, name: e.full_name, supervisorId: e.supervisor_id })) });

    const add = async (access, who) => {
      await page.getByRole('button', { name: 'Add person' }).click();
      const d = dialog(page, 'Add a team member');
      await d.waitFor();
      await d.getByLabel('Full name').fill(who.name);
      await d.getByLabel('Email').fill(who.email);
      await d.getByLabel('Role', { exact: true }).selectOption(access);
      if (access === 'MANAGER') {
        const group = d.getByRole('group', { name: 'Workplaces they manage' });
        await group.waitFor({ timeout: 5000 });
        await group.getByRole('checkbox', { name: site.name, exact: true }).check();
      } else assert(!(await visible(d.getByRole('group', { name: /Workplaces they/ }), 500)), 'the accountant form asks for workplaces');
      const [resp] = await Promise.all([
        page.waitForResponse((r) => /\/api\/v1\/team$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST', { timeout: 20_000 }),
        d.getByRole('button', { name: 'Add', exact: true }).click(),
      ]);
      const body = await resp.json().catch(() => null);
      assert(resp.status() === 201 || resp.status() === 200, `POST /team (${access}) → ${resp.status()} ${JSON.stringify(body?.error ?? body)}`);
      const pw = ((await d.locator('p.select-all, .select-all').first().textContent({ timeout: 10_000 })) ?? '').trim();
      assert(pw.length >= 6, `no temporary password shown for the new ${access}`);
      assert(body?.admin?.access === access, `the new person's role is ${body?.admin?.access}, expected ${access}`);
      if (access === 'MANAGER') assert(JSON.stringify(body.admin.site_ids) === JSON.stringify([site.id]), `manager sites ${JSON.stringify(body.admin.site_ids)}`);
      else assert((body.admin.site_ids ?? []).length === 0, `accountant has sites ${JSON.stringify(body.admin.site_ids)}`);
      await t.shot(page, `${access.toLowerCase()}-created`);
      await d.getByRole('button', { name: 'Done' }).click();
      await d.waitFor({ state: 'detached', timeout: 10_000 });
      return { ...who, id: body.admin.id, tempPassword: pw, password: pw, newPassword: `E2e-${access === 'MANAGER' ? 'Mgr' : 'Acct'}-${run.tag}-9x` };
    };
    rel().manager = await add('MANAGER', { name: `E2E Manager ${run.tag}`, email: `e2e.manager.${run.tag}@e2e.test` });
    rel().accountant = await add('ACCOUNTANT', { name: `E2E Accountant ${run.tag}`, email: `e2e.accountant.${run.tag}@e2e.test` });
    // Both rows, with their role and workplaces
    for (const [p, role, where] of [[rel().manager, 'Manager', site.name], [rel().accountant, 'Accountant', 'All (pay only)']]) {
      const row = page.locator('tr').filter({ hasText: p.email });
      await row.first().waitFor({ timeout: 15_000 });
      const text = ((await row.first().textContent()) ?? '').replace(/\s+/g, ' ');
      assert(text.includes(role) && text.includes(where), `team row for ${p.email}: "${text.slice(0, 200)}" (expected ${role}, ${where})`);
    }
    t.note(`manager ${rel().manager.email} for ${site.name} (${siteEmployees.length} employees there); accountant ${rel().accountant.email}`);
    await t.shot(page, 'team');
  });

  suite.flow('manager: first sign-in; every employee of their workplace and nothing else; no pay details', 'manager', async (t) => {
    const r0 = rel();
    if (!r0.manager) skip('no manager was created');
    const page = await t.page();
    const r = await signIn(page, { email: r0.manager.email, password: r0.manager.password, newPassword: r0.manager.newPassword });
    assert(r.ok, `manager sign-in failed: ${r.error}`);
    if (r.changedPassword) r0.manager.password = r0.manager.newPassword;
    await page.locator('main h1').first().waitFor({ timeout: 30_000 });
    const me = await apiGet(page, '/auth/me');
    assert(me.body?.access?.role === 'MANAGER', `GET /auth/me role ${me.body?.access?.role}`);
    assert(JSON.stringify(me.body.access.sites) === JSON.stringify([r0.site.id]), `manager sites ${JSON.stringify(me.body.access.sites)}`);
    assert(me.body.permissions?.viewPayIdentity === false && me.body.permissions?.viewPayroll === false, `manager permissions ${JSON.stringify(me.body.permissions)}`);
    // The employee list: exactly the workplace's employees, including other supervisors' teams
    const list = await apiGet(page, '/employees?limit=500&status=active');
    const items = listItems(list.body);
    assert(list.status === 200 && items.length > 0, `GET /employees → ${list.status}, ${items.length} rows`);
    const outside = items.filter((e) => e.workplace_id !== r0.site.id);
    assert(!outside.length, `the manager sees ${outside.length} employee(s) of other workplaces, e.g. ${outside[0]?.full_name} (${outside[0]?.workplace_name})`);
    const want = new Set(r0.siteEmployees.map((e) => e.id));
    const missing = [...want].filter((id) => !items.some((e) => e.id === id));
    assert(!missing.length, `the manager misses ${missing.length} of the ${want.size} employees at ${r0.site.name}`);
    const others = items.filter((e) => e.supervisor_id && e.supervisor_id !== r0.supervisorId).length;
    assert(others > 0, 'the manager sees no employee of another supervisor at the workplace');
    for (const e of items.slice(0, 3)) for (const k of ['pan', 'uan', 'pf_number', 'bank_account', 'aadhaar_last4', 'bankAccountMasked']) assert(!(k in e), `employee list shows "${k}" to a manager`);
    // The page agrees, and the drawer has no pay card
    await open(page, '/employees', { heading: 'Employees' });
    const rows = page.locator('[aria-label$=", open employee"]');
    await rows.first().waitFor({ timeout: 20_000 });
    await rows.first().click();
    const drawer = dialog(page);
    await drawer.getByText('Profile').first().waitFor({ timeout: 20_000 });
    await settle(page, 4000);
    assert(!(await visible(drawer.getByRole('heading', { name: 'Pay & statutory details' }), 1500)), 'the manager sees "Pay & statutory details" in the drawer');
    assert(!(await visible(drawer.getByRole('heading', { name: 'Salary' }), 300)), 'the manager sees the Salary card');
    await t.shot(page, 'drawer');
    await page.keyboard.press('Escape');
    // Pay pages and APIs refused
    const blocked = [];
    for (const p of ['/payroll', '/payroll/reports', '/accountant', '/team', '/settings']) {
      const b = await expectBlocked(page, p);
      assert(b !== 'shown', `${p} is shown to a manager`);
      blocked.push(`${p}: ${b}`);
    }
    const id = r0.siteEmployees[0].id;
    const res = [];
    for (const [m, p, body] of [
      ['GET', `/employees/${id}/pay-identity`],
      ['PUT', `/employees/${id}/pay-identity`, { pan: 'ABCDE1234F' }],
      ['POST', `/employees/${id}/pay-identity/reveal`, {}],
      ['GET', `/payroll/${prevMonth()}`],
      ['GET', '/payroll/payslip-details'],
      ['GET', '/team'],
    ]) {
      const x = m === 'GET' ? await apiGet(page, p) : await apiSend(page, m, p, body);
      res.push(`${m} ${p} → ${x.status} ${x.body?.error?.code ?? ''}`);
      assert(x.status === 403, `manager ${m} ${p} → ${x.status} (expected 403)`);
    }
    t.note(`${items.length} employees, all at ${r0.site.name}, ${others} of them in other supervisors' teams; ${blocked.join('; ')}`);
    t.note(res.join('; '));
  });

  suite.flow('accountant: first sign-in lands on the accountant dashboard; pay pages only; approval refused', 'accountant', async (t) => {
    const r0 = rel();
    if (!r0.accountant) skip('no accountant was created');
    const page = await t.page();
    const r = await signIn(page, { email: r0.accountant.email, password: r0.accountant.password, newPassword: r0.accountant.newPassword });
    assert(r.ok, `accountant sign-in failed: ${r.error}`);
    if (r.changedPassword) r0.accountant.password = r0.accountant.newPassword;
    await page.waitForURL(/\/accountant/, { timeout: 30_000 }).catch(() => undefined);
    if (!/\/accountant/.test(page.url())) await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/accountant/, { timeout: 30_000 });
    await page.getByRole('heading', { level: 1, name: 'Accountant dashboard' }).waitFor({ timeout: 30_000 });
    await settle(page);
    await t.shot(page, 'dashboard');
    const me = await apiGet(page, '/auth/me');
    assert(me.body?.access?.role === 'ACCOUNTANT', `GET /auth/me role ${me.body?.access?.role}`);
    const p = me.body.permissions ?? {};
    assert(p.viewPayroll && p.requestPayrollApproval && p.processPayroll && !p.approvePayroll && p.employeesReadOnly, `accountant permissions ${JSON.stringify(p)}`);
    // The menu: pay pages, no attendance
    const nav = (await page.locator('aside[aria-label="Main navigation"]').textContent()) ?? '';
    for (const item of ['Payroll', 'Payroll reports', 'Employees']) assert(nav.includes(item), `the accountant's menu lacks "${item}"`);
    for (const item of ['Rosters', 'Attendance', 'Live map', 'Approvals', 'Workplaces', 'Team & roles']) assert(!nav.includes(item), `the accountant's menu shows "${item}"`);
    // Pages that open
    await open(page, '/payroll', { heading: 'Payroll' });
    await open(page, '/employees', { heading: 'Employees' });
    await page.locator('[aria-label$=", open employee"]').first().waitFor({ timeout: 20_000 });
    assert(!(await visible(page.getByRole('button', { name: 'New employee' }), 800)), 'the accountant sees "New employee"');
    assert(!(await visible(page.getByRole('button', { name: 'Import', exact: true }), 300)), 'the accountant sees "Import"');
    await open(page, '/payroll/reports', { heading: 'Payroll reports' });
    // Pages that do not
    const blocked = [];
    for (const x of ['/roster', '/attendance', '/map', '/approvals', '/team', '/settings', '/reports/employee-month']) {
      const b = await expectBlocked(page, x);
      assert(b !== 'shown', `${x} is shown to the accountant`);
      blocked.push(`${x}: ${b}`);
    }
    await page.goto('/roster', { waitUntil: 'domcontentloaded' });
    await page.getByText('Not available for your role').first().waitFor({ timeout: 20_000 });
    await t.shot(page, 'roster-refused');
    // The API: employees read only, approval refused (403 ACCESS_DENIED), attendance refused
    const m = prevMonth();
    const res = [];
    const emps = await apiGet(page, '/employees?limit=5&status=active');
    res.push(`GET /employees → ${emps.status}`);
    assert(emps.status === 200 && listItems(emps.body).length > 0, `accountant GET /employees → ${emps.status}`);
    for (const [method, path, body, want] of [
      ['POST', `/payroll/${m}/approve`, {}, 403],
      ['POST', `/payroll/${m}/reject`, { reason: 'accountants may not reject' }, 403],
      ['POST', `/payroll/${m}/reopen`, { reason: 'accountants may not reopen' }, 403],
      ['GET', '/attendance?limit=5', undefined, 403],
      ['GET', '/roster?from=2026-01-01&to=2026-01-07', undefined, 403],
      ['GET', '/team', undefined, 403],
      ['POST', '/employees', { fullName: 'Nobody', email: `nobody.${run.tag}@e2e.test`, employeeCode: `NB-${run.tag}` }, 403],
      ['GET', `/payroll/${m}`, undefined, 200],
      ['GET', '/payroll/settings', undefined, 200],
    ]) {
      const x = method === 'GET' ? await apiGet(page, path) : await apiSend(page, method, path, body);
      res.push(`${method} ${path} → ${x.status} ${x.body?.error?.code ?? ''}`);
      assert(x.status === want, `accountant ${method} ${path} → ${x.status} ${JSON.stringify(x.body?.error ?? '')} (expected ${want})`);
      if (want === 403 && /approve|reject|reopen/.test(path)) assert(x.body?.error?.code === 'ACCESS_DENIED', `${path}: error code ${x.body?.error?.code}, expected ACCESS_DENIED`);
    }
    t.note(blocked.join('; '));
    t.note(res.join('; '));
  });
}
