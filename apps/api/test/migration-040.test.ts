/**
 * Migration 040 (one open tracking session per employee) and its rollback, on a throw-away database: the index refuses a
 * second open session, ended sessions do not count, the migration refuses a database that already holds two open
 * sessions for one employee (and changes nothing there), and it applies again after a rollback.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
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

const rollback = () => getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/040_rollback.sql'), 'utf8'));
const hasIndex = async () => !!(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = 'tracking_sessions_one_open_per_employee'`));
let shiftB: string;
const open = (emp: string, shift: string, day = 'CURRENT_DATE') =>
  q(`INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state) VALUES ($1, $2, $3, ${day}, now(), now() + interval '8 hours', 'SHIFT_START_PENDING') RETURNING id`, [emp, shift, base.workplaceId]);

describe('migration 040', () => {
  it('refuses a second open session for an employee; an ended one does not count', async () => {
    expect(await hasIndex()).toBe(true);
    shiftB = (await one(`INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone) VALUES ($1, 'B', '10:00', '18:00', 'UTC') RETURNING id`, [base.workplaceId])).id;
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await open(emp.id, base.shiftId);
    await expect(open(emp.id, shiftB)).rejects.toMatchObject({ code: '23505', constraint: 'tracking_sessions_one_open_per_employee' });
    await q(`UPDATE tracking_sessions SET ended_at = now(), state = 'SHIFT_COMPLETED' WHERE employee_id = $1`, [emp.id]);
    await open(emp.id, shiftB);
    // Another employee is unaffected.
    const other = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await open(other.id, base.shiftId);
  });

  it('rolls back, then refuses to apply while an employee has two open sessions, changing nothing', async () => {
    await rollback();
    expect(await hasIndex()).toBe(false);
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '040_one_open_session'`)).toBeNull();
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await open(emp.id, base.shiftId);
    await open(emp.id, shiftB, 'CURRENT_DATE - 1'); // possible before 040
    const sessions = (await one(`SELECT count(*)::int AS n FROM tracking_sessions`)).n;
    await expect(migrate(getPool())).rejects.toThrow(/1 employee\(s\) have more than one open tracking session/);
    expect(await hasIndex()).toBe(false);
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '040_one_open_session'`)).toBeNull();
    expect((await one(`SELECT count(*)::int AS n FROM tracking_sessions`)).n).toBe(sessions);
    expect((await one(`SELECT count(*)::int AS n FROM tracking_sessions WHERE ended_at IS NULL AND employee_id = $1`, [emp.id])).n).toBe(2);

    // Once the extra session is ended, it applies.
    await q(`UPDATE tracking_sessions SET ended_at = now(), state = 'SHIFT_COMPLETED' WHERE employee_id = $1 AND shift_date = CURRENT_DATE - 1`, [emp.id]);
    await migrate(getPool());
    expect(await hasIndex()).toBe(true);
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '040_one_open_session'`)).not.toBeNull();
  });
});
