/**
 * The TimeSync API as one Vercel function (Node.js runtime). Built by ../build.mjs into
 * out/.vercel/output/functions/index.func/index.mjs and deployed prebuilt (see ../README.md).
 * Imports the API from this repository, so what is deployed is what is committed.
 */
import '../../../../apps/api/src/lib/threadpool.ts'; // first: sizes libuv's thread pool (UV_THREADPOOL_SIZE) before anything uses it
import './env.ts'; // next, before any other import: sets NODE_ENV=production and maps the database variables before config.ts loads
import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { assertRuntimeConfig, config } from '../../../../apps/api/src/config.ts';
import { databaseRoleProblems, initPool } from '../../../../apps/api/src/db/pool.ts';
import { createApp } from '../../../../apps/api/src/app.ts';
import { assertFieldKey } from '../../../../apps/api/src/lib/field-crypto.ts';
import { sweepOnce } from '../../../../apps/api/src/modules/jobs/sweeper.ts';
import { logger } from '../../../../apps/api/src/lib/logger.ts';

// The same refusals as server.ts: weak or placeholder secrets, http addresses, DEMO_MODE, insecure cookies,
// missing restricted login, unsupported photo storage… A function that throws here never serves a request.
assertRuntimeConfig();
assertFieldKey();
if (!config.externalDatabaseUrl) throw new Error('DATABASE_URL (or GA_DATABASE_URL) is required on Vercel.');
// Migrations are not run here: they run once, from a workstation, before the deploy (README.md).
initPool(config.externalDatabaseUrl);
const app = createApp();

// server.ts refuses to start when the database logins are wrong (superuser, BYPASSRLS, shared login…). A function
// has no start-up step that can fail, so it checks once per instance and answers 503 to everything until fixed.
let ready: Promise<void> | null = null;
const checkLogins = () =>
  (ready ??= databaseRoleProblems().then((problems) => {
    if (problems.length && config.isProduction) {
      logger.fatal({ problems }, 'Refusing to serve in production: database logins are unsafe');
      throw new Error('database logins are unsafe');
    }
    for (const p of problems) logger.warn(p);
  }).catch((err) => {
    ready = null; // a database that was briefly unreachable is checked again on the next request
    throw err;
  }));

// Vercel keeps no worker running, so background jobs (no-shows, silent phones, auto-close, notifications…) run
// after a request, at most once a minute per instance. Jobs hold database leases, so instances never double-run one.
// The Vercel cron call to /health/sweep (CRON_SECRET) covers the hours when nobody uses the app.
const SWEEP_EVERY_MS = 60_000;
let lastSweep = 0;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    await checkLogins();
  } catch {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'The service is temporarily unavailable.' } }));
    return;
  }
  const now = Date.now();
  if (now - lastSweep > SWEEP_EVERY_MS && !req.url?.startsWith('/health')) {
    lastSweep = now;
    waitUntil(sweepOnce().catch((err) => logger.error({ err }, 'background sweep failed')));
  }
  return app(req as any, res as any);
}
