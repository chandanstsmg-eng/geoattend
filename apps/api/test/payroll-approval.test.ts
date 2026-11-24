/**
 * Payroll approval workflow (migration 037): send for approval → approve / reject → process → paid, the salary list
 * released only by approval, payslips shown to employees only once processed, notifications, history, and the
 * company isolation of the new table and columns.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q, withOrg } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;
let owner: Agent;
let owner2: Agent;
let accountant: Agent;
let accountantId: string;
let manager: Agent;
let solo: { base: Awaited<ReturnType<typeof seedBase>>; owner: Agent };

async function addAdmin(orgId: string, access: string, sites: string[] = []) {
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id, email`, [`${access.toLowerCase()}-${crypto.randomUUID()}@appr.test`, await hashPassword(PASSWORD), `${access} person`, orgId]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
  return { id: u.id as string, agent: await adminAgent(app, u.email) };
}

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  owner2 = (await addAdmin(DEFAULT_ORG_ID, 'OWNER')).agent;
  const acc = await addAdmin(DEFAULT_ORG_ID, 'ACCOUNTANT');
  accountant = acc.agent;
  accountantId = acc.id;
  manager = (await addAdmin(DEFAULT_ORG_ID, 'MANAGER', [base.workplaceId])).agent;
  // A second company without an accountant: its owner approves directly.
  const org = (await one(`INSERT INTO organizations (name) VALUES ('Solo Traders') RETURNING id`)).id;
  const soloBase = await seedBase(org, `solo-${crypto.randomUUID()}@appr.test`);
  await testSettings(org);
  solo = { base: soloBase, owner: await adminAgent(app, soloBase.adminEmail) };
});
afterAll(async () => {
  await db.drop();
});

const send = (a: Agent, method: string, path: string, body?: object) => {
  const r = (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};
const monthAgo = (n: number) => DateTime.utc().startOf('month').minus({ months: n }).toFormat('yyyy-MM');

/** An ended month with every day confirmed and one paid employee in it. */
async function prepareMonth(m: string, b = base, admin = owner, amount = 30000) {
  const emp = await createEmployee({ workplaceId: b.workplaceId, orgId: b.orgId });
  await send(admin, 'put', `/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount }).expect(200);
  await q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`,
    [b.orgId, b.adminId, `${m}-01`],
  );
  return emp;
}
const notificationsOf = async (a: Agent, type: string) => (await send(a, 'get', `/notifications?type=${type}`).expect(200)).body.items as any[];

