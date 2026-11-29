/**
 * Thin wrapper over node-postgres. Every query is parameterised; there is no
 * string-built SQL with user input anywhere in the code base.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import pg from 'pg';
import { config } from '../config.js';

// Return BIGINT/NUMERIC as JS numbers (values here are small) and keep DATE as text.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number.parseInt(v, 10));
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number.parseFloat(v));
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

/**
 * Two database logins, two pools.
 *
 * Inside `withOrg` a query uses the restricted login, geoattend_tenant, with the company set on the
 * connection. That login owns nothing, cannot bypass row-level security and cannot become any other
 * role, so the database's own policies (migration 025) keep other companies out whatever the query says.
 * Every signed-in request (lib/http.ts mount) and every background job (modules/jobs/runner.ts) runs there.
 *
 * `asSystem`, and code outside any request (migrations, scripts), uses the owner login, which is not
 * limited by the policies. docs/COMPANY-ISOLATION.md lists what may do that.
 */
export const TENANT_ROLE = 'geoattend_tenant';
const scope = new AsyncLocalStorage<{ orgId: string | null; supervisorId?: string | null }>();
/**
 * Runs `fn` as the company `orgId`. `supervisorId` (a signed-in supervisor, or an owner's "as this supervisor
 * sees it" filter) also limits employee rows to that supervisor's team (lib/tenancy.ts teamFilter).
 */
export const withOrg = <T>(orgId: string, fn: () => T, supervisorId: string | null = null): T => scope.run({ orgId, supervisorId }, fn);
/** The same company, seen as `supervisorId` sees it (only ever narrows). */
export const asSupervisor = <T>(supervisorId: string, fn: () => T): T => scope.run({ orgId: currentOrg(), supervisorId }, fn);
export const asSystem = <T>(fn: () => T): T => scope.run({ orgId: null }, fn);
/** The company of the current request; null for system work. */
export const currentOrg = () => scope.getStore()?.orgId ?? null;
const currentSupervisor = () => scope.getStore()?.supervisorId ?? null;

/**
 * `onClient(client, fn)`: queries in `fn` that name no connection (`q`, `one`, `qPrepared` without `db`) run on
 * `client` (an open transaction) instead of taking another connection from the pool, as long as they run as the
 * same company and supervisor the client was set up for (any other scope, e.g. asSystem, still takes its own).
 * For reads without a `db` argument run while a transaction holds a lock (payroll approval), so it does not hold
 * one connection while waiting for more. `tx` inside still opens its own transaction.
 */
const bound = new AsyncLocalStorage<{ client: pg.PoolClient; key: string }>();
const scopeKey = () => `${currentOrg() ?? ''}|${currentSupervisor() ?? ''}`;
export const onClient = <T>(client: pg.PoolClient, fn: () => Promise<T>): Promise<T> => bound.run({ client, key: scopeKey() }, fn);
const boundClient = () => {
  const b = bound.getStore();
  return b && b.key === scopeKey() ? b.client : null;
};

/**
 * Sets the company (and supervisor) on a restricted connection. Sent on every checkout, never trusted from an earlier
 * use: a statement that changed app.org_id itself on a pooled connection (only possible by SQL injection) would
 * otherwise carry into the next request that got the connection (audit finding T-04). The restricted pool runs in
 * pipeline mode, so this is written in the same round trip as the first query and costs no extra wait. It is not
 * awaited here: `withClient` checks its outcome before handing back any result.
 */
const SET_COMPANY = `SELECT set_config('app.org_id', $1, false), set_config('app.supervisor_id', $2, false)`;
const applyCompany = (client: pg.PoolClient, orgId: string, supervisorId: string | null): Promise<Error | null> =>
  client.query(SET_COMPANY, [orgId, supervisorId ?? '']).then(
    () => null,
    (err: Error) => err,
  );

let tenant: pg.Pool | null = null;

/** The owner login's URL with the restricted login in it, for development and tests. */
function derivedTenantUrl(ownerUrl: string) {
  const u = new URL(ownerUrl);
  const secret = crypto.createHash('sha256').update(`geoattend-tenant-login:${decodeURIComponent(u.password)}`).digest('hex');
  u.username = TENANT_ROLE;
  u.password = secret;
  return { url: u.toString(), secret };
}

