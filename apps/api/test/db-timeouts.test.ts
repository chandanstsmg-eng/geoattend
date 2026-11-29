/**
 * Database audit (connection settings): the server itself cancels a statement that runs too long, and ends a session
 * left idle inside a transaction, on both logins. Migrations, and waiting for another instance's migrations, are not
 * limited. The limits are lowered here (before the configuration is first read) so the test runs in a second.
 */
process.env.DB_STATEMENT_TIMEOUT_MS = '600';
process.env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = '700';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let db: { drop(): Promise<void> };
let pool: typeof import('../src/db/pool.js');
beforeAll(async () => {
  const { createTestDatabase } = await import('./helpers.js');
  db = await createTestDatabase();
  pool = await import('../src/db/pool.js');
});
afterAll(async () => {
  await db.drop();
});

describe('statement and idle-transaction limits', () => {
  it('are set by the server on the owner and the restricted login', async () => {
    const { one, asSystem, withOrg } = pool;
    const { DEFAULT_ORG_ID } = await import('../src/lib/tenancy.js');
    for (const run of [<T>(f: () => T) => asSystem(f), <T>(f: () => T) => withOrg(DEFAULT_ORG_ID, f)]) {
      const r = await run(() => one(`SELECT current_setting('statement_timeout') AS s, current_setting('idle_in_transaction_session_timeout') AS i`));
      expect(r).toEqual({ s: '600ms', i: '700ms' });
    }
  });

  it('a statement over the limit is cancelled by the server, and the connection stays usable', async () => {
    const { q, one, withOrg } = pool;
    const { DEFAULT_ORG_ID } = await import('../src/lib/tenancy.js');
    await withOrg(DEFAULT_ORG_ID, async () => {
      await expect(q('SELECT pg_sleep(2)')).rejects.toMatchObject({ code: '57014' });
      expect(await one('SELECT 1 AS ok')).toEqual({ ok: 1 });
    });
  });

  it('a transaction left idle is ended by the server, releasing its locks', async () => {
    const { getPool } = pool;
    const c = await getPool().connect();
    c.on('error', () => undefined);
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM users LIMIT 1 FOR UPDATE');
    await new Promise((r) => setTimeout(r, 1500));
    await expect(c.query('SELECT 1')).rejects.toBeTruthy();
    c.release(true);
  });

  it('migrations wait for another instance past the statement limit, and run without it', async () => {
    const { getPool } = pool;
    const { migrate } = await import('../src/db/migrate.js');
    const other = new pg.Client({ connectionString: (getPool() as any).options.connectionString });
    await other.connect();
    await other.query('SELECT pg_advisory_lock(727021)'); // the runner's lock, held by "another instance"
    const release = setTimeout(() => void other.query('SELECT pg_advisory_unlock(727021)'), 1500);
    const t = Date.now();
    await migrate(getPool());
    expect(Date.now() - t).toBeGreaterThanOrEqual(1400);
    clearTimeout(release);
    await other.end();
    // The connection the runner used went back to the pool with the ordinary limit.
    const limits = await Promise.all(Array.from({ length: 8 }, () => getPool().query(`SELECT current_setting('statement_timeout') AS s`)));
    for (const r of limits) expect(r.rows[0].s).toBe('600ms');
  });
});
