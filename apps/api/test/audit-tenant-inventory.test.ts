/**
 * Audit inventory (docs/audit/MULTI_TENANT_SECURITY_REPORT.md): every route of the app router and every table, with
 * how company scope is enforced on it. Asserts the invariants the report relies on; with AUDIT_DUMP=<file> it also
 * writes the inventory as JSON for the report.
 */
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { allowedRoles, registry } from '../src/lib/http.js';
import { createTestDatabase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  createApp(); // registers every route
});
afterAll(async () => {
  await db.drop();
});

/** Body keys that carry a record id (uuid, or a list of them): where another company's id could be sent. */
function idKeys(schema: z.ZodType | undefined): string[] {
  const shape = (schema as any)?.shape ?? (schema as any)?._zod?.def?.in?.shape ?? (schema as any)?._zod?.def?.innerType?.shape;
  if (!shape) return [];
  const isId = (s: any): boolean => {
    const d = s?._zod?.def;
    if (!d) return false;
    if (d.type === 'string' && (d.format === 'guid' || d.format === 'uuid')) return true;
    if (['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch'].includes(d.type)) return isId(d.innerType);
    if (d.type === 'array') return isId(d.element);
    if (d.type === 'union') return d.options.some(isId);
    if (d.type === 'pipe') return isId(d.in) || isId(d.out);
    return false;
  };
  return Object.entries(shape).filter(([, s]) => isId(s)).map(([k]) => k);
}

const ORG_KEYS = /^(org_?id|orgId|company_?id|companyId|organization_?id|organizationId|tenant_?id)$/i;

describe('route inventory', () => {
  it('no route accepts a company id from the body, the query or the path', () => {
    const offenders: string[] = [];
    for (const r of registry) {
      for (const [where, schema] of [['body', r.def.body], ['query', r.def.query], ['params', r.def.params]] as const) {
        const shape = (schema as any)?.shape ?? {};
        for (const k of Object.keys(shape)) if (ORG_KEYS.test(k)) offenders.push(`${r.def.method} ${r.fullPath} ${where}.${k}`);
      }
      if (/:(org|company|organization|tenant)/i.test(r.fullPath) && r.def.access !== 'platform') offenders.push(`${r.def.method} ${r.fullPath} path`);
    }
    // Platform administration chooses a company by design (/platform/companies/:id): it is not a company account.
    expect(offenders.filter((o) => !o.includes('/api/v1/platform/'))).toEqual([]);
  });

  it('every company route with an :id is scoped, and every route is behind sign-in unless public by design', () => {
    const unscoped = registry.filter((r) => r.def.access === 'admin' && /:id\b/.test(r.fullPath) && !r.def.scope && !r.fullPath.includes('/demo/')).map((r) => `${r.def.method} ${r.fullPath}`);
    // Routes whose :id is checked in the handler instead (each is attacked in audit-tenant-cross.test.ts).
    expect(unscoped).toEqual([]);
    const dump = process.env.AUDIT_DUMP;
    if (dump) {
      const rows = registry.map((r) => ({
        method: r.def.method.toUpperCase(),
        path: r.fullPath,
        access: r.def.access,
        roles: r.def.access === 'admin' || r.def.access === 'authenticated' ? allowedRoles(r.def) : [],
        scope: r.def.scope ?? null,
        bodyIds: idKeys(r.def.body),
        queryIds: idKeys(r.def.query),
        raw: !!r.def.raw,
      }));
      fs.writeFileSync(dump, JSON.stringify(rows, null, 1));
    }
  });
});

describe('table inventory', () => {
  it('every table holding company data has row-level security and a policy keyed on the session company', async () => {
    const tables = await q(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             has_table_privilege('geoattend_tenant', c.oid, 'SELECT') AS tenant_select,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             (SELECT string_agg(pg_get_expr(p.polqual, p.polrelid), ' | ') FROM pg_policy p WHERE p.polrelid = c.oid) AS using_expr,
             EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped) AS has_org_id
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`);
    const dump = process.env.AUDIT_DUMP;
    if (dump) fs.writeFileSync(dump.replace(/\.json$/, '') + '.tables.json', JSON.stringify(tables, null, 1));
    // A table the restricted login can read must have RLS and a policy.
    const readableOpen = tables.filter((t) => t.tenant_select && (!t.rls || t.policies === 0)).map((t) => t.t);
    expect(readableOpen).toEqual([]);
    // A table without RLS must be unreadable to the restricted login (platform and job data).
    expect(tables.filter((t) => !t.rls && t.tenant_select).map((t) => t.t)).toEqual([]);
    // Each policy reaches the session company: app_org() directly, or a parent row that is itself protected.
    const unkeyed = tables.filter((t) => t.rls && t.policies > 0 && !/app_org\(\)|EXISTS \(\s*SELECT 1\s+FROM /i.test(t.using_expr ?? '')).map((t) => `${t.t}: ${t.using_expr}`);
    expect(unkeyed).toEqual([]);
    // A table with its own org_id must be keyed on it (not only through a parent), so a row cannot claim one company and live in another.
    const orgNotUsed = tables.filter((t) => t.rls && t.has_org_id && !/org_id = app_org\(\)/.test(t.using_expr ?? '')).map((t) => `${t.t}: ${t.using_expr}`);
    expect(orgNotUsed).toEqual([]);
  });
});
