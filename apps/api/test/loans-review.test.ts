/**
 * Advances and loans: findings of the independent release review (docs/LOANS.md), each with its reproduction.
 *  - Reopening a payroll month whose loans moved on since (a later month collected or closed them, or they were closed
 *    by hand) is refused, so no instalment is lost; voiding reactivates any payroll-closed loan that owes again.
 *  - The employee's own loans (/me/loans) need payroll in the company's plan, as /me/payslips and /me/reports.
 *  - Separation of duties: nobody approves a request they raised or two steps of one request (owners excepted).
 *  - Pay privacy: supervisors and managers see a loan's terms and timeline, not what payroll collected (net pay).
 *  - The employee's own loans reflect processed months only, as their payslips.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

type Agent = Awaited<ReturnType<typeof adminAgent>> & { id: string };
let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Agent;
let sup1: Agent;
let acct: Agent;

async function admin(access: string, sites: string[]): Promise<Agent> {
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id, email`, [`${access.toLowerCase()}-${crypto.randomUUID()}@review.test`, await hashPassword(PASSWORD), `${access} x`, DEFAULT_ORG_ID]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
  return { ...(await adminAgent(app, u.email)), id: u.id };
}

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = { ...(await adminAgent(app)), id: base.adminId };
  sup1 = await admin('SUPERVISOR', [base.workplaceId]);
  acct = await admin('ACCOUNTANT', []);
});
afterAll(async () => {
  await db.drop();
});

const send = (a: Agent, method: string, path: string, body?: object) => {
  const r = (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};
async function worker(opts: { supervisor?: string } = {}) {
  const e = await createEmployee({ workplaceId: base.workplaceId, supervisorId: opts.supervisor });
  return { ...e, token: await mobileLogin(app, e.email) };
}
type Worker = Awaited<ReturnType<typeof worker>>;
const ask = (w: Worker, body: object) => request(app).post('/api/v1/me/loans').set({ Authorization: `Bearer ${w.token}` }).send(body);
const m = (k: number) => DateTime.utc().startOf('month').minus({ months: k }).toFormat('yyyy-MM');
const live = async (month: string, empId: string) => (await send(owner, 'get', `/payroll/${month}`).expect(200)).body.rows.find((r: any) => r.employee.id === empId);
const closeDays = (month: string) =>
  q(`INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`, [DEFAULT_ORG_ID, base.adminId, `${month}-01`]);
/** The accountant sends the month, the owner approves it; `process` publishes the payslips too. */
async function approveMonth(month: string, process = true) {
  await send(acct, 'post', `/payroll/${month}/request-approval`).expect(201);
  await send(owner, 'post', `/payroll/${month}/approve`).expect(200);
  if (process) await send(acct, 'post', `/payroll/${month}/process`).expect(200);
}
/** Approved through the chain by the owner; the first deduction month is then moved into the past (the API does not allow it). */
async function approvedLoan(w: Worker, body: object, firstMonth: string) {
  const r = (await ask(w, body).expect(201)).body;
  let stage = r.stage;
  while (stage) stage = (await send(owner, 'post', `/loans/${r.id}/approve`, {}).expect(200)).body.stage;
  await q(`UPDATE loans SET first_deduction_month = $2 WHERE id = $1`, [r.id, firstMonth]);
  return r.id as string;
}
const liveRepaid = async (loanId: string) => (await one(`SELECT coalesce(sum(amount), 0)::float AS s FROM loan_repayments WHERE loan_id = $1 AND voided_at IS NULL`, [loanId])).s as number;
const reopen = (month: string) => send(owner, 'post', `/payroll/${month}/reopen`, { reason: 'Attendance fix' });

