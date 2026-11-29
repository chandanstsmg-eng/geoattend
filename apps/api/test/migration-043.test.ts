/**
 * Migration 043 (an administrator's sites must be workplaces of their own company; multi-tenant finding T-06) and its
 * rollback: refused on the owner login and on the restricted login, own sites accepted, the migration stops on a database
 * already holding a foreign site (changing nothing) and applies once it is corrected.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, one, q, withOrg } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { REPO_ROOT } from '../src/config.js';
import { createTestDatabase, seedBase } from './helpers.js';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let A: Awaited<ReturnType<typeof seedBase>>;
let B: Awaited<ReturnType<typeof seedBase>>;
let manager: string;
beforeAll(async () => {
  db = await createTestDatabase();
  A = await seedBase();
  const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id;
  B = await seedBase(orgB, `b-${crypto.randomUUID()}@t06.test`);
  manager = (await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, 'x', 'ADMIN', 'Manager A', $2) RETURNING id`, [`m-${crypto.randomUUID()}@t06.test`, A.orgId])).id;
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'MANAGER', $2)`, [manager, [A.workplaceId]]);
});
afterAll(async () => {
  await db.drop();
});

const rollback = () => getPool().query(fs.readFileSync(path.join(REPO_ROOT, 'docs/migrations/043_rollback.sql'), 'utf8'));
const sitesOf = async () => (await one(`SELECT site_ids FROM administrator_profiles WHERE user_id = $1`, [manager])).site_ids;

describe('migration 043', () => {
  it('the owner login cannot give an administrator another company\'s workplace, or one that does not exist', async () => {
    await expect(q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [B.workplaceId]])).rejects.toMatchObject({ code: '23514' });
    await expect(q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [A.workplaceId, B.workplaceId]])).rejects.toMatchObject({ code: '23514' });
    await expect(q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [crypto.randomUUID()]])).rejects.toMatchObject({ code: '23514' });
    const other = (await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, 'x', 'ADMIN', 'Sup A', $2) RETURNING id`, [`s-${crypto.randomUUID()}@t06.test`, A.orgId])).id;
    await expect(q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'SUPERVISOR', $2)`, [other, [B.workplaceId]])).rejects.toMatchObject({ code: '23514' });
    expect(await sitesOf()).toEqual([A.workplaceId]);
  });

  it('the restricted login is refused the same way; its own sites and no sites are accepted', async () => {
    await withOrg(A.orgId, async () => {
      await expect(q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [B.workplaceId]])).rejects.toMatchObject({ code: '23514' });
      const wp2 = (await one(`INSERT INTO workplaces (name, latitude, longitude, radius_m, timezone, org_id) VALUES ('A2', 12.9, 77.6, 50, 'UTC', $1) RETURNING id`, [A.orgId])).id;
      await q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [A.workplaceId, wp2]]);
      await q(`UPDATE administrator_profiles SET site_ids = '{}' WHERE user_id = $1`, [manager]);
      await q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [A.workplaceId]]);
      // Other columns change freely.
      await q(`UPDATE administrator_profiles SET title = 'Site manager' WHERE user_id = $1`, [manager]);
    });
    expect(await sitesOf()).toEqual([A.workplaceId]);
  });

  it('rolls back, then refuses to apply while a foreign site is stored, changing nothing, and applies once corrected', async () => {
    await rollback();
    expect(await one(`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'admin_sites_in_company'`)).toBeNull();
    await q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [B.workplaceId]]); // possible before 043
    await expect(migrate(getPool())).rejects.toThrow(/1 administrator site assignment\(s\) name a workplace outside/);
    expect(await one(`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'admin_sites_in_company'`)).toBeNull();
    expect(await sitesOf()).toEqual([B.workplaceId]);
    await q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [A.workplaceId]]);
    await migrate(getPool());
    expect(await one(`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'admin_sites_in_company'`)).not.toBeNull();
    await expect(q(`UPDATE administrator_profiles SET site_ids = $2 WHERE user_id = $1`, [manager, [B.workplaceId]])).rejects.toMatchObject({ code: '23514' });
  });
});
