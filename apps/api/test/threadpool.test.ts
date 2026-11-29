/**
 * lib/threadpool.ts sizes libuv's thread pool before anything uses it (docs/audit/PERFORMANCE_TEST_REPORT.md P3).
 * libuv reads UV_THREADPOOL_SIZE once, when the pool is first used, so the module must be the first import of every
 * entry point; a value set in the environment is kept.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config.js';

const API = path.join(REPO_ROOT, 'apps/api');
const sizeIn = (env: Record<string, string | undefined>) => {
  const e = { ...process.env, ...env };
  if (env.UV_THREADPOOL_SIZE === undefined) delete e.UV_THREADPOOL_SIZE;
  return execFileSync(process.execPath, ['--import', 'tsx', '-e', `await import('./src/lib/threadpool.ts'); process.stdout.write(String(process.env.UV_THREADPOOL_SIZE))`], { cwd: API, env: e, encoding: 'utf8' }).trim();
};

describe('thread pool size', () => {
  it('defaults to the CPU count + 2 (at least 4) and keeps a value from the environment', () => {
    const cpus = os.availableParallelism();
    expect(Number(sizeIn({ UV_THREADPOOL_SIZE: undefined }))).toBe(Math.min(64, Math.max(4, cpus + 2)));
    expect(sizeIn({ UV_THREADPOOL_SIZE: '7' })).toBe('7');
  });

  it('is the first import of the API, the worker and the Vercel function', () => {
    const firstImport = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').split('\n').find((l) => /^import\s/.test(l));
    expect(firstImport('apps/api/src/server.ts')).toMatch(/lib\/threadpool\.js'/);
    expect(firstImport('apps/api/src/worker.ts')).toMatch(/lib\/threadpool\.js'/);
    expect(firstImport('deploy/vercel/api/src/entry.ts')).toMatch(/lib\/threadpool\.ts'/);
  });
});
