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

describe('AUTH-18 platform console lockout is not a password oracle', () => {
  const login = (email: string, password: string, ip = '203.0.113.50') => request(app).post('/api/v1/platform/auth/login').set('X-Forwarded-For', ip).send({ email, password });

  it('after the lock, guesses still count; past a small budget even the right password gets the generic answer', async () => {
    const email = `platform-${crypto.randomBytes(4).toString('hex')}@fix.test`;
    const a = await one(`INSERT INTO platform_admins (email, password_hash, full_name) VALUES ($1, $2, 'Platform Admin') RETURNING id`, [email, await hashPassword(PASSWORD)]);
    for (let i = 0; i < 5; i++) await login(email, 'Wrong-password-1').expect(401);
    // The administrator themselves still learns the account is locked (platform.test.ts).
    expect((await login(email, PASSWORD).expect(423)).body.error.code).toBe('ACCOUNT_LOCKED');
    for (let i = 0; i < 10; i++) await login(email, `guess-${i}-password`, `198.51.100.${i + 1}`).expect(401);
    const right = await login(email, PASSWORD, '198.51.100.77');
    expect(right.status).toBe(401);
    const wrong = await login(email, 'another-wrong-1', '198.51.100.78');
    expect(wrong.body).toEqual(right.body);
    // The lock is not stretched: once it has passed, the right password works again and the count is cleared.
    await q(`UPDATE platform_admins SET locked_until = now() - interval '1 second' WHERE id = $1`, [a.id]);
    await login(email, PASSWORD).expect(200);
    expect(await one('SELECT failed_login_count, locked_until FROM platform_admins WHERE id = $1', [a.id])).toEqual({ failed_login_count: 0, locked_until: null });
  });
});

describe('AUTH-10 wrong current passwords on a password change count towards the lock', () => {
  it('eight wrong current passwords lock the account; while locked the change is refused without checking the password', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const t = await mobileLogin(app, emp.email);
    const change = (currentPassword: string) => request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword, newPassword: 'Brand-new-password-1' });
    for (let i = 0; i < 8; i++) expect((await change(`Wrong-password-${i}`).expect(400)).body.error.code).toBe('WRONG_PASSWORD');
    expect((await one('SELECT locked_until FROM users WHERE id = $1', [emp.id])).locked_until).not.toBeNull();
    // Sign-in is locked like after eight wrong sign-ins...
    expect((await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(423)).body.error.code).toBe('ACCOUNT_LOCKED');
    // ...and the change answers the same for the right and a wrong password, so it is no oracle either.
    const right = await change(PASSWORD).expect(423);
    const wrong = await change('Wrong-password-9').expect(423);
    expect(wrong.body).toEqual(right.body);
    // The password did not change.
    await q(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [emp.id]);
    await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(200);
  });

  it('a right current password clears the count', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const t = await mobileLogin(app, emp.email);
    await request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword: 'Wrong-password-1', newPassword: 'Brand-new-password-1' }).expect(400);
    expect((await one('SELECT failed_login_count FROM users WHERE id = $1', [emp.id])).failed_login_count).toBe(1);
    await request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword: PASSWORD, newPassword: 'Brand-new-password-1' }).expect(200);
    expect((await one('SELECT failed_login_count FROM users WHERE id = $1', [emp.id])).failed_login_count).toBe(0);
  });
});
