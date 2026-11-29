/**
 * Database audit (docs/audit/DATABASE_AUDIT_REPORT.md, section "Concurrency"): the same action fired several times at
 * once, through the real HTTP layer, must leave exactly the rows the business rules allow, and must never answer 500.
 *
 *   one session per employee, shift and day; one open session per employee (any shift); one attendance record per
 *   employee, shift and day; a session ended once; a payroll month approved once (one current run, one APPROVED request);
 *   one live loan instalment per loan and month; a leave request decided once; a loan step taken once.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, deviceClock, fakeJpeg, mobileLogin, PASSWORD, reading, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;
let owner: Agent;
let solo: { base: Awaited<ReturnType<typeof seedBase>>; owner: Agent };

const N = 6; // parallel copies of each request
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const send = (a: Agent, method: string, path: string, body?: object) => (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf).send(body ?? {});
const monthAgo = (n: number) => DateTime.utc().startOf('month').minus({ months: n }).toFormat('yyyy-MM');
/** Every answer is a success or a clean refusal: never a server error. */
const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).sort();
const noServerErrors = (rs: { status: number; body?: any }[]) => {
  for (const r of rs) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
};

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  const org = (await one(`INSERT INTO organizations (name) VALUES ('Parallel Traders') RETURNING id`)).id;
  const soloBase = await seedBase(org, `solo-${crypto.randomUUID()}@conc.test`);
  await testSettings(org);
  solo = { base: soloBase, owner: await adminAgent(app, soloBase.adminEmail) };
});
afterAll(async () => {
  await db.drop();
});

async function secondShift() {
  return (await one(
    `INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week, arrival_grace_minutes) VALUES ($1, 'All day B', '00:01', '23:58', 'UTC', '{1,2,3,4,5,6,7}', 240) RETURNING id`,
    [base.workplaceId],
  )).id as string;
}

async function onShift() {
  const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  const token = await mobileLogin(app, emp.email);
  const start = await request(app).post('/api/v1/tracking/sessions').set(bearer(token)).send({ shiftId: base.shiftId, deviceId: 'test-device-001' }).expect(201);
  const sessionId = start.body.session.id as string;
  await request(app).post(`/api/v1/tracking/sessions/${sessionId}/permissions`).set(bearer(token)).send({ foreground: 'granted', background: 'granted', locationServicesEnabled: true }).expect(200);
  const clock = deviceClock();
  const sendReadings = async (...readings: any[]) => (await request(app).post('/api/v1/tracking/locations').set(bearer(token)).send({ sessionId, source: 'BACKGROUND', readings }).expect(200)).body;
  return { emp, token, sessionId, clock, sendReadings };
}

async function ready() {
  const ctx = await onShift();
  await ctx.sendReadings(reading(5, 6, ctx.clock(0)));
  const res = await ctx.sendReadings(reading(4, 6, ctx.clock(11)));
  expect(res.status.session.state).toBe('ATTENDANCE_READY');
  return ctx;
}

async function photo(ctx: Awaited<ReturnType<typeof onShift>>) {
  const key = `idem-${crypto.randomUUID()}`;
  const img = fakeJpeg();
  const intent = await request(app).post('/api/v1/attendance/intents').set(bearer(ctx.token)).send({ sessionId: ctx.sessionId, idempotencyKey: key, contentType: 'image/jpeg', sizeBytes: img.length });
  if (intent.status !== 201) return null;
  const u = new URL(intent.body.upload.url);
  await request(app).put(u.pathname + u.search).set('Content-Type', 'image/jpeg').send(img).expect(201);
  return { photoId: intent.body.photoId as string, key };
}

