/**
 * Database audit, migrations (docs/audit/DATABASE_AUDIT_REPORT.md): every rollback from the newest migration down to 030,
 * run in order on a fully migrated database that holds data, leaves exactly the schema of a database migrated only to
 * 029; applying the migrations again then gives exactly the schema of a fresh database. The data written before the
 * rollbacks (companies, people, attendance) is still there afterwards.
 *
 * "Schema" here is everything a migration can change: columns (type, nullability, default), constraints, indexes,
 * row-level security and policies, triggers, functions, views and the restricted login's table rights.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { dropDatabase, ensureDatabase } from '../src/db/postgres.js';
import { createEmployee, createTestDatabase, seedBase } from './helpers.js';

const MIGRATIONS = path.join(REPO_ROOT, 'apps/api/src/db/migrations');
const ROLLBACKS = path.join(REPO_ROOT, 'docs/migrations');
const versions = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort().map((f) => f.replace(/\.sql$/, ''));
const FIRST_ROLLED_BACK = '030';
const rolledBack = versions.filter((v) => v.slice(0, 3) >= FIRST_ROLLED_BACK).reverse();

/** Everything a migration may change, as sorted text lines, so two databases can be compared. */
async function schema(run: (sql: string) => Promise<any[]>) {
  const lines = (rows: any[]) => rows.map((r) => Object.values(r).join(' | ')).sort();
  return {
    columns: lines(await run(`SELECT table_name, column_name, data_type, is_nullable, coalesce(column_default, '') FROM information_schema.columns WHERE table_schema = 'public'`)),
    constraints: lines(await run(`SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace`)),
    indexes: lines(await run(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`)),
    rls: lines(await run(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')`)),
    policies: lines(await run(`SELECT tablename, policyname, cmd, roles::text, coalesce(qual, ''), coalesce(with_check, '') FROM pg_policies WHERE schemaname = 'public'`)),
    triggers: lines(await run(`SELECT tgrelid::regclass::text, tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal`)),
    functions: lines(await run(`SELECT proname, pg_get_function_identity_arguments(oid), md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace`)),
    views: lines(await run(`SELECT c.relname, md5(pg_get_viewdef(c.oid)), coalesce(array_to_string(c.reloptions, ','), '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'`)),
    grants: lines(await run(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'geoattend_tenant'`)),
  };
}

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let reference: { name: string; pool: pg.Pool } | null = null;
let upTo029: Awaited<ReturnType<typeof schema>>;
let fresh: Awaited<ReturnType<typeof schema>>;

beforeAll(async () => {
  db = await createTestDatabase();
  fresh = await schema(async (sql) => (await getPool().query(sql)).rows);
  // A second database on the same server, migrated only up to 029, exactly as the runner applies files.
  const name = `geoattend_ref029_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: await ensureDatabase(name), max: 2 });
  reference = { name, pool };
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  for (const v of versions.filter((x) => x.slice(0, 3) < FIRST_ROLLED_BACK)) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(fs.readFileSync(path.join(MIGRATIONS, `${v}.sql`), 'utf8'));
      await c.query('INSERT INTO schema_migrations(version) VALUES ($1)', [v]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  }
  upTo029 = await schema(async (sql) => (await pool.query(sql)).rows);
});
afterAll(async () => {
  if (reference) {
    await reference.pool.end();
    await dropDatabase(reference.name);
  }
  await db.drop();
});

describe('rolling back every migration from the newest down to 030, then applying them again', () => {
  it('every migration from 030 on has a rollback script', () => {
    const missing = rolledBack.filter((v) => !fs.existsSync(path.join(ROLLBACKS, `${v.slice(0, 3)}_rollback.sql`)));
    expect(missing).toEqual([]);
  });

  it('a fresh database differs from one at 029 (the comparison sees the migrations at all)', () => {
    expect(fresh).not.toEqual(upTo029);
  });

  it('rolls back in order to exactly the 029 schema, keeping the data, and re-applies to exactly the fresh schema', async () => {
    const base = await seedBase();
    for (let i = 0; i < 5; i++) await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await q(
      `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, ended_at)
       SELECT ep.user_id, $1, $2, CURRENT_DATE - 1, now() - interval '1 day', now() - interval '16 hours', 'SHIFT_COMPLETED', now() - interval '16 hours' FROM employee_profiles ep`,
      [base.shiftId, base.workplaceId],
    );
    const counts = async () => (await one(`SELECT (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM employee_profiles)::int AS employees, (SELECT count(*) FROM tracking_sessions)::int AS sessions, (SELECT count(*) FROM workplaces)::int AS workplaces`));
    const before = await counts();

    for (const v of rolledBack) {
      await getPool().query(fs.readFileSync(path.join(ROLLBACKS, `${v.slice(0, 3)}_rollback.sql`), 'utf8'));
      expect(await one(`SELECT version FROM schema_migrations WHERE version = $1`, [v]), `${v} still recorded after its rollback`).toBeNull();
    }
    const after = await schema(async (sql) => (await getPool().query(sql)).rows);
    for (const k of Object.keys(upTo029) as (keyof typeof upTo029)[]) expect(after[k], `${k} after rolling back to 029`).toEqual(upTo029[k]);
    expect(await counts()).toEqual(before);

    await migrate(getPool());
    const again = await schema(async (sql) => (await getPool().query(sql)).rows);
    for (const k of Object.keys(fresh) as (keyof typeof fresh)[]) expect(again[k], `${k} after applying again`).toEqual(fresh[k]);
    expect(await counts()).toEqual(before);
  });
});
