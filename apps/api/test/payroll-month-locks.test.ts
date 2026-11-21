/**
 * Payroll month locks taken by changes that touch several months (leave over a month boundary, bulk overtime
 * approval): every month in range is checked, and the shared locks are taken oldest month first. Approval takes a
 * month exclusively (modules/payroll/guard.ts); taking several months in one fixed order means two transactions
 * can never each hold a month the other is waiting for.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q, tx } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { ascendingMonths, monthsInRange, orgToday } from '../src/lib/dates.js';
import { lockPayrollMonth } from '../src/modules/payroll/guard.js';
import { adminAgent, createEmployee, createTestDatabase, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;
const wasEnabled = config.payrollEnabled;

const approveRun = (month: string) => q(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees) VALUES ($1,$2,'APPROVED',100,1)`, [base.orgId, month]);

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  owner = await adminAgent(app);
  config.payrollEnabled = true;
});
afterAll(async () => {
  config.payrollEnabled = wasEnabled;
  await db.drop();
});

describe('month helpers', () => {
  it('monthsInRange lists every month, ascending, across a year end', () => {
    expect(monthsInRange('2026-11-15', '2027-02-03')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsInRange('2026-05-01', '2026-05-31')).toEqual(['2026-05']);
    expect(monthsInRange('2026-06-01', '2026-05-31')).toEqual([]);
  });
  it('ascendingMonths: distinct and sorted', () => {
    expect(ascendingMonths(['2026-03-10', '2025-12-31', '2026-03-01', '2026-01-05'])).toEqual(['2025-12', '2026-01', '2026-03']);
  });
});

describe('leave over three months', () => {
  it('approving a request is refused when only the middle month is approved', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await approveRun('2020-02');
    const l = await one(
      `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, reason, status, requested_by) VALUES ($1,'SICK','2020-01-31','2020-03-01','travel','PENDING',$1) RETURNING id`,
      [emp.id],
    );
    const res = await owner.agent.post(`/api/v1/leave/${l.id}/decide`).set('X-CSRF-Token', owner.csrf).send({ decision: 'APPROVED' }).expect(409);
    expect(res.body.error.code).toBe('MONTH_LOCKED');
    expect(res.body.error.message).toContain('2020-02');
    expect((await one(`SELECT status FROM leave_requests WHERE id = $1`, [l.id])).status).toBe('PENDING');
  });

  it('recording leave for an employee is refused when only the middle month is approved', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const today = DateTime.fromISO(await orgToday(base.orgId));
    // From the last day of the month before last to the first of this month: three months, within the 62 days allowed.
    const start = today.startOf('month').minus({ months: 1 }).minus({ days: 1 }).toISODate()!;
    const end = today.startOf('month').toISODate()!;
    const middle = today.minus({ months: 1 }).toFormat('yyyy-MM');
    await approveRun(middle);
    try {
      const res = await owner.agent.post('/api/v1/leave').set('X-CSRF-Token', owner.csrf).send({ employeeId: emp.id, leaveType: 'SICK', startDate: start, endDate: end, reason: 'surgery' }).expect(409);
      expect(res.body.error.code).toBe('MONTH_LOCKED');
      expect(await q(`SELECT 1 FROM leave_requests WHERE employee_id = $1`, [emp.id])).toHaveLength(0);
    } finally {
      await q(`UPDATE payroll_runs SET superseded_at = now() WHERE org_id = $1 AND month = $2`, [base.orgId, middle]);
    }
  });
});

describe('bulk overtime approval', () => {
  /** A finished shift with pending overtime on `date`. */
  async function pendingOvertime(emp: string, date: string) {
    const start = `${date}T00:00:00Z`;
    const end = `${date}T08:00:00Z`;
    const s = await one(
      `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
       VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$6,'ENDED') RETURNING id`,
      [emp, base.shiftId, base.workplaceId, date, start, end],
    );
    const ar = await one(
      `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',$7) RETURNING id`,
      [emp, base.workplaceId, base.shiftId, s.id, date, crypto.randomUUID(), start],
    );
    return (await one(
      `INSERT INTO overtime_entries (session_id, attendance_id, employee_id, workplace_id, shift_date, started_at, ended_at, end_reason, start_latitude, start_longitude, start_accuracy_m, start_distance_m, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'EMPLOYEE',0,0,5,0,'PENDING') RETURNING id`,
      [s.id, ar.id, emp, base.workplaceId, date, end, `${date}T09:00:00Z`],
    )).id as string;
  }

  /** pg_locks row filter for the advisory lock of one company month (namespace 727034, hashtext key). */
  const lockOf = (month: string) => q(
    `SELECT pid, granted FROM pg_locks WHERE locktype = 'advisory' AND classid = 727034 AND objsubid = 2
       AND objid::text::bigint = ((hashtext($1)::bigint + 4294967296) % 4294967296)`,
    [`${base.orgId}:${month}`],
  );

  it('takes the months oldest first, whatever order the entries come in', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    // Later month first in the request, and created first.
    const ids = [await pendingOvertime(emp.id, '2021-03-10'), await pendingOvertime(emp.id, '2021-01-10'), await pendingOvertime(emp.id, '2021-02-10')];
    let request: Promise<any> | undefined;
    await tx(async (hold) => {
      // Someone approving March holds it: the bulk approval must already hold January and February while it waits.
      await lockPayrollMonth(base.orgId, '2021-03', hold, 'exclusive');
      request = owner.agent.post('/api/v1/overtime/decisions').set('X-CSRF-Token', owner.csrf).send({ ids }).then((r) => r);
      let waiting: { pid: number } | undefined;
      for (let i = 0; i < 100 && !waiting; i++) {
        waiting = (await lockOf('2021-03')).find((l) => !l.granted);
        if (!waiting) await new Promise((r) => setTimeout(r, 50));
      }
      expect(waiting).toBeDefined();
      for (const earlier of ['2021-01', '2021-02']) expect((await lockOf(earlier)).filter((l) => l.granted && l.pid === waiting!.pid)).toHaveLength(1);
    });
    const res = await request!;
    expect(res.status).toBe(200);
    expect(res.body.approved).toBe(3);
  });

  it('is refused when any of the months is approved', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    const ids = [await pendingOvertime(emp.id, '2022-01-10'), await pendingOvertime(emp.id, '2022-02-10')];
    await approveRun('2022-02');
    expect((await owner.agent.post('/api/v1/overtime/decisions').set('X-CSRF-Token', owner.csrf).send({ ids }).expect(409)).body.error.code).toBe('MONTH_LOCKED');
    expect((await q(`SELECT DISTINCT status FROM overtime_entries WHERE id = ANY($1::uuid[])`, [ids])).map((r) => r.status)).toEqual(['PENDING']);
  });
});
