/**
 * Audit (docs/audit/MULTI_TENANT_SECURITY_REPORT.md, section "Roles inside a company"): what each role of one company
 * may reach of that same company. Routes are taken from the registry, so a new route is swept automatically.
 *
 *   sup1 (site X, team {W1})  must never see W2 (same site, not in the team), W3 (site Y) or site Y's records
 *   sup2 (site X, no team)    must never see any worker
 *   manager (site X)          must never see W3 or site Y's records
 *   worker W1                 must never see W2 or W3 through the employee API, nor reach an administrator route
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { one } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { registry } from '../src/lib/http.js';
import { createTestDatabase } from './helpers.js';
import { auditCompany, carries, filled, send, wideQuery, type Agent, type AuditCompany, type Worker } from './audit-tenant-fixture.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let A: AuditCompany;

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  A = await auditCompany(app, 'Alpha');
}, 180_000);
afterAll(async () => {
  await db.drop();
});

/** Every row an attack could change, so "nothing changed" can be proved. */
async function fingerprint() {
  const tables = ['users', 'workplaces', 'shifts', 'tracking_sessions', 'attendance_records', 'attendance_photos', 'leave_requests', 'review_requests', 'overtime_entries', 'tasks', 'sos_alerts', 'broadcasts', 'employee_pay', 'pay_adjustments', 'holidays', 'device_registrations', 'employee_shift_assignments', 'workplace_assignments', 'employee_profiles', 'loans', 'payslips', 'payroll_runs', 'notifications'];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = (await one(`SELECT md5(COALESCE(string_agg(x::text, '' ORDER BY x::text), '')) AS h FROM "${t}" x`)).h;
  return out;
}

const listRoutes = () => registry.filter((r) => r.def.method === 'get' && !r.fullPath.replace(':month', '').includes(':') && !r.fullPath.endsWith('/stream') && !r.fullPath.includes('/demo/') && r.def.access !== 'platform' && r.def.access !== 'public');

/** GET every list as `who`, plainly and filtered by each forbidden worker / site; returns what was carried. */
async function sweepLists(who: Agent | string, forbidden: Worker[], extra: string[], filters: string[]) {
  const problems: string[] = [];
  const base = wideQuery(A.w1.today);
  for (const r of listRoutes()) {
    for (const f of ['', ...filters]) {
      const url = r.fullPath.replace(':month', A.w1.today.slice(0, 7)) + base + f;
      const res = await send(app, who, 'get', url);
      if (res.status >= 500) problems.push(`${r.fullPath}${f} → ${res.status}`);
      const hits = carries(res, forbidden, extra);
      if (hits.length) problems.push(`${r.fullPath}${f} carried ${hits.join(', ')}`);
    }
  }
  return problems;
}

/** Every route with an :id, every method, with the records of the forbidden workers and sites: refused cleanly, nothing carried. */
async function sweepIds(who: Agent | string, forbidden: Worker[], site: Record<string, string> | null, access: string[]) {
  const problems: string[] = [];
  let attempts = 0;
  const routes = registry.filter((r) => /:id\b/.test(r.fullPath) && access.includes(r.def.access) && !r.fullPath.includes('/demo/'));
  for (const r of routes) {
    const ids = new Set<string>();
    for (const w of forbidden) {
      if (r.def.scope && w.ids[r.def.scope]) ids.add(w.ids[r.def.scope]!);
      else if (!r.def.scope) for (const v of Object.values(w.ids)) ids.add(v);
    }
    if (site) {
      if (r.def.scope && site[r.def.scope]) ids.add(site[r.def.scope]!);
      else if (!r.def.scope) for (const v of Object.values(site)) ids.add(v);
    }
    for (const id of ids) {
      attempts++;
      const res = await send(app, who, r.def.method, filled(r.fullPath, id) + (r.def.method === 'get' ? wideQuery(A.w1.today) : ''), { reason: 'Audit attempt from inside the company', note: 'Audit attempt', decision: 'APPROVE' });
      if (res.status < 400 || res.status >= 500) problems.push(`${r.def.method} ${r.fullPath} (${id}) → ${res.status}`);
      const hits = carries(res, forbidden);
      if (hits.length) problems.push(`${r.def.method} ${r.fullPath} carried ${hits.join(', ')}`);
    }
  }
  return { problems, attempts };
}

const filtersFor = (ws: Worker[], extraSite?: string) => [
  ...ws.flatMap((w) => [`&employeeId=${w.id}`, `&assigneeId=${w.id}`, `&attendanceId=${w.attendanceId}`]),
  ...(extraSite ? [`&workplaceId=${extraSite}`] : []),
];

