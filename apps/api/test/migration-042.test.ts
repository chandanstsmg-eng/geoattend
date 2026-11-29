/**
 * Migration 042 (indexes for "is this photo still in use?") and its rollback on a throw-away database: the indexes exist,
 * the retention job's photo check can use them, and the migration applies again after a rollback.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { createTestDatabase } from './helpers.js';

const NAMES = ['attendance_records_photo_idx', 'attendance_records_end_photo_idx', 'overtime_entries_start_photo_idx', 'overtime_entries_end_photo_idx', 'employee_faces_photo_idx', 'notifications_session_idx', 'session_breaks_photo_idx'];
let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

const present = async () => (await q(`SELECT indexname FROM pg_indexes WHERE indexname = ANY($1)`, [NAMES])).map((r) => r.indexname).sort();
const rollback = () => getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/042_rollback.sql'), 'utf8'));

describe('migration 042', () => {
  it('creates every index', async () => {
    expect(await present()).toEqual([...NAMES].sort());
  });

  it('the reverse look-up of a photo uses an index, not a scan of every attendance record', async () => {
    const c = await getPool().connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL enable_seqscan = off'); // tiny tables: make the planner show what it can use
      const plan = (await c.query(`EXPLAIN SELECT 1 FROM attendance_records ar WHERE ar.photo_id = gen_random_uuid() OR ar.end_photo_id = gen_random_uuid()`)).rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).toMatch(/attendance_records_photo_idx/);
      expect(plan).toMatch(/attendance_records_end_photo_idx/);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
  });

  it('rolls back and applies again', async () => {
    await rollback();
    expect(await present()).toEqual([]);
    expect(await one(`SELECT 1 AS x FROM schema_migrations WHERE version = '042_photo_reference_indexes'`)).toBeNull();
    await migrate(getPool());
    expect(await present()).toEqual([...NAMES].sort());
  });
});
