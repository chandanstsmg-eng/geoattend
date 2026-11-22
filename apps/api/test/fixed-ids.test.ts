/**
 * Ids that are not random (version 4) UUIDs must still be accepted.
 *
 * The company that existed before the platform console (created by a migration with the fixed id
 * 00000000-0000-0000-0000-000000000001) could not be opened in the console: zod 4's z.uuid() only
 * accepts RFC 9562 version/variant digits and answered 400 "Invalid UUID". Route ids now use
 * z.guid() (any 8-4-4-4-12 hex id); the database still decides whether the record exists.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { createTestDatabase, PASSWORD } from './helpers.js';

const DEFAULT_ORG = '00000000-0000-0000-0000-000000000001';
let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let agent: ReturnType<typeof request.agent>;

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const email = `platform-${crypto.randomBytes(4).toString('hex')}@geoattend.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
  agent = request.agent(app);
  await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
});
afterAll(async () => {
  await db.drop();
});

describe('route ids that are not version-4 UUIDs', () => {
  it('opens the migration-created default company in the platform console', async () => {
    const r = await agent.get(`/api/v1/platform/companies/${DEFAULT_ORG}`).expect(200);
    expect(JSON.stringify(r.body)).toContain(DEFAULT_ORG);
  });

  it('filters the platform audit log by the default company id', async () => {
    await agent.get(`/api/v1/platform/audit?orgId=${DEFAULT_ORG}`).expect(200);
  });

  it('still refuses text that is not an id at all', async () => {
    await agent.get('/api/v1/platform/companies/not-an-id').expect(400);
    await agent.get('/api/v1/platform/companies/00000000-0000-0000-0000-00000000000g').expect(400);
  });

  it('answers 404, not 400, for a well-formed id that does not exist', async () => {
    const r = await agent.get('/api/v1/platform/companies/00000000-0000-0000-0000-0000000000ff');
    expect(r.status).toBe(404);
  });
});