describe('R1-R3 lists, reports and exports inside the company', () => {
  it('R1 supervisor sup1 (team {W1}) sees nothing of W2, W3 or site Y in any list, report or export', async () => {
    const problems = await sweepLists(A.sup1, [A.w2, A.w3], [A.yTag], [...filtersFor([A.w2, A.w3], A.Y.wpId), `&supervisorId=${A.sup2.id}`, `&supervisorId=${A.manager.id}`]);
    expect(problems).toEqual([]);
  }, 300_000);

  it('R2 supervisor sup2 (no team) sees no worker at all', async () => {
    const problems = await sweepLists(A.sup2, [A.w1, A.w2, A.w3], [A.yTag], [...filtersFor([A.w1], A.Y.wpId), `&supervisorId=${A.sup1.id}`]);
    expect(problems).toEqual([]);
  }, 300_000);

  it('R3 manager (site X) sees nothing of W3 or site Y', async () => {
    const problems = await sweepLists(A.manager, [A.w3], [A.yTag], [...filtersFor([A.w3], A.Y.wpId)]);
    expect(problems).toEqual([]);
  }, 300_000);

  it('R1b the sweep means something: sup1 does see W1 and the manager sees W2', async () => {
    expect(carries(await send(app, A.sup1, 'get', '/api/v1/employees'), [A.w1]).length).toBeGreaterThan(0);
    expect(carries(await send(app, A.manager, 'get', '/api/v1/employees'), [A.w2]).length).toBeGreaterThan(0);
    expect(carries(await send(app, A.sup1, 'get', '/api/v1/leave'), [A.w1]).length).toBeGreaterThan(0);
  });
});

describe('R4-R6 records by id inside the company', () => {
  it('R4 sup1 is refused every record of W2, W3 and site Y on every route and method, and nothing changes', async () => {
    const before = await fingerprint();
    const { problems, attempts } = await sweepIds(A.sup1, [A.w2, A.w3], A.siteY, ['admin', 'authenticated']);
    expect(problems).toEqual([]);
    expect(attempts).toBeGreaterThan(150);
    expect(await fingerprint()).toEqual(before);
  }, 300_000);

  it('R5 sup2 is refused every record of W1 (another supervisor’s team member at the same site)', async () => {
    const before = await fingerprint();
    const { problems } = await sweepIds(A.sup2, [A.w1], null, ['admin', 'authenticated']);
    expect(problems).toEqual([]);
    expect(await fingerprint()).toEqual(before);
  }, 300_000);

  it('R6 the manager is refused every record of W3 and site Y', async () => {
    const before = await fingerprint();
    const { problems } = await sweepIds(A.manager, [A.w3], A.siteY, ['admin', 'authenticated']);
    expect(problems).toEqual([]);
    expect(await fingerprint()).toEqual(before);
  }, 300_000);
});

describe('R7-R9 workers', () => {
  it('R7 worker W1 cannot reach W2’s records through any employee route', async () => {
    const before = await fingerprint();
    const { problems } = await sweepIds(A.w1.token, [A.w2], null, ['employee', 'authenticated']);
    expect(problems).toEqual([]);
    expect(await fingerprint()).toEqual(before);
  }, 120_000);

  it('R8 worker W1’s own lists (/me, mine) never carry another worker', async () => {
    const problems: string[] = [];
    for (const r of listRoutes().filter((x) => x.def.access === 'employee' || x.def.access === 'authenticated')) {
      for (const f of ['', `&employeeId=${A.w2.id}`, `&userId=${A.w2.id}`, `&id=${A.w2.id}`]) {
        const res = await send(app, A.w1.token, 'get', r.fullPath.replace(':month', '2020-01') + wideQuery(A.w1.today) + f);
        if (res.status >= 500) problems.push(`${r.fullPath} → ${res.status}`);
        const hits = carries(res, [A.w2, A.w3]);
        if (hits.length) problems.push(`${r.fullPath}${f} carried ${hits.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('R9 a worker is refused every administrator route (403), with any id', async () => {
    const problems: string[] = [];
    for (const r of registry.filter((x) => x.def.access === 'admin' && !x.fullPath.includes('/demo/'))) {
      const res = await send(app, A.w1.token, r.def.method, filled(r.fullPath, A.w1.id));
      if (res.status !== 403) problems.push(`${r.def.method} ${r.fullPath} → ${res.status}`);
    }
    expect(problems).toEqual([]);
  }, 120_000);
});

describe('R10 accountants inside the company', () => {
  it('R10 an accountant is refused attendance, live map, SOS and team data (only pay routes are open)', async () => {
    for (const url of ['/api/v1/tracking/live', '/api/v1/attendance', '/api/v1/sos', '/api/v1/leave', '/api/v1/tasks', '/api/v1/geofence-events', '/api/v1/audit-logs', '/api/v1/team']) {
      const res = await send(app, A.accountant, 'get', url);
      expect(res.status, url).toBe(403);
    }
    for (const url of [`/api/v1/attendance/${A.w1.attendanceId}/photo-url`, `/api/v1/sos/${A.w1.ids.sos}/acknowledge`]) {
      const res = await send(app, A.accountant, 'post', url);
      expect(res.status, url).toBe(403);
    }
    // Pay data is company-wide for an accountant: W3 (site Y) is there.
    const pay = await send(app, A.accountant, 'get', `/api/v1/reports/monthly?month=2020-01`);
    expect(pay.status).toBe(200);
  });
});
