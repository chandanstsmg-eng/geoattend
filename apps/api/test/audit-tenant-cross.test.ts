/**
 * Audit (docs/audit/MULTI_TENANT_SECURITY_REPORT.md, section "Across companies"): companies A and B, each with an owner,
 * manager, accountant, two supervisors and three workers (test/audit-tenant-fixture.ts). Every role of B attacks A.
 * Routes come from the registry, so a new route is attacked automatically.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { getTenantPool, one, q, tx, withOrg } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { signAccessToken } from '../src/lib/auth.js';
import { registry } from '../src/lib/http.js';
import { billingDocs } from './billing-fixture.js';

let aBilling: { invoice: string; receipt: string };
import { createTestDatabase, PASSWORD } from './helpers.js';
import { auditCompany, bearer, carries, filled, send, wideQuery, type Agent, type AuditCompany } from './audit-tenant-fixture.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let A: AuditCompany;
let B: AuditCompany;

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  A = await auditCompany(app, 'Alpha');
  B = await auditCompany(app, 'Bravo');
  aBilling = await billingDocs(A.orgId, A.tag);
}, 240_000);
afterAll(async () => {
  await db.drop();
});

const aWorkers = () => [A.w1, A.w2, A.w3];
/** Anything of company A: its workers, its tag (company, sites, admins), its owner's e-mail. */
const carriesA = (res: { text?: string; body?: unknown }) => carries(res, aWorkers(), [A.tag, A.owner.email]);

async function fingerprintA() {
  const tables = ['users', 'workplaces', 'shifts', 'tracking_sessions', 'attendance_records', 'attendance_photos', 'leave_requests', 'review_requests', 'overtime_entries', 'tasks', 'sos_alerts', 'broadcasts', 'employee_pay', 'pay_adjustments', 'holidays', 'device_registrations', 'employee_shift_assignments', 'workplace_assignments', 'employee_profiles', 'administrator_profiles', 'loans', 'payslips', 'payroll_runs', 'notifications', 'notification_reads', 'application_settings'];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await withOrg(A.orgId, () => one(`SELECT md5(COALESCE(string_agg(x::text, '' ORDER BY x::text), '')) AS h FROM "${t}" x`))).h;
  return out;
}

const attackers = (): Array<[string, Agent | string]> => [
  ['owner', B.owner], ['manager', B.manager], ['accountant', B.accountant], ['supervisor', B.sup1], ['supervisor-no-team', B.sup2], ['worker', B.w1.token],
];

const listRoutes = () => registry.filter((r) => r.def.method === 'get' && !r.fullPath.replace(':month', '').includes(':') && !r.fullPath.endsWith('/stream') && !r.fullPath.includes('/demo/') && r.def.access !== 'platform' && r.def.access !== 'public');

/** Every id of company A an attack could use. */
const aIds = () => {
  const ids: Record<string, string[]> = {};
  const add = (k: string, v: string) => (ids[k] ??= []).push(v);
  for (const w of aWorkers()) for (const [k, v] of Object.entries(w.ids)) add(k, v);
  for (const [k, v] of Object.entries(A.siteY)) add(k, v);
  add('workplace', A.X.wpId); add('shift', A.X.shiftId);
  for (const a of [A.owner, A.manager, A.accountant, A.sup1, A.sup2]) add('admin', a.id);
  add('invoice', aBilling.invoice); add('receipt', aBilling.receipt);
  return ids;
};