describe('the full happy path', () => {
  const m = monthAgo(2);
  let emp: Awaited<ReturnType<typeof createEmployee>>;
  let token: string;

  it('a month starts as a draft: shown on screen, its salary list not downloadable', async () => {
    emp = await prepareMonth(m);
    token = await mobileLogin(app, emp.email);
    const page = (await send(accountant, 'get', `/payroll/${m}`).expect(200)).body;
    expect(page.workflow).toMatchObject({ state: 'DRAFT', draft: true, downloadsAllowed: false, accountantRequired: true, request: null, decision: null, processed: null, paid: null });
    expect((await send(accountant, 'get', `/payroll/${m}/register`).expect(200)).body).toMatchObject({ status: 'DRAFT', draft: true, run: null });
    for (const path of [`/payroll/${m}/salary.csv`, `/payroll/${m}/salary.csv?format=xlsx`, `/payroll/${m}/salary.csv?format=pdf`, `/payroll/${m}/register?format=xlsx`, `/payroll/${m}/register?format=pdf`]) {
      const r = await send(accountant, 'get', path).expect(409);
      expect(r.body.error.code, path).toBe('NOT_APPROVED');
      expect(r.body.error.details).toEqual({ state: 'DRAFT' });
    }
  });

  it('the accountant sends it for approval: totals kept, every owner told, nothing for the accountant', async () => {
    const wf = (await send(accountant, 'post', `/payroll/${m}/request-approval`, { note: 'Ready for October' }).expect(201)).body;
    expect(wf.state).toBe('PENDING_APPROVAL');
    expect(wf.request).toMatchObject({ status: 'PENDING', note: 'Ready for October', direct: false, by: { id: accountantId, role: 'ACCOUNTANT' }, changedSinceRequest: false });
    expect(wf.request.snapshot).toEqual({ employees: expect.any(Number), gross: expect.any(Number), deductions: expect.any(Number), net: expect.any(Number), reimbursements: 0 });
    expect(wf.request.snapshot.employees).toBeGreaterThanOrEqual(1);
    for (const o of [owner, owner2]) {
      const [n] = await notificationsOf(o, 'PAYROLL_APPROVAL_REQUESTED');
      expect(n).toMatchObject({ type: 'PAYROLL_APPROVAL_REQUESTED', title: 'Payroll waiting for approval', recipient_id: null, data: { month: m, requestId: wf.request.id } });
      expect(n.body).toContain('Ready for October');
    }
    expect(await notificationsOf(accountant, 'PAYROLL_APPROVAL_REQUESTED')).toEqual([]);
    expect(await notificationsOf(manager, 'PAYROLL_APPROVAL_REQUESTED')).toEqual([]);
    expect((await send(accountant, 'post', `/payroll/${m}/request-approval`).expect(409)).body.error.code).toBe('ALREADY_PENDING');
    // Still a draft for downloads.
    expect((await send(owner, 'get', `/payroll/${m}/salary.csv`).expect(409)).body.error.details).toEqual({ state: 'PENDING_APPROVAL' });
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'payroll.request_approval' AND resource_id = $1`, [wf.request.id])).toEqual({ n: 1 });
  });

  it('the owner inbox lists it; only an owner may approve', async () => {
    const inbox = (await send(owner, 'get', '/payroll/approvals?status=PENDING').expect(200)).body;
    expect(inbox.pendingCount).toBeGreaterThanOrEqual(1);
    expect(inbox.items.map((i: any) => i.month)).toContain(m);
    expect(inbox.items.every((i: any) => i.workflow.state === 'PENDING_APPROVAL')).toBe(true);
    expect((await send(accountant, 'post', `/payroll/${m}/approve`).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await send(accountant, 'post', `/payroll/${m}/reject`, { reason: 'self check' }).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    expect((await send(manager, 'post', `/payroll/${m}/approve`).expect(403)).body.error.code).toBe('OWNER_ONLY');
  });

  it('approval freezes the run, tells the requester only, and releases the downloads', async () => {
    const run = (await send(owner, 'post', `/payroll/${m}/approve`).expect(200)).body;
    expect(run).toMatchObject({ status: 'APPROVED', revision: 1 });
    expect(run.workflow).toMatchObject({ state: 'APPROVED', draft: false, downloadsAllowed: true, decision: { status: 'APPROVED' }, processed: null });
    const [n] = await notificationsOf(accountant, 'PAYROLL_APPROVED');
    expect(n).toMatchObject({ recipient_id: accountantId, data: { month: m, runId: run.id } });
    expect((await send(accountant, 'get', '/notifications/unread-count').expect(200)).body.unread).toBeGreaterThanOrEqual(1);
    expect(await notificationsOf(owner, 'PAYROLL_APPROVED')).toEqual([]);
    expect(await notificationsOf(owner2, 'PAYROLL_APPROVED')).toEqual([]);
    await send(accountant, 'get', `/payroll/${m}/salary.csv`).expect(200);
    await send(accountant, 'get', `/payroll/${m}/salary.csv?format=xlsx`).expect(200);
    await send(accountant, 'get', `/payroll/${m}/register?format=pdf`).expect(200);
    await send(owner, 'get', `/payroll/${m}/register?format=xlsx`).expect(200);
  });

  it('employees see nothing until the month is processed', async () => {
    const slip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND r.superseded_at IS NULL`, [emp.id]);
    const auth = { Authorization: `Bearer ${token}` };
    expect((await request(app).get('/api/v1/me/earnings').set(auth).expect(200)).body.payslips).toEqual([]);
    await request(app).get(`/api/v1/me/payslips/${slip.id}`).set(auth).expect(404);
    await request(app).get(`/api/v1/me/payslips/${slip.id}?format=pdf`).set(auth).expect(404);
    // Admins see the frozen payslip.
    await send(accountant, 'get', `/payroll/payslips/${slip.id}`).expect(200);
    // Paid comes after processing.
    expect((await send(accountant, 'post', `/payroll/${m}/paid`).expect(409)).body.error.code).toBe('NOT_PROCESSED');
  });

  it('processing publishes the payslips (once), then the month is paid', async () => {
    expect((await send(manager, 'post', `/payroll/${m}/process`).expect(403)).body.error.code).toBe('OWNER_ONLY');
    const first = (await send(accountant, 'post', `/payroll/${m}/process`).expect(200)).body;
    expect(first).toMatchObject({ alreadyProcessed: false, workflow: { state: 'PROCESSED', processed: { by: { id: accountantId } } } });
    const again = (await send(owner, 'post', `/payroll/${m}/process`).expect(200)).body;
    expect(again).toMatchObject({ alreadyProcessed: true, workflow: { state: 'PROCESSED', processed: { by: { id: accountantId } } } });
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'payroll.process'`)).toEqual({ n: 1 });

    const auth = { Authorization: `Bearer ${token}` };
    const earnings = (await request(app).get('/api/v1/me/earnings').set(auth).expect(200)).body;
    expect(earnings.payslips.map((p: any) => p.month)).toEqual([m]);
    await request(app).get(`/api/v1/me/payslips/${earnings.payslips[0].id}`).set(auth).expect(200);
    const published = await q(`SELECT audience, data FROM notifications WHERE type = 'PAYSLIP_PUBLISHED' AND employee_id = $1`, [emp.id]);
    expect(published).toEqual([{ audience: 'EMPLOYEE', data: { month: m, payslipId: earnings.payslips[0].id } }]);

    const paid = (await send(accountant, 'post', `/payroll/${m}/paid`).expect(200)).body;
    expect(paid).toMatchObject({ status: 'PAID', paid_by: accountantId });
    const page = (await send(owner, 'get', `/payroll/${m}`).expect(200)).body;
    expect(page.workflow).toMatchObject({ state: 'PAID', paid: { by: { id: accountantId } } });
  });

  it('the history has every step, and the runs view keeps its shape', async () => {
    const h = (await send(accountant, 'get', `/payroll/${m}/history?view=steps`).expect(200)).body;
    expect(h.workflow.state).toBe('PAID');
    expect(h.steps.map((s: any) => s.action)).toEqual(['REQUESTED', 'APPROVED', 'PROCESSED', 'PAID']);
    expect(h.steps[0]).toMatchObject({ by: { id: accountantId }, note: 'Ready for October' });
    expect(h.steps[1]).toMatchObject({ revision: 1, direct: false });
    const runs = (await send(accountant, 'get', `/payroll/${m}/history`).expect(200)).body;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ revision: 1, status: 'PAID', supersede_reason: null });
    expect(runs[0].processed_at).toBeTruthy();
    expect(runs[0].request_id).toBe(h.steps[0].requestId);
  });

  it('reopening (owner) returns it to draft: payslips leave the employee, a new request is needed', async () => {
    await send(owner, 'post', `/payroll/${m}/reopen`, { reason: 'Wrong bonus entered' }).expect(200);
    const page = (await send(owner, 'get', `/payroll/${m}`).expect(200)).body;
    expect(page.workflow).toMatchObject({ state: 'DRAFT', request: null, decision: null, reopened: { revision: 1, reason: 'Wrong bonus entered' } });
    expect((await request(app).get('/api/v1/me/earnings').set({ Authorization: `Bearer ${token}` }).expect(200)).body.payslips).toEqual([]);
    expect((await send(owner, 'post', `/payroll/${m}/approve`).expect(409)).body.error.code).toBe('NO_PENDING_REQUEST');
    expect((await send(owner, 'get', `/payroll/${m}/salary.csv`).expect(409)).body.error.code).toBe('NOT_APPROVED');
    await send(owner, 'post', `/payroll/${m}/request-approval`).expect(201); // an owner may send it too
    expect((await send(owner, 'post', `/payroll/${m}/approve`).expect(200)).body.revision).toBe(2);
    const steps = (await send(owner, 'get', `/payroll/${m}/history?view=steps`).expect(200)).body.steps.map((s: any) => s.action);
    expect(steps).toEqual(['REQUESTED', 'APPROVED', 'PROCESSED', 'PAID', 'REOPENED', 'REQUESTED', 'APPROVED']);
  });
});

describe('reject, then send again', () => {
  const m = monthAgo(3);
  it('a rejection needs a reason, keeps it, tells the requester and returns the month to draft', async () => {
    await prepareMonth(m);
    const req = (await send(accountant, 'post', `/payroll/${m}/request-approval`).expect(201)).body.request;
    expect((await send(owner, 'post', `/payroll/${m}/reject`, {}).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    const wf = (await send(owner, 'post', `/payroll/${m}/reject`, { reason: 'Overtime for Ravi missing' }).expect(200)).body;
    expect(wf).toMatchObject({ state: 'REJECTED', draft: true, downloadsAllowed: false, request: { id: req.id, status: 'REJECTED' }, decision: { status: 'REJECTED', reason: 'Overtime for Ravi missing' } });
    const [n] = await notificationsOf(accountant, 'PAYROLL_REJECTED');
    expect(n).toMatchObject({ recipient_id: accountantId, severity: 'WARNING', data: { month: m, requestId: req.id } });
    expect(n.body).toContain('Overtime for Ravi missing');
    expect(await notificationsOf(owner, 'PAYROLL_REJECTED')).toEqual([]);
    expect((await send(owner, 'post', `/payroll/${m}/reject`, { reason: 'again' }).expect(409)).body.error.code).toBe('NO_PENDING_REQUEST');
    expect((await send(owner, 'post', `/payroll/${m}/approve`).expect(409)).body.error.code).toBe('NO_PENDING_REQUEST');
    expect((await send(owner, 'get', '/payroll/approvals?status=REJECTED').expect(200)).body.items.map((i: any) => i.month)).toContain(m);
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'payroll.reject' AND resource_id = $1`, [req.id])).toEqual({ n: 1 });
  });

  it('sent again it is approved; the history keeps the rejection', async () => {
    const wf = (await send(accountant, 'post', `/payroll/${m}/request-approval`, { note: 'Overtime added' }).expect(201)).body;
    expect(wf).toMatchObject({ state: 'PENDING_APPROVAL', decision: null });
    await send(owner, 'post', `/payroll/${m}/approve`).expect(200);
    const steps = (await send(owner, 'get', `/payroll/${m}/history?view=steps`).expect(200)).body.steps;
    expect(steps.map((s: any) => s.action)).toEqual(['REQUESTED', 'REJECTED', 'REQUESTED', 'APPROVED']);
    expect(steps[1].reason).toBe('Overtime for Ravi missing');
  });
});

