/**
 * Migration 038 (advances and loans, default loan rate) and its rollback, rehearsed on a throw-away database: apply,
 * roll back, apply again. Notifications for one administrator (recipient_id) come from migration 037 and outlive this rollback.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q, withOrg } from '../src/db/pool.js';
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
const loan = (emp: string, extra = '') =>
  q(`INSERT INTO loans (org_id, employee_id, type, requested_amount, requested_instalments, amount, instalments, reason, requested_by, stage${extra ? ', ' + extra.split('=')[0] : ''})
     VALUES ($1, $2, 'ADVANCE', 1000, 1, 1000, 1, 'x', $2, 'SUPERVISOR'${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`, [DEFAULT_ORG_ID, emp]);

describe('migration 038', () => {
  it('keeps advances short and interest-free, terms only lowered, and repayments consistent', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await expect(q(`INSERT INTO loans (org_id, employee_id, type, requested_amount, requested_instalments, amount, instalments, reason, requested_by, stage) VALUES ($1, $2, 'ADVANCE', 1000, 4, 1000, 4, 'x', $2, 'SUPERVISOR')`, [DEFAULT_ORG_ID, emp.id])).rejects.toThrow(/advance_terms/);
    await expect(loan(emp.id, 'annual_rate=5')).rejects.toThrow(/advance_terms/);
    await expect(q(`INSERT INTO loans (org_id, employee_id, type, requested_amount, requested_instalments, amount, instalments, reason, requested_by, stage) VALUES ($1, $2, 'LOAN', 1000, 4, 2000, 4, 'x', $2, 'SUPERVISOR')`, [DEFAULT_ORG_ID, emp.id])).rejects.toThrow(/lowered_only/);
    await expect(q(`INSERT INTO loans (org_id, employee_id, type, requested_amount, requested_instalments, amount, instalments, reason, requested_by, status) VALUES ($1, $2, 'LOAN', 1000, 4, 1000, 4, 'x', $2, 'ACTIVE')`, [DEFAULT_ORG_ID, emp.id])).rejects.toThrow(/pending_stage|approved_terms/);
    const [l] = await loan(emp.id);
    await expect(q(`INSERT INTO loan_repayments (org_id, loan_id, source, paid_on, amount, principal) VALUES ($1, $2, 'MANUAL', '2026-01-01', 100, 90)`, [DEFAULT_ORG_ID, l!.id])).rejects.toThrow(/split/);
    await expect(q(`INSERT INTO loan_repayments (org_id, loan_id, source, amount, principal) VALUES ($1, $2, 'PAYROLL', 100, 100)`, [DEFAULT_ORG_ID, l!.id])).rejects.toThrow(/kind_check/);
    // The restricted login: a notification addressed to an employee account is refused.
    await expect(withOrg(DEFAULT_ORG_ID, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('LOAN_REQUESTED', 'ADMIN', 'INFO', 't', 'b', $1, $2)`, [DEFAULT_ORG_ID, emp.id]))).rejects.toThrow();
    await withOrg(DEFAULT_ORG_ID, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('LOAN_REQUESTED', 'ADMIN', 'INFO', 't', 'b', $1, $2)`, [DEFAULT_ORG_ID, base.adminId]));
  });

  it('rolls back keeping every other record, and applies again', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await loan(emp.id);
    await q(`INSERT INTO payroll_settings (org_id, pf_enabled, legal_name, loan_default_rate) VALUES ($1, true, 'Acme', 9) ON CONFLICT (org_id) DO UPDATE SET pf_enabled = true, legal_name = 'Acme', loan_default_rate = 9`, [DEFAULT_ORG_ID]);
    await q(`INSERT INTO notifications (type, audience, severity, title, body, org_id) VALUES ('NO_SHOW', 'ADMIN', 'INFO', 'kept', 'b', $1)`, [DEFAULT_ORG_ID]);

    await getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/038_rollback.sql'), 'utf8'));
    for (const t of ['loans', 'loan_steps', 'loan_skips', 'loan_repayments']) expect(await one(`SELECT to_regclass($1) AS t`, [t])).toEqual({ t: null });
    expect(await columns('payroll_settings')).not.toContain('loan_default_rate');
    expect(await columns('notifications')).toContain('recipient_id'); // migration 037's
    expect(await one(`SELECT pf_enabled, legal_name FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID])).toEqual({ pf_enabled: true, legal_name: 'Acme' });
    expect(await q(`SELECT title FROM notifications WHERE type = 'LOAN_REQUESTED'`)).toEqual([]);
    expect(await one(`SELECT count(*)::int AS n FROM notifications WHERE title = 'kept'`)).toEqual({ n: 1 });
    // The notifications policy is migration 037's, untouched: references checked, recipient an administrator.
    await withOrg(DEFAULT_ORG_ID, () => q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, employee_id) VALUES ('NO_SHOW', 'ADMIN', 'INFO', 't', 'b', $1, $2)`, [DEFAULT_ORG_ID, emp.id]));
    const policy = await one(`SELECT with_check FROM pg_policies WHERE tablename = 'notifications' AND policyname = 'company_isolation'`);
    expect(policy.with_check).toContain('employee_id');
    expect(policy.with_check).toContain('recipient_id');
    expect((policy.with_check.match(/recipient_id/g) ?? []).length).toBe(2); // one check, not repeated by 038

    await migrate(getPool());
    expect(await columns('loans')).toEqual(expect.arrayContaining(['stage', 'emi', 'first_deduction_month']));
    expect(await columns('notifications')).toContain('recipient_id');
    expect(await one(`SELECT loan_default_rate::float AS r FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID])).toEqual({ r: 0 });
    await loan(emp.id);
  });
});