const ownerUrl = () => (getPool() as any).options.connectionString as string;

export function getTenantPool(): pg.Pool {
  if (!tenant) {
    // Pipeline mode: a query is written without waiting for the previous answer (each still has its own Sync, so an
    // error affects that query only). Lets the company setting share the first query's round trip (applyCompany).
    tenant = newPool(config.tenantDatabaseUrl || derivedTenantUrl(ownerUrl()).url, 15, true);
  }
  return tenant;
}

/**
 * Development and tests: gives the restricted login the password derived from the owner's, if it does
 * not work yet. In production the password is set once by whoever creates the role.
 */
export async function prepareTenantLogin() {
  if (config.tenantDatabaseUrl) return;
  const { url, secret } = derivedTenantUrl(ownerUrl());
  const works = async () => {
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      return true;
    } catch {
      return false;
    } finally {
      await c.end().catch(() => undefined);
    }
  };
  for (let i = 0; i < 20 && !(await works()); i++) {
    // Not a parameter: ALTER ROLE takes none. The value is hexadecimal, from the hash above.
    await getPool().query(`ALTER ROLE ${TENANT_ROLE} PASSWORD '${secret}'`).catch(() => undefined); // parallel starts may collide; look again
    await new Promise((r) => setTimeout(r, 50 * i));
  }
}

/**
 * Roles `role` is a member of (directly or through other roles) that are superusers, bypass row-level security or
 * can create roles: one SET ROLE away from every company. E.g. a role made in Neon's console or API is a member of
 * neon_superuser, which has BYPASSRLS, CREATEROLE and CREATEDB.
 */
export async function escalationRoles(role: string): Promise<string[]> {
  const rows = await asSystem(() =>
    q<{ rolname: string }>(
      `SELECT x.rolname FROM pg_roles r JOIN pg_roles x ON x.oid <> r.oid
       WHERE r.rolname = $1 AND (x.rolsuper OR x.rolbypassrls OR x.rolcreaterole) AND pg_has_role(r.oid, x.oid, 'MEMBER')
       ORDER BY x.rolname`,
      [role],
    ),
  );
  return rows.map((r) => r.rolname);
}

/** Everything wrong with the two database logins, as readable lines. */
export async function databaseRoleProblems() {
  const problems: string[] = [];
  const t = await withOrg('00000000-0000-0000-0000-000000000000', () =>
    one(`SELECT current_user AS name, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
                (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid AND c.relnamespace = 'public'::regnamespace) AS owned,
                pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'users'::regclass), 'MEMBER') AS can_become_owner
         FROM pg_roles r WHERE r.rolname = current_user`),
  );
  const escalates = await escalationRoles(t!.name);
  if (escalates.length) problems.push(`The restricted login ${t!.name} is a member of ${escalates.join(', ')}, which can bypass row-level security or create roles. Create it with SQL (CREATE ROLE), not in a hosting console.`);
  if (t!.rolsuper) problems.push(`The restricted login ${t!.name} is a superuser.`);
  if (t!.rolbypassrls) problems.push(`The restricted login ${t!.name} can bypass row-level security.`);
  if (t!.rolcreaterole || t!.rolcreatedb) problems.push(`The restricted login ${t!.name} can create roles or databases.`);
  if (t!.owned > 0) problems.push(`The restricted login ${t!.name} owns tables, so row-level security does not apply to it.`);
  if (t!.can_become_owner) problems.push(`The restricted login ${t!.name} can become the table owner.`);
  const o = await asSystem(() => one(`SELECT current_user AS name, rolsuper FROM pg_roles WHERE rolname = current_user`));
  if (o!.rolsuper) problems.push(`The owner login ${o!.name} is a superuser. Use an ordinary owner in production.`);
  return problems;
}

/** A failure of the connection itself, not of a query or of the application's own rules. */
const connectionFault = (err: any) => !(err instanceof pg.DatabaseError) && /timeout|terminated|ECONN|EPIPE|not queryable/i.test(`${err?.code} ${err?.message}`);

