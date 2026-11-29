/**
 * Production-readiness audit (Nov 2026), fix round: open findings of docs/audit/API_SECURITY_REPORT.md.
 * Each test failed on the code before its fix (the report row names the commit).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;

const send = (a: Agent, method: 'post' | 'patch', url: string, body: object = {}) => (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf).send(body);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
});
afterAll(async () => {
  await db.drop();
});

describe('AUTHZ-02 an owner cannot take over a co-owner', () => {
  it('refuses demoting another owner (the step before a password reset); a co-owner’s password and invitation stay refused', async () => {
    const owner = await adminAgent(app);
    const email = `owner2-${crypto.randomUUID()}@fix.test`;
    const other = (await send(owner, 'post', '/api/v1/team', { fullName: 'Olive Owner', email, access: 'OWNER' }).expect(201)).body.admin;
    await q('UPDATE users SET password_hash = $2 WHERE id = $1', [other.id, await hashPassword(PASSWORD)]);

    // The takeover path: demote the co-owner, then reset their password (allowed for supervisors).
    const demote = await send(owner, 'patch', `/api/v1/team/${other.id}`, { access: 'SUPERVISOR', siteIds: [base.workplaceId] });
    expect(demote.status).toBe(400);
    expect(demote.body.error.code).toBe('OWNER_ACCOUNT');
    expect((await send(owner, 'patch', `/api/v1/team/${other.id}`, { access: 'ACCOUNTANT' }).expect(400)).body.error.code).toBe('OWNER_ACCOUNT');
    expect((await one('SELECT access FROM administrator_profiles WHERE user_id = $1', [other.id])).access).toBe('OWNER');
    expect((await send(owner, 'post', `/api/v1/team/${other.id}/reset-password`).expect(400)).body.error.code).toBe('OWNER_ACCOUNT');
    // The co-owner still signs in with their own password.
    await adminAgent(app, email);

    // Not refused: changing another owner's away date (no role change), and an owner stepping down themselves.
    await send(owner, 'patch', `/api/v1/team/${other.id}`, { awayUntil: null }).expect(200);
    await send(owner, 'patch', `/api/v1/team/${other.id}`, { access: 'OWNER' }).expect(200);
    const coOwner = await adminAgent(app, email);
    const me = (await coOwner.agent.get('/api/v1/auth/me').expect(200)).body.user.id;
    expect((await send(coOwner, 'patch', `/api/v1/team/${me}`, { access: 'ACCOUNTANT' }).expect(200)).body.access).toBe('ACCOUNTANT');
  });
});
