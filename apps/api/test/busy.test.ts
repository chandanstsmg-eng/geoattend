/**
 * lib/busy.ts: the per-process gates for heavy exports and password hashing (docs/audit/PERFORMANCE_TEST_REPORT.md P2, P3).
 */
import { describe, expect, it } from 'vitest';
import { BusyError, Gate, wantsFile } from '../src/lib/busy.js';

const busy = () => new BusyError('TEST_BUSY', 'busy', 7);
const tick = () => new Promise((r) => setImmediate(r));

describe('Gate', () => {
  it('runs at most `limit` at once and hands each freed slot to the next in line, in order', async () => {
    const g = new Gate(2, 10, 0, busy);
    let running = 0;
    let most = 0;
    const order: number[] = [];
    const job = (i: number) =>
      g.run(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        order.push(i);
        running--;
      });
    await Promise.all([0, 1, 2, 3, 4, 5].map(job));
    expect(most).toBe(2);
    expect(order.slice(2)).toEqual([2, 3, 4, 5]);
    expect(g.active).toBe(0);
    expect(g.waiting).toBe(0);
  });

  it('refuses with a BusyError (503, Retry-After) once the queue is full, and recovers', async () => {
    const g = new Gate(1, 1, 0, busy);
    const r1 = await g.acquire();
    const second = g.acquire(); // queued
    await expect(g.acquire()).rejects.toMatchObject({ status: 503, code: 'TEST_BUSY', retryAfterSec: 7 });
    expect(g.refused).toBe(1);
    r1();
    const r2 = await second;
    r2();
    r2(); // a second release changes nothing
    expect(g.active).toBe(0);
    const r3 = await g.acquire();
    r3();
  });

  it('a queued request that waits too long is refused and leaves the queue', async () => {
    const g = new Gate(1, 5, 30, busy);
    const r1 = await g.acquire();
    await expect(g.acquire()).rejects.toBeInstanceOf(BusyError);
    expect(g.waiting).toBe(0);
    r1();
    expect(g.active).toBe(0);
  });

  it('a failing job releases its slot', async () => {
    const g = new Gate(1, 5, 0, busy);
    await expect(g.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await tick();
    expect(g.active).toBe(0);
  });
});

describe('wantsFile', () => {
  const req = (path: string, query: Record<string, string> = {}) => ({ path, query }) as any;
  it('file paths and file formats are files; JSON previews are not', () => {
    expect(wantsFile(req('/attendance.csv'))).toBe(true);
    expect(wantsFile(req('/reports/payslips/2026-10.zip'))).toBe(true);
    expect(wantsFile(req('/monthly', { format: 'xlsx' }))).toBe(true);
    expect(wantsFile(req('/2026-10/register', { format: 'pdf' }))).toBe(true);
    expect(wantsFile(req('/monthly'))).toBe(false);
    expect(wantsFile(req('/monthly', { format: 'json' }))).toBe(false);
  });
});
