/**
 * Manager and accountant roles (migration 036, docs/ROLES.md), checked against every registered route:
 *  - a manager sees every employee at their own sites (no team rule), nothing at other sites, and no owner-only route;
 *  - an accountant is refused (403 ACCESS_DENIED) on every route that does not allow accountants, reaches the ones that
 *    do, sees no attendance alerts, and cannot approve payroll.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { allowedRoles, registry } from '../src/lib/http.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, assignTeam, createEmployee, createTestDatabase, PASSWORD, seedBase, WP } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;
let owner: Agent;
let supervisor: Agent;
let manager: Agent;
let accountant: Agent;
let ids: { site2: string; teamWorker: string; otherWorker: string; site2Worker: string; supervisorId: string; managerId: string; accountantId: string };

const send = (a: Agent, method: string, url: string, body?: object) => {
  const r = (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};

/** Adds an administrator through the API, then gives them the test password so they can sign in. */
async function addAdmin(access: string, siteIds: string[] = []) {
  const email = `${access.toLowerCase()}-${crypto.randomUUID()}@roles.test`;
  const r = await send(owner, 'post', '/api/v1/team', { fullName: `A ${access}`, email, access, siteIds }).expect(201);
  await q('UPDATE users SET password_hash = $2 WHERE id = $1', [r.body.admin.id, await hashPassword(PASSWORD)]);
  return { id: r.body.admin.id as string, email, admin: r.body.admin };
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  owner = await adminAgent(app);
  const site2 = (await send(owner, 'post', '/api/v1/workplaces', { name: 'Second shop', latitude: WP.lat + 0.1, longitude: WP.lng, radiusM: 50, timezone: 'UTC' }).expect(201)).body.id;
  const sup = await addAdmin('SUPERVISOR', [base.workplaceId]);
  const man = await addAdmin('MANAGER', [base.workplaceId]);
  const acc = await addAdmin('ACCOUNTANT', [base.workplaceId]); // sites are ignored for an accountant
  const teamWorker = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId, supervisorId: sup.id });
  const otherWorker = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  const site2Shift = await one(`INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week, arrival_grace_minutes) VALUES ($1, 'Day 2', '00:00', '23:59', 'UTC', '{1,2,3,4,5,6,7}', 240) RETURNING id`, [site2]);
  const site2Worker = await createEmployee({ workplaceId: site2, shiftId: site2Shift.id });
  ids = { site2, teamWorker: teamWorker.id, otherWorker: otherWorker.id, site2Worker: site2Worker.id, supervisorId: sup.id, managerId: man.id, accountantId: acc.id };
  supervisor = await adminAgent(app, sup.email);
  manager = await adminAgent(app, man.email);
  accountant = await adminAgent(app, acc.email);
  // An attendance alert about a worker at site 1: owners, supervisors and managers see it; accountants never.
  await q(`INSERT INTO notifications (type, audience, severity, title, body, employee_id, workplace_id, org_id) VALUES ('NO_SHOW','ADMIN','WARNING','No show','x',$1,$2,$3)`, [otherWorker.id, base.workplaceId, base.orgId]);
});
afterAll(async () => {
  await db.drop();
});

