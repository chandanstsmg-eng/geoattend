/**
 * The busy gates seen from outside (docs/audit/PERFORMANCE_TEST_REPORT.md P2, P3): a full sign-in queue answers
 * 503 SIGN_IN_BUSY and a full export queue 503 EXPORTS_BUSY, both with Retry-After and a clear message; JSON
 * previews of reports are never held up by the export gate; every slot is given back.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { one } from '../src/db/pool.js';
import { exportGate, passwordGate, type Gate } from '../src/lib/busy.js';
import { adminAgent, createEmployee, createTestDatabase, PASSWORD, seedBase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
const app = createApp();
beforeAll(async () => {
  db = await createTestDatabase();
  await seedBase();
});
afterAll(async () => {
  await db.drop();
});

/** Takes every slot and fills the queue of `g`; returns a function that gives everything back. */
async function fill(g: Gate) {
  const held: Array<() => void> = [];
  for (let i = 0; i < g.limit; i++) held.push(await g.acquire());
  const queued = Array.from({ length: g.maxQueue }, () => g.acquire().then((r) => held.push(r), () => undefined));
  return async () => {
    while (held.length || g.waiting) {
      held.shift()?.();
      await new Promise((r) => setImmediate(r));
    }
    await Promise.all(queued);
    while (held.length) held.shift()!();
  };
}

describe('sign-in under a burst', () => {
  it('answers 503 SIGN_IN_BUSY with Retry-After when the hashing queue is full, and signs in once it drains', async () => {
    const e = await createEmployee();
    const free = await fill(passwordGate);
    const busy = await request(app).post('/api/v1/auth/login').send({ email: e.email, password: PASSWORD, client: 'mobile' });
    await free();
    expect(busy.status).toBe(503);
    expect(busy.headers['retry-after']).toBe('5');
    expect(busy.body.error).toMatchObject({ code: 'SIGN_IN_BUSY', message: expect.stringMatching(/Try again in a few seconds/) });
    expect(passwordGate.active).toBe(0);
    // A refusal for load is not a failed attempt: it never counts towards locking the account.
    expect((await one('SELECT failed_login_count FROM users WHERE id = $1', [e.id])).failed_login_count).toBe(0);
    await request(app).post('/api/v1/auth/login').send({ email: e.email, password: PASSWORD, client: 'mobile' }).expect(200);
  });
});

describe('heavy exports', () => {
  it('a file waits for a slot or is refused with 503 EXPORTS_BUSY; the JSON preview is not held up; slots are given back', async () => {
    const { agent } = await adminAgent(app);
    const range = 'from=2026-10-01&to=2026-10-31';
    await agent.get(`/api/v1/reports/attendance.csv?${range}`).expect(200);
    expect(exportGate.active).toBe(0);

    const free = await fill(exportGate);
    const refused = await agent.get(`/api/v1/reports/attendance.csv?${range}&format=xlsx`);
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('30');
    expect(refused.body.error).toMatchObject({ code: 'EXPORTS_BUSY', message: expect.stringMatching(/busy preparing other report files/) });
    // The JSON report (not a file) is answered while the export slots are all taken.
    await agent.get(`/api/v1/reports/hours?${range}`).expect(200);
    await agent.get('/api/v1/reports/monthly?month=2026-10').expect(200);
    await free();

    // Queued, not refused: one slot free, so the export runs as soon as the holder lets go.
    const held: Array<() => void> = [];
    for (let i = 0; i < exportGate.limit; i++) held.push(await exportGate.acquire());
    const waiting = agent.get(`/api/v1/reports/monthly.csv?month=2026-10`).then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    expect(exportGate.waiting).toBe(1);
    held.forEach((r) => r());
    expect((await waiting).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(exportGate.active).toBe(0);
    expect(exportGate.waiting).toBe(0);
  });
});