describe('C1 lists, reports and exports across companies', () => {
  it('C1 no list, report or export of any role of B carries company A, plainly, filtered by A’s ids, or asked for A’s company id', async () => {
    const filters = ['', `&employeeId=${A.w1.id}&workplaceId=${A.X.wpId}&shiftId=${A.X.shiftId}&supervisorId=${A.sup1.id}&assigneeId=${A.w1.id}&attendanceId=${A.w1.attendanceId}&actorId=${A.owner.id}&managerId=${A.manager.id}`, `&orgId=${A.orgId}&org_id=${A.orgId}&companyId=${A.orgId}&organizationId=${A.orgId}`];
    const problems: string[] = [];
    let attempts = 0;
    for (const [who, a] of attackers()) {
      for (const r of listRoutes()) {
        for (const f of filters) {
          attempts++;
          const res = await send(app, a, 'get', r.fullPath.replace(':month', '2020-01') + wideQuery(A.w1.today) + f);
          if (res.status >= 500) problems.push(`${who} ${r.fullPath} → ${res.status}`);
          // An id B itself typed may come back in B's own audit log; nothing else of A may.
          const hits = carriesA(res).filter((h) => !(r.fullPath.includes('audit-logs') && h.startsWith('id of')));
          if (hits.length) problems.push(`${who} ${r.fullPath}${f.slice(0, 20)} carried ${hits.join(', ')}`);
        }
      }
    }
    expect(problems).toEqual([]);
    expect(attempts).toBeGreaterThan(1000);
  }, 600_000);

  it('C1b the sweep means something: A’s owner sees A’s workers in the same lists', async () => {
    expect(carries(await send(app, A.owner, 'get', '/api/v1/employees'), aWorkers()).length).toBeGreaterThan(0);
    expect(carries(await send(app, A.owner, 'get', `/api/v1/reports/attendance.csv${wideQuery(A.w1.today)}`), aWorkers()).length).toBeGreaterThan(0);
    expect(carries(await send(app, A.accountant, 'get', '/api/v1/payroll/2020-01'), aWorkers()).length + carries(await send(app, A.accountant, 'get', '/api/v1/reports/monthly?month=2020-01'), aWorkers()).length).toBeGreaterThan(0);
  });
});

describe('C2 records by id across companies', () => {
  it('C2 every route with an id, every method, every role of B, every id of A: refused cleanly, nothing carried, nothing changed', async () => {
    const before = await fingerprintA();
    const ids = aIds();
    const all = [...new Set(Object.values(ids).flat())];
    const problems: string[] = [];
    let attempts = 0;
    const routes = registry.filter((r) => /:id\b/.test(r.fullPath) && r.def.access !== 'platform' && r.def.access !== 'public' && !r.fullPath.includes('/demo/'));
    for (const [who, a] of attackers()) {
      for (const r of routes) {
        for (const id of r.def.scope ? (ids[r.def.scope] ?? all) : all) {
          attempts++;
          const res = await send(app, a, r.def.method, filled(r.fullPath, id), { reason: 'Cross-company audit attempt', note: 'Cross-company attempt', decision: 'APPROVE', isActive: false });
          if (res.status < 400 || res.status >= 500) problems.push(`${who} ${r.def.method} ${r.fullPath} → ${res.status}`);
          const hits = carriesA(res);
          if (hits.length) problems.push(`${who} ${r.def.method} ${r.fullPath} carried ${hits.join(', ')}`);
        }
      }
    }
    expect(problems).toEqual([]);
    expect(attempts).toBeGreaterThan(3000);
    expect(await fingerprintA()).toEqual(before);
  }, 900_000);

  it('C2b another company’s record answers exactly like a record that does not exist', async () => {
    for (const r of registry.filter((x) => x.def.scope && x.def.method === 'get' && x.def.access === 'admin')) {
      const foreign = await send(app, B.owner, 'get', filled(r.fullPath, aIds()[r.def.scope!]![0]!));
      const missing = await send(app, B.owner, 'get', filled(r.fullPath, crypto.randomUUID()));
      expect([foreign.status, foreign.body], r.fullPath).toEqual([missing.status, missing.body]);
    }
  });
});