/** Checks out a connection for the current scope. A broken connection is not returned to the pool. */
async function withClient<T>(fn: (client: pg.PoolClient, markBroken: (err: Error) => void) => Promise<T>): Promise<T> {
  const orgId = currentOrg();
  const client = await (orgId ? getTenantPool() : getPool()).connect();
  const ignore = () => undefined; // a dropped connection fails the running query; it must not crash the process
  client.on('error', ignore);
  let failure: Error | undefined;
  const setting = orgId ? applyCompany(client, orgId, currentSupervisor()) : null;
  /** A failed company setting fails the call whatever `fn` did, and the connection is not reused. */
  const settingFailed = async () => {
    const err = setting && (await setting);
    if (err) failure = err;
    return err;
  };
  try {
    const result = await fn(client, (err) => (failure = err));
    const err = await settingFailed();
    if (err) throw err;
    return result;
  } catch (err: any) {
    const setErr = await settingFailed();
    if (setErr) throw setErr;
    if (connectionFault(err)) failure = err;
    throw err;
  } finally {
    client.removeListener('error', ignore);
    // A connection left inside a transaction (a stray BEGIN) must not be handed to the next request either.
    if (!failure && orgId && client.getTransactionStatus?.() !== 'I') failure = new Error('connection left inside a transaction');
    client.release(failure);
  }
}

let pool: pg.Pool | null = null;

function newPool(connectionString: string, max: number, pipeline = false) {
  // Explicit timeouts: without them a request (or the watchdog) can wait forever on a dead server.
  const p = new pg.Pool({
    connectionString,
    max,
    pipeline,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // A backstop for a dead server or network. Before it, the server's own statement_timeout cancels the query (a
    // client-side timeout alone left the statement running on the server after the request had given up).
    query_timeout: config.dbStatementTimeoutMs + 5_000,
    keepAlive: true,
    // Timestamps and interval arithmetic must not depend on how the server happens to be configured.
    options: `-c TimeZone=UTC -c statement_timeout=${config.dbStatementTimeoutMs} -c idle_in_transaction_session_timeout=${config.dbIdleInTransactionMs}`,
  });
  p.on('error', () => {
    /* idle client errors are surfaced on next query */
  });
  return p;
}

export function initPool(connectionString: string) {
  pool = newPool(connectionString, 8); // sign-in, sign-up and job scheduling only
  if (tenant) void tenant.end().catch(() => undefined);
  tenant = null;
  return pool;
}

export function getPool(): pg.Pool {
  if (!pool) throw new Error('Database pool not initialised');
  return pool;
}

export async function closePool() {
  if (tenant) await tenant.end();
  tenant = null;
  if (pool) await pool.end();
  pool = null;
}

export type Queryable = pg.Pool | pg.PoolClient;

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], db?: Queryable): Promise<T[]> {
  // A transaction's client is already set; anything else takes a connection set to the current scope.
  if (db && !(db instanceof pg.Pool)) return (await db.query<T>(text, params as any[])).rows;
  const b = !db && boundClient();
  if (b) return (await b.query<T>(text, params as any[])).rows;
  return withClient(async (client) => (await client.query<T>(text, params as any[])).rows);
}

/**
 * The same as `q`, for a query that runs many times per request and costs more to plan than to run:
 * each connection keeps the plan. Nothing about the company is baked into it: row security reads
 * app.org_id when the query runs, and PostgreSQL replans when the role changes. Needs a direct or
 * session-mode connection, which the company setting requires anyway (docs/COMPANY-ISOLATION.md).
 * `text` must be the same every time for a given `name`.
 */
export async function qPrepared<T extends pg.QueryResultRow = any>(name: string, text: string, params: unknown[]): Promise<T[]> {
  const b = boundClient();
  if (b) return (await b.query<T>({ name, text, values: params as any[] })).rows;
  return withClient(async (client) => (await client.query<T>({ name, text, values: params as any[] })).rows);
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], db?: Queryable): Promise<T | null> {
  const rows = await q<T>(text, params, db);
  return rows[0] ?? null;
}

/** Runs `fn` in a transaction; rolls back on throw. */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withClient(async (client, markBroken) => {
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(markBroken); // a connection left inside a transaction must not be reused
      throw err;
    }
  });
}