describe('adding managers and accountants', () => {
  it('needs sites for a manager, keeps none for an accountant, and lists both', async () => {
    const r = await send(owner, 'post', '/api/v1/team', { fullName: 'No sites', email: `m-${crypto.randomUUID()}@roles.test`, access: 'MANAGER', siteIds: [] }).expect(400);
    expect(r.body.error.code).toBe('SITES_REQUIRED');
    const team = (await owner.agent.get('/api/v1/team').expect(200)).body;
    expect(team.find((a: any) => a.id === ids.managerId)).toMatchObject({ access: 'MANAGER', site_ids: [base.workplaceId] });
    expect(team.find((a: any) => a.id === ids.accountantId)).toMatchObject({ access: 'ACCOUNTANT', site_ids: [] });
    // Supervisors (and managers) cannot add administrators.
    expect((await send(manager, 'post', '/api/v1/team', { fullName: 'X', email: 'x@roles.test', access: 'ACCOUNTANT' }).expect(403)).body.error.code).toBe('OWNER_ONLY');
  });

  it('changes roles: a manager to an accountant drops their sites, an accountant to a manager needs sites', async () => {
    const extra = await addAdmin('MANAGER', [base.workplaceId]);
    expect((await send(owner, 'patch', `/api/v1/team/${extra.id}`, { access: 'ACCOUNTANT' }).expect(200)).body).toMatchObject({ access: 'ACCOUNTANT', site_ids: [] });
    expect((await send(owner, 'patch', `/api/v1/team/${extra.id}`, { access: 'MANAGER' }).expect(400)).body.error.code).toBe('SITES_REQUIRED');
    expect((await send(owner, 'patch', `/api/v1/team/${extra.id}`, { access: 'MANAGER', siteIds: [ids.site2] }).expect(200)).body).toMatchObject({ access: 'MANAGER', site_ids: [ids.site2] });
    await send(owner, 'post', `/api/v1/team/${extra.id}/status`, { isActive: false }).expect(200);
    const reset = await send(owner, 'post', `/api/v1/team/${extra.id}/reset-password`).expect(200);
    expect(reset.body.temporaryPassword).toBeTruthy();
  });

  it('counts managers, not accountants, against the plan’s supervisor places', async () => {
    const used = async () => (await one(`SELECT count(*)::int AS n FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.org_id = $1 AND u.is_active AND ap.access IN ('SUPERVISOR','MANAGER')`, [base.orgId])).n;
    await q('UPDATE organizations SET supervisor_limit = $2 WHERE id = $1', [base.orgId, await used()]);
    try {
      expect((await send(owner, 'post', '/api/v1/team', { fullName: 'M', email: `m-${crypto.randomUUID()}@roles.test`, access: 'MANAGER', siteIds: [base.workplaceId] }).expect(403)).body.error.code).toBe('PLAN_LIMIT_REACHED');
      await send(owner, 'post', '/api/v1/team', { fullName: 'A', email: `a-${crypto.randomUUID()}@roles.test`, access: 'ACCOUNTANT' }).expect(201);
    } finally {
      await q('UPDATE organizations SET supervisor_limit = NULL WHERE id = $1', [base.orgId]);
    }
  });

  it('tells the dashboard each role and what it may offer', async () => {
    const me = async (a: Agent) => (await a.agent.get('/api/v1/auth/me').expect(200)).body;
    const o = await me(owner);
    expect(o.access).toMatchObject({ role: 'OWNER', sites: null });
    expect(o.permissions).toMatchObject({ attendance: true, viewPayroll: true, approvePayroll: true, manageCompany: true, revealBankAccount: true });
    const m = await me(manager);
    expect(m.access).toMatchObject({ role: 'MANAGER', sites: [base.workplaceId] });
    expect(m.permissions).toMatchObject({ attendance: true, viewPayroll: false, approvePayroll: false, viewPayIdentity: false, manageCompany: false });
    const a = await me(accountant);
    expect(a.access).toMatchObject({ role: 'ACCOUNTANT', sites: null });
    expect(a.permissions).toMatchObject({ attendance: false, viewPayroll: true, editPayroll: true, approvePayroll: false, markPayrollPaid: true, editPayIdentity: true, employeesReadOnly: true, manageCompany: false, publishAnnouncements: false });
    expect(a.plan.limits).toBeUndefined(); // limits and usage are the owner's
    expect((await me(supervisor)).access.role).toBe('SUPERVISOR');
  });
});

