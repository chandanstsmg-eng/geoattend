/**
 * Password recovery (phase 16): by e-mail link (existing) and by code — e-mail or the verified mobile. Every reset ends
 * every session and refresh token, never signs the person in, and sends the password_changed confirmation. Also:
 * "sign out everywhere", the sessions list's device details, and deactivation / suspension ending sessions at once.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { testOutbox } from '../src/lib/account-tokens.js';
import { otpTestOutbox } from '../src/lib/otp.js';
import { accountMailTestOutbox } from '../src/modules/auth/account-mail.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, testSettings } from './helpers.js';
import { bearer, lastCode, post, relaxOtpLimits, restoreOtpDefaults } from './otp-fixture.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
});
afterAll(async () => {
  restoreOtpDefaults();
  await db.drop();
});
beforeEach(() => relaxOtpLimits());

const NEW_PASSWORD = 'Recovered-pass-88';
const me = (token: string) => request(app).get('/api/v1/auth/me').set(bearer(token));
const cookiesOf = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []);

/** An employee signed in twice on phones (two refresh tokens) — what a reset must end. */
async function signedInEmployee() {
  const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  const a = await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(200);
  const b = await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(200);
  return { ...emp, access: [a.body.accessToken, b.body.accessToken] as string[], refresh: [a.body.refreshToken, b.body.refreshToken] as string[] };
}

