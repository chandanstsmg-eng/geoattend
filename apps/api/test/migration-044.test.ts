/**
 * Migration 044 (the company on attendance records and tracking sessions, company-first indexes, a one-comparison
 * isolation policy; docs/audit/PERFORMANCE_TEST_REPORT.md P1) and its rollback:
 *   - org_id always comes from the employee, whatever a writer sends, on insert and on update, on both logins;
 *   - the restricted login still sees only its own company's rows and is refused rows for another company's employee,
 *     or rows claiming another company, exactly as before;
 *   - a company's date-range read uses the (org_id, shift_date) index;
 *   - existing rows are filled in by the migration, the rollback keeps every row, and the migration applies again.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q, tx, withOrg } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { createEmployee, createTestDatabase, seedBase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let A: Awaited<ReturnType<typeof seedBase>>;
let B: Awaited<ReturnType<typeof seedBase>>;
let ea: string;
let eb: string;
beforeAll(async () => {
  db = await createTestDatabase();
  A = await seedBase();
  const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id;
  B = await seedBase(orgB, `b-${crypto.randomUUID()}@m044.test`);
  ea = (await createEmployee({ workplaceId: A.workplaceId, shiftId: A.shiftId })).id;
  eb = (await createEmployee({ workplaceId: B.workplaceId, shiftId: B.shiftId, orgId: B.orgId })).id;
});
afterAll(async () => {
  await db.drop();
});

const rollback = () => getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/044_rollback.sql'), 'utf8'));
const session = (emp: string, base: typeof A, date: string, org?: string) =>
  one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, ended_at${org ? ', org_id' : ''})
     VALUES ($1, $2, $3, $4::date, $4::date + time '09:00', $4::date + time '17:00', 'SHIFT_COMPLETED', $4::date + time '17:00'${org ? ', $5' : ''}) RETURNING id, org_id`,
    [emp, base.shiftId, base.workplaceId, date, ...(org ? [org] : [])],
  );
const record = (emp: string, base: typeof A, sessionId: string | null, date: string, org?: string) =>
  one(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status${org ? ', org_id' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, 30, 'VERIFIED'${org ? ', $7' : ''}) RETURNING id, org_id`,
    [emp, base.workplaceId, base.shiftId, sessionId, date, `k-${crypto.randomUUID()}`, ...(org ? [org] : [])],
  );

describe('migration 044', () => {
  it('the company of a row is always its employee\'s, whatever the writer sends (owner login)', async () => {
    const s = await session(ea, A, '2026-10-01', B.orgId); // a wrong company sent on purpose
    expect(s.org_id).toBe(A.orgId);
    const r = await record(ea, A, s.id, '2026-10-01', B.orgId);
    expect(r.org_id).toBe(A.orgId);
    await q(`UPDATE attendance_records SET org_id = $2 WHERE id = $1`, [r.id, B.orgId]);
    await q(`UPDATE tracking_sessions SET org_id = $2 WHERE id = $1`, [s.id, B.orgId]);
    expect((await one(`SELECT org_id FROM attendance_records WHERE id = $1`, [r.id])).org_id).toBe(A.orgId);
    expect((await one(`SELECT org_id FROM tracking_sessions WHERE id = $1`, [s.id])).org_id).toBe(A.orgId);
    const sb = await session(eb, B, '2026-10-01');
    expect(sb.org_id).toBe(B.orgId);
    expect((await record(eb, B, sb.id, '2026-10-01')).org_id).toBe(B.orgId);
  });

  it('the restricted login sees only its company and is refused another company\'s employee or a foreign company', async () => {
    await withOrg(A.orgId, async () => {
      const mine = await q(`SELECT DISTINCT org_id FROM attendance_records`);
      expect(mine.map((r) => r.org_id)).toEqual([A.orgId]);
      expect((await q(`SELECT DISTINCT org_id FROM tracking_sessions`)).map((r) => r.org_id)).toEqual([A.orgId]);
      // Another company's employee: refused by the policy (the trigger finds no company for an invisible employee).
      await expect(session(eb, B, '2026-10-02')).rejects.toMatchObject({ code: '42501' });
      await expect(record(eb, B, null, '2026-10-02')).rejects.toMatchObject({ code: '42501' });
      // Claiming another company for one's own employee: corrected to the employee's company, not stored foreign.
      const s = await session(ea, A, '2026-10-02', B.orgId);
      expect(s.org_id).toBe(A.orgId);
      const r = await record(ea, A, s.id, '2026-10-02', B.orgId);
      expect(r.org_id).toBe(A.orgId);
      // Moving a row to another company's employee is refused.
      await expect(q(`UPDATE attendance_records SET employee_id = $2 WHERE id = $1`, [r.id, eb])).rejects.toMatchObject({ code: '42501' });
      await expect(q(`UPDATE tracking_sessions SET employee_id = $2 WHERE id = $1`, [s.id, eb])).rejects.toMatchObject({ code: '42501' });
      // B's rows cannot be changed or deleted from A.
      expect((await q(`UPDATE attendance_records SET late_by_minutes = 99 WHERE employee_id = $1 RETURNING id`, [eb])).length).toBe(0);
      expect((await q(`DELETE FROM tracking_sessions WHERE employee_id = $1 RETURNING id`, [eb])).length).toBe(0);
    });
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE employee_id = $1 AND late_by_minutes = 99`, [eb])).n).toBe(0);
  });

  it('the policy is one comparison with the session company, and a company\'s date range reads the company-first index', async () => {
    const pol = await q(`SELECT tablename, qual FROM pg_policies WHERE tablename IN ('attendance_records', 'tracking_sessions') ORDER BY 1`);
    expect(pol.map((p) => p.qual)).toEqual(['(org_id = app_org())', '(org_id = app_org())']);
    // On the restricted login with the company set, as requests run.
    await withOrg(A.orgId, () =>
      tx(async (c) => {
        await c.query('SET LOCAL enable_seqscan = off'); // tiny tables: make the planner show what it can use
        const plan = async (sql: string) => (await c.query(`EXPLAIN ${sql}`)).rows.map((r) => r['QUERY PLAN']).join('\n');
        expect((await c.query('SELECT current_user AS u')).rows[0].u).toBe('geoattend_tenant');
        const ar = await plan(`SELECT id FROM attendance_records WHERE shift_date BETWEEN '2026-10-01' AND '2026-10-31'`);
        // No per-row sub-plan any more: the company check is a comparison with a value computed once.
        expect(ar).not.toMatch(/SubPlan/);
        expect(ar).toMatch(/org_id = \(NULLIF\(current_setting\('app\.org_id'/);
        const ts = await plan(`SELECT id FROM tracking_sessions WHERE shift_date BETWEEN '2026-10-01' AND '2026-10-31'`);
        expect(ts).not.toMatch(/SubPlan/);
        // The company-first indexes serve a company's reads (on a table this small the planner may also pick another
        // index; the load-test evidence is in docs/audit/PERFORMANCE_TEST_REPORT.md).
        expect(await plan(`SELECT id FROM attendance_records ORDER BY org_id, shift_date`)).toMatch(/attendance_records_org_date_idx/);
        expect(await plan(`SELECT id FROM tracking_sessions ORDER BY org_id, shift_date`)).toMatch(/tracking_sessions_org_date_idx/);
      }),
    );
  });

  it('rolls back keeping every row, and applying again fills the company of existing rows', async () => {
    const count = async () => one(`SELECT (SELECT count(*) FROM attendance_records)::int AS ar, (SELECT count(*) FROM tracking_sessions)::int AS ts`);
    const before = await count();
    await rollback();
    expect(await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_name IN ('attendance_records', 'tracking_sessions') AND column_name = 'org_id'`)).toBeNull();
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '044_company_column_attendance_sessions'`)).toBeNull();
    expect(await count()).toEqual(before);
    // Isolation holds without the column too (the 025 policy is back).
    await withOrg(A.orgId, async () => expect((await q(`SELECT 1 FROM attendance_records WHERE employee_id = $1`, [eb])).length).toBe(0));
    // Written while rolled back (no column): filled in by the migration.
    const s = await one(`INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state) VALUES ($1, $2, $3, '2026-10-05', now(), now() + interval '8 hours', 'SHIFT_COMPLETED') RETURNING id`, [eb, B.shiftId, B.workplaceId]);
    await migrate(getPool());
    expect((await one(`SELECT org_id FROM tracking_sessions WHERE id = $1`, [s.id])).org_id).toBe(B.orgId);
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE org_id IS NULL`)).n).toBe(0);
    const wrong = await one(`SELECT count(*)::int AS n FROM attendance_records ar JOIN users u ON u.id = ar.employee_id WHERE ar.org_id <> u.org_id`);
    expect(wrong.n).toBe(0);
    expect(await count()).toEqual({ ar: before.ar, ts: before.ts + 1 });
  });
});