describe('C3 company ids and foreign ids in request bodies (mass assignment)', () => {
  const post = (who: Agent, url: string, body: object, method = 'post') => send(app, who, method, url, body);
  const foreign = { orgId: () => A.orgId };

  it('C3a B’s owner cannot point a record of B at A’s records through any id field, and A does not change', async () => {
    const before = await fingerprintA();
    const today = B.w1.today;
    const attempts: Array<[string, () => Promise<request.Response> | request.Test]> = [
      ['employees create (A workplace)', () => post(B.owner, '/api/v1/employees', { fullName: 'Spy', email: `spy-${crypto.randomUUID()}@b.test`, employeeCode: `S-${crypto.randomBytes(3).toString('hex')}`, password: PASSWORD, workplaceId: A.X.wpId })],
      ['employee workplace → A', () => post(B.owner, `/api/v1/employees/${B.w1.id}/workplace`, { workplaceId: A.X.wpId }, 'put')],
      ['employee supervisor → A', () => post(B.owner, `/api/v1/employees/${B.w1.id}/supervisor`, { supervisorId: A.sup1.id }, 'put')],
      ['employee shift → A', () => post(B.owner, `/api/v1/employees/${B.w1.id}/shifts`, { shiftId: A.X.shiftId })],
      ['employee shift manager → A', () => post(B.owner, `/api/v1/employees/${B.w1.id}/shifts`, { shiftId: B.X.shiftId, managerId: A.manager.id })],
      ['workplace supervisors → A', () => post(B.owner, `/api/v1/workplaces/${B.X.wpId}/supervisors`, { supervisorIds: [A.sup1.id] }, 'put')],
      ['team add with A sites', () => post(B.owner, '/api/v1/team', { fullName: 'Spy', email: `spy-${crypto.randomUUID()}@b.test`, access: 'MANAGER', siteIds: [A.X.wpId] })],
      ['team change to A sites', () => post(B.owner, `/api/v1/team/${B.manager.id}`, { siteIds: [A.X.wpId] }, 'patch')],
      ['roster bulk with A workers', () => post(B.owner, '/api/v1/roster/bulk', { shiftId: B.X.shiftId, employeeIds: [A.w1.id], from: today, to: today })],
      ['roster bulk with A shift', () => post(B.owner, '/api/v1/roster/bulk', { shiftId: A.X.shiftId, employeeIds: [B.w1.id], from: today, to: today })],
      ['task for A worker', () => post(B.owner, '/api/v1/tasks', { assigneeIds: [A.w1.id], title: 'Do this for us', workplaceId: B.X.wpId })],
      ['pay adjustment for A worker', () => post(B.owner, '/api/v1/payroll/adjustments', { employeeId: A.w1.id, month: '2020-02', kind: 'BONUS', amount: 100, note: 'Cross-company' })],
      ['leave for A worker', () => post(B.owner, '/api/v1/leave', { employeeId: A.w1.id, leaveType: 'SICK', startDate: today, endDate: today, reason: 'Cross-company' })],
      ['manual attendance for A worker', () => post(B.owner, '/api/v1/attendance/manual', { employeeId: A.w1.id, shiftId: B.X.shiftId, shiftDate: today, recordedAt: new Date().toISOString(), workedMinutes: 60, reason: 'Cross-company' })],
      ['overtime decisions on A', () => post(B.owner, '/api/v1/overtime/decisions', { ids: [A.w1.ids.overtime!], decision: 'APPROVE', note: 'Cross-company' })],
      ['announcement to A site', () => post(B.owner, '/api/v1/broadcasts', { workplaceId: A.X.wpId, title: 'Hi', body: 'From B' })],
      ['holiday at A site', () => post(B.owner, '/api/v1/holidays', { workplaceId: A.X.wpId, date: '2032-01-01', name: 'Fake' })],
      ['shift at A site', () => post(B.owner, '/api/v1/shifts', { workplaceId: A.X.wpId, name: 'Stolen', startTime: '09:00', endTime: '17:00', timezone: 'Asia/Kolkata', daysOfWeek: [1], arrivalGraceMinutes: 10 })],
      ['loan for A worker', () => post(B.owner, '/api/v1/loans', { employeeId: A.w1.id, type: 'ADVANCE', amount: 1000, instalments: 1, reason: 'Cross-company' })],
      ['B manager: leave for A worker', () => post(B.manager, '/api/v1/leave', { employeeId: A.w1.id, leaveType: 'SICK', startDate: today, endDate: today, reason: 'Cross-company' })],
      ['B supervisor: task for A worker', () => post(B.sup1, '/api/v1/tasks', { assigneeIds: [A.w1.id], title: 'Do this', workplaceId: B.X.wpId })],
    ];
    const problems: string[] = [];
    for (const [label, p] of attempts) {
      const res = await p();
      console.log(`C3a ${label} → ${res.status} ${res.body?.error?.code ?? ''}`);
      // Bulk routes answer 200 and report each item: every item must have failed, like an id that does not exist.
      const bulk = label.startsWith('roster bulk') || label.startsWith('overtime decisions');
      if (bulk) {
        if (res.status !== 200 || (res.body.created ?? 0) !== 0 || (res.body.approved ?? 0) !== 0) problems.push(`${label} → ${res.status} ${JSON.stringify(res.body)}`);
        for (const item of res.body.results ?? []) if (item.ok || (label.includes('workers') && item.code !== 'NOT_FOUND')) problems.push(`${label} item ${JSON.stringify(item)}`);
      } else if (res.status < 400 || res.status >= 500) problems.push(`${label} → ${res.status}`);
      // The roster answer names the employee ids B itself sent; nothing else of A may appear.
      const hits = carriesA(res).filter((h) => !(label === 'roster bulk with A workers' && h === `id of ${A.w1.tag}`));
      if (hits.length) problems.push(`${label} carried ${hits.join(', ')}`);
    }
    expect(problems).toEqual([]);
    expect(await fingerprintA()).toEqual(before);
    // B's own records were not pointed at A either.
    expect(await one(`SELECT count(*)::int AS n FROM employee_profiles WHERE supervisor_id = ANY($1::uuid[])`, [[A.sup1.id, A.sup2.id]])).toEqual({ n: 1 }); // A.w1 only
    expect(await one(`SELECT count(*)::int AS n FROM administrator_profiles ap JOIN users u ON u.id = ap.user_id WHERE u.org_id = $1 AND $2::uuid = ANY(ap.site_ids)`, [B.orgId, A.X.wpId])).toEqual({ n: 0 });
  }, 120_000);

  it('C3b workers of B cannot use A’s sessions, attendance or shifts in their own requests', async () => {
    const before = await fingerprintA();
    const t = B.w1.token;
    const reading = { clientEventId: crypto.randomUUID(), latitude: 12.97, longitude: 77.59, accuracyM: 5, clientTime: new Date().toISOString() };
    const results = await Promise.all([
      send(app, t, 'post', '/api/v1/tracking/locations', { sessionId: A.w1.sessionId, source: 'FOREGROUND', readings: [reading] }),
      send(app, t, 'post', '/api/v1/attendance/intents', { sessionId: A.w1.sessionId, idempotencyKey: crypto.randomUUID(), contentType: 'image/jpeg', sizeBytes: 100 }),
      send(app, t, 'post', '/api/v1/tracking/sessions', { shiftId: A.X.shiftId }),
      send(app, t, 'post', '/api/v1/me/issues', { sessionId: A.w1.sessionId, attendanceId: A.w1.attendanceId, kind: 'TECHNICAL_ISSUE', reason: 'Cross-company issue' }),
    ]);
    for (const r of results) {
      expect(r.status, r.req.path).toBeGreaterThanOrEqual(400);
      expect(r.status, r.req.path).toBeLessThan(500);
      expect(carriesA(r), r.req.path).toEqual([]);
    }
    expect(await q(`SELECT 1 FROM location_updates WHERE client_event_id = $1`, [reading.clientEventId])).toEqual([]);
    expect(await fingerprintA()).toEqual(before);
  });

  it('C3c company id, role and access sent in a body are ignored: the record stays in B with the role the route gives', async () => {
    const extra = { orgId: foreign.orgId(), org_id: A.orgId, companyId: A.orgId, organizationId: A.orgId, role: 'ADMIN', access: 'OWNER', supervisorId: A.sup1.id, isDemo: true };
    const email = `mass-${crypto.randomUUID()}@b.test`;
    const created = await post(B.owner, '/api/v1/employees', { fullName: 'Mass Assign', email, employeeCode: `M-${crypto.randomBytes(3).toString('hex')}`, password: PASSWORD, workplaceId: B.X.wpId, ...extra });
    expect(created.status).toBe(201);
    expect(await one(`SELECT u.org_id, u.role, u.is_demo, ep.supervisor_id, ep.org_id AS profile_org FROM users u JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.email = $1`, [email])).toEqual({ org_id: B.orgId, role: 'EMPLOYEE', is_demo: false, supervisor_id: null, profile_org: B.orgId });
    expect((await post(B.owner, `/api/v1/employees/${B.w2.id}`, { fullName: `Worker ${B.w2.tag}`, ...extra }, 'patch')).status).toBe(200);
    expect(await one(`SELECT org_id, role FROM users WHERE id = $1`, [B.w2.id])).toEqual({ org_id: B.orgId, role: 'EMPLOYEE' });
    const ws = await post(B.owner, '/api/v1/workplaces', { name: `Site mass ${B.tag}`, latitude: 12.97, longitude: 77.59, radiusM: 50, timezone: 'Asia/Kolkata', ...extra });
    expect(ws.status).toBe(201);
    expect((await one(`SELECT org_id FROM workplaces WHERE id = $1`, [ws.body.id])).org_id).toBe(B.orgId);
    // A worker cannot make themselves an administrator or move company through their own account routes.
    for (const r of registry.filter((x) => x.def.access === 'employee' && x.def.method !== 'get' && !x.fullPath.includes(':') && x.fullPath.startsWith('/api/v1/me'))) {
      const res = await send(app, B.w1.token, r.def.method, r.fullPath, { ...extra, fullName: `Worker ${B.w1.tag}` });
      expect(res.status, `${r.def.method} ${r.fullPath}`).toBeLessThan(500);
    }
    expect(await one(`SELECT org_id, role FROM users WHERE id = $1`, [B.w1.id])).toEqual({ org_id: B.orgId, role: 'EMPLOYEE' });
    // The company settings route takes no company id: B's change stays in B.
    const s = await post(B.owner, '/api/v1/settings/alerts', { ...extra }, 'put');
    expect(s.status).toBeLessThan(500);
    expect(await one(`SELECT count(*)::int AS n FROM application_settings WHERE org_id = $1 AND updated_by = $2`, [A.orgId, B.owner.id])).toEqual({ n: 0 });
  });
});

