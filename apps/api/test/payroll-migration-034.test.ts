/**
 * Migration 034 (statutory settings, opt-outs, TDS, carry-forward) and its rollback, rehearsed on a throw-away
 * database: apply, roll back, apply again. Records stay; voided carries go (older code would deduct them again).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { createEmployee, createTestDatabase, seedBase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
});
afterAll(async () => {
  await db.drop();
});

const columns = async (table: string) => (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [table])).map((r) => r.column_name as string);

describe('migration 034 rollback', () => {
  it('rolls back keeping records, drops only voided carries, and applies again', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await q(`INSERT INTO employee_pay (employee_id, pay_type, amount, tds_monthly, pf_opt_out) VALUES ($1, 'MONTHLY', 20000, 500, true)`, [emp.id]);
    await q(`INSERT INTO payroll_settings (org_id, pf_enabled) VALUES ($1, true)`, [DEFAULT_ORG_ID]);
    const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees, approved_by, revision) VALUES ($1, '2026-01', 'APPROVED', 0, 1, $2, 1) RETURNING id`, [DEFAULT_ORG_ID, base.adminId]);
    await q(`INSERT INTO pay_adjustments (employee_id, month, kind, amount, note) VALUES ($1, '2026-02', 'BONUS', 100, 'manual')`, [emp.id]);
    await q(
      `INSERT INTO pay_adjustments (employee_id, month, kind, amount, note, source, carried_from_month, carried_from_run, voided_at)
       VALUES ($1, '2026-02', 'DEDUCTION', 300, 'Carried forward from Jan 2026', 'CARRY_FORWARD', '2026-01', $2, now()),
              ($1, '2026-02', 'DEDUCTION', 200, 'Carried forward from Jan 2026', 'CARRY_FORWARD', '2026-01', $2, NULL)`,
      [emp.id, run.id],
    );

    await getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/034_rollback.sql'), 'utf8'));
    expect(await one(`SELECT to_regclass('payroll_settings') AS t`)).toEqual({ t: null });
    expect(await columns('employee_pay')).not.toContain('tds_monthly');
    expect(await columns('pay_adjustments')).not.toContain('source');
    const left = await q(`SELECT kind, amount::float AS amount, note FROM pay_adjustments WHERE employee_id = $1 ORDER BY amount`, [emp.id]);
    expect(left).toEqual([
      { kind: 'BONUS', amount: 100, note: 'manual' },
      { kind: 'DEDUCTION', amount: 200, note: 'Carried forward from Jan 2026' },
    ]);
    expect(await one(`SELECT amount::float AS amount FROM employee_pay WHERE employee_id = $1`, [emp.id])).toEqual({ amount: 20000 });

    await migrate(getPool());
    expect(await columns('employee_pay')).toEqual(expect.arrayContaining(['pf_opt_out', 'esi_opt_out', 'pt_opt_out', 'tds_monthly', 'basic_monthly']));
    expect(await one(`SELECT source FROM pay_adjustments WHERE employee_id = $1 AND amount = 200`, [emp.id])).toEqual({ source: 'MANUAL' });
    expect(await one(`SELECT count(*)::int AS n FROM payroll_settings`)).toEqual({ n: 0 });
  });
});