async function expectAllSessionsDead(e: { id: string; access: string[]; refresh: string[] }) {
  for (const t of e.access) expect((await me(t)).status, 'access token still works').toBe(401);
  for (const t of e.refresh) await request(app).post('/api/v1/auth/refresh').send({ refreshToken: t }).expect(401);
  expect((await one('SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [e.id])).n).toBe(0);
}

const passwordChangedTo = (email: string) => accountMailTestOutbox.filter((m) => m.template === 'password_changed' && m.to === email).length;

describe('reset by e-mail link (existing flow)', () => {
  it('ends every session, does not sign in, sends password_changed and proves the address', async () => {
    const e = await signedInEmployee();
    for (const t of e.access) expect((await me(t)).status).toBe(200);
    await post(app, '/forgot-password', { email: e.email }).expect(202);
    const token = [...testOutbox].reverse().find((m) => m.to === e.email)!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
    const res = await post(app, '/reset-password', { token, newPassword: NEW_PASSWORD }).expect(200);
    expect(res.body).toEqual({ ok: true, role: 'EMPLOYEE' });
    expect(cookiesOf(res).filter((c) => /^ga_(at|rt)=[^;]/.test(c))).toEqual([]); // not signed in
    expect(res.body.accessToken).toBeUndefined();
    await expectAllSessionsDead(e);
    expect(passwordChangedTo(e.email)).toBe(1);
    expect((await one('SELECT email_verified_at FROM users WHERE id = $1', [e.id])).email_verified_at).not.toBeNull();
    await request(app).post('/api/v1/auth/login').send({ email: e.email, password: NEW_PASSWORD, client: 'mobile' }).expect(200);
  });
});

describe('reset by e-mail code', () => {
  it('ends every session, does not sign in, and sends password_changed', async () => {
    const e = await signedInEmployee();
    const r = await post(app, '/password-reset/request-otp', { email: e.email.toUpperCase() }).expect(202);
    const res = await post(app, '/password-reset/confirm-otp', { challengeToken: r.body.challengeToken, code: lastCode(e.email, 'PASSWORD_RESET'), newPassword: NEW_PASSWORD }).expect(200);
    expect(res.body).toEqual({ ok: true, role: 'EMPLOYEE' });
    expect(cookiesOf(res).filter((c) => /^ga_(at|rt)=[^;]/.test(c))).toEqual([]);
    await expectAllSessionsDead(e);
    expect(passwordChangedTo(e.email)).toBe(1);
    await request(app).post('/api/v1/auth/login').send({ email: e.email, password: PASSWORD, client: 'mobile' }).expect(401);
    await request(app).post('/api/v1/auth/login').send({ email: e.email, password: NEW_PASSWORD, client: 'mobile' }).expect(200);
    // An open reset link sent earlier stops working too.
    expect(await one(`SELECT 1 AS x FROM account_tokens WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [e.id])).toBeNull();
  });

  it('administrators reset the same way (role ADMIN in the answer, for the web sign-in page)', async () => {
    const email = `owner-${crypto.randomUUID()}@test.local`;
    await seedBase(base.orgId, email);
    const { agent, csrf } = await adminAgent(app, email);
    await agent.get('/api/v1/auth/me').expect(200);
    const r = await post(app, '/password-reset/request-otp', { email }).expect(202);
    expect((await post(app, '/password-reset/confirm-otp', { challengeToken: r.body.challengeToken, code: lastCode(email), newPassword: NEW_PASSWORD }).expect(200)).body.role).toBe('ADMIN');
    await agent.get('/api/v1/auth/me').expect(401);
    void csrf;
  });
});

describe('reset by the verified mobile', () => {
  it('sends the code by SMS to the verified number only; ends every session; sends password_changed', async () => {
    const e = await signedInEmployee();
    const phone = `+9198${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`;
    await q('UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1', [e.id, phone]);
    // Typed the national way.
    const r = await post(app, '/password-reset/request-otp', { phone: `0${phone.slice(3, 8)} ${phone.slice(8)}` }).expect(202);
    expect(r.body).toMatchObject({ channel: 'SMS', destination: `+91 ••••••${phone.slice(-4)}` });
    const sms = [...otpTestOutbox].reverse().find((m) => m.to === phone)!;
    expect(sms).toMatchObject({ channel: 'SMS', purpose: 'PASSWORD_RESET' });
    const res = await post(app, '/password-reset/confirm-otp', { challengeToken: r.body.challengeToken, code: sms.code, newPassword: NEW_PASSWORD }).expect(200);
    expect(res.body.role).toBe('EMPLOYEE');
    await expectAllSessionsDead(e);
    expect(passwordChangedTo(e.email)).toBe(1);
    await request(app).post('/api/v1/auth/login').send({ email: e.email, password: NEW_PASSWORD, client: 'mobile' }).expect(200);
  });

  it('an unverified profile phone, or an unknown number, gets the same answer and nothing is sent', async () => {
    const emp = await createEmployee();
    const phone = `+9197${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`;
    await q('UPDATE employee_profiles SET phone = $2 WHERE user_id = $1', [emp.id, phone]); // contact phone, never verified
    const before = otpTestOutbox.length;
    const a = await post(app, '/password-reset/request-otp', { phone }).expect(202);
    const b = await post(app, '/password-reset/request-otp', { phone: `+9196${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}` }).expect(202);
    expect(otpTestOutbox.length).toBe(before);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(a.body.channel).toBe('SMS');
    // A malformed number is a validation error (says nothing about accounts).
    expect((await post(app, '/password-reset/request-otp', { phone: '12' }).expect(400)).body.error.code).toBe('INVALID_PHONE');
    // Exactly one of e-mail or phone.
    await post(app, '/password-reset/request-otp', { email: emp.email, phone }).expect(400);
    await post(app, '/password-reset/request-otp', {}).expect(400);
  });

  it('a suspended company\'s account gets the decoy answer (no code)', async () => {
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Paused Co') RETURNING id`)).id;
    const emp = await createEmployee({ orgId: org });
    await q(`UPDATE organizations SET status = 'SUSPENDED' WHERE id = $1`, [org]);
    const before = otpTestOutbox.length;
    await post(app, '/password-reset/request-otp', { email: emp.email }).expect(202);
    expect(otpTestOutbox.length).toBe(before);
  });
});

describe('sign out everywhere', () => {
  it('ends every sign-in including this one (web and phones) and clears the browser cookies', async () => {
    const email = `owner-${crypto.randomUUID()}@test.local`;
    const owner = await seedBase(base.orgId, email);
    const { agent, csrf } = await adminAgent(app, email);
    const other = await adminAgent(app, email);
    const res = await agent.post('/api/v1/auth/sessions/revoke-all').set('x-csrf-token', csrf).send({ confirm: true }).expect(200);
    expect(res.body).toEqual({ ok: true, ended: 2 });
    expect(cookiesOf(res).some((c) => c.startsWith('ga_at=;'))).toBe(true);
    await agent.get('/api/v1/auth/me').expect(401);
    await other.agent.get('/api/v1/auth/me').expect(401);
    await other.agent.post('/api/v1/auth/refresh').send({}).expect(401);
    expect((await one('SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [owner.adminId])).n).toBe(0);
    expect(await one(`SELECT 1 AS x FROM audit_logs WHERE action = 'auth.sessions_revoked_all' AND resource_id = $1`, [owner.adminId])).toBeTruthy();
  });

  it('from a phone: every phone of the employee is signed out', async () => {
    const e = await signedInEmployee();
    await request(app).post('/api/v1/auth/sessions/revoke-all').set(bearer(e.access[0]!)).send({ confirm: true }).expect(200);
    await expectAllSessionsDead(e);
  });
});

describe('the sessions list', () => {
  it('shows client, platform, model, browser and last use, and marks this one', async () => {
    const email = `owner-${crypto.randomUUID()}@test.local`;
    await seedBase(base.orgId, email);
    await q('UPDATE users SET must_change_password = false WHERE email = $1', [email]);
    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131').send({ email, password: PASSWORD, client: 'web' }).expect(200);
    void login;
    const list = (await agent.get('/api/v1/auth/sessions').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ client: 'web', platform: 'web', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131', current: true, model: null });
    expect(Object.keys(list[0]).sort()).toEqual(['client', 'current', 'deviceId', 'expiresAt', 'id', 'lastActiveAt', 'model', 'platform', 'signedInAt', 'userAgent']);
  });

  it('a phone sign-in shows its registered platform and model', async () => {
    const emp = await createEmployee();
    const deviceId = `dev-${crypto.randomUUID()}`;
    await q(`INSERT INTO device_registrations (user_id, device_id, platform, model, status) VALUES ($1, $2, 'android', 'Pixel 8', 'APPROVED')`, [emp.id, deviceId]);
    const r = await request(app).post('/api/v1/auth/login').set('User-Agent', 'TimeSync/2.4 okhttp').send({ email: emp.email, password: PASSWORD, client: 'mobile', deviceId, platform: 'android' }).expect(200);
    const list = (await request(app).get('/api/v1/auth/sessions').set(bearer(r.body.accessToken)).expect(200)).body;
    expect(list[0]).toMatchObject({ client: 'mobile', deviceId, platform: 'android', model: 'Pixel 8', userAgent: 'TimeSync/2.4 okhttp', current: true });
  });

  it('a phone that has not reported its details yet shows the model it gave at sign-in', async () => {
    // Found in the auth end-to-end run: the app sends `model` with /login (stored as model_hint); the list showed null
    // until the phone's own device report filled `model`.
    const emp = await createEmployee();
    const deviceId = `dev-${crypto.randomUUID()}`;
    await q(`INSERT INTO device_registrations (user_id, device_id, platform, model_hint, status) VALUES ($1, $2, 'android', 'Galaxy A15', 'APPROVED')`, [emp.id, deviceId]);
    const r = await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile', deviceId, platform: 'android', model: 'Galaxy A15' }).expect(200);
    const list = (await request(app).get('/api/v1/auth/sessions').set(bearer(r.body.accessToken)).expect(200)).body;
    expect(list[0]).toMatchObject({ client: 'mobile', deviceId, platform: 'android', model: 'Galaxy A15', current: true });
    // The reported model wins once there is one.
    await q(`UPDATE device_registrations SET model = 'SM-A155F' WHERE device_id = $1`, [deviceId]);
    expect((await request(app).get('/api/v1/auth/sessions').set(bearer(r.body.accessToken)).expect(200)).body[0].model).toBe('SM-A155F');
  });
});

describe('deactivation and suspension end sessions at once', () => {
  it('a deactivated employee\'s access token is refused on the next request, and refresh fails', async () => {
    const e = await signedInEmployee();
    const { agent, csrf } = await adminAgent(app);
    await agent.post(`/api/v1/employees/${e.id}/deactivate`).set('x-csrf-token', csrf).send({ reason: 'Left the company' }).expect(200);
    for (const t of e.access) expect((await me(t)).status).toBe(401);
    for (const t of e.refresh) await request(app).post('/api/v1/auth/refresh').send({ refreshToken: t }).expect(401);
  });

  it('a suspended company\'s sessions are refused at once (403 suspended), and refresh fails', async () => {
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Soon Paused') RETURNING id`)).id;
    await testSettings(org);
    const emp = await createEmployee({ orgId: org });
    const token = await mobileLogin(app, emp.email);
    const refresh = (await request(app).post('/api/v1/auth/login').send({ email: emp.email, password: PASSWORD, client: 'mobile' }).expect(200)).body.refreshToken;
    expect((await me(token)).status).not.toBe(401);
    await q(`UPDATE organizations SET status = 'SUSPENDED' WHERE id = $1`, [org]);
    const res = await me(token);
    expect(res.status).toBe(403);
    await request(app).post('/api/v1/auth/refresh').send({ refreshToken: refresh }).expect(401);
  });
});

describe('auth mail goes through the real mail queue (lib/email), not only the test outboxes', () => {
  // The test outboxes are filled before queueEmail runs; a template field missing makes queueEmail throw and the mail
  // is then never sent. These read email_messages, where only a rendered, provider-accepted mail is recorded.
  const sent = async (to: string) => (await q(`SELECT template, status, body_html FROM email_messages WHERE lower(to_address) = lower($1) ORDER BY created_at`, [to])).map((r) => ({ template: r.template, status: r.status, stored: r.body_html !== null }));

  it('reset link, reset code and password_changed are sent; codes and links are never stored', async () => {
    const e = await signedInEmployee();
    await post(app, '/forgot-password', { email: e.email }).expect(202);
    const token = [...testOutbox].reverse().find((m) => m.to === e.email)!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
    await post(app, '/reset-password', { token, newPassword: NEW_PASSWORD }).expect(200);
    const r = await post(app, '/password-reset/request-otp', { email: e.email }).expect(202);
    await post(app, '/password-reset/confirm-otp', { challengeToken: r.body.challengeToken, code: lastCode(e.email, 'PASSWORD_RESET'), newPassword: `${NEW_PASSWORD}x` }).expect(200);
    const mails = await sent(e.email);
    expect(mails.map((m) => m.template)).toEqual(['password_reset', 'password_changed', 'otp', 'password_changed']);
    expect(mails.every((m) => m.status === 'SENT')).toBe(true);
    expect(mails.filter((m) => m.template === 'password_reset' || m.template === 'otp').every((m) => !m.stored)).toBe(true);
  });

  it('every security notice renders and is sent', async () => {
    const { sendSecurityNotice } = await import('../src/modules/auth/account-mail.js');
    const to = `notice-${crypto.randomUUID()}@auth.test`;
    const kinds = ['EMAIL_CHANGED', 'PHONE_CHANGED', 'PHONE_REMOVED', 'SIGNUP_ATTEMPT_EXISTING', 'EMAIL_CHANGE_ATTEMPT_EXISTING', 'DELETION_REQUESTED', 'OWNER_DELETION_REQUESTED'] as const;
    for (const k of kinds) await sendSecurityNotice(to, k, { fullName: 'Asha', newEmail: 'new@auth.test', phoneLast4: '4321', requesterName: 'Ravi', requesterEmail: 'ravi@auth.test', company: 'Acme' }, base.orgId);
    const mails = await sent(to);
    expect(mails).toHaveLength(kinds.length);
    expect(mails.every((m) => m.template === 'account_security_notice' && m.status === 'SENT')).toBe(true);
  });
});
