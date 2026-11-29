/**
 * Audit regressions (docs/audit/MULTI_TENANT_SECURITY_REPORT.md, findings T-01 and T-02). Both failed before their
 * fix: an unqualified `employee_id` passed to employeeSite() bound to workplace_assignments' own column inside the
 * subquery, so "the employee's workplace" became the workplace of whichever assignment the database read first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { one } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { employeeSite } from '../src/lib/tenancy.js';
import { createTestDatabase } from './helpers.js';
import { auditCompany, send, type AuditCompany } from './audit-tenant-fixture.js';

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

describe('T-01 notification scope (lib/tenancy.ts OWNERSHIP.notification)', () => {
  it('a manager of site X cannot mark a site-Y worker’s notification read (404), and no read is recorded', async () => {
    const res = await send(app, A.manager, 'post', `/api/v1/notifications/${A.w3.ids.notification}/read`);
    expect(res.status).toBe(404);
    expect(await one(`SELECT 1 AS x FROM notification_reads WHERE notification_id = $1 AND user_id = $2`, [A.w3.ids.notification, A.manager.id])).toBeNull();
  });

  it('the same manager can mark a notification of their own site read', async () => {
    expect((await send(app, A.manager, 'post', `/api/v1/notifications/${A.w2.ids.notification}/read`)).status).toBe(200);
  });

  it('supervisors stay limited to their team either way', async () => {
    expect((await send(app, A.sup1, 'post', `/api/v1/notifications/${A.w2.ids.notification}/read`)).status).toBe(404);
    expect((await send(app, A.sup1, 'post', `/api/v1/notifications/${A.w1.ids.notification}/read`)).status).toBe(200);
  });
});

describe('T-02 overview counts (GET /reports/overview: pending leave, open reviews)', () => {
  const cards = async (who: Parameters<typeof send>[1]) => (await send(app, who, 'get', `/api/v1/reports/overview?date=${A.w1.today}`).expect(200)).body.cards;

  it('count only the caller’s sites for a manager, only the team for a supervisor, everything for the owner', async () => {
    expect(await cards(A.owner)).toMatchObject({ pendingLeave: 3, openReviews: 3 });
    expect(await cards(A.manager)).toMatchObject({ pendingLeave: 2, openReviews: 2 }); // W1 and W2 at site X, not W3
    expect(await cards(A.sup1)).toMatchObject({ pendingLeave: 1, openReviews: 1 }); // W1 only
    expect(await cards(A.sup2)).toMatchObject({ pendingLeave: 0, openReviews: 0 });
  });
});

describe('T-05 settings cache (modules/settings/settings.service.ts)', () => {
  it('a lookup of another company’s settings made inside a company does not cache defaults for that company', async () => {
    const { withOrg } = await import('../src/db/pool.js');
    const { getSettings, invalidateSettings, DEFAULT_SETTINGS } = await import('../src/modules/settings/settings.service.js');
    const other = await one(`INSERT INTO organizations (name) VALUES ('Other company') RETURNING id`);
    await one(`INSERT INTO application_settings (org_id, key, value) VALUES ($1, 'tracking', $2) RETURNING org_id`, [other.id, JSON.stringify({ ...DEFAULT_SETTINGS.tracking, entryStabilizationSec: 77 })]);
    invalidateSettings(other.id);
    // Inside company A the other company's rows are invisible (row-level security), so this read sees only defaults...
    expect((await withOrg(A.orgId, () => getSettings(other.id))).tracking.entryStabilizationSec).toBe(DEFAULT_SETTINGS.tracking.entryStabilizationSec);
    // ...which must not be what the other company itself is served afterwards.
    expect((await withOrg(other.id, () => getSettings(other.id))).tracking.entryStabilizationSec).toBe(77);
  });
});

describe('T-06 database check on administrator sites (handoff: migrations)', () => {
  // administrator_profiles.site_ids is a uuid[]: the row-level write check (migration 025) verifies single-column
  // foreign keys only, so the database itself would accept another company's workplace ids there; only the
  // application's checkSites() (team.routes.ts) refuses them today. Needs the trigger in the report's "Handoff:
  // migrations" (database agent, migration 040+). Then: an owner-login INSERT/UPDATE with a foreign workplace id
  // fails with 23514, and the same through the restricted login fails too.
  it.todo('T-06 the database refuses an administrator site that belongs to another company');
});

describe('T-03 guard', () => {
  it('employeeSite refuses a bare column, which would bind inside its own subquery', () => {
    expect(() => employeeSite('employee_id')).toThrow(/qualify/);
    expect(employeeSite('n.employee_id')).toContain('wa.employee_id = n.employee_id');
    expect(employeeSite('$1::uuid')).toContain('wa.employee_id = $1::uuid');
  });
});