describe('reopening a month whose loans moved on since', () => {
  it('is refused while a later month collected (and closed) the loan; reopening latest first loses nothing', async () => {
    const M1 = m(12);
    const M2 = m(11);
    const w = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 5000 }).expect(200);
    const id = await approvedLoan(w, { type: 'ADVANCE', amount: 9000, instalments: 1, reason: 'Hospital' }, M1);
    for (const month of [M1, M2]) await closeDays(month);
    await approveMonth(M1); // collects 5,000, defers 4,000
    await approveMonth(M2); // collects 4,000 and closes the advance
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body.status).toBe('CLOSED');

    const refused = (await reopen(M1).expect(409)).body.error;
    expect(refused.code).toBe('LATER_MONTH_COLLECTED');
    expect(refused.details).toMatchObject({ months: [M2], loans: [expect.objectContaining({ loanId: id, month: M2, type: 'ADVANCE' })] });
    expect(refused.message).toContain(`Reopen ${M2} first`);
    // Nothing changed: M1 is still approved, its repayment live, the advance closed.
    expect(await one(`SELECT 1 FROM payroll_runs WHERE month = $1 AND superseded_at IS NULL`, [M1])).toBeTruthy();
    expect(await liveRepaid(id)).toBe(9000);

    // Latest first: M2, then M1. The advance is owed in full again, and both months collect it anew.
    await reopen(M2).expect(200);
    await reopen(M1).expect(200);
    const after = (await send(acct, 'get', `/loans/${id}`).expect(200)).body;
    expect(after).toMatchObject({ status: 'ACTIVE', outstanding: 9000 });
    expect((await live(M1, w.id)).lines.loans).toEqual([expect.objectContaining({ amount: 5000, deferred: 4000 })]);
    await approveMonth(M1);
    await approveMonth(M2);
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body).toMatchObject({ status: 'CLOSED', outstanding: 0, writtenOff: 0 });
    expect(await liveRepaid(id)).toBe(9000);
  });

  it('voiding makes a loan payroll closed in another month active again when it owes once more (months approved out of order)', async () => {
    const M1 = m(10);
    const M2 = m(9);
    const w = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 30000 }).expect(200);
    const id = await approvedLoan(w, { type: 'ADVANCE', amount: 6000, instalments: 2, reason: 'Fees' }, M1);
    for (const month of [M1, M2]) await closeDays(month);
    await approveMonth(M2); // instalment 1
    await approveMonth(M1); // instalment 2: closes it (closed by M1's run)
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body.status).toBe('CLOSED');
    // M1 is earlier, so reopening M2 is allowed; the advance owes 3,000 again and is active.
    await reopen(M2).expect(200);
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body).toMatchObject({ status: 'ACTIVE', outstanding: 3000 });
    expect((await live(M2, w.id)).lines.loans).toEqual([expect.objectContaining({ amount: 3000 })]);
    // M2 holds no live repayment now, so M1 can be reopened too.
    await reopen(M1).expect(200);
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body).toMatchObject({ status: 'ACTIVE', outstanding: 6000 });
    expect(await liveRepaid(id)).toBe(0);
  });

  it('is refused (LOAN_CLOSED_SINCE) after the loan was closed early or paid off by a lump sum', async () => {
    const M = m(8);
    await closeDays(M);
    const w = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 30000 }).expect(200);
    const early = await approvedLoan(w, { type: 'ADVANCE', amount: 6000, instalments: 3, reason: 'Fees' }, M);
    const lump = await approvedLoan(w, { type: 'ADVANCE', amount: 3000, instalments: 3, reason: 'Rent' }, M);
    await approveMonth(M); // collects 2,000 and 1,000
    const c = (await send(acct, 'post', `/loans/${early}/close`, { reason: 'Leaving, write off rest', amount: 0 }).expect(200)).body;
    expect(c).toMatchObject({ status: 'CLOSED', writtenOff: 4000 });
    const err = (await reopen(M).expect(409)).body.error;
    expect(err.code).toBe('LOAN_CLOSED_SINCE');
    expect(err.details.loans).toEqual([expect.objectContaining({ loanId: early, type: 'ADVANCE', closeReason: 'Leaving, write off rest' })]);
    expect(err.message).toMatch(/^Employee \d+'s salary advance was closed by hand/);
    // The lump sum that pays the rest of the other one off closes it by hand too.
    await send(acct, 'post', `/loans/${lump}/repayment`, { amount: 2000 }).expect(200);
    expect((await reopen(M).expect(409)).body.error.details.loans.map((l: any) => l.loanId).sort()).toEqual([early, lump].sort());
    // Nothing was voided: the month and both instalments stand.
    expect(await liveRepaid(early)).toBe(2000);
    expect(await liveRepaid(lump)).toBe(3000);
    expect(await one(`SELECT 1 FROM payroll_runs WHERE month = $1 AND superseded_at IS NULL`, [M])).toBeTruthy();
  });

  it('a lump sum that leaves something owing does not block reopening', async () => {
    const M = m(7);
    await closeDays(M);
    const w = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 30000 }).expect(200);
    const id = await approvedLoan(w, { type: 'ADVANCE', amount: 6000, instalments: 3, reason: 'Fees' }, M);
    await approveMonth(M); // 2,000
    await send(acct, 'post', `/loans/${id}/repayment`, { amount: 1000 }).expect(200);
    await reopen(M).expect(200);
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body).toMatchObject({ status: 'ACTIVE', outstanding: 5000 });
  });
});