describe('a change after the request', () => {
  const m = monthAgo(4);
  it('is refused at approval with what changed, until the month is sent again', async () => {
    const emp = await prepareMonth(m);
    const req = (await send(accountant, 'post', `/payroll/${m}/request-approval`).expect(201)).body.request;
    await send(accountant, 'post', '/payroll/adjustments', { employeeId: emp.id, month: m, kind: 'BONUS', amount: 1500, note: 'Festival' }).expect(201);
    expect((await send(owner, 'get', `/payroll/${m}`).expect(200)).body.workflow.request.changedSinceRequest).toBe(true);
    const r = await send(owner, 'post', `/payroll/${m}/approve`).expect(409);
    expect(r.body.error.code).toBe('CHANGED_SINCE_REQUEST');
    const d = r.body.error.details;
    expect(d.requestId).toBe(req.id);
    expect(d.totalsAfter.net - d.totalsBefore.net).toBe(1500);
    expect(d.totalsAfter.gross - d.totalsBefore.gross).toBe(1500);
    expect(d.employees).toEqual([{ employeeId: emp.id, fullName: expect.any(String), change: 'CHANGED', netBefore: expect.any(Number), netAfter: expect.any(Number) }]);
    expect(d.employees[0].netAfter - d.employees[0].netBefore).toBe(1500);
    expect(await one(`SELECT count(*)::int AS n FROM payroll_runs WHERE org_id = $1 AND month = $2`, [DEFAULT_ORG_ID, m])).toEqual({ n: 0 });

    // Sending it again replaces the old request (kept), and the new one can be approved.
    const again = (await send(accountant, 'post', `/payroll/${m}/request-approval`).expect(201)).body;
    expect(again.request.snapshot.net - req.snapshot.net).toBe(1500);
    expect(await one(`SELECT status, replaced_by FROM payroll_approval_requests WHERE id = $1`, [req.id])).toEqual({ status: 'REPLACED', replaced_by: again.request.id });
    await send(owner, 'post', `/payroll/${m}/approve`).expect(200);
    const steps = (await send(owner, 'get', `/payroll/${m}/history?view=steps`).expect(200)).body.steps.map((s: any) => s.action);
    expect(steps).toEqual(['REQUESTED', 'REQUEST_REPLACED', 'REQUESTED', 'APPROVED']);
  });

  it('a month that has not ended cannot be sent', async () => {
    const now = DateTime.utc().toFormat('yyyy-MM');
    expect((await send(accountant, 'post', `/payroll/${now}/request-approval`).expect(409)).body.error.code).toBe('MONTH_NOT_ENDED');
    expect((await send(accountant, 'post', `/payroll/${monthAgo(7)}/process`).expect(409)).body.error.code).toBe('NOT_APPROVED');
  });
});

