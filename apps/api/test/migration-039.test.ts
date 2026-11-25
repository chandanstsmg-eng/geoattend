/**
 * Migration 039 (PT gross threshold, TDS mode and standard deduction, manual-TDS override) and its rollback, rehearsed on
 * a throw-away database: roll back, write settings as the earlier release did, apply again. Saved settings keep their
 * meaning: PT on everyone with earnings (threshold 0), TDS typed per employee.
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
const rollback = () => getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/039_rollback.sql'), 'utf8'));

describe('migration 039', () => {
  it('keeps saved settings as they were and typed TDS as an override, and applies again after a rollback', async () => {
    const typed = await createEmployee({ workplaceId: base.workplaceId });
    const none = await createEmployee({ workplaceId: base.workplaceId });
    await rollback();
    expect(await columns('payroll_settings')).not.toContain('pt_gross_threshold');
    expect(await columns('employee_pay')).not.toContain('tds_manual');
    // As the earlier release saved them.
    await q(`INSERT INTO payroll_settings (org_id, pf_enabled, pt_enabled, pt_monthly_amount, legal_name) VALUES ($1, true, true, 200, 'Acme')`, [DEFAULT_ORG_ID]);
    await q(`INSERT INTO employee_pay (employee_id, pay_type, amount, tds_monthly) VALUES ($1, 'MONTHLY', 50000, 2500), ($2, 'MONTHLY', 20000, 0)`, [typed.id, none.id]);

    await migrate(getPool());
    expect(await one(`SELECT pf_enabled, pt_enabled, pt_gross_threshold::float AS t, tds_mode, tds_standard_deduction::float AS sd, legal_name FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID]))
      .toEqual({ pf_enabled: true, pt_enabled: true, t: 0, tds_mode: 'MANUAL', sd: 75000, legal_name: 'Acme' });
    expect(await q(`SELECT employee_id, tds_manual FROM employee_pay WHERE employee_id = ANY($1) ORDER BY tds_monthly`, [[typed.id, none.id]])).toEqual([
      { employee_id: none.id, tds_manual: false },
      { employee_id: typed.id, tds_manual: true },
    ]);
    // A row written from now on (e.g. a first save of the loan rate) has the client's threshold; PT itself stays off.
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Later Co') RETURNING id`)).id;
    await q(`INSERT INTO payroll_settings (org_id, loan_default_rate) VALUES ($1, 9)`, [org]);
    expect(await one(`SELECT pt_enabled, pt_gross_threshold::float AS t, tds_mode FROM payroll_settings WHERE org_id = $1`, [org])).toEqual({ pt_enabled: false, t: 25000, tds_mode: 'MANUAL' });
    await expect(q(`UPDATE payroll_settings SET tds_mode = 'SOMETIMES' WHERE org_id = $1`, [org])).rejects.toThrow(/tds_mode/);
    await expect(q(`UPDATE payroll_settings SET pt_gross_threshold = -1 WHERE org_id = $1`, [org])).rejects.toThrow(/pt_gross_threshold/);
  });

  it('rolls back keeping every other setting and the typed TDS', async () => {
    await rollback();
    expect(await one(`SELECT pf_enabled, legal_name FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID])).toEqual({ pf_enabled: true, legal_name: 'Acme' });
    expect(await one(`SELECT count(*)::int AS n FROM employee_pay WHERE tds_monthly = 2500`)).toEqual({ n: 1 });
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '039_statutory_rules'`)).toBeNull();
    await migrate(getPool());
    expect(await columns('payroll_settings')).toEqual(expect.arrayContaining(['pt_gross_threshold', 'tds_mode', 'tds_standard_deduction']));
  });
});