describe("the employee's own loans follow the company's plan", () => {
  it('every /me/loans route answers 404 when payroll is not in the plan, as /me/payslips', async () => {
    const w = await worker({ supervisor: sup1.id });
    const auth = { Authorization: `Bearer ${w.token}` };
    const id = (await ask(w, { type: 'ADVANCE', amount: 1000, instalments: 1, reason: 'Bus pass' }).expect(201)).body.id;
    const routes = [
      () => request(app).get('/api/v1/me/loans').set(auth),
      () => request(app).get(`/api/v1/me/loans/${id}`).set(auth),
      () => request(app).post('/api/v1/me/loans').set(auth).send({ type: 'ADVANCE', amount: 1000, instalments: 1, reason: 'Bus pass' }),
      () => request(app).post('/api/v1/me/loans/emi-preview').set(auth).send({ amount: 1000, instalments: 1 }),
      () => request(app).post(`/api/v1/me/loans/${id}/withdraw`).set(auth),
    ];
    const before = (await one(`SELECT features FROM organizations WHERE id = $1`, [DEFAULT_ORG_ID])).features;
    await q(`UPDATE organizations SET features = COALESCE(features, '{}'::jsonb) || '{"payroll": false}'::jsonb WHERE id = $1`, [DEFAULT_ORG_ID]);
    try {
      for (const r of routes) expect((await r().expect(404)).body.error.code).toBe('NOT_FOUND');
      expect((await one(`SELECT status FROM loans WHERE id = $1`, [id])).status).toBe('PENDING');
      expect((await one(`SELECT count(*)::int AS n FROM loans WHERE employee_id = $1`, [w.id])).n).toBe(1);
    } finally {
      await q(`UPDATE organizations SET features = $2 WHERE id = $1`, [DEFAULT_ORG_ID, before]);
    }
    for (const r of routes.slice(0, 2)) await r().expect(200);
  });
});

