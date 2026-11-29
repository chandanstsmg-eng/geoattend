/**
 * The dashboard overview's few-second cache (lib/short-cache.ts, analytics.routes.ts; PERFORMANCE_TEST_REPORT.md P1):
 * identical requests share one computation, failures are not kept, and an answer is never shared between companies,
 * between an owner and a supervisor, between two supervisors, or between different filters.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ShortCache } from '../src/lib/short-cache.js';
import { createApp } from '../src/app.js';
import { one, q } from '../src/db/pool.js';
import { dashboardCacheKey, setDashboardCacheForTests } from '../src/modules/reports/analytics.routes.js';
import { adminAgent, createTestDatabase, PASSWORD, seedBase } from './helpers.js';
import { hashPassword } from '../src/lib/password.js';

describe('ShortCache', () => {
  it('shares one computation between identical requests and reuses it for its time, never across keys', async () => {
    const c = new ShortCache<number>(1_000);
    let runs = 0;
    const work = () => new Promise<number>((r) => setTimeout(() => r(++runs), 10));
    const [a, b] = await Promise.all([c.get('k', work), c.get('k', work)]);
    expect([a, b, runs]).toEqual([1, 1, 1]);
    expect(await c.get('other', work)).toBe(2);
    expect(await c.get('k', work)).toBe(1);
    await new Promise((r) => setTimeout(r, 1_100));
    expect(await c.get('k', work)).toBe(3);
  });

  it('does not keep a failure, and stays within its size', async () => {
    const c = new ShortCache<number>(10_000, 3);
    await expect(c.get('k', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await new Promise((r) => setImmediate(r));
    expect(await c.get('k', async () => 7)).toBe(7);
    for (let i = 0; i < 10; i++) await c.get(`x${i}`, async () => i);
    expect((c as any).entries.size).toBe(3);
  });
});

describe('dashboard cache keys', () => {
  const owner = { id: 'u1', orgId: 'org-a', access: 'OWNER', sites: null } as any;
  it('differ by company, role, supervisor, sites and every filter', () => {
    const f = { from: '2026-10-01', to: '2026-10-14', includeSimulated: 'false' };
    const keys = [
      dashboardCacheKey(owner, f),
      dashboardCacheKey({ ...owner, orgId: 'org-b' }, f),
      dashboardCacheKey({ ...owner, access: 'SUPERVISOR', sites: ['w1'] }, f),
      dashboardCacheKey({ ...owner, id: 'u2', access: 'SUPERVISOR', sites: ['w1'] }, f),
      dashboardCacheKey({ ...owner, access: 'MANAGER', sites: ['w1'] }, f),
      dashboardCacheKey({ ...owner, access: 'MANAGER', sites: ['w2'] }, f),
      dashboardCacheKey(owner, { ...f, workplaceId: 'w1' }),
      dashboardCacheKey(owner, { ...f, supervisorId: 's1' }),
      dashboardCacheKey(owner, { ...f, includeSimulated: 'true' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    // Two owners of the same company see the same overview: they may share it.
    expect(dashboardCacheKey({ ...owner, id: 'u9' }, f)).toBe(keys[0]);
  });
});

describe('dashboard with the cache on', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const app = createApp();
  beforeAll(async () => {
    db = await createTestDatabase();
    setDashboardCacheForTests(60_000);
  });
  afterAll(async () => {
    setDashboardCacheForTests(0);
    await db.drop();
  });

  it('each company gets its own answer, and a supervisor gets their own even right after the owner', async () => {
    const A = await seedBase();
    const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id;
    const bEmail = `b-${crypto.randomUUID()}@cache.test`;
    const B = await seedBase(orgB, bEmail);
    await q(`UPDATE workplaces SET name = 'Site of A' WHERE id = $1`, [A.workplaceId]);
    await q(`UPDATE workplaces SET name = 'Site of B' WHERE id = $1`, [B.workplaceId]);
    const wpA2 = (await one(`INSERT INTO workplaces (name, latitude, longitude, radius_m, timezone, org_id) VALUES ('Second site of A', 12.9, 77.6, 50, 'Asia/Kolkata', $1) RETURNING id`, [A.orgId])).id;
    const supEmail = `sup-${crypto.randomUUID()}@cache.test`;
    const sup = (await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', 'Sup A', $3) RETURNING id`, [supEmail, await hashPassword(PASSWORD), A.orgId])).id;
    await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'SUPERVISOR', $2)`, [sup, [wpA2]]);
    const names = (r: any) => r.body.byWorkspace.map((w: any) => w.name).sort();
    const qs = '?from=2026-10-01&to=2026-10-14';
    const a = await adminAgent(app);
    const b = await adminAgent(app, bEmail);
    const s = await adminAgent(app, supEmail);
    const [ra, rb, rs] = await Promise.all([a.agent.get(`/api/v1/analytics/dashboard${qs}`), b.agent.get(`/api/v1/analytics/dashboard${qs}`), s.agent.get(`/api/v1/analytics/dashboard${qs}`)]);
    expect(names(ra)).toEqual(['Second site of A', 'Site of A']);
    expect(names(rb)).toEqual(['Site of B']);
    expect(names(rs)).toEqual(['Second site of A']);
    // Again, now from the cache: still each their own.
    expect(names(await b.agent.get(`/api/v1/analytics/dashboard${qs}`))).toEqual(['Site of B']);
    expect(names(await s.agent.get(`/api/v1/analytics/dashboard${qs}`))).toEqual(['Second site of A']);
    expect(names(await a.agent.get(`/api/v1/analytics/dashboard${qs}`))).toEqual(['Second site of A', 'Site of A']);
    // Another filter is another answer.
    expect(names(await a.agent.get(`/api/v1/analytics/dashboard${qs}&workplaceId=${A.workplaceId}`))).toEqual(['Site of A']);
  });
});