describe('managers', () => {
  it('see every employee at their sites, unlike a supervisor who sees only their team', async () => {
    const list = (await manager.agent.get('/api/v1/employees').expect(200)).body.map((e: any) => e.id).sort();
    expect(list).toEqual([ids.teamWorker, ids.otherWorker].sort());
    expect((await supervisor.agent.get('/api/v1/employees').expect(200)).body.map((e: any) => e.id)).toEqual([ids.teamWorker]);
    await manager.agent.get(`/api/v1/employees/${ids.otherWorker}`).expect(200);
    await supervisor.agent.get(`/api/v1/employees/${ids.otherWorker}`).expect(404);
    await manager.agent.get(`/api/v1/employees/${ids.site2Worker}`).expect(404);
  });

  it('act at their sites as a supervisor does (leave for a worker outside any team)', async () => {
    const today = DateTime.utc().toISODate();
    const r = await send(manager, 'post', '/api/v1/leave', { employeeId: ids.otherWorker, leaveType: 'CASUAL', startDate: today, endDate: today, reason: 'Phoned in' }).expect(201);
    expect(r.body.status).toBe('APPROVED');
    await send(manager, 'post', '/api/v1/leave', { employeeId: ids.site2Worker, leaveType: 'CASUAL', startDate: today, endDate: today, reason: 'Phoned in' }).expect(404);
  });

  it('get statements and reports for their sites only', async () => {
    const month = DateTime.utc().toFormat('yyyy-MM');
    const s = await manager.agent.get(`/api/v1/reports/employee-month/${ids.otherWorker}?month=${month}`).expect(200);
    expect(s.body.employee?.id ?? s.body.employeeId ?? JSON.stringify(s.body)).toContain(ids.otherWorker);
    await manager.agent.get(`/api/v1/reports/employee-month/${ids.site2Worker}?month=${month}`).expect(404);
    const today = DateTime.utc().toISODate();
    const split = (await manager.agent.get(`/api/v1/reports/workforce-split?from=${today}&to=${today}`).expect(200)).body;
    const all = (await owner.agent.get(`/api/v1/reports/workforce-split?from=${today}&to=${today}`).expect(200)).body;
    expect(split.total.headcount).toBe(2); // both site-1 workers, team or not
    expect(all.total.headcount).toBe(3);
  });

  it('are refused owner-only routes and other sites’ records on every scoped admin route', async () => {
    const leaks: string[] = [];
    const other: Record<string, string> = { employee: ids.site2Worker, workplace: ids.site2 };
    for (const r of registry.filter((r) => r.def.access === 'admin' && r.def.scope && other[r.def.scope])) {
      const url = r.fullPath.replace(':id', other[r.def.scope!]!).replace(/:(\w+)/g, () => crypto.randomUUID());
      const res = await send(manager, r.def.method, url);
      const expected = allowedRoles(r.def).includes('MANAGER') ? 404 : 403;
      if (res.status !== expected) leaks.push(`${r.def.method.toUpperCase()} ${r.fullPath} → ${res.status} (expected ${expected})`);
    }
    expect(leaks).toEqual([]);
    expect((await manager.agent.get('/api/v1/settings').expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect((await manager.agent.get(`/api/v1/payroll/${DateTime.utc().toFormat('yyyy-MM')}`).expect(403)).body.error.code).toBe('OWNER_ONLY');
  });

  it('receive the attendance alerts of their sites', async () => {
    expect((await manager.agent.get('/api/v1/notifications').expect(200)).body.total).toBeGreaterThan(0);
  });
});

describe('accountants', () => {
  it('are refused every route that does not allow accountants, and reach every one that does', async () => {
    const wrong: string[] = [];
    const routes = registry.filter((r) => (r.def.access === 'admin' || r.def.access === 'authenticated') && !r.fullPath.endsWith('/stream'));
    for (const r of routes) {
      // Ids nobody has, so an allowed route answers 404 / 400 and changes nothing.
      const url = r.fullPath.replace(/:month/g, '1999-01').replace(/:(\w+)/g, () => crypto.randomUUID());
      const res = await send(accountant, r.def.method, url);
      const allowed = allowedRoles(r.def).includes('ACCOUNTANT');
      if (!allowed && (res.status !== 403 || res.body?.error?.code !== 'ACCESS_DENIED')) wrong.push(`${r.def.method.toUpperCase()} ${r.fullPath} → ${res.status} ${res.body?.error?.code ?? ''} (expected 403 ACCESS_DENIED)`);
      if (allowed && res.status === 403) wrong.push(`${r.def.method.toUpperCase()} ${r.fullPath} → 403 ${res.body?.error?.code} (allowed for accountants)`);
    }
    expect(wrong).toEqual([]);
    // The list is short and deliberate: pay matters (payroll, advances and loans), employees read-only, their own account,
    // and the company's iamin365 billing read-only (invoices, receipts, schedule).
    const allowedPaths = routes.filter((r) => r.def.access === 'admin' && allowedRoles(r.def).includes('ACCOUNTANT')).map((r) => r.fullPath);
    expect(allowedPaths.every((p) => /^\/api\/v1\/(payroll|loans|employees|notifications|reports\/monthly|team\/me|billing\/)/.test(p))).toBe(true);
  });

  it('read employees company-wide but change nothing about them', async () => {
    const list = (await accountant.agent.get('/api/v1/employees').expect(200)).body.map((e: any) => e.id);
    expect(list).toEqual(expect.arrayContaining([ids.teamWorker, ids.otherWorker, ids.site2Worker]));
    await accountant.agent.get(`/api/v1/employees/${ids.site2Worker}`).expect(200);
    expect((await send(accountant, 'patch', `/api/v1/employees/${ids.site2Worker}`, { department: 'X' }).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await accountant.agent.get('/api/v1/attendance').expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await accountant.agent.get('/api/v1/roster?from=2026-01-01&to=2026-01-07').expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await accountant.agent.get('/api/v1/settings').expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await accountant.agent.get('/api/v1/analytics/dashboard').expect(403)).body.error.code).toBe('ACCESS_DENIED');
  });

  it('prepare payroll but cannot approve or reopen it; may mark an approved month paid', async () => {
    const month = '2026-01';
    await send(accountant, 'put', `/api/v1/payroll/pay/${ids.otherWorker}`, { payType: 'MONTHLY', amount: 15000 }).expect(200);
    await send(accountant, 'post', '/api/v1/payroll/adjustments', { employeeId: ids.otherWorker, month, kind: 'BONUS', amount: 100 }).expect(201);
    await accountant.agent.get(`/api/v1/payroll/${month}`).expect(200);
    await accountant.agent.get(`/api/v1/payroll/${month}/register`).expect(200);
    await accountant.agent.get('/api/v1/payroll/settings').expect(200);
    await accountant.agent.get(`/api/v1/reports/monthly?month=${month}`).expect(200);
    expect((await send(accountant, 'post', `/api/v1/payroll/${month}/approve`).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await send(accountant, 'post', `/api/v1/payroll/${month}/reopen`, { reason: 'checking things' }).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    // Not approved yet: refused for that reason, not for the role.
    expect((await send(accountant, 'post', `/api/v1/payroll/${month}/paid`).expect(409)).body.error.code).toBe('NOT_APPROVED');
    const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees, approved_by, revision) VALUES ($1, $2, 'APPROVED', 0, 0, $3, 1) RETURNING id`, [base.orgId, month, base.adminId]);
    // Approved months are processed (payslips published) before they are paid (migration 037); accountants may do both.
    expect((await send(accountant, 'post', `/api/v1/payroll/${month}/paid`).expect(409)).body.error.code).toBe('NOT_PROCESSED');
    await send(accountant, 'post', `/api/v1/payroll/${month}/process`).expect(200);
    expect((await send(accountant, 'post', `/api/v1/payroll/${month}/paid`).expect(200)).body).toMatchObject({ id: run.id, status: 'PAID' });
    // Supervisors and managers stay out of payroll.
    expect((await send(manager, 'post', '/api/v1/payroll/adjustments', { employeeId: ids.otherWorker, month: '2026-02', kind: 'BONUS', amount: 1 }).expect(403)).body.error.code).toBe('OWNER_ONLY');
  });

  it('see no attendance alerts, though the bell and their own account work', async () => {
    expect((await owner.agent.get('/api/v1/notifications').expect(200)).body.total).toBeGreaterThan(0);
    expect((await accountant.agent.get('/api/v1/notifications').expect(200)).body).toMatchObject({ items: [], total: 0, unread: 0 });
    expect((await accountant.agent.get('/api/v1/notifications/unread-count').expect(200)).body).toEqual({ unread: 0, critical: 0 });
    await accountant.agent.get('/api/v1/auth/sessions').expect(200);
    await send(accountant, 'put', '/api/v1/team/me/away', { awayUntil: null }).expect(200);
  });

  it('do not reach owner powers through being company-wide (sites: null)', async () => {
    // Owner-only routes that treat "no sites" as the owner are refused before they run.
    for (const url of ['/api/v1/team', '/api/v1/audit-logs', '/api/v1/insights/day', '/api/v1/reports/daily-summary?from=2026-01-01&to=2026-01-02']) {
      expect((await accountant.agent.get(url).expect(403)).body.error.code, url).toBe('ACCESS_DENIED');
    }
  });
});

describe('supervisors (unchanged)', () => {
  it('still get OWNER_ONLY on payroll, including the routes accountants may use', async () => {
    expect((await supervisor.agent.get('/api/v1/payroll/settings').expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect((await supervisor.agent.get('/api/v1/reports/monthly?month=2026-01').expect(403)).body.error.code).toBe('OWNER_ONLY');
  });

  it('an employee is still refused administrator routes', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const res = await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(200);
    await request(app).get('/api/v1/payroll/settings').set({ Authorization: `Bearer ${res.body.accessToken}` }).expect(403);
    void assignTeam;
  });
});
