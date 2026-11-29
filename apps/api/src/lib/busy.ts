/**
 * Per-process limits on work that saturates one resource of the API process, so a burst of it cannot stall
 * everyone else on the same process (docs/audit/PERFORMANCE_TEST_REPORT.md, P2 and P3).
 *
 *   exports    heavy report files (Excel, PDF, long CSVs, all-employee statements) build on the one JavaScript
 *              thread: at most EXPORT_CONCURRENCY run at once, up to EXPORT_QUEUE wait their turn, the rest are
 *              answered 503 EXPORTS_BUSY with Retry-After.
 *   passwords  scrypt runs on libuv's thread pool, which also serves file reads/writes, DNS look-ups (database
 *              connections) and zlib. At most `poolSize - 1` hashes run at once, so one thread always stays free
 *              for the rest (with libuv's default 4: 3 hashes); up to PASSWORD_QUEUE sign-ins wait (each for at most PASSWORD_WAIT_MS), the rest get
 *              503 SIGN_IN_BUSY with Retry-After. The hash parameters themselves are not changed (lib/password.ts).
 *
 * The limits are per process (per Vercel function instance, per API process on a server).
 */
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './errors.js';

/** An HttpError the error handler answers with a Retry-After header. */
export class BusyError extends HttpError {
  constructor(code: string, message: string, public retryAfterSec: number) {
    super(503, code, message);
  }
}

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

/** A counting semaphore with a bounded queue. `acquire` resolves with a release function (safe to call twice). */
export class Gate {
  active = 0;
  private readonly queue: Waiter[] = [];
  /** Requests refused because the queue was full or the wait ran out (since start; for tests and logs). */
  refused = 0;

  constructor(
    readonly limit: number,
    readonly maxQueue: number,
    readonly maxWaitMs: number,
    private readonly busy: () => BusyError,
  ) {}

  get waiting() {
    return this.queue.length;
  }

  acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve(this.releaser());
    }
    if (this.queue.length >= this.maxQueue) {
      this.refused++;
      return Promise.reject(this.busy());
    }
    return new Promise((resolve, reject) => {
      const w: Waiter = { resolve, reject, timer: null };
      if (this.maxWaitMs > 0) {
        w.timer = setTimeout(() => {
          const i = this.queue.indexOf(w);
          if (i >= 0) this.queue.splice(i, 1);
          this.refused++;
          reject(this.busy());
        }, this.maxWaitMs);
        w.timer.unref?.();
      }
      this.queue.push(w);
    });
  }

  /** Runs `fn` holding a slot. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private releaser() {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.queue.shift();
      if (next) {
        if (next.timer) clearTimeout(next.timer);
        next.resolve(this.releaser()); // the slot passes straight to the next in line
      } else this.active--;
    };
  }
}

const int = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : def;
};

// ── heavy exports ──

export const exportGate = new Gate(
  int(process.env.EXPORT_CONCURRENCY, 2, 1, 16),
  int(process.env.EXPORT_QUEUE, 8, 0, 200),
  // A queued export waits at most this long for its turn (the one ahead of it may take tens of seconds).
  int(process.env.EXPORT_WAIT_MS, 90_000, 1_000, 600_000),
  () => new BusyError('EXPORTS_BUSY', 'The server is busy preparing other report files. Try again in a minute.', 30),
);

/** A request for a file (not the JSON preview of a report): `.csv` / `.pdf` / `.zip` paths, or `format=csv|xlsx|pdf`. */
export const wantsFile = (req: Request) => /\.(csv|pdf|zip)$/i.test(req.path) || ['csv', 'xlsx', 'pdf'].includes(String(req.query?.format ?? ''));

/**
 * Route middleware (after sign-in): a heavy export waits for a slot of exportGate and holds it until its response
 * has finished or the client has gone. `always`: also when no file format is asked for (a route that only makes files).
 */
export function heavyExport(opts: { always?: boolean } = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!opts.always && !wantsFile(req)) return next();
    let gone = false;
    const markGone = () => void (gone = true);
    res.once('close', markGone);
    exportGate.acquire().then(
      (release) => {
        res.off('close', markGone);
        if (gone) return release(); // the client gave up while waiting
        res.once('close', release);
        res.once('finish', release);
        next();
      },
      (err) => {
        res.off('close', markGone);
        next(err);
      },
    );
  };
}

/** Lets other requests run: awaited every few hundred rows while a file is built. */
export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

// ── password hashing ──

/**
 * libuv's thread-pool size: UV_THREADPOOL_SIZE as the process was started with (lib/threadpool.ts records it before
 * `.env` is loaded; a value set later does not resize the pool), else libuv's default 4.
 */
export const threadPoolSize = () => {
  const atStart = (globalThis as Record<symbol, string | null | undefined>)[Symbol.for('timesync.uvThreadPoolAtStart')];
  return int(atStart === undefined ? process.env.UV_THREADPOOL_SIZE : (atStart ?? undefined), 4, 1, 1024);
};

export const passwordGate = new Gate(
  int(process.env.PASSWORD_HASH_CONCURRENCY, Math.max(1, threadPoolSize() - 1), 1, 1024),
  int(process.env.PASSWORD_QUEUE, 100, 0, 10_000),
  int(process.env.PASSWORD_WAIT_MS, 18_000, 1_000, 120_000),
  () => new BusyError('SIGN_IN_BUSY', 'Many people are signing in at once. Try again in a few seconds.', 5),
);
