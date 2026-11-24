/**
 * Migration 037 (payroll approval requests, processed / paid by on runs, notifications for one administrator) and its
 * rollback, rehearsed on a throw-away database: apply, roll back, apply again.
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
const fp = 'f'.repeat(64);

describe('migration 037', () => {
  it('keeps one waiting request per month, a reason for a rejection and a run for an approval', async () => {
    const insert = (month: string, extra = '', values: unknown[] = []) =>
      q(`INSERT INTO payroll_approval_requests (org_id, month, requested_by, snapshot, fingerprint${extra ? `, ${extra}` : ''}) VALUES ($1, $2, $3, '{}', $4${values.map((_, i) => `, $${5 + i}`).join('')})`, [DEFAULT_ORG_ID, month, base.adminId, fp, ...values]);
    await insert('2025-01');
    await expect(insert('2025-01')).rejects.toThrow(/pending_key/);
    await expect(insert('2025-02', 'status, decided_at', ['REJECTED', new Date()])).rejects.toThrow(/reason_check/);
    await expect(insert('2025-02', 'status, decided_at', ['APPROVED', new Date()])).rejects.toThrow(/run_check/);
    await expect(insert('2025-02', 'status, decision_reason', ['REJECTED', 'no date'])).rejects.toThrow(/decided_check/);
    await expect(insert('2025-13')).rejects.toThrow();
    await expect(q(`INSERT INTO payroll_approval_requests (org_id, month, requested_by, snapshot, fingerprint) VALUES ($1, '2025-03', $2, '{}', 'abc')`, [DEFAULT_ORG_ID, base.adminId])).rejects.toThrow();
    await expect(q(`DELETE FROM payroll_approval_requests`)).rejects.toThrow(/cannot be deleted/);
  });

  it('counts runs approved before it as processed at approval', async () => {
    // Applied on a database that already had runs: they keep being shown to employees.
    const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees, approved_by) VALUES ($1, '2019-05', 'PAID', 10, 1, $2) RETURNING id`, [DEFAULT_ORG_ID, base.adminId]);
    await getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/037_rollback.sql'), 'utf8'));
    await migrate(getPool());
    const r = await one(`SELECT processed_at = approved_at AS same, processed_by FROM payroll_runs WHERE id = $1`, [run.id]);
    expect(r).toEqual({ same: true, processed_by: base.adminId });
  });

  it('rolls back keeping runs, payslips and other notifications, and applies again', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees, approved_by) VALUES ($1, '2019-06', 'APPROVED', 100, 1, $2) RETURNING id`, [DEFAULT_ORG_ID, base.adminId]);
    await q(`INSERT INTO payslips (run_id, employee_id, month, net_amount, data) VALUES ($1, $2, '2019-06', 100, '{}')`, [run.id, emp.id]);
    await q(`INSERT INTO payroll_approval_requests (org_id, month, status, requested_by, snapshot, fingerprint, decided_by, decided_at, run_id) VALUES ($1, '2019-06', 'APPROVED', $2, '{}', $3, $2, now(), $4)`, [DEFAULT_ORG_ID, base.adminId, fp, run.id]);
    await q(`UPDATE payroll_runs SET processed_at = NULL, processed_by = NULL WHERE id = $1`, [run.id]);
    const kept = await one(`INSERT INTO notifications (type, audience, severity, title, body, employee_id, org_id) VALUES ('NO_SHOW', 'ADMIN', 'INFO', 't', 'kept', $1, $2) RETURNING id`, [emp.id, DEFAULT_ORG_ID]);
    await q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('PAYROLL_REJECTED', 'ADMIN', 'INFO', 't', 'addressed', $1, $2)`, [DEFAULT_ORG_ID, base.adminId]);
    await q(`INSERT INTO notifications (type, audience, severity, title, body, org_id) VALUES ('PAYROLL_APPROVAL_REQUESTED', 'ADMIN', 'INFO', 't', 'payroll', $1)`, [DEFAULT_ORG_ID]);

    await getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/037_rollback.sql'), 'utf8'));
    expect(await one(`SELECT to_regclass('payroll_approval_requests') AS t`)).toEqual({ t: null });
    expect(await columns('payroll_runs')).not.toContain('processed_at');
    expect(await columns('notifications')).not.toContain('recipient_id');
    expect(await one(`SELECT status, total_net::float AS total_net FROM payroll_runs WHERE id = $1`, [run.id])).toEqual({ status: 'APPROVED', total_net: 100 });
    expect(await one(`SELECT count(*)::int AS n FROM payslips WHERE run_id = $1`, [run.id])).toEqual({ n: 1 });
    expect((await q(`SELECT body FROM notifications WHERE org_id = $1 ORDER BY body`, [DEFAULT_ORG_ID])).map((r) => r.body)).toEqual(['kept']);
    expect(await one(`SELECT 1 AS ok FROM schema_migrations WHERE version = '037_payroll_approval'`)).toBeNull();
    // The policies are back to what migration 025 built: a write naming an unknown administrator is still refused.
    expect(await one(`SELECT count(*)::int AS n FROM pg_policy WHERE polrelid IN ('payroll_runs'::regclass, 'notifications'::regclass)`)).toEqual({ n: 2 });

    await migrate(getPool());
    expect(await columns('payroll_approval_requests')).toEqual(expect.arrayContaining(['fingerprint', 'snapshot', 'lines', 'direct', 'run_id']));
    expect(await columns('payroll_runs')).toEqual(expect.arrayContaining(['processed_at', 'processed_by', 'paid_by']));
    // Re-applied on runs that existed: processed at approval, so employees keep seeing them.
    expect(await one(`SELECT processed_at IS NOT NULL AS processed FROM payroll_runs WHERE id = $1`, [run.id])).toEqual({ processed: true });
    expect(await one(`SELECT 1 AS ok FROM notifications WHERE id = $1`, [kept.id])).toEqual({ ok: 1 });
    await q(`INSERT INTO notifications (type, audience, severity, title, body, org_id, recipient_id) VALUES ('PAYROLL_APPROVED', 'ADMIN', 'INFO', 't', 'again', $1, $2)`, [DEFAULT_ORG_ID, base.adminId]);
  });
});