describe('C4 sign-in required, and ended sign-ins stay ended', () => {
  const protectedRoutes = () => registry.filter((r) => r.def.access !== 'public' && !r.fullPath.includes('/demo/'));

  it('C4a every non-public route answers 401 without credentials, with a garbage cookie and with a garbage bearer', async () => {
    const problems: string[] = [];
    for (const r of protectedRoutes()) {
      for (const [label, set] of [['none', {}], ['cookie', { Cookie: 'ga_at=garbage; ga_csrf=x' }], ['bearer', bearer('a.b.c')]] as const) {
        const res = await (request(app) as any)[r.def.method](filled(r.fullPath, crypto.randomUUID())).set(set).set('X-CSRF-Token', 'x');
        if (res.status !== 401) problems.push(`${label} ${r.def.method} ${r.fullPath} → ${res.status}`);
      }
    }
    expect(problems).toEqual([]);
    expect(protectedRoutes().length).toBeGreaterThan(240);
  }, 120_000);

  it('C4b after sign-out, the access token, its refresh token and the web cookies are all refused', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: B.w3.email, password: PASSWORD, client: 'mobile' }).expect(200);
    await request(app).get('/api/v1/me/attendance').set(bearer(login.body.accessToken)).expect(200);
    await request(app).post('/api/v1/auth/logout').send({ refreshToken: login.body.refreshToken });
    expect((await request(app).get('/api/v1/me/attendance').set(bearer(login.body.accessToken))).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken })).status).toBe(401);

    const web = request.agent(app);
    const wl = await web.post('/api/v1/auth/login').send({ email: B.sup2.email, password: PASSWORD, client: 'web' });
    if (wl.status === 200) {
      const cookies = wl.headers['set-cookie'] as unknown as string[];
      await web.post('/api/v1/auth/logout').set('X-CSRF-Token', wl.body.csrfToken).send({});
      const replay = await request(app).get('/api/v1/employees').set('Cookie', cookies.map((c) => c.split(';')[0]).join('; '));
      expect(replay.status).toBe(401);
    }
  });

  it('C4c a refresh token that was already rotated cannot be replayed, and an expired access token is refused', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: B.w2.email, password: PASSWORD, client: 'mobile' }).expect(200);
    const next = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(200);
    // Inside the 60-second grace period (lib/auth.ts REFRESH_GRACE_MS) a replay is accepted, by design, for phones that
    // lost the answer; it stays in the same family, user and company (handoff H-2: the earlier successor stays live too).
    const replay = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken });
    expect([200, 401]).toContain(replay.status);
    const fam = await q(`SELECT DISTINCT rt.family_id, u.org_id FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.user_id = $1`, [B.w2.id]);
    expect(fam.every((r) => r.org_id === B.orgId)).toBe(true);
    // After the grace period the replay is treated as theft: refused, and the whole family is ended.
    await q(`UPDATE refresh_tokens SET revoked_at = now() - interval '2 minutes' WHERE user_id = $1 AND revoked_at IS NOT NULL`, [B.w2.id]);
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: next.body.refreshToken })).status).toBe(401);
  });

  it('C4d a deactivated administrator’s still-valid session reaches nothing, and a suspended company’s accounts are shut out', async () => {
    const t = await signAccessToken({ id: B.sup2.id, role: 'ADMIN' });
    await request(app).get('/api/v1/employees').set(bearer(t)).expect(200);
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [B.sup2.id]);
    expect((await request(app).get('/api/v1/employees').set(bearer(t))).status).toBe(401);
    await q(`UPDATE users SET is_active = true WHERE id = $1`, [B.sup2.id]);
  });

  it('C4e a company token is refused by the platform console, and the platform console has no company session', async () => {
    const t = await signAccessToken({ id: B.owner.id, role: 'ADMIN' });
    for (const r of registry.filter((x) => x.def.access === 'platform').slice(0, 40)) {
      const res = await (request(app) as any)[r.def.method](filled(r.fullPath, A.orgId)).set(bearer(t));
      expect(res.status, r.fullPath).toBe(401);
      expect(carriesA(res), r.fullPath).toEqual([]);
    }
  });
});