describe('check-in (session start) fired in parallel', () => {
  it('C1: the same shift started N times at once gives one session, and no server error', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    const token = await mobileLogin(app, emp.email);
    const rs = await Promise.all(Array.from({ length: N }, () => request(app).post('/api/v1/tracking/sessions').set(bearer(token)).send({ shiftId: base.shiftId, deviceId: 'test-device-001' })));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect((await one(`SELECT count(*)::int AS n FROM tracking_sessions WHERE employee_id = $1`, [emp.id])).n).toBe(1);
    // Every successful answer is about that one session.
    const ids = new Set(rs.filter((r) => r.status < 300).map((r) => r.body.session.id));
    expect(ids.size).toBe(1);
  });

  it('C2: two different shifts started at once leave at most one open session for the employee', async () => {
    const shiftB = await secondShift();
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await q('INSERT INTO employee_shift_assignments (employee_id, shift_id) VALUES ($1, $2)', [emp.id, shiftB]);
    const token = await mobileLogin(app, emp.email);
    // Several rounds: the race window is small, so one round could pass by luck.
    for (let round = 0; round < 3; round++) {
      const rs = await Promise.all(
        Array.from({ length: N }, (_, i) => request(app).post('/api/v1/tracking/sessions').set(bearer(token)).send({ shiftId: i % 2 ? shiftB : base.shiftId, deviceId: 'test-device-001' })),
      );
      noServerErrors(rs);
      expect((await one(`SELECT count(*)::int AS n FROM tracking_sessions WHERE employee_id = $1 AND ended_at IS NULL`, [emp.id])).n, `round ${round}: ${statuses(rs)}`).toBe(1);
      const refused = rs.filter((r) => r.status === 409).map((r) => r.body.error.code);
      for (const code of refused) expect(['ANOTHER_SESSION_OPEN', 'CONFLICT']).toContain(code);
      // Next round starts clean: close whatever is open.
      await q(`UPDATE tracking_sessions SET ended_at = now(), state = 'SHIFT_COMPLETED' WHERE employee_id = $1 AND ended_at IS NULL`, [emp.id]);
      await q(`DELETE FROM tracking_sessions s WHERE s.employee_id = $1 AND NOT EXISTS (SELECT 1 FROM attendance_records a WHERE a.session_id = s.id)`, [emp.id]);
    }
  });

  it('C3: the database itself refuses a second open session for an employee (owner login, no API checks)', async () => {
    const shiftB = await secondShift();
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    const ins = (shift: string) =>
      q(`INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state) VALUES ($1, $2, $3, CURRENT_DATE, now(), now() + interval '8 hours', 'SHIFT_START_PENDING')`, [emp.id, shift, base.workplaceId]);
    await ins(base.shiftId);
    await expect(ins(shiftB)).rejects.toMatchObject({ code: '23505' });
    // An ended session does not count: the next one may open.
    await q(`UPDATE tracking_sessions SET ended_at = now() WHERE employee_id = $1`, [emp.id]);
    await ins(shiftB);
  });
});

describe('attendance submission fired in parallel', () => {
  it('C4: N submissions with different photos and keys give one attendance record', async () => {
    const ctx = await ready();
    const photos = [];
    for (let i = 0; i < N; i++) {
      const p = await photo(ctx);
      if (p) photos.push(p);
    }
    expect(photos.length).toBeGreaterThanOrEqual(2);
    const rs = await Promise.all(
      photos.map((p) => request(app).post('/api/v1/attendance').set(bearer(ctx.token)).send({ sessionId: ctx.sessionId, photoId: p.photoId, idempotencyKey: p.key, evidence: reading(3, 5, ctx.clock(1)) })),
    );
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 201 || r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE employee_id = $1`, [ctx.emp.id])).n).toBe(1);
  });

  it('C5: the same submission replayed N times at once (same key) gives one record and the same answer', async () => {
    const ctx = await ready();
    const p = (await photo(ctx))!;
    const body = { sessionId: ctx.sessionId, photoId: p.photoId, idempotencyKey: p.key, evidence: reading(3, 5, ctx.clock(1)) };
    const rs = await Promise.all(Array.from({ length: N }, () => request(app).post('/api/v1/attendance').set(bearer(ctx.token)).send(body)));
    noServerErrors(rs);
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE employee_id = $1`, [ctx.emp.id])).n).toBe(1);
    const ids = new Set(rs.filter((r) => r.status < 300).map((r) => r.body.attendance.id));
    expect(ids.size).toBe(1);
  });
});

