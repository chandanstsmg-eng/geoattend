/**
 * Migration 036 (manager and accountant roles, employee pay identity, payslip details, reimbursements) and its
 * rollback, rehearsed on a throw-away database: apply, roll back, apply again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { createEmployee, createTestDatabase, PASSWORD, seedBase } from './helpers.js';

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
const admin = async (access: string, sites: string[]) => {
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id`, [`${access.toLowerCase()}-${Date.now()}@test.local`, await hashPassword(PASSWORD), access, DEFAULT_ORG_ID]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
  return u.id as string;
};

describe('migration 036', () => {
  it('accepts the new roles and kinds, keeps an accountant without sites and never a full Aadhaar number', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await admin('MANAGER', [base.workplaceId]);
    await expect(admin('ACCOUNTANT', [base.workplaceId])).rejects.toThrow(/accountant_sites/);
    await expect(q(`INSERT INTO employee_pay_identity (employee_id, org_id, aadhaar_last4) VALUES ($1, $2, '123412341234')`, [emp.id, DEFAULT_ORG_ID])).rejects.toThrow();
    await expect(q(`INSERT INTO employee_pay_identity (employee_id, org_id, bank_account_last4) VALUES ($1, $2, '1234')`, [emp.id, DEFAULT_ORG_ID])).rejects.toThrow(/account_check/);
    await expect(q(`INSERT INTO pay_adjustments (employee_id, month, kind, amount) VALUES ($1, '2026-02', 'SALARY', 1)`, [emp.id])).rejects.toThrow();
  });

  it('rolls back keeping every other record, turns managers and accountants into supervisors, and applies again', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const manager = await admin('MANAGER', [base.workplaceId]);
    const accountant = await admin('ACCOUNTANT', []);
    await q(`INSERT INTO employee_pay_identity (employee_id, org_id, pan, aadhaar_last4, bank_account_enc, bank_account_last4) VALUES ($1, $2, 'ABCDE1234F', '1234', 'v1.x.y.z', '6789')`, [emp.id, DEFAULT_ORG_ID]);
    await q(`INSERT INTO payroll_settings (org_id, pf_enabled, legal_name, tan) VALUES ($1, true, 'Acme Pvt Ltd', 'BLRA12345B')`, [DEFAULT_ORG_ID]);
    await q(`INSERT INTO pay_adjustments (employee_id, month, kind, amount, note) VALUES ($1, '2026-02', 'BONUS', 100, 'kept'), ($1, '2026-02', 'REIMBURSEMENT', 250, 'travel')`, [emp.id]);

    await getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/036_rollback.sql'), 'utf8'));
    expect(await one(`SELECT to_regclass('employee_pay_identity') AS t`)).toEqual({ t: null });
    expect(await columns('payroll_settings')).not.toContain('legal_name');
    expect(await one(`SELECT pf_enabled FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID])).toEqual({ pf_enabled: true });
    expect(await q(`SELECT kind, amount::float AS amount FROM pay_adjustments WHERE employee_id = $1`, [emp.id])).toEqual([{ kind: 'BONUS', amount: 100 }]);
    expect(await one(`SELECT access, site_ids FROM administrator_profiles WHERE user_id = $1`, [manager])).toEqual({ access: 'SUPERVISOR', site_ids: [base.workplaceId] });
    expect(await one(`SELECT ap.access, u.is_active FROM administrator_profiles ap JOIN users u ON u.id = ap.user_id WHERE u.id = $1`, [accountant])).toEqual({ access: 'SUPERVISOR', is_active: false });
    await expect(q(`UPDATE administrator_profiles SET access = 'MANAGER' WHERE user_id = $1`, [manager])).rejects.toThrow();

    await migrate(getPool());
    expect(await columns('employee_pay_identity')).toEqual(expect.arrayContaining(['pan', 'aadhaar_last4', 'bank_account_enc', 'bank_account_last4']));
    expect(await one(`SELECT show_bank_on_payslip, legal_name FROM payroll_settings WHERE org_id = $1`, [DEFAULT_ORG_ID])).toEqual({ show_bank_on_payslip: true, legal_name: null });
    await q(`UPDATE administrator_profiles SET access = 'MANAGER' WHERE user_id = $1`, [manager]);
    await q(`INSERT INTO pay_adjustments (employee_id, month, kind, amount) VALUES ($1, '2026-03', 'REIMBURSEMENT', 1)`, [emp.id]);
  });
});
