/**
 * The size of libuv's thread pool as this process really has it. It must be the FIRST import of every entry point
 * (server.ts, worker.ts, the Vercel function), so it reads UV_THREADPOOL_SIZE before config.ts loads `.env`.
 *
 * libuv creates the pool once, at its first file, crypto (scrypt), DNS or zlib task, and Node itself uses it while
 * loading the application's modules. Setting UV_THREADPOOL_SIZE from code is therefore too late: measured on Node 24
 * (Windows), a file read queued behind six long hashes waited 393-589 ms with the variable set by the first line of
 * the program, and 0 ms with it set in the environment before start. So the value has to come from the process
 * environment: the systemd unit or docker-compose (`.env` passed as `env_file` counts, the container gets it at
 * start), or the Vercel project's environment variables. A value that only `.env` loaded by the API itself provides
 * (`npm start` outside docker) is too late and is ignored here.
 *
 * Why it matters: password hashing (scrypt, lib/password.ts) is CPU work on this pool, and with the default 4 threads,
 * 4 sign-ins at once took every thread while file I/O and the DNS look-ups of new database connections waited
 * (docs/audit/PERFORMANCE_TEST_REPORT.md P3). lib/busy.ts lets hashing use all but two threads of what this reports.
 */
const KEY = Symbol.for('timesync.uvThreadPoolAtStart');
(globalThis as Record<symbol, unknown>)[KEY] = process.env.UV_THREADPOOL_SIZE ?? null;

/** UV_THREADPOOL_SIZE as the process was started with (null: not set, libuv's default 4), or undefined when this module was not loaded first. */
export const threadPoolAtStart = (): string | null | undefined => (globalThis as Record<symbol, string | null | undefined>)[KEY];

export {};