describe('a company without an active accountant', () => {
  it('lets the owner approve directly: the request is recorded as made and approved by the owner', async () => {
    const m = monthAgo(2);
    await prepareMonth(m, solo.base, solo.owner);
    expect((await send(solo.owner, 'get', `/payroll/${m}`).expect(200)).body.workflow).toMatchObject({ state: 'DRAFT', accountantRequired: false });
    const run = (await send(solo.owner, 'post', `/payroll/${m}/approve`).expect(200)).body;
    expect(run.workflow).toMatchObject({ state: 'APPROVED', request: { direct: true, status: 'APPROVED', by: { id: solo.base.adminId } }, decision: { status: 'APPROVED', by: { id: solo.base.adminId } } });
    expect(await one(`SELECT requested_by, decided_by, direct, run_id FROM payroll_approval_requests WHERE org_id = $1 AND month = $2`, [solo.base.orgId, m])).toEqual({ requested_by: solo.base.adminId, decided_by: solo.base.adminId, direct: true, run_id: run.id });
    const steps = (await send(solo.owner, 'get', `/payroll/${m}/history?view=steps`).expect(200)).body.steps;
    expect(steps.map((s: any) => [s.action, s.direct])).toEqual([['APPROVED', true]]);
    // Each company's approved salary list holds its own employees only.
    const codes = async (orgId: string) => (await q(`SELECT ep.employee_code FROM employee_profiles ep JOIN users u ON u.id = ep.user_id WHERE u.org_id = $1`, [orgId])).map((r) => r.employee_code as string);
    const soloCsv = (await send(solo.owner, 'get', `/payroll/${m}/salary.csv`).expect(200)).text;
    const mainCsv = (await send(owner, 'get', `/payroll/${m}/salary.csv`).expect(200)).text;
    expect((await codes(solo.base.orgId)).some((c) => soloCsv.includes(c))).toBe(true);
    for (const c of await codes(DEFAULT_ORG_ID)) expect(soloCsv).not.toContain(c);
    for (const c of await codes(solo.base.orgId)) expect(mainCsv).not.toContain(c);
  });

  it('an inactive accountant does not count; an active one does', async () => {
    const m = monthAgo(3);
    await prepareMonth(m, solo.base, solo.owner);
    const acc = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id, is_active) VALUES ($1, 'x', 'ADMIN', 'Gone', $2, false) RETURNING id`, [`gone-${crypto.randomUUID()}@appr.test`, solo.base.orgId]);
    await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'ACCOUNTANT', '{}')`, [acc.id]);
    expect((await send(solo.owner, 'get', `/payroll/${m}`).expect(200)).body.workflow.accountantRequired).toBe(false);
    await q(`UPDATE users SET is_active = true WHERE id = $1`, [acc.id]);
    expect((await send(solo.owner, 'post', `/payroll/${m}/approve`).expect(409)).body.error.code).toBe('NO_PENDING_REQUEST');
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [acc.id]);
    await send(solo.owner, 'post', `/payroll/${m}/approve`).expect(200);
  });
});

