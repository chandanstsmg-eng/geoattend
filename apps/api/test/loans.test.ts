/**
 * Advances and loans (migration 038, modules/loans): the approval chain with every level, skipped levels, rejection at
 * each level, who sees and acts on what, EMI terms, payslip deduction lines in approved months, deferral when net pay is
 * too low, reopening a month, the accountant's controls, the employee's own view and company isolation.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q, withOrg } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { calculatePay, STATUTORY_OFF } from '../src/modules/payroll/calc.js';
import { payslipLines, registerRow } from '../src/modules/payroll/payroll.service.js';
import { emiFor } from '../src/modules/loans/schedule.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, WP } from './helpers.js';

type Agent = Awaited<ReturnType<typeof adminAgent>> & { id: string };
let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Agent;
let sup1: Agent; // supervisor of the site-1 team
let sup2: Agent; // another supervisor at site 1, not their supervisor
let man1: Agent; // manager of site 1
let man2: Agent; // manager of site 2
let acct: Agent;
let site2: string;
let site3: string; // nobody manages it

async function admin(access: string, sites: string[]): Promise<Agent> {
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id, email`, [`${access.toLowerCase()}-${crypto.randomUUID()}@loans.test`, await hashPassword(PASSWORD), `${access} ${sites.length}`, DEFAULT_ORG_ID]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
  return { ...(await adminAgent(app, u.email)), id: u.id };
}
async function site(name: string) {
  return (await one(`INSERT INTO workplaces (name, latitude, longitude, radius_m, timezone, org_id) VALUES ($1, $2, $3, 30, 'UTC', $4) RETURNING id`, [name, WP.lat + Math.random() / 10, WP.lng, DEFAULT_ORG_ID])).id as string;
}

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = { ...(await adminAgent(app)), id: base.adminId };
  site2 = await site('Site two');
  site3 = await site('Site three');
  sup1 = await admin('SUPERVISOR', [base.workplaceId]);
  sup2 = await admin('SUPERVISOR', [base.workplaceId]);
  man1 = await admin('MANAGER', [base.workplaceId]);
  man2 = await admin('MANAGER', [site2]);
  acct = await admin('ACCOUNTANT', []);
});
afterAll(async () => {
  await db.drop();
});

const send = (a: Agent, method: string, path: string, body?: object) => {
  const r = (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};
async function worker(opts: { site?: string; supervisor?: string } = {}) {
  const e = await createEmployee({ workplaceId: opts.site ?? base.workplaceId, supervisorId: opts.supervisor });
  return { ...e, token: await mobileLogin(app, e.email) };
}
type Worker = Awaited<ReturnType<typeof worker>>;
const ask = (w: Worker, body: object) => request(app).post('/api/v1/me/loans').set({ Authorization: `Bearer ${w.token}` }).send(body);
const mine = (w: Worker, path = '') => request(app).get(`/api/v1/me/loans${path}`).set({ Authorization: `Bearer ${w.token}` });
const nextMonthOfToday = () => DateTime.utc().plus({ months: 1 }).toFormat('yyyy-MM');
const notes = (loanId: string, type: string) => q(`SELECT recipient_id, audience FROM notifications WHERE type = $2 AND data->>'loanId' = $1 ORDER BY created_at, recipient_id`, [loanId, type]);

describe('the approval chain', () => {
  it('goes supervisor → manager → accountant, each seeing only their step; the accountant sets the terms', async () => {
    const w = await worker({ supervisor: sup1.id });
    const created = await ask(w, { type: 'LOAN', amount: 50000, instalments: 10, reason: 'Sister wedding' }).expect(201);
    const id = created.body.id;
    expect(created.body).toMatchObject({ type: 'LOAN', status: 'PENDING', stage: 'SUPERVISOR', amount: 50000, requestedAmount: 50000, instalments: 10, emi: null, schedule: [] });
    expect(created.body.requestedBy).toMatchObject({ id: w.id, role: 'EMPLOYEE' });
    expect((await notes(id, 'LOAN_REQUESTED')).map((n) => n.recipient_id)).toEqual([sup1.id]);

    // The supervisor's bell has it; another supervisor at the same site neither sees nor can act on it.
    expect((await send(sup1, 'get', '/notifications').expect(200)).body.items.some((n: any) => n.data?.loanId === id)).toBe(true);
    expect((await send(sup2, 'get', '/notifications').expect(200)).body.items.some((n: any) => n.data?.loanId === id)).toBe(false);
    expect((await send(owner, 'get', '/notifications').expect(200)).body.items.some((n: any) => n.data?.loanId === id)).toBe(false);
    await send(sup2, 'get', `/loans/${id}`).expect(404);
    await send(sup2, 'post', `/loans/${id}/approve`).expect(404);
    expect((await send(sup2, 'get', '/loans').expect(200)).body.items.map((l: any) => l.id)).not.toContain(id);
    // The manager (their site) and the accountant (the company) see it at every stage, but act only at their own step.
    expect((await send(man1, 'get', `/loans/${id}`).expect(200)).body).toMatchObject({ stage: 'SUPERVISOR', canAct: false });
    expect((await send(acct, 'get', `/loans/${id}`).expect(200)).body.canAct).toBe(false);
    expect((await send(man1, 'post', `/loans/${id}/approve`).expect(403)).body.error.code).toBe('NOT_YOUR_STEP');
    expect((await send(acct, 'post', `/loans/${id}/reject`, { reason: 'Too early' }).expect(403)).body.error.code).toBe('NOT_YOUR_STEP');
    expect((await send(acct, 'get', '/loans').expect(200)).body.items.map((l: any) => l.id)).toContain(id);
    expect((await send(man1, 'get', '/loans').expect(200)).body.items.map((l: any) => l.id)).toContain(id);
    expect((await send(acct, 'get', '/loans?atMyStep=true').expect(200)).body.items.map((l: any) => l.id)).not.toContain(id);
    expect((await send(man1, 'get', '/loans?atMyStep=true').expect(200)).body.items.map((l: any) => l.id)).not.toContain(id);
    expect((await send(owner, 'get', '/loans?atMyStep=true').expect(200)).body.items.map((l: any) => l.id)).toContain(id);
    expect((await send(man2, 'get', '/loans').expect(200)).body.items.map((l: any) => l.id)).not.toContain(id);

    const atStep = (await send(sup1, 'get', '/loans?atMyStep=true').expect(200)).body;
    expect(atStep.items.map((l: any) => l.id)).toEqual([id]);
    expect(atStep.items[0].canAct).toBe(true);
    // Terms are the accountant's; amounts only go down.
    expect((await send(sup1, 'post', `/loans/${id}/approve`, { annualRate: 10 }).expect(400)).body.error.code).toBe('TERMS_AT_FINAL_STEP');
    expect((await send(sup1, 'post', `/loans/${id}/approve`, { amount: 60000 }).expect(400)).body.error.code).toBe('AMOUNT_NOT_LOWER');
    expect((await send(sup1, 'post', `/loans/${id}/approve`, { instalments: 12 }).expect(400)).body.error.code).toBe('INSTALMENTS_NOT_LOWER');
    const s1 = (await send(sup1, 'post', `/loans/${id}/approve`, { amount: 40000, comment: 'Lowered, he earns 20k' }).expect(200)).body;
    expect(s1).toMatchObject({ status: 'PENDING', stage: 'MANAGER', amount: 40000, requestedAmount: 50000, canAct: false });
    // Still visible to the supervisor (they acted on it), but no longer theirs to act on.
    expect((await send(sup1, 'post', `/loans/${id}/approve`).expect(403)).body.error.code).toBe('NOT_YOUR_STEP');
    expect((await notes(id, 'LOAN_REQUESTED')).map((n) => n.recipient_id)).toEqual(expect.arrayContaining([sup1.id, man1.id]));
    expect((await notes(id, 'LOAN_REQUESTED')).map((n) => n.recipient_id)).not.toContain(man2.id);

    await send(man2, 'get', `/loans/${id}`).expect(404); // another site's manager
    await send(man2, 'post', `/loans/${id}/approve`).expect(404);
    expect((await send(man1, 'post', `/loans/${id}/approve`, { instalments: 8 }).expect(200)).body).toMatchObject({ stage: 'ACCOUNTANT', instalments: 8 });
    expect((await notes(id, 'LOAN_REQUESTED')).filter((n) => n.recipient_id === acct.id)).toHaveLength(1);

    const first = nextMonthOfToday();
    const done = (await send(acct, 'post', `/loans/${id}/approve`, { annualRate: 12, comment: 'OK' }).expect(200)).body;
    expect(done).toMatchObject({ status: 'ACTIVE', stage: null, amount: 40000, instalments: 8, annualRate: 12, emi: emiFor(40000, 12, 8), firstDeductionMonth: first, outstanding: 40000 });
    expect(done.disbursedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(done.approvedBy).toEqual({ id: acct.id, fullName: expect.any(String) });
    expect(done.nextInstalment).toEqual({ month: first, instalmentNo: 1, instalments: 8, amount: emiFor(40000, 12, 8) });
    expect(done.schedule).toHaveLength(8);
    expect(done.schedule[0]).toMatchObject({ instalmentNo: 1, month: first, status: 'DUE', openingBalance: 40000, interest: 400 });
    expect(done.steps.map((s: any) => [s.action, s.stage, s.actor?.id])).toEqual([
      ['REQUESTED', null, w.id], ['APPROVED', 'SUPERVISOR', sup1.id], ['APPROVED', 'MANAGER', man1.id], ['APPROVED', 'ACCOUNTANT', acct.id],
    ]);
    expect(done.steps[1]).toMatchObject({ amount: 40000, comment: 'Lowered, he earns 20k' });
    // The worker on the phone, and both earlier approvers, hear the decision.
    const decided = await notes(id, 'LOAN_DECIDED');
    expect(decided.filter((n) => n.audience === 'EMPLOYEE')).toHaveLength(1);
    expect(decided.filter((n) => n.audience === 'ADMIN').map((n) => n.recipient_id).sort()).toEqual([sup1.id, man1.id].sort());
    expect((await send(acct, 'post', `/loans/${id}/approve`).expect(409)).body.error.code).toBe('LOAN_NOT_PENDING');
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE resource_id = $1 AND action LIKE 'loan.%'`, [id])).toEqual({ n: 4 });
    // The employee sees it, with names and comments on the steps.
    const own = (await mine(w, `/${id}`).expect(200)).body;
    expect(own).toMatchObject({ status: 'ACTIVE', emi: emiFor(40000, 12, 8), canAct: false });
    expect(own.steps).toHaveLength(4);
  });

  it('skips a level with nobody, and ends with the owner when there is no accountant', async () => {
    // No supervisor; site 2 has a manager.
    const a = await worker({ site: site2 });
    const ra = (await ask(a, { type: 'ADVANCE', amount: 3000, instalments: 1, reason: 'Medical bills' }).expect(201)).body;
    expect(ra.stage).toBe('MANAGER');
    expect(ra.steps.map((s: any) => [s.action, s.stage])).toEqual([['REQUESTED', null], ['SKIPPED', 'SUPERVISOR']]);
    // Neither supervisor nor manager at site 3.
    const b = await worker({ site: site3 });
    const rb = (await ask(b, { type: 'LOAN', amount: 10000, instalments: 5, reason: 'Two-wheeler' }).expect(201)).body;
    expect(rb.stage).toBe('ACCOUNTANT');
    expect(rb.steps.filter((s: any) => s.action === 'SKIPPED').map((s: any) => s.stage)).toEqual(['SUPERVISOR', 'MANAGER']);
    // No accountant either: the owner's step, which is final.
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [acct.id]);
    try {
      const rc = (await ask(b, { type: 'LOAN', amount: 8000, instalments: 4, reason: 'School fees' }).expect(201)).body;
      expect(rc.stage).toBe('OWNER');
      expect((await notes(rc.id, 'LOAN_REQUESTED')).map((n) => n.recipient_id)).toEqual([owner.id]);
      const ok = (await send(owner, 'post', `/loans/${rc.id}/approve`, { annualRate: 0 }).expect(200)).body;
      expect(ok).toMatchObject({ status: 'ACTIVE', emi: 2000 });
    } finally {
      await q(`UPDATE users SET is_active = true WHERE id = $1`, [acct.id]);
    }
    // An advance carries no interest.
    expect((await send(man2, 'post', `/loans/${ra.id}/approve`).expect(200)).body.stage).toBe('ACCOUNTANT');
    expect((await send(acct, 'post', `/loans/${ra.id}/approve`, { annualRate: 5 }).expect(400)).body.error.code).toBe('ADVANCE_NO_INTEREST');
    expect((await send(acct, 'post', `/loans/${ra.id}/approve`).expect(200)).body).toMatchObject({ annualRate: 0, emi: 3000 });
  });

  it('owners may act at any step', async () => {
    const w = await worker({ supervisor: sup1.id });
    const r = (await ask(w, { type: 'LOAN', amount: 6000, instalments: 3, reason: 'Rent deposit' }).expect(201)).body;
    expect((await send(owner, 'post', `/loans/${r.id}/approve`).expect(200)).body.stage).toBe('MANAGER');
    expect((await send(owner, 'post', `/loans/${r.id}/approve`).expect(200)).body.stage).toBe('ACCOUNTANT');
    expect((await send(owner, 'post', `/loans/${r.id}/approve`, { firstDeductionMonth: '2001-01' }).expect(400)).body.error.code).toBe('MONTH_IN_PAST');
    expect((await send(owner, 'post', `/loans/${r.id}/approve`).expect(200)).body.status).toBe('ACTIVE');
  });

  it('a rejection at any level ends it and goes back down to the worker and earlier approvers', async () => {
    const w = await worker({ supervisor: sup1.id });
    const reqs = await Promise.all([1, 2, 3].map(async (i) => (await ask(w, { type: 'ADVANCE', amount: 1000 * i, instalments: 1, reason: `Reason ${i}` }).expect(201)).body.id as string));
    expect((await send(sup1, 'post', `/loans/${reqs[0]}/reject`, {}).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    const r1 = (await send(sup1, 'post', `/loans/${reqs[0]}/reject`, { reason: 'Already has one' }).expect(200)).body;
    expect(r1).toMatchObject({ status: 'REJECTED', stage: null, rejection: { reason: 'Already has one', stage: 'SUPERVISOR', by: { id: sup1.id } } });
    expect((await notes(reqs[0]!, 'LOAN_DECIDED')).map((n) => n.audience)).toEqual(['EMPLOYEE']);

    await send(sup1, 'post', `/loans/${reqs[1]}/approve`).expect(200);
    const r2 = (await send(man1, 'post', `/loans/${reqs[1]}/reject`, { reason: 'Budget closed' }).expect(200)).body;
    expect(r2.rejection.stage).toBe('MANAGER');
    expect((await notes(reqs[1]!, 'LOAN_DECIDED')).map((n) => n.recipient_id ?? 'employee').sort()).toEqual([sup1.id, 'employee'].sort());

    await send(sup1, 'post', `/loans/${reqs[2]}/approve`).expect(200);
    await send(man1, 'post', `/loans/${reqs[2]}/approve`).expect(200);
    const r3 = (await send(acct, 'post', `/loans/${reqs[2]}/reject`, { reason: 'Probation period' }).expect(200)).body;
    expect(r3.rejection.stage).toBe('ACCOUNTANT');
    expect((await notes(reqs[2]!, 'LOAN_DECIDED')).map((n) => n.recipient_id ?? 'employee').sort()).toEqual([sup1.id, man1.id, 'employee'].sort());
    expect((await send(acct, 'post', `/loans/${reqs[2]}/approve`).expect(409)).body.error.code).toBe('LOAN_NOT_PENDING');
    // Filters: status (one or several), type, employee.
    const rejected = (await send(acct, 'get', `/loans?status=REJECTED&employeeId=${w.id}`).expect(200)).body;
    expect(rejected.total).toBe(3);
    expect((await send(owner, 'get', `/loans?status=rejected,active&type=LOAN&employeeId=${w.id}`).expect(200)).body.items).toEqual([]);
    expect((await send(owner, 'get', '/loans?status=NOPE').expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    // The employee sees why.
    const list = (await mine(w).expect(200)).body.items;
    expect(list.filter((l: any) => l.status === 'REJECTED').map((l: any) => l.rejection.reason).sort()).toEqual(['Already has one', 'Budget closed', 'Probation period']);
  });

  it('administrators raise requests for their own scope, starting above their own step', async () => {
    const w = await worker({ supervisor: sup1.id });
    const bySup = (await send(sup1, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 2000, instalments: 2, reason: 'Asked at the gate' }).expect(201)).body;
    expect(bySup).toMatchObject({ stage: 'MANAGER', requestedBy: { id: sup1.id, role: 'SUPERVISOR' } });
    await send(sup2, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 2000, instalments: 1, reason: 'Not my team' }).expect(404);
    await send(man2, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 2000, instalments: 1, reason: 'Not my site' }).expect(404);
    expect((await send(man1, 'post', '/loans', { employeeId: w.id, type: 'LOAN', amount: 9000, instalments: 3, reason: 'Phone repair' }).expect(201)).body.stage).toBe('ACCOUNTANT');
    // Nobody approves a request they raised: an accountant's goes to the owner (loans-review.test.ts).
    expect((await send(acct, 'post', '/loans', { employeeId: w.id, type: 'LOAN', amount: 9000, instalments: 3, reason: 'Phone repair' }).expect(201)).body.stage).toBe('OWNER');
    expect((await send(owner, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 1000, instalments: 4, reason: 'Too many' }).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    expect((await ask(w, { type: 'LOAN', amount: 1000, instalments: 61, reason: 'Too long' }).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('EMI preview', () => {
  it('returns the EMI and schedule without saving anything', async () => {
    const before = await one(`SELECT count(*)::int AS n FROM loans`);
    const p = (await send(acct, 'post', '/loans/emi-preview', { amount: 100000, annualRate: 12, instalments: 12, firstMonth: '2027-01' }).expect(200)).body;
    expect(p).toMatchObject({ amount: 100000, annualRate: 12, instalments: 12, emi: 8884.88, totalInterest: 6618.53, totalPayable: 106618.53 });
    expect(p.schedule).toHaveLength(12);
    expect(p.schedule[11]).toMatchObject({ month: '2027-12', emi: 8884.85, closingBalance: 0 });
    const w = await worker();
    const z = (await request(app).post('/api/v1/me/loans/emi-preview').set({ Authorization: `Bearer ${w.token}` }).send({ amount: 10000, instalments: 3 }).expect(200)).body;
    expect(z.schedule.map((r: any) => r.emi)).toEqual([3333.33, 3333.33, 3333.34]);
    expect(await one(`SELECT count(*)::int AS n FROM loans`)).toEqual(before);
  });
});

describe('payslip deductions', () => {
  const m = (k: number) => DateTime.utc().startOf('month').minus({ months: k }).toFormat('yyyy-MM');
  const M1 = m(4);
  const M2 = m(3);
  const M3 = m(2);
  let loanW: Worker;
  let lowW: Worker;
  let loanId: string;
  let advanceId: string;
  const live = async (month: string, empId: string) => (await send(owner, 'get', `/payroll/${month}`).expect(200)).body.rows.find((r: any) => r.employee.id === empId);
  const closeDays = (month: string) =>
    q(`INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`, [DEFAULT_ORG_ID, base.adminId, `${month}-01`]);
  /** The payroll approval workflow (the company has an accountant): the accountant sends the month, the owner approves, the accountant processes. */
  async function approveMonth(month: string) {
    await send(acct, 'post', `/payroll/${month}/request-approval`).expect(201);
    await send(owner, 'post', `/payroll/${month}/approve`).expect(200);
    await send(acct, 'post', `/payroll/${month}/process`).expect(200);
  }
  /** Approved through the chain; the first deduction month is then moved into the past, which the API does not allow, so past months can be approved here. */
  async function approvedLoan(w: Worker, body: object, firstMonth: string) {
    const r = (await ask(w, body).expect(201)).body;
    let stage = r.stage;
    while (stage) stage = (await send(owner, 'post', `/loans/${r.id}/approve`, stage === 'ACCOUNTANT' && (body as any).type === 'LOAN' ? { annualRate: 12 } : {}).expect(200)).body.stage;
    await q(`UPDATE loans SET first_deduction_month = $2 WHERE id = $1`, [r.id, firstMonth]);
    return r.id as string;
  }

  beforeAll(async () => {
    loanW = await worker({ supervisor: sup1.id });
    lowW = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${loanW.id}`, { payType: 'MONTHLY', amount: 30000 }).expect(200);
    await send(acct, 'put', `/payroll/pay/${lowW.id}`, { payType: 'MONTHLY', amount: 5000 }).expect(200);
    loanId = await approvedLoan(loanW, { type: 'LOAN', amount: 100000, instalments: 12, reason: 'House repair' }, M1);
    advanceId = await approvedLoan(lowW, { type: 'ADVANCE', amount: 9000, instalments: 1, reason: 'Hospital' }, M1);
    for (const month of [M1, M2, M3]) await closeDays(month);
  });

  it('a live month shows each instalment under Deductions, after statutory, inside total deductions', async () => {
    const row = await live(M1, loanW.id);
    expect(row.lines.loans).toEqual([{ loanId, type: 'LOAN', label: 'Loan EMI 1/12', instalmentNo: 1, instalments: 12, principal: 7884.88, interest: 1000, amount: 8884.88, deferred: 0 }]);
    expect(row.lines.deductions).toEqual([]); // existing lines unchanged
    expect(row.lines.totalDeductions).toBe(8884.88);
    expect(row.lines.netPay).toBe(Math.round(30000 - 8884.88));
    expect(row.result.carryForward).toBe(0);
    // Not yet: a month before the first deduction month.
    expect((await live(m(5), loanW.id)).lines.loans).toBeUndefined();
  });

  it('when net pay cannot cover it, collects what there is and defers the rest (never negative, never carried forward)', async () => {
    const row = await live(M1, lowW.id);
    expect(row.lines.loans).toEqual([{ loanId: advanceId, type: 'ADVANCE', label: 'Salary advance 1/1', instalmentNo: 1, instalments: 1, principal: 5000, interest: 0, amount: 5000, deferred: 4000 }]);
    expect(row.lines.netPay).toBe(0);
    expect(row.result.carryForward).toBe(0);
    // A manual deduction still comes after it and is carried forward as before.
    const adj = (await send(acct, 'post', '/payroll/adjustments', { employeeId: lowW.id, month: M1, kind: 'DEDUCTION', amount: 700, note: 'Uniform' }).expect(201)).body;
    const withManual = await live(M1, lowW.id);
    expect(withManual.lines.loans[0].amount).toBe(5000);
    expect(withManual.result.carryForward).toBe(700);
    await send(acct, 'delete', `/payroll/adjustments/${adj.id}`).expect(204);
  });

  it('approving the month consumes the instalments; the register, payslip, files and next month follow', async () => {
    await approveMonth(M1);
    const detail = (await send(acct, 'get', `/loans/${loanId}`).expect(200)).body;
    expect(detail.repayments).toEqual([expect.objectContaining({ source: 'PAYROLL', month: M1, instalmentNo: 1, due: 8884.88, amount: 8884.88, principal: 7884.88, interest: 1000, deferred: 0 })]);
    expect(detail.schedule[0]).toMatchObject({ month: M1, status: 'PAID', paid: 8884.88, closingBalance: 92115.12 });
    expect(detail.schedule[1]).toMatchObject({ month: M2, status: 'DUE', instalmentNo: 2 });
    expect(detail.outstanding).toBe(92115.12);
    expect(detail.nextInstalment).toMatchObject({ month: M2, instalmentNo: 2 });

    const reg = (await send(acct, 'get', `/payroll/${M1}/register`).expect(200)).body;
    const regRow = reg.rows.find((r: any) => r.employeeId === loanW.id);
    expect(regRow.loans).toBe(8884.88);
    expect(regRow.deductions.total).toBe(8884.88);
    expect(reg.totals.loans).toBe(8884.88 + 5000);
    const csv = (await send(acct, 'get', `/payroll/${M1}/salary.csv`).expect(200)).text;
    expect(csv.split(/\r?\n/)[0]).toMatch(/,Loan EMI$/);
    await send(acct, 'get', `/payroll/${M1}/register?format=xlsx`).expect(200);

    const slip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND r.superseded_at IS NULL AND p.month = $2`, [loanW.id, M1]);
    const adminSlip = (await send(acct, 'get', `/payroll/payslips/${slip.id}`).expect(200)).body;
    expect(adminSlip.lines.loans[0]).toMatchObject({ label: 'Loan EMI 1/12', amount: 8884.88 });
    const own = (await request(app).get(`/api/v1/me/payslips/${slip.id}`).set({ Authorization: `Bearer ${loanW.token}` }).expect(200)).body;
    expect(own.lines.loans[0].label).toBe('Loan EMI 1/12');
    // The payslip PDF (report template) prints each instalment with its split; the YTD statement has a Loan EMI column;
    // the register file has one too (it is non-zero this month).
    const written: string[] = [];
    const original = PDFDocument.prototype.text;
    const spy = vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (this: any, ...args: any[]) {
      if (typeof args[0] === 'string') written.push(args[0]);
      return (original as any).apply(this, args);
    });
    try {
      const pdf = await send(acct, 'get', `/payroll/payslips/${slip.id}?format=pdf`).expect(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(written).toContain('Loan EMI 1/12');
      expect(written.some((t) => t.includes('3/12 (') || t.includes('1/12 (1/12)'))).toBe(false);
      expect(written).toContain('principal ₹7,884.88 · interest ₹1,000');
      expect(written).toContain('₹8,884.88');
      written.length = 0;
      const own = await request(app).get(`/api/v1/me/payslips/${slip.id}?format=pdf`).set({ Authorization: `Bearer ${loanW.token}` }).expect(200);
      expect(own.headers['content-type']).toBe('application/pdf');
      expect(written).toContain('Loan EMI 1/12');
      // The advance: 5,000 collected, 4,000 deferred.
      const advSlip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND r.superseded_at IS NULL AND p.month = $2`, [lowW.id, M1]);
      written.length = 0;
      await send(acct, 'get', `/payroll/payslips/${advSlip.id}?format=pdf`).expect(200);
      expect(written).toContain('Salary advance 1/1');
      expect(written).toContain('₹4,000 deferred to a later month');
    } finally {
      spy.mockRestore();
    }
    const fy = Number(M1.slice(5)) >= 4 ? Number(M1.slice(0, 4)) : Number(M1.slice(0, 4)) - 1;
    const ytd = (await send(acct, 'get', `/payroll/reports/ytd?fy=${fy}-${String((fy + 1) % 100).padStart(2, '0')}&employeeId=${loanW.id}`).expect(200)).body;
    expect(ytd.columns.deductions.map((c: any) => c.code)).toContain('LOAN_EMI');
    expect(ytd.columns.deductions.find((c: any) => c.code === 'LOAN_EMI').label).toBe('Loan EMI');
    expect(ytd.employees[0].months.find((x: any) => x.month === M1).deductions.LOAN_EMI).toBe(8884.88);
    const regXlsx = await send(acct, 'get', `/payroll/${M1}/register?format=xlsx`).buffer(true).parse((res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(regXlsx.body as any);
    const cells: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => cells.push(String(c.value ?? '')))));
    expect(cells).toContain('Loan EMI');

    // The advance: 4,000 deferred, now its second (added) instalment.
    expect((await live(M2, lowW.id)).lines.loans).toEqual([expect.objectContaining({ label: 'Salary advance 2/2', amount: 4000, deferred: 0 })]);
    expect((await live(M2, loanW.id)).lines.loans[0]).toMatchObject({ label: 'Loan EMI 2/12', interest: 921.15, amount: 8884.88 });
  });

  it('an instalment that pays off the loan closes it; reopening the month restores it', async () => {
    await approveMonth(M2);
    expect((await send(acct, 'get', `/loans/${advanceId}`).expect(200)).body).toMatchObject({ status: 'CLOSED', closeReason: 'REPAID', outstanding: 0 });
    await send(owner, 'post', `/payroll/${M2}/reopen`, { reason: 'Attendance correction' }).expect(200);
    const adv = (await send(acct, 'get', `/loans/${advanceId}`).expect(200)).body;
    expect(adv).toMatchObject({ status: 'ACTIVE', outstanding: 4000 });
    expect(adv.steps.map((s: any) => s.action)).toContain('REOPENED');
    expect(adv.repayments.map((r: any) => r.month)).toEqual([M1]);
    const loan = (await send(acct, 'get', `/loans/${loanId}`).expect(200)).body;
    expect(loan.outstanding).toBe(92115.12);
    expect(loan.nextInstalment).toMatchObject({ month: M2, instalmentNo: 2 });
    // Reopening M1 too: as if nothing was collected.
    await send(owner, 'post', `/payroll/${M1}/reopen`, { reason: 'Recheck the advance' }).expect(200);
    expect((await live(M1, loanW.id)).lines.loans[0].label).toBe('Loan EMI 1/12');
    expect((await send(acct, 'get', `/loans/${loanId}`).expect(200)).body.outstanding).toBe(100000);
    await approveMonth(M1);
    await approveMonth(M2);
    expect((await send(acct, 'get', `/loans/${loanId}`).expect(200)).body.repayments.map((r: any) => [r.month, r.instalmentNo])).toEqual([[M1, 1], [M2, 2]]);
    expect((await send(acct, 'get', `/loans/${advanceId}`).expect(200)).body.status).toBe('CLOSED');
  });

  it('the accountant skips a month, records a lump sum and closes early; supervisors may not', async () => {
    expect((await send(sup1, 'post', `/loans/${loanId}/skip`, { month: M3, reason: 'Festival month' }).expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect((await send(acct, 'post', `/loans/${loanId}/skip`, { month: M2, reason: 'Too late' }).expect(409)).body.error.code).toBe('MONTH_LOCKED');
    const skipped = (await send(acct, 'post', `/loans/${loanId}/skip`, { month: M3, reason: 'Festival month' }).expect(200)).body;
    expect(skipped.skippedMonths).toEqual([expect.objectContaining({ month: M3, reason: 'Festival month' })]);
    expect(skipped.schedule.find((r: any) => r.month === M3)).toMatchObject({ status: 'SKIPPED', emi: 0 });
    expect((await live(M3, loanW.id)).lines.loans).toBeUndefined();
    await send(acct, 'post', `/loans/${loanId}/unskip`, { month: M3 }).expect(200);
    expect((await live(M3, loanW.id)).lines.loans[0].label).toBe('Loan EMI 3/12');

    const before = (await send(acct, 'get', `/loans/${loanId}`).expect(200)).body.outstanding;
    expect((await send(acct, 'post', `/loans/${loanId}/repayment`, { amount: before + 1 }).expect(400)).body.error.code).toBe('MORE_THAN_OUTSTANDING');
    const lump = (await send(acct, 'post', `/loans/${loanId}/repayment`, { amount: 50000, note: 'Bonus from home' }).expect(200)).body;
    expect(lump.outstanding).toBe(Math.round((before - 50000) * 100) / 100);
    expect(lump.schedule.filter((r: any) => r.status === 'DUE').length).toBeLessThan(10); // shorter, same EMI
    expect(lump.emi).toBe(8884.88);
    const closed = (await send(acct, 'post', `/loans/${loanId}/close`, { reason: 'Leaving the company', amount: 1000 }).expect(200)).body;
    expect(closed).toMatchObject({ status: 'CLOSED', closeReason: 'Leaving the company', writtenOff: Math.round((lump.outstanding - 1000) * 100) / 100, outstanding: 0 });
    expect((await live(M3, loanW.id)).lines.loans).toBeUndefined();
    expect((await send(acct, 'post', `/loans/${advanceId}/cancel`, { reason: 'Mistake' }).expect(409)).body.error.code).toBe('LOAN_CLOSED');
  });

  it('cancels only before anything was collected', async () => {
    const w = await worker({ supervisor: sup1.id });
    const id = await approvedLoan(w, { type: 'LOAN', amount: 5000, instalments: 5, reason: 'Fan and cooler' }, M3);
    const c = (await send(acct, 'post', `/loans/${id}/cancel`, { reason: 'Paid by the contractor' }).expect(200)).body;
    expect(c).toMatchObject({ status: 'CANCELLED', cancelReason: 'Paid by the contractor' });
    const w2 = await worker({ supervisor: sup1.id });
    await send(acct, 'put', `/payroll/pay/${w2.id}`, { payType: 'MONTHLY', amount: 20000 }).expect(200);
    const id2 = await approvedLoan(w2, { type: 'ADVANCE', amount: 1500, instalments: 3, reason: 'Travel home' }, M3);
    await q(`INSERT INTO loan_repayments (org_id, loan_id, source, paid_on, amount, principal, created_by) VALUES ($1, $2, 'MANUAL', '2026-01-01', 100, 100, $3)`, [DEFAULT_ORG_ID, id2, acct.id]);
    expect((await send(acct, 'post', `/loans/${id2}/cancel`, { reason: 'Changed mind' }).expect(409)).body.error.code).toBe('LOAN_HAS_REPAYMENTS');
  });

  it('the calculation: statutory first and capped, then loans, then manual deductions', () => {
    const pay = { payType: 'MONTHLY' as const, amount: 10000, otMultiplier: 1, hoursPerDay: 8 };
    const month = { daysInMonth: 30, scheduled: 0, present: 0, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 0, workedMinutes: 0, overtimeMinutes: 0 };
    const loans = [
      { loanId: 'a', type: 'LOAN' as const, instalmentNo: 1, instalments: 2, principal: 5000, interest: 100, amount: 5100 },
      { loanId: 'b', type: 'ADVANCE' as const, instalmentNo: 1, instalments: 1, principal: 4000, interest: 0, amount: 4000 },
    ];
    const r = calculatePay(pay, month, { advance: 2000, bonus: 0, allowance: 0, deduction: 0, loans }, { ...STATUTORY_OFF, ptEnabled: true, ptMonthlyAmount: 1500 });
    expect(r.professionalTax).toBe(1500);
    expect(r.loans!.map((l) => [l.amount, l.deferred])).toEqual([[5100, 0], [3400, 600]]);
    expect(r.loanRecovery).toBe(8500);
    expect(r.net).toBe(0);
    expect(r.carryForward).toBe(2000); // the manual advance, not the loans
    expect(r.deductions).toBe(1500 + 8500 + 2000);
    const d = { employee: { id: 'e', fullName: 'E' }, pay, attendance: month, adjustments: [], result: r };
    expect(registerRow(d, 'DRAFT').loans).toBe(8500);
    const lines = payslipLines(d)!;
    expect(lines.loans!.map((l) => l.label)).toEqual(['Loan EMI 1/2', 'Salary advance 1/1']);
    expect(lines.totalDeductions).toBe(12000);
    // Without loans nothing changes: no keys.
    const plain = calculatePay(pay, month, { advance: 0, bonus: 0, allowance: 0, deduction: 0 });
    expect('loans' in plain).toBe(false);
    expect(payslipLines({ ...d, result: plain })!.loans).toBeUndefined();
    expect('loans' in registerRow({ ...d, result: plain }, 'DRAFT')).toBe(false);
  });
});

describe("the employee's own", () => {
  it('sees only their own requests and can withdraw one still pending', async () => {
    const a = await worker({ supervisor: sup1.id });
    const b = await worker({ supervisor: sup1.id });
    const ra = (await ask(a, { type: 'ADVANCE', amount: 1200, instalments: 1, reason: 'Bus pass' }).expect(201)).body;
    const rb = (await ask(b, { type: 'ADVANCE', amount: 1300, instalments: 1, reason: 'Gas cylinder' }).expect(201)).body;
    expect((await mine(a).expect(200)).body.items.map((l: any) => l.id)).toEqual([ra.id]);
    await mine(a, `/${rb.id}`).expect(404);
    await request(app).post(`/api/v1/me/loans/${rb.id}/withdraw`).set({ Authorization: `Bearer ${a.token}` }).expect(404);
    const w = (await request(app).post(`/api/v1/me/loans/${ra.id}/withdraw`).set({ Authorization: `Bearer ${a.token}` }).expect(200)).body;
    expect(w.status).toBe('WITHDRAWN');
    expect((await request(app).post(`/api/v1/me/loans/${ra.id}/withdraw`).set({ Authorization: `Bearer ${a.token}` }).expect(409)).body.error.code).toBe('LOAN_NOT_PENDING');
    expect((await send(sup1, 'get', `/loans/${ra.id}`).expect(200)).body).toMatchObject({ status: 'WITHDRAWN', canAct: false }); // their team, any stage
    expect((await send(owner, 'post', `/loans/${ra.id}/approve`).expect(409)).body.error.code).toBe('LOAN_NOT_PENDING');
  });
});

describe('company isolation', () => {
  it("another company neither sees nor touches a loan, through the API or the database", async () => {
    const w = await worker({ supervisor: sup1.id });
    const r = (await ask(w, { type: 'LOAN', amount: 4000, instalments: 2, reason: 'Isolation check' }).expect(201)).body;
    const agent = request.agent(app);
    const signup = await agent.post('/api/v1/auth/signup').send({ companyName: 'Other Co', fullName: 'Other Owner', email: `o-${crypto.randomUUID()}@other.test`, password: PASSWORD }).expect(201);
    const other = { agent, csrf: signup.body.csrfToken, id: '' };
    const orgB = (await agent.get('/api/v1/auth/me').expect(200)).body.organization.id;
    await send(other, 'get', `/loans/${r.id}`).expect(404);
    await send(other, 'post', `/loans/${r.id}/approve`).expect(404);
    await send(other, 'post', '/loans', { employeeId: w.id, type: 'ADVANCE', amount: 100, instalments: 1, reason: 'Foreign' }).expect(404);
    expect((await send(other, 'get', '/loans').expect(200)).body.items).toEqual([]);
    // The database refuses too, whatever the application asks.
    expect(await withOrg(orgB, () => q(`SELECT id FROM loans`))).toEqual([]);
    expect(await withOrg(orgB, () => q(`SELECT id FROM loan_steps WHERE loan_id = $1`, [r.id]))).toEqual([]);
    await expect(withOrg(orgB, () => q(`INSERT INTO loans (org_id, employee_id, type, requested_amount, requested_instalments, amount, instalments, reason, requested_by, stage) VALUES ($1, $2, 'LOAN', 1, 1, 1, 1, 'x', $2, 'OWNER')`, [orgB, w.id]))).rejects.toThrow();
    await expect(withOrg(orgB, () => q(`INSERT INTO loan_repayments (org_id, loan_id, source, paid_on, amount, principal) VALUES ($1, $2, 'MANUAL', '2026-01-01', 1, 1)`, [orgB, r.id]))).rejects.toThrow();
    expect(await withOrg(orgB, () => q(`UPDATE loans SET amount = 1 WHERE id = $1 RETURNING id`, [r.id]))).toEqual([]);
  });
});
