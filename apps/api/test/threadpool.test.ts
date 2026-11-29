/**
 * libuv's thread pool (docs/audit/PERFORMANCE_TEST_REPORT.md P3). UV_THREADPOOL_SIZE only works when it is in the
 * environment the process starts with; lib/threadpool.ts, the first import of every entry point, records that value
 * before `.env` is loaded, and the password gate (lib/busy.ts) sizes itself from it, never from a later value.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config.js';

const API = path.join(REPO_ROOT, 'apps/api');
const run = (env: Record<string, string | undefined>, code: string) => {
  const e: NodeJS.ProcessEnv = { ...process.env, ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  return execFileSync(process.execPath, ['--import', 'tsx', '-e', code], { cwd: API, env: e, encoding: 'utf8' }).trim();
};
const gate = `await import('./src/lib/threadpool.ts'); process.env.UV_THREADPOOL_SIZE = '64'; /* as .env would, too late */ const b = await import('./src/lib/busy.ts'); process.stdout.write(JSON.stringify({ pool: b.threadPoolSize(), hashes: b.passwordGate.limit }))`;

describe('thread pool size', () => {
  it('the password gate uses the pool the process started with: libuv default 4 (2 hashes), or the environment', () => {
    expect(JSON.parse(run({ UV_THREADPOOL_SIZE: undefined, PASSWORD_HASH_CONCURRENCY: undefined }, gate))).toEqual({ pool: 4, hashes: 2 });
    expect(JSON.parse(run({ UV_THREADPOOL_SIZE: '10', PASSWORD_HASH_CONCURRENCY: undefined }, gate))).toEqual({ pool: 10, hashes: 8 });
    expect(os.availableParallelism()).toBeGreaterThan(0);
  });

  it('is the first import of the API, the worker and the Vercel function (before config.ts loads .env)', () => {
    const firstImport = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').split('\n').find((l) => /^import\s/.test(l));
    expect(firstImport('apps/api/src/server.ts')).toMatch(/lib\/threadpool\.js'/);
    expect(firstImport('apps/api/src/worker.ts')).toMatch(/lib\/threadpool\.js'/);
    expect(firstImport('deploy/vercel/api/src/entry.ts')).toMatch(/lib\/threadpool\.ts'/);
  });

  it('docker-compose gives the API a thread pool at start', () => {
    expect(fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.yml'), 'utf8')).toMatch(/UV_THREADPOOL_SIZE: \$\{UV_THREADPOOL_SIZE:-\d+\}/);
  });
});
