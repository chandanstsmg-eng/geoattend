/**
 * Sizes libuv's thread pool before anything uses it. It must be the FIRST import of every entry point (server.ts,
 * worker.ts, the Vercel entry): libuv creates the pool once, at the first file, crypto (scrypt), DNS or zlib task,
 * with the UV_THREADPOOL_SIZE of that moment, and never resizes it. ES modules run their imports in order, so
 * setting it here, before the other imports, is early enough; set in the process environment (systemd unit,
 * docker-compose, Vercel project) it is safest, and a value set there is kept.
 *
 * Why: password hashing (scrypt, lib/password.ts) is CPU work on this pool. With the default 4 threads, 4 sign-ins
 * at once took every thread, and file I/O and the DNS look-ups of new database connections waited behind them
 * (docs/audit/PERFORMANCE_TEST_REPORT.md P3). Default here: the CPU count + 2, at least 4; lib/busy.ts lets
 * hashing use all but two of them.
 */
import os from 'node:os';

if (!process.env.UV_THREADPOOL_SIZE) {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  process.env.UV_THREADPOOL_SIZE = String(Math.min(64, Math.max(4, cpus + 2)));
}

export {};