describe('separation of duties in the approval chain', () => {
  const steps = async (id: string) => (await send(owner, 'get', `/loans/${id}`).expect(200)).body.steps.map((s: any) => [s.stage, s.action, s.actor?.id ?? null]);

  it("an accountant's own request skips their step and goes to the owner; they cannot approve it", async () => {
    const w = await worker({ supervisor: sup1.id });
    const r = (await send(acct, 'post', '/loans', { employeeId: w.id, type: 'LOAN', amount: 200000, instalments: 60, reason: 'Raised by accountant' }).expect(201)).body;
    expect(r).toMatchObject({ stage: 'OWNER', canAct: false, requestedBy: { id: acct.id, role: 'ACCOUNTANT' } });
    expect(await steps(r.id)).toEqual([[null, 'REQUESTED', acct.id], ['ACCOUNTANT', 'SKIPPED', null]]);
    const refused = (await send(acct, 'post', `/loans/${r.id}/approve`, { annualRate: 0 }).expect(403)).body.error;
    expect(refused.code).toBe('SELF_APPROVAL');
    expect((await send(acct, 'get', '/loans?atMyStep=true').expect(200)).body.items.map((l: any) => l.id)).not.toContain(r.id);
    // The owner is told; the accountant is not asked to approve their own request.
    const asked = await q(`SELECT recipient_id FROM notifications WHERE type = 'LOAN_REQUESTED' AND data->>'loanId' = $1`, [r.id]);
    expect(asked.map((n) => n.recipient_id)).toEqual([owner.id]);
    const a = (await send(owner, 'post', `/loans/${r.id}/approve`, { annualRate: 0 }).expect(200)).body;
    expect(a).toMatchObject({ status: 'ACTIVE', approvedBy: { id: owner.id } });
  });

  it('a request raised at a lower step cannot be approved by its raiser later, nor two steps by one person', async () => {
    // Someone raises a request as a supervisor and is then made a manager.
    const raiser = await admin('SUPERVISOR', [base.workplaceId]);
    const w = await worker({ supervisor: raiser.id });
    const mgr = await admin('MANAGER', [base.workplaceId]);
    try {
      const r = (await send(raiser, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 2000, instalments: 1, reason: 'Asked at the gate' }).expect(201)).body;
      expect(r.stage).toBe('MANAGER');
      await q(`UPDATE administrator_profiles SET access = 'MANAGER' WHERE user_id = $1`, [raiser.id]);
      expect((await send(raiser, 'get', `/loans/${r.id}`).expect(200)).body.canAct).toBe(false);
      expect((await send(raiser, 'post', `/loans/${r.id}/approve`).expect(403)).body.error.code).toBe('SELF_APPROVAL');
      // The real manager approves; made an accountant, they may not give the final approval as well.
      expect((await send(mgr, 'post', `/loans/${r.id}/approve`).expect(200)).body.stage).toBe('ACCOUNTANT');
      await q(`UPDATE administrator_profiles SET access = 'ACCOUNTANT', site_ids = '{}' WHERE user_id = $1`, [mgr.id]);
      const twice = (await send(mgr, 'post', `/loans/${r.id}/approve`).expect(403)).body.error;
      expect(twice).toMatchObject({ code: 'SELF_APPROVAL', message: expect.stringContaining('earlier step') });
      expect((await send(acct, 'post', `/loans/${r.id}/approve`).expect(200)).body.status).toBe('ACTIVE');
    } finally {
      await q(`UPDATE users SET is_active = false WHERE id = ANY($1::uuid[])`, [[raiser.id, mgr.id]]);
    }
  });

  it('an owner may approve a request they raised; it is recorded', async () => {
    const w = await worker({ supervisor: sup1.id });
    const r = (await send(owner, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 1500, instalments: 1, reason: 'Owner asks' }).expect(201)).body;
    expect(r.stage).toBe('ACCOUNTANT');
    const a = (await send(owner, 'post', `/loans/${r.id}/approve`).expect(200)).body;
    expect(a.status).toBe('ACTIVE');
    expect(a.steps.at(-1)).toMatchObject({ action: 'APPROVED', actor: { id: owner.id }, comment: 'Approved by the owner who raised this request' });
    const logged = await one(`SELECT after_data FROM audit_logs WHERE action = 'loan.approve' AND resource_id = $1`, [r.id]);
    expect(logged.after_data).toMatchObject({ final: true, ownRequest: true });
  });
});

describe("supervisors and managers do not see what a loan collected (a worker's net pay)", () => {
  it('detail and list leave out the schedule, repayments, outstanding, repaid and next instalment; owners and accountants see them', async () => {
    const M = m(6);
    const mgr = await admin('MANAGER', [base.workplaceId]);
    const w = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 7345 }).expect(200);
    const id = await approvedLoan(w, { type: 'ADVANCE', amount: 20000, instalments: 1, reason: 'Fees' }, M);
    await closeDays(M);
    await approveMonth(M); // collects 7,345 (all the net pay), defers 12,655
    await send(acct, 'post', `/loans/${id}/repayment`, { amount: 1111, note: 'Cash' }).expect(200);
    try {
      for (const viewer of [sup1, mgr]) {
        const d = (await send(viewer, 'get', `/loans/${id}`).expect(200)).body;
        expect(d).toMatchObject({ id, status: 'ACTIVE', type: 'ADVANCE', amount: 20000, requestedAmount: 20000, instalments: 1, emi: 20000, payHidden: true });
        for (const k of ['schedule', 'repayments', 'outstanding', 'repaid', 'nextInstalment', 'writtenOff']) expect(d).not.toHaveProperty(k);
        expect(d.steps.map((s: any) => s.action)).toEqual(expect.arrayContaining(['REQUESTED', 'APPROVED', 'REPAYMENT']));
        expect(d.steps.find((s: any) => s.action === 'REPAYMENT').amount).toBeNull();
        const text = JSON.stringify(d);
        for (const figure of ['7345', '12655', '1111', '11544']) expect(text).not.toContain(figure);
        const list = (await send(viewer, 'get', `/loans?employeeId=${w.id}`).expect(200)).body.items;
        expect(list).toEqual([expect.objectContaining({ id, payHidden: true })]);
        for (const k of ['outstanding', 'repaid', 'nextInstalment', 'writtenOff']) expect(list[0]).not.toHaveProperty(k);
        for (const figure of ['7345', '12655', '1111', '11544']) expect(JSON.stringify(list)).not.toContain(figure);
      }
      // Their notifications about the loan carry only its terms.
      for (const n of await q(`SELECT body FROM notifications WHERE data->>'loanId' = $1`, [id])) expect(n.body).not.toMatch(/7,345|12,655/);
      // Pay access: everything.
      for (const viewer of [owner, acct]) {
        const d = (await send(viewer, 'get', `/loans/${id}`).expect(200)).body;
        expect(d).not.toHaveProperty('payHidden');
        expect(d.repayments.map((r: any) => r.amount)).toEqual([7345, 1111]);
        expect(d.outstanding).toBe(11544);
        expect(d.schedule[0]).toMatchObject({ month: M, paid: 7345, deferred: 12655 });
      }
      // And the employee, their own.
      const own = (await request(app).get(`/api/v1/me/loans/${id}`).set({ Authorization: `Bearer ${w.token}` }).expect(200)).body;
      expect(own.repayments.map((r: any) => r.amount)).toEqual([7345, 1111]);
    } finally {
      await q(`UPDATE users SET is_active = false WHERE id = $1`, [mgr.id]);
    }
  });
});