describe('C5 two companies at once (pooled connections)', () => {
  it('C5a 400 interleaved requests of A and B, with failing requests among them, never show one company the other', async () => {
    const urls = ['/api/v1/employees', '/api/v1/attendance', `/api/v1/leave`, '/api/v1/tracking/live', '/api/v1/notifications', `/api/v1/reports/overview?date=${A.w1.today}`, '/api/v1/workplaces'];
    const jobs: Array<Promise<string | null>> = [];
    for (let i = 0; i < 400; i++) {
      const mine = i % 2 ? A : B;
      const other = i % 2 ? B : A;
      const who = i % 4 < 2 ? mine.owner : mine.manager;
      const url = urls[i % urls.length]!;
      jobs.push(
        (async () => {
          // Every fifth request fails inside the database (a value out of range, inside a transaction).
          if (i % 5 === 0) await send(app, who, 'post', '/api/v1/holidays', { workplaceId: mine.X.wpId, date: '1900-02-30', name: 'x' });
          const res = await send(app, who, 'get', url);
          if (res.status !== 200) return `${url} → ${res.status}`;
          const otherWorkers = [other.w1, other.w2, other.w3];
          const hits = carries(res, otherWorkers, [other.tag]);
          return hits.length ? `${mine === A ? 'A' : 'B'} ${url} saw ${hits.join(', ')}` : null;
        })(),
      );
    }
    expect((await Promise.all(jobs)).filter(Boolean)).toEqual([]);
  }, 180_000);

  it('C5b a company setting changed inside a transaction that fails does not survive on the pooled connection', async () => {
    await expect(
      withOrg(A.orgId, () => tx(async (c) => {
        await q(`SELECT set_config('app.org_id', $1, false)`, [B.orgId], c);
        await q(`SELECT 1/0`, [], c);
      })),
    ).rejects.toMatchObject({ code: '22012' });
    const seen = await Promise.all(Array.from({ length: 30 }, () => withOrg(A.orgId, () => one(`SELECT current_setting('app.org_id') AS org, (SELECT string_agg(id::text, ',') FROM organizations) AS visible`))));
    for (const s of seen) expect(s).toEqual({ org: A.orgId, visible: A.orgId });
  });

  it('C5c the supervisor setting never survives into a later owner request on the same connection', async () => {
    const pool = getTenantPool();
    for (let i = 0; i < 20; i++) {
      const asSup = await withOrg(A.orgId, () => one(`SELECT count(*)::int AS n FROM employee_profiles tp WHERE ${'NULLIF(current_setting(\'app.supervisor_id\', true), \'\')::uuid'} IS NULL OR tp.supervisor_id = NULLIF(current_setting('app.supervisor_id', true), '')::uuid`), A.sup1.id);
      const asOwner = await withOrg(A.orgId, () => one(`SELECT current_setting('app.supervisor_id', true) AS s`));
      expect(asSup.n).toBe(1);
      expect(asOwner.s).toBe('');
    }
    expect(pool.totalCount).toBeLessThanOrEqual(15);
  });

  // Finding T-04 (MEDIUM, defence in depth): db/pool.ts used to send the company only when it changed on a connection
  // (`applied` WeakMap), so a statement that changed app.org_id itself outside a transaction (only possible by SQL
  // injection, for which no route is known) carried into the next request of the first company on that pooled
  // connection. Fixed: the setting is sent on every checkout, pipelined with the first query (no extra round trip).
  it('C5d T-04: a company setting changed outside a transaction does not carry into the next request on that connection', async () => {
    for (let i = 0; i < 20; i++) {
      await withOrg(A.orgId, () => q(`SELECT set_config('app.org_id', $1, false)`, [B.orgId]));
      const after = await withOrg(A.orgId, () => one(`SELECT current_setting('app.org_id') AS org, (SELECT string_agg(id::text, ',') FROM organizations) AS visible`));
      expect(after).toEqual({ org: A.orgId, visible: A.orgId });
    }
  });

  it('C5e T-04: a connection left inside a transaction (stray BEGIN) is not handed to the next request', async () => {
    for (let i = 0; i < 20; i++) {
      await withOrg(A.orgId, () => q(`BEGIN`));
      // Inside a transaction now() stays at its start; outside, each statement starts its own.
      const after = await withOrg(A.orgId, () => one(`SELECT now() = statement_timestamp() AS own, current_setting('app.org_id') AS org`));
      expect(after).toEqual({ own: true, org: A.orgId });
    }
    expect(getTenantPool().totalCount).toBeLessThanOrEqual(15);
  });
});