describe('access and company isolation', () => {
  it('supervisors and managers have no payroll workflow access', async () => {
    const m = monthAgo(5);
    for (const [method, path] of [['get', '/payroll/approvals'], ['post', `/payroll/${m}/request-approval`], ['post', `/payroll/${m}/reject`], ['post', `/payroll/${m}/process`], ['get', `/payroll/${m}/history?view=steps`]] as const) {
      expect((await send(manager, method, path, { reason: 'xyz' }).expect(403)).body.error.code, path).toBe('OWNER_ONLY');
    }
  });

  it('another company sees none of the requests, inbox or notifications', async () => {
    const list = (await send(solo.owner, 'get', '/payroll/approvals?months=12').expect(200)).body;
    expect(list.accountantRequired).toBe(false);
    const theirs = await q(`SELECT DISTINCT month FROM payroll_approval_requests WHERE org_id = $1`, [solo.base.orgId]);
    for (const item of list.items) {
      if (item.workflow.request) expect(theirs.map((r) => r.month)).toContain(item.month);
    }
    expect(list.items.find((i: any) => i.month === monthAgo(4))?.workflow.state).toBe('DRAFT'); // approved in the default company only
    expect(await notificationsOf(solo.owner, 'PAYROLL_APPROVAL_REQUESTED')).toEqual([]);
  });

  it('the database keeps requests, processing and addressed notifications within the company', async () => {
    const mine = await withOrg(solo.base.orgId, () => q(`SELECT org_id FROM payroll_approval_requests`));
    expect(mine.length).toBeGreaterThan(0);
    expect(new Set(mine.map((r) => r.org_id))).toEqual(new Set([solo.base.orgId]));
    const refused = { code: '42501' };
    const fp = 'a'.repeat(64);
    // Another company's administrator cannot be the requester, nor another company's run the result.
    await expect(withOrg(solo.base.orgId, () => q(`INSERT INTO payroll_approval_requests (org_id, month, requested_by, snapshot, fingerprint) VALUES ($1, '2020-02', $2, '{}', $3)`, [solo.base.orgId, base.adminId, fp]))).rejects.toMatchObject(refused);
    await expect(withOrg(solo.base.orgId, () => q(`INSERT INTO payroll_approval_requests (org_id, month, requested_by, snapshot, fingerprint) VALUES ($1, '2020-02', $2, '{}', $3)`, [DEFAULT_ORG_ID, base.adminId, fp]))).rejects.toMatchObject(refused);
    const otherRun = await one(`SELECT id, month FROM payroll_runs WHERE org_id = $1 LIMIT 1`, [DEFAULT_ORG_ID]);
    await expect(
      withOrg(solo.base.orgId, () => q(`INSERT INTO payroll_approval_requests (org_id, month, status, requested_by, snapshot, fingerprint, decided_at, run_id) VALUES ($1, $2, 'APPROVED', $3, '{}', $4, now(), $5)`, [solo.base.orgId, otherRun.month, solo.base.adminId, fp, otherRun.id])),
    ).rejects.toMatchObject(refused);
    // Requests are history: never deleted.
    await expect(withOrg(solo.base.orgId, () => q(`DELETE FROM payroll_approval_requests`))).rejects.toThrow();
    await expect(q(`DELETE FROM payroll_approval_requests WHERE org_id = $1`, [solo.base.orgId])).rejects.toThrow(/cannot be deleted/);
    // A run cannot be marked processed or paid by another company's administrator.
    const soloRun = await one(`SELECT id FROM payroll_runs WHERE org_id = $1 AND superseded_at IS NULL LIMIT 1`, [solo.base.orgId]);
    await expect(withOrg(solo.base.orgId, () => q(`UPDATE payroll_runs SET processed_by = $2 WHERE id = $1`, [soloRun.id, base.adminId]))).rejects.toMatchObject(refused);
    await expect(withOrg(solo.base.orgId, () => q(`UPDATE payroll_runs SET paid_by = $2 WHERE id = $1`, [soloRun.id, base.adminId]))).rejects.toMatchObject(refused);
    // A notification cannot be addressed to another company's administrator, nor to an employee.
    await expect(withOrg(solo.base.orgId, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('PAYROLL_APPROVED','ADMIN','INFO','t','b',$1,$2)`, [solo.base.orgId, accountantId]))).rejects.toMatchObject(refused);
    const soloEmp = await createEmployee({ workplaceId: solo.base.workplaceId, orgId: solo.base.orgId });
    await expect(withOrg(solo.base.orgId, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('PAYROLL_APPROVED','ADMIN','INFO','t','b',$1,$2)`, [solo.base.orgId, soloEmp.id]))).rejects.toMatchObject(refused);
    await withOrg(solo.base.orgId, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('PAYROLL_APPROVED','ADMIN','INFO','t','b',$1,$2)`, [solo.base.orgId, solo.base.adminId]));
  });

  it('a notification addressed to one administrator is hidden from the others, owners included', async () => {
    const n = await one(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id, data) VALUES ('PAYROLL_REJECTED','ADMIN','WARNING','t','for the accountant',$1,$2,'{"probe":true}') RETURNING id`, [DEFAULT_ORG_ID, accountantId]);
    const seen = async (a: Agent) => (await send(a, 'get', '/notifications?type=PAYROLL_REJECTED').expect(200)).body.items.some((i: any) => i.id === n.id);
    expect(await seen(accountant)).toBe(true);
    expect(await seen(owner)).toBe(false);
    expect(await seen(manager)).toBe(false);
    await send(owner, 'post', '/notifications/read-all').expect(200);
    expect(await one(`SELECT count(*)::int AS n FROM notification_reads WHERE notification_id = $1`, [n.id])).toEqual({ n: 0 });
  });
});