describe("the employee's loans show processed months only, as their payslips", () => {
  it('an approved but unprocessed month is still upcoming (not paid, the loan not closed) until it is processed', async () => {
    const M = m(5);
    const w = await worker({ supervisor: sup1.id });
    const auth = { Authorization: `Bearer ${w.token}` };
    await send(acct, 'put', `/payroll/pay/${w.id}`, { payType: 'MONTHLY', amount: 30000 }).expect(200);
    const advance = await approvedLoan(w, { type: 'ADVANCE', amount: 3000, instalments: 1, reason: 'Fees' }, M);
    const loan = await approvedLoan(w, { type: 'ADVANCE', amount: 4000, instalments: 2, reason: 'Rent' }, M);
    await closeDays(M);
    await approveMonth(M, false); // approved, payslips not published
    expect((await request(app).get('/api/v1/me/earnings').set(auth).expect(200)).body.payslips).toEqual([]);
    // The company sees it collected (and the advance closed).
    expect((await send(acct, 'get', `/loans/${advance}`).expect(200)).body).toMatchObject({ status: 'CLOSED', outstanding: 0 });

    const mine = (await request(app).get(`/api/v1/me/loans/${advance}`).set(auth).expect(200)).body;
    expect(mine).toMatchObject({ status: 'ACTIVE', closedAt: null, closeReason: null, outstanding: 3000, repaid: { total: 0 }, repayments: [], nextInstalment: { month: M, instalmentNo: 1, amount: 3000 } });
    expect(mine.schedule).toEqual([expect.objectContaining({ month: M, status: 'DUE', paid: null })]);
    expect(mine.steps.map((s: any) => s.action)).not.toContain('CLOSED');
    const other = (await request(app).get(`/api/v1/me/loans/${loan}`).set(auth).expect(200)).body;
    expect(other).toMatchObject({ status: 'ACTIVE', outstanding: 4000, repayments: [], nextInstalment: { month: M, instalmentNo: 1 } });
    const list = (await request(app).get('/api/v1/me/loans').set(auth).expect(200)).body.items;
    expect(list.map((l: any) => [l.id, l.status, l.outstanding]).sort()).toEqual([[advance, 'ACTIVE', 3000], [loan, 'ACTIVE', 4000]].sort());

    // Published: now it shows as paid.
    await send(acct, 'post', `/payroll/${M}/process`).expect(200);
    const after = (await request(app).get(`/api/v1/me/loans/${advance}`).set(auth).expect(200)).body;
    expect(after).toMatchObject({ status: 'CLOSED', outstanding: 0, repayments: [expect.objectContaining({ month: M, amount: 3000 })] });
    expect(after.steps.map((s: any) => s.action)).toContain('CLOSED');
    expect((await request(app).get(`/api/v1/me/loans/${loan}`).set(auth).expect(200)).body).toMatchObject({ outstanding: 2000, nextInstalment: { instalmentNo: 2 } });
  });
});