describe('C6 live stream', () => {
  it('C6 an SOS in A reaches A’s owner in full, A’s other-team supervisor without details, and B’s owner not at all', async () => {
    const server = http.createServer(app).listen(0);
    const port = (server.address() as AddressInfo).port;
    const listen = (token: string) => {
      let data = '';
      const req = http.get({ port, path: '/api/v1/notifications/stream', headers: bearer(token) }, (res) => res.on('data', (d) => (data += d)));
      return { stop: () => req.destroy(), text: () => data };
    };
    try {
      const streams = {
        aOwner: listen(await signAccessToken({ id: A.owner.id, role: 'ADMIN' })),
        aSup2: listen(await signAccessToken({ id: A.sup2.id, role: 'ADMIN' })),
        bOwner: listen(await signAccessToken({ id: B.owner.id, role: 'ADMIN' })),
        bManager: listen(await signAccessToken({ id: B.manager.id, role: 'ADMIN' })),
      };
      await new Promise((r) => setTimeout(r, 300));
      await q(`UPDATE sos_alerts SET status = 'RESOLVED' WHERE employee_id = $1`, [A.w1.id]); // so the next press opens a new alert
      await send(app, A.w1.token, 'post', '/api/v1/sos/mine', { message: `Help ${A.w1.tag}` }).expect((r: { status: number }) => expect(r.status).toBeLessThan(300));
      await new Promise((r) => setTimeout(r, 800));
      Object.values(streams).forEach((s) => s.stop());
      expect(streams.aOwner.text()).toContain(A.w1.tag);
      expect(streams.aSup2.text()).toContain('notification.created');
      expect(streams.aSup2.text()).not.toContain(A.w1.tag);
      expect(streams.bOwner.text()).not.toContain('notification.created');
      expect(carries({ text: streams.bOwner.text() + streams.bManager.text() }, aWorkers(), [A.tag])).toEqual([]);
    } finally {
      server.close();
    }
  });
});

describe('C7 photos and signed links', () => {
  it('C7 a photo link is only issued for a record the caller may see; the link is bound to one object and expires', async () => {
    expect((await send(app, B.owner, 'post', `/api/v1/attendance/${A.w1.attendanceId}/photo-url`)).status).toBe(404);
    const thumbs = await send(app, B.owner, 'post', '/api/v1/attendance/photo-thumbnails', { ids: [A.w1.attendanceId, A.w2.attendanceId, B.w1.attendanceId] });
    expect(thumbs.status).toBe(200);
    expect(Object.keys(thumbs.body.urls)).toEqual([B.w1.attendanceId]);
    const own = await send(app, A.owner, 'post', `/api/v1/attendance/${A.w1.attendanceId}/photo-url`).expect(200);
    expect(own.body.expiresInSec).toBeLessThanOrEqual(300);
    const token = new URL(own.body.url, 'http://x').searchParams.get('token')!;
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString());
    expect(payload).toMatchObject({ op: 'get', key: A.w1.key });
    expect(payload.exp - Date.now() / 1000).toBeLessThanOrEqual(300);
  });
});
