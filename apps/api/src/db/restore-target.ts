/**
 * Where a restore may go. A restore only ever creates a NEW, empty database next to the live one:
 * the live database, and any other database that already exists, is refused before anything is written.
 */
import pg from 'pg';

export const databaseName = (url: string) => decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));

export function withDatabase(url: string, name: string) {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(name)}`;
  return u.toString();
}

/** The checks that need no database. `confirm` is RESTORE_CONFIRM, required on a production system. */
export function assertRestoreTarget(o: { target: string; liveDatabase: string; production: boolean; confirm?: string }) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(o.target)) throw new Error('The new database name may use only lower-case letters, digits and underscores.');
  if (o.target === o.liveDatabase) throw new Error('Refusing to restore over the live database. Choose a new database name.');
  if (o.production && o.confirm !== o.target) throw new Error(`On a production system set RESTORE_CONFIRM=${o.target} to confirm this restore.`);
}

/** Creates the empty target on the live database's server and returns its URL. Refuses a name already in use. */
export async function prepareRestoreTarget(liveUrl: string, target: string, opts: { production?: boolean; confirm?: string } = {}) {
  const liveDatabase = databaseName(liveUrl);
  assertRestoreTarget({ target, liveDatabase, production: !!opts.production, confirm: opts.confirm });
  const client = new pg.Client({ connectionString: liveUrl });
  await client.connect();
  try {
    if ((await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [target])).rowCount) {
      throw new Error(`Database "${target}" already exists. A restore only creates a new database.`);
    }
    await client.query(`CREATE DATABASE "${target}"`); // the name passed the pattern above
  } finally {
    await client.end();
  }
  const url = withDatabase(liveUrl, target);
  if (databaseName(url) === liveDatabase) throw new Error('Refusing to restore over the live database.');
  return url;
}

/**
 * A dump's row-level security policies name the role requests run as (migration 025). It belongs to the
 * server, not the database, so a dump does not carry it and pg_restore would stop at the first policy.
 */
export async function ensureTenantRole(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'geoattend_tenant') THEN
        CREATE ROLE geoattend_tenant LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$`);
  } catch (err: any) {
    if (err?.code !== '42501') throw err;
    // Found by the database audit: a restore-check login that may create databases but not roles failed every run.
    throw new Error(
      'The role geoattend_tenant does not exist on this PostgreSQL server, and this login may not create roles. ' +
        'Create it once as an administrator: CREATE ROLE geoattend_tenant NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;',
    );
  } finally {
    await client.end();
  }
}

/**
 * Drops a scratch database made by a restore check, as a login that is not a superuser.
 *
 * Found in the backup drill (29 Nov 2026, PostgreSQL 18): right after a large restore an autovacuum worker is busy in the
 * new database, and `DROP DATABASE … WITH (FORCE)` by the verify login fails with "permission denied to terminate
 * process" (only superusers / pg_signal_autovacuum_worker may end it). A plain DROP lets the server stop autovacuum
 * itself, so that is tried first; FORCE only when ordinary sessions of this login remain; another role's session
 * is waited for, up to `waitMs`.
 */
export async function dropScratchDatabase(adminUrl: string, name: string, waitMs = 60_000) {
  if (!/^geoattend_restore_check_\d+$/.test(name)) throw new Error(`Refusing to drop ${name}: not a scratch database.`);
  const deadline = Date.now() + waitMs;
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    for (;;) {
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}"`);
        return;
      } catch (err: any) {
        if (err?.code !== '55006') throw err; // 55006: still in use by other sessions
      }
      try {
        await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        return;
      } catch (err: any) {
        if (err?.code !== '42501' && err?.code !== '55006') throw err; // 42501: a session we may not end
        if (Date.now() >= deadline) throw new Error(`The scratch database ${name} could not be dropped (another role is still connected): drop it by hand.`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Connection settings for pg_dump / pg_restore, so the password is not on the command line. */
export function clientEnvironment(url: string) {
  const u = new URL(url);
  return { password: decodeURIComponent(u.password), url: (u.password = '', u.toString()) };
}