describe('check-out fired in parallel', () => {
  it('C6: ending the same session N times at once ends it once', async () => {
    const ctx = await ready();
    const p = (await photo(ctx))!;
    await request(app).post('/api/v1/attendance').set(bearer(ctx.token)).send({ sessionId: ctx.sessionId, photoId: p.photoId, idempotencyKey: p.key, evidence: reading(3, 5, ctx.clock(1)) }).expect(201);
    const rs = await Promise.all(Array.from({ length: N }, () => request(app).post(`/api/v1/tracking/sessions/${ctx.sessionId}/end`).set(bearer(ctx.token)).send({})));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const s = await one(`SELECT ended_at, state FROM tracking_sessions WHERE id = $1`, [ctx.sessionId]);
    expect(s.ended_at).not.toBeNull();
    const ends = await one(`SELECT count(*)::int AS n FROM session_state_transitions WHERE session_id = $1 AND to_state = 'SHIFT_COMPLETED'`, [ctx.sessionId]);
    expect(ends.n).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE session_id = $1`, [ctx.sessionId])).n).toBe(1);
  });
});

/** An ended month with every day confirmed and one paid employee in it. */
async function prepareMonth(m: string, b = solo.base, admin = solo.owner, amount = 30000) {
  const emp = await createEmployee({ workplaceId: b.workplaceId, orgId: b.orgId });
  await send(admin, 'put', `/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount }).expect(200);
  await q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`,
    [b.orgId, b.adminId, `${m}-01`],
  );
  return emp;
}

describe('payroll approval fired in parallel', () => {
  it('C7: an owner approving the same month N times at once gives one current run and one approved request', async () => {
    const m = monthAgo(3);
    await prepareMonth(m);
    const rs = await Promise.all(Array.from({ length: N }, () => send(solo.owner, 'post', `/payroll/${m}/approve`)));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL`, [solo.base.orgId, m])).n).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM payroll_runs WHERE org_id = $1 AND month = $2`, [solo.base.orgId, m])).n).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM payroll_approval_requests WHERE org_id = $1 AND month = $2 AND status = 'APPROVED'`, [solo.base.orgId, m])).n).toBe(1);
    const run = await one(`SELECT id FROM payroll_runs WHERE org_id = $1 AND month = $2`, [solo.base.orgId, m]);
    const dup = await one(`SELECT count(*)::int AS n FROM (SELECT employee_id FROM payslips WHERE run_id = $1 GROUP BY 1 HAVING count(*) > 1) d`, [run.id]);
    expect(dup.n).toBe(0);
  });

  it('C8: approval with an active loan, N times at once, posts exactly one instalment', async () => {
    const m = monthAgo(4);
    const emp = await prepareMonth(m);
    const loan = await one(
      `INSERT INTO loans (org_id, employee_id, type, status, stage, requested_amount, requested_instalments, amount, instalments, emi, reason, requested_by, first_deduction_month, approved_by, approved_at)
       VALUES ($1, $2, 'LOAN', 'ACTIVE', NULL, 12000, 6, 12000, 6, 2000, 'Concurrency test', $2, $3, $4, now()) RETURNING id`,
      [solo.base.orgId, emp.id, m, solo.base.adminId],
    );
    const rs = await Promise.all(Array.from({ length: N }, () => send(solo.owner, 'post', `/payroll/${m}/approve`)));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    const reps = await q(`SELECT amount::float AS amount FROM loan_repayments WHERE loan_id = $1 AND voided_at IS NULL`, [loan.id]);
    expect(reps).toHaveLength(1);
    expect(reps[0]!.amount).toBe(2000);
  });

  it('C9: the database itself refuses a second live instalment for one loan and month (owner login)', async () => {
    const m = monthAgo(4);
    const l = await one(`SELECT r.loan_id, r.run_id FROM loan_repayments r JOIN loans l ON l.id = r.loan_id WHERE l.org_id = $1 AND r.month = $2`, [solo.base.orgId, m]);
    await expect(
      q(`INSERT INTO loan_repayments (org_id, loan_id, source, month, run_id, instalment_no, due, amount, principal) VALUES ($1, $2, 'PAYROLL', $3, $4, 1, 2000, 2000, 2000)`, [solo.base.orgId, l.loan_id, m, l.run_id]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('C10: reopen and approve racing each other leave one current run and one live instalment', async () => {
    const m = monthAgo(4);
    const rs = await Promise.all([
      send(solo.owner, 'post', `/payroll/${m}/reopen`, { reason: 'Concurrency test reopen' }),
      send(solo.owner, 'post', `/payroll/${m}/approve`),
      send(solo.owner, 'post', `/payroll/${m}/approve`),
    ]);
    noServerErrors(rs);
    expect((await one(`SELECT count(*)::int AS n FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL`, [solo.base.orgId, m])).n).toBeLessThanOrEqual(1);
    const live = await one(
      `SELECT count(*)::int AS n FROM loan_repayments r JOIN loans l ON l.id = r.loan_id WHERE l.org_id = $1 AND r.month = $2 AND r.voided_at IS NULL`,
      [solo.base.orgId, m],
    );
    const current = await one(`SELECT count(*)::int AS n FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL`, [solo.base.orgId, m]);
    expect(live.n).toBe(current.n); // an instalment is live exactly when the month is approved
  });
});

describe('other decisions fired in parallel', () => {
  it('C11: approving the same leave request N times at once decides it once', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    const token = await mobileLogin(app, emp.email);
    const start = DateTime.utc().plus({ days: 20 }).toISODate()!;
    const created = await request(app).post('/api/v1/leave/mine').set(bearer(token)).send({ leaveType: 'CASUAL', startDate: start, endDate: start, reason: 'Family function' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id ?? created.body.leave?.id;
    const rs = await Promise.all(Array.from({ length: N }, () => send(owner, 'post', `/leave/${id}/decide`, { decision: 'APPROVED' })));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'leave.approve' AND resource_id = $1`, [id])).n).toBe(1);
  });

  it('C12: an approver approving the same loan step N times at once moves it one step', async () => {
    const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', 'Acc', $3) RETURNING id, email`, [`acc-${crypto.randomUUID()}@conc.test`, await hashPassword(PASSWORD), base.orgId]);
    await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'ACCOUNTANT', '{}')`, [u.id]);
    const acct = await adminAgent(app, u.email);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const token = await mobileLogin(app, emp.email);
    const created = await request(app).post('/api/v1/me/loans').set(bearer(token)).send({ type: 'ADVANCE', amount: 5000, instalments: 1, reason: 'Parallel test' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id;
    const stage = (await one(`SELECT stage FROM loans WHERE id = $1`, [id])).stage;
    const actor = stage === 'ACCOUNTANT' ? acct : owner;
    const rs = await Promise.all(Array.from({ length: N }, () => send(actor, 'post', `/loans/${id}/approve`, {})));
    noServerErrors(rs);
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM loan_steps WHERE loan_id = $1 AND action = 'APPROVED'`, [id])).n).toBe(1);
  });
});
