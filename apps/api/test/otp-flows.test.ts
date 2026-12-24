/**
 * Phase 16 flows through the API: sign-in code when the company requires it (web and mobile), sign-up with the
 * owner's e-mail code, verifying and changing the e-mail (code to the new address, notice to the old) and the mobile
 * (code by SMS to the new number), and account deletion requests (recorded, never executed).
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { config } from '../src/config.js';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { otpTestOutbox } from '../src/lib/otp.js';
import { saveSettingsSection } from '../src/modules/settings/settings.service.js';
import { accountMailTestOutbox } from '../src/modules/auth/account-mail.js';
import { adminAgent, createEmployee, createTestDatabase, PASSWORD, seedBase } from './helpers.js';
import { bearer, lastCode, post, relaxOtpLimits, restoreOtpDefaults, wrong } from './otp-fixture.js';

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

const setLoginOtp = (orgId: string, loginOtp: 'OFF' | 'ADMINS' | 'ALL') => saveSettingsSection(orgId, 'security', { loginOtp }, null);
const login = (email: string, client: 'web' | 'mobile', extra: object = {}) => post(app, '/login', { email, password: PASSWORD, client, ...extra });
const notices = (to: string, kind?: string) => accountMailTestOutbox.filter((m) => m.to.toLowerCase() === to.toLowerCase() && (!kind || m.data.kind === kind));

describe('sign-in code (security.loginOtp)', () => {
  afterEach(() => setLoginOtp(base.orgId, 'OFF'));

  it('OFF: sign-in works as before', async () => {
    const r = await login(base.adminEmail, 'web').expect(200);
    expect(r.body.csrfToken).toBeTruthy();
    expect(r.body.otpRequired).toBeUndefined();
  });

  it('ADMINS: an administrator gets a challenge, no cookies, until the code is entered', async () => {
    await setLoginOtp(base.orgId, 'ADMINS');
    await q('UPDATE users SET must_change_password = false WHERE id = $1', [base.adminId]);
    const r = await login(base.adminEmail, 'web').expect(200);
    expect(r.body).toMatchObject({ otpRequired: true, challenge: { channel: 'EMAIL', codeLength: 6 } });
    expect(([] as string[]).concat(r.headers['set-cookie'] ?? []).filter((c) => /^ga_(at|rt)=[^;]/.test(c))).toEqual([]);
    expect(r.body.csrfToken).toBeUndefined();
    const token = r.body.challenge.challengeToken;
    const code = lastCode(base.adminEmail, 'LOGIN');
    expect((await post(app, '/login/verify-otp', { challengeToken: token, code: wrong(code) }).expect(400)).body.error.code).toBe('OTP_INVALID');
    const agent = request.agent(app);
    const ok = await agent.post('/api/v1/auth/login/verify-otp').send({ challengeToken: token, code }).expect(200);
    expect(ok.body.csrfToken).toBeTruthy();
    expect(ok.body.user.email).toBe(base.adminEmail);
    await agent.get('/api/v1/auth/me').expect(200);
    // The code works once.
    await post(app, '/login/verify-otp', { challengeToken: token, code }).expect(400);
  });

  it('ADMINS: employees on the app are not asked; ALL: they are, and get mobile tokens after the code', async () => {
    await setLoginOtp(base.orgId, 'ADMINS');
    const emp = await createEmployee();
    expect((await login(emp.email, 'mobile').expect(200)).body.accessToken).toBeTruthy();
    await setLoginOtp(base.orgId, 'ALL');
    const r = await login(emp.email, 'mobile').expect(200);
    expect(r.body.otpRequired).toBe(true);
    const ok = await post(app, '/login/verify-otp', { challengeToken: r.body.challenge.challengeToken, code: lastCode(emp.email, 'LOGIN') }).expect(200);
    expect(ok.body).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String) });
    await request(app).get('/api/v1/auth/me').set(bearer(ok.body.accessToken)).expect(200);
  });

  it('a wrong password never reaches the code step; SMS is used only for a verified mobile', async () => {
    await setLoginOtp(base.orgId, 'ALL');
    const emp = await createEmployee();
    await post(app, '/login', { email: emp.email, password: 'Wrong-password-1', client: 'mobile' }).expect(401);
    expect(otpTestOutbox.some((m) => m.to === emp.email.toLowerCase())).toBe(false);
    // Asked for SMS without a verified mobile: e-mail.
    expect((await login(emp.email, 'mobile', { otpChannel: 'SMS' }).expect(200)).body.challenge.channel).toBe('EMAIL');
    const phone = `+9199${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`;
    await q('UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1', [emp.id, phone]);
    const r = await login(emp.email, 'mobile', { otpChannel: 'SMS' }).expect(200);
    expect(r.body.challenge).toMatchObject({ channel: 'SMS', destination: `+91 ••••••${phone.slice(-4)}` });
    await post(app, '/login/verify-otp', { challengeToken: r.body.challenge.challengeToken, code: lastCode(phone, 'LOGIN') }).expect(200);
  });

  it('deactivated between the two steps: refused; a password change ends the open code', async () => {
    await setLoginOtp(base.orgId, 'ALL');
    const emp = await createEmployee();
    const r = await login(emp.email, 'mobile').expect(200);
    await q('UPDATE users SET is_active = false WHERE id = $1', [emp.id]);
    await post(app, '/login/verify-otp', { challengeToken: r.body.challenge.challengeToken, code: lastCode(emp.email, 'LOGIN') }).expect(401);
    await q('UPDATE users SET is_active = true WHERE id = $1', [emp.id]);
    const again = await login(emp.email, 'mobile').expect(200);
    // A reset by link (any password change) supersedes open codes.
    const { revokeAllForUser } = await import('../src/lib/auth.js');
    await revokeAllForUser(emp.id);
    expect((await post(app, '/login/verify-otp', { challengeToken: again.body.challenge.challengeToken, code: lastCode(emp.email, 'LOGIN') }).expect(400)).body.error.code).toBe('OTP_INVALID');
  });

  it('the owner turns it on in settings', async () => {
    const { agent, csrf } = await adminAgent(app);
    const r = await agent.put('/api/v1/settings/security').set('x-csrf-token', csrf).send({ value: { loginOtp: 'ADMINS' } }).expect(200);
    expect(r.body.security).toEqual({ loginOtp: 'ADMINS' });
    await agent.put('/api/v1/settings/security').set('x-csrf-token', csrf).send({ value: { loginOtp: 'SOMETIMES' } }).expect(400);
  });
});

describe('sign-up with the owner\'s e-mail code', () => {
  beforeAll(() => {
    config.otp.signupEmailOtp = true;
  });
  afterAll(() => {
    config.otp.signupEmailOtp = false;
  });
  const form = (email: string, extra: object = {}) => ({ companyName: 'Fresh Co', fullName: 'Fresh Owner', email, password: 'Fresh-owner-pass-1', ...extra });

  it('needs the code; a code for another address is refused; the company is created verified', async () => {
    const email = `founder-${crypto.randomUUID()}@test.local`;
    expect((await post(app, '/signup', form(email)).expect(400)).body.error.code).toBe('OTP_REQUIRED');
    const r = await post(app, '/signup/request-otp', { email }).expect(202);
    const code = lastCode(email, 'SIGNUP');
    const other = `other-${crypto.randomUUID()}@test.local`;
    await post(app, '/signup', form(other, { otp: { challengeToken: r.body.challengeToken, code } })).expect(400);
    // A refused sign-up (weak password) does not spend the code.
    expect((await post(app, '/signup', form(email, { password: 'weak', otp: { challengeToken: r.body.challengeToken, code } })).expect(400)).body.error.code).toBe('WEAK_PASSWORD');
    const ok = await post(app, '/signup', form(email, { otp: { challengeToken: r.body.challengeToken, code } })).expect(201);
    expect(ok.body.csrfToken).toBeTruthy();
    expect((await one('SELECT email_verified_at FROM users WHERE lower(email) = lower($1)', [email])).email_verified_at).not.toBeNull();
    // No company exists for the address that only asked.
    expect(await one('SELECT 1 AS x FROM users WHERE lower(email) = lower($1)', [other])).toBeNull();
  });

  it('an address that already has an account gets the same answer, no code, and a notice', async () => {
    const before = otpTestOutbox.length;
    const r = await post(app, '/signup/request-otp', { email: base.adminEmail }).expect(202);
    expect(Object.keys(r.body).sort()).toEqual(['challengeToken', 'channel', 'codeLength', 'destination', 'expiresAt', 'resendAfter']);
    expect(otpTestOutbox.length).toBe(before);
    expect(notices(base.adminEmail, 'SIGNUP_ATTEMPT_EXISTING').length).toBeGreaterThan(0);
  });
});

describe('verifying and changing the e-mail', () => {
  it('verify: a code to the current address', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const r = await request(app).post('/api/v1/auth/account/email/request-verify').set(bearer(token)).expect(202);
    await request(app).post('/api/v1/auth/account/email/verify').set(bearer(token)).send({ challengeToken: r.body.challengeToken, code: lastCode(emp.email, 'EMAIL_VERIFY') }).expect(200);
    expect((await request(app).get('/api/v1/auth/account').set(bearer(token)).expect(200)).body.emailVerifiedAt).not.toBeNull();
    expect((await request(app).post('/api/v1/auth/account/email/request-verify').set(bearer(token)).expect(409)).body.error.code).toBe('ALREADY_VERIFIED');
  });

  it('change: password required, code to the NEW address, notice to the old, sign-in moves to the new address', async () => {
    const email = `mover-${crypto.randomUUID()}@test.local`;
    await seedBase(base.orgId, email);
    const { agent, csrf } = await adminAgent(app, email);
    const newEmail = `moved-${crypto.randomUUID()}@test.local`;
    const send = (path: string, body: object) => agent.post(`/api/v1/auth${path}`).set('x-csrf-token', csrf).send(body);
    expect((await send('/account/email/request-change', { newEmail, currentPassword: 'Wrong-password-1' }).expect(400)).body.error.code).toBe('WRONG_PASSWORD');
    expect((await send('/account/email/request-change', { newEmail: email, currentPassword: PASSWORD }).expect(400)).body.error.code).toBe('SAME_EMAIL');
    const r = await send('/account/email/request-change', { newEmail, currentPassword: PASSWORD }).expect(202);
    expect(otpTestOutbox.at(-1)).toMatchObject({ to: newEmail, purpose: 'SENSITIVE_CHANGE' });
    expect((await agent.get('/api/v1/auth/account').expect(200)).body.pendingEmailChange).toMatchObject({ newEmail });
    const ok = await send('/account/email/confirm-change', { challengeToken: r.body.challengeToken, code: lastCode(newEmail) }).expect(200);
    expect(ok.body).toEqual({ ok: true, email: newEmail });
    expect(notices(email, 'EMAIL_CHANGED')).toHaveLength(1);
    await login(email, 'web').expect(401);
    await login(newEmail, 'web').expect(200);
    const acc = (await agent.get('/api/v1/auth/account').expect(200)).body;
    expect(acc).toMatchObject({ email: newEmail, pendingEmailChange: null });
    expect(acc.emailVerifiedAt).not.toBeNull();
  });

  it('change to an address that has an account: same answer, no code, its owner is told; nothing changes', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const before = otpTestOutbox.length;
    const r = await request(app).post('/api/v1/auth/account/email/request-change').set(bearer(token)).send({ newEmail: base.adminEmail, currentPassword: PASSWORD }).expect(202);
    expect(otpTestOutbox.length).toBe(before);
    expect(notices(base.adminEmail, 'EMAIL_CHANGE_ATTEMPT_EXISTING').length).toBeGreaterThan(0);
    await request(app).post('/api/v1/auth/account/email/confirm-change').set(bearer(token)).send({ challengeToken: r.body.challengeToken, code: '123456' }).expect(400);
    expect((await one('SELECT email FROM users WHERE id = $1', [emp.id])).email).toBe(emp.email);
  });

  it('another person\'s code cannot confirm my change', async () => {
    const a = await createEmployee();
    const b = await createEmployee();
    const ta = (await login(a.email, 'mobile').expect(200)).body.accessToken;
    const tb = (await login(b.email, 'mobile').expect(200)).body.accessToken;
    const newEmail = `steal-${crypto.randomUUID()}@test.local`;
    const r = await request(app).post('/api/v1/auth/account/email/request-change').set(bearer(ta)).send({ newEmail, currentPassword: PASSWORD }).expect(202);
    expect((await request(app).post('/api/v1/auth/account/email/confirm-change').set(bearer(tb)).send({ challengeToken: r.body.challengeToken, code: lastCode(newEmail) }).expect(400)).body.error.code).toBe('OTP_INVALID');
    // The code was not spent: its owner can still use it.
    await request(app).post('/api/v1/auth/account/email/confirm-change').set(bearer(ta)).send({ challengeToken: r.body.challengeToken, code: lastCode(newEmail) }).expect(200);
  });
});

describe('verifying and changing the mobile', () => {
  const randomPhone = () => `+9198${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`;

  it('first number (PHONE_VERIFY), then a new one (SENSITIVE_CHANGE): code by SMS to the new number, notice by e-mail', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const call = (path: string, body: object) => request(app).post(`/api/v1/auth${path}`).set(bearer(token)).send(body);
    const first = randomPhone();
    expect((await call('/account/phone/request-change', { phone: 'not a phone', currentPassword: PASSWORD }).expect(400)).body.error.code).toBe('INVALID_PHONE');
    const r1 = await call('/account/phone/request-change', { phone: first.slice(3), currentPassword: PASSWORD }).expect(202);
    expect(r1.body.channel).toBe('SMS');
    expect(otpTestOutbox.at(-1)).toMatchObject({ to: first, purpose: 'PHONE_VERIFY', channel: 'SMS' });
    expect((await call('/account/phone/confirm-change', { challengeToken: r1.body.challengeToken, code: lastCode(first) }).expect(200)).body).toEqual({ ok: true, phone: first });
    const second = randomPhone();
    const r2 = await call('/account/phone/request-change', { phone: second, currentPassword: PASSWORD }).expect(202);
    expect(otpTestOutbox.at(-1)).toMatchObject({ to: second, purpose: 'SENSITIVE_CHANGE' });
    // An e-mail confirm route does not accept a phone change's code.
    await call('/account/email/confirm-change', { challengeToken: r2.body.challengeToken, code: lastCode(second) }).expect(400);
    await call('/account/phone/confirm-change', { challengeToken: r2.body.challengeToken, code: lastCode(second) }).expect(200);
    expect(await one('SELECT phone FROM users WHERE id = $1', [emp.id])).toEqual({ phone: second });
    expect(notices(emp.email, 'PHONE_CHANGED')).toHaveLength(2);
    // Removing it.
    await call('/account/phone/remove', { currentPassword: PASSWORD }).expect(200);
    expect(await one('SELECT phone, phone_verified_at FROM users WHERE id = $1', [emp.id])).toEqual({ phone: null, phone_verified_at: null });
  });

  it('a number verified on another account: no code is sent, and it cannot be taken', async () => {
    const a = await createEmployee();
    const phone = randomPhone();
    await q('UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1', [a.id, phone]);
    const b = await createEmployee();
    const tb = (await login(b.email, 'mobile').expect(200)).body.accessToken;
    const before = otpTestOutbox.length;
    const r = await request(app).post('/api/v1/auth/account/phone/request-change').set(bearer(tb)).send({ phone, currentPassword: PASSWORD }).expect(202);
    expect(otpTestOutbox.length).toBe(before);
    await request(app).post('/api/v1/auth/account/phone/confirm-change').set(bearer(tb)).send({ challengeToken: r.body.challengeToken, code: '000000' }).expect(400);
  });

  it('without an SMS provider: 503 SMS_UNAVAILABLE, and GET /account says so', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const saved = config.sms.provider;
    config.sms.provider = 'none';
    try {
      expect((await request(app).post('/api/v1/auth/account/phone/request-change').set(bearer(token)).send({ phone: '9876543210', currentPassword: PASSWORD }).expect(503)).body.error.code).toBe('SMS_UNAVAILABLE');
      expect((await request(app).get('/api/v1/auth/account').set(bearer(token)).expect(200)).body.smsAvailable).toBe(false);
    } finally {
      config.sms.provider = saved;
    }
  });
});

describe('account deletion requests', () => {
  it('an employee asks (password required); the owner sees and resolves it; nothing is deleted', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const call = (path: string, body: object = {}) => request(app).post(`/api/v1/auth${path}`).set(bearer(token)).send(body);
    await call('/account/deletion-request', { currentPassword: 'Wrong-password-1' }).expect(400);
    const r = await call('/account/deletion-request', { currentPassword: PASSWORD, reason: 'Leaving' }).expect(201);
    expect(r.body).toMatchObject({ status: 'REQUESTED', reason: 'Leaving', resolvedAt: null });
    expect((await call('/account/deletion-request', { currentPassword: PASSWORD }).expect(409)).body.error.code).toBe('ALREADY_REQUESTED');
    expect(notices(base.adminEmail, 'DELETION_REQUESTED').length).toBeGreaterThan(0);
    // Employees cannot see the company's list.
    await request(app).get('/api/v1/auth/deletion-requests').set(bearer(token)).expect(403);

    const { agent, csrf } = await adminAgent(app);
    const list = (await agent.get('/api/v1/auth/deletion-requests').expect(200)).body;
    const mine = list.find((x: any) => x.id === r.body.id);
    expect(mine.user).toMatchObject({ id: emp.id, email: emp.email, role: 'EMPLOYEE' });
    await agent.post(`/api/v1/auth/deletion-requests/resolve`).set('x-csrf-token', csrf).send({ id: r.body.id, status: 'ACKNOWLEDGED' }).expect(200);
    const done = await agent.post(`/api/v1/auth/deletion-requests/resolve`).set('x-csrf-token', csrf).send({ id: r.body.id, status: 'COMPLETED', note: 'Deactivated; payroll kept 8 years' }).expect(200);
    expect(done.body).toMatchObject({ status: 'COMPLETED', resolutionNote: 'Deactivated; payroll kept 8 years' });
    expect((await agent.post(`/api/v1/auth/deletion-requests/resolve`).set('x-csrf-token', csrf).send({ id: r.body.id, status: 'REJECTED' }).expect(409)).body.error.code).toBe('ALREADY_RESOLVED');
    expect(await one('SELECT 1 AS x FROM users WHERE id = $1', [emp.id])).toBeTruthy();
    expect((await request(app).get('/api/v1/auth/account/deletion-request').set(bearer(token)).expect(200)).body.status).toBe('COMPLETED');
  });

  it('can be withdrawn; another company\'s owner cannot see or resolve it', async () => {
    const emp = await createEmployee();
    const token = (await login(emp.email, 'mobile').expect(200)).body.accessToken;
    const r = await request(app).post('/api/v1/auth/account/deletion-request').set(bearer(token)).send({ currentPassword: PASSWORD }).expect(201);
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id;
    const otherEmail = `other-owner-${crypto.randomUUID()}@test.local`;
    await seedBase(org, otherEmail);
    const other = await adminAgent(app, otherEmail);
    expect((await other.agent.get('/api/v1/auth/deletion-requests?status=ALL').expect(200)).body.some((x: any) => x.id === r.body.id)).toBe(false);
    await other.agent.post(`/api/v1/auth/deletion-requests/resolve`).set('x-csrf-token', other.csrf).send({ id: r.body.id, status: 'COMPLETED' }).expect(404);
    await request(app).post('/api/v1/auth/account/deletion-request/cancel').set(bearer(token)).expect(200);
    expect((await request(app).get('/api/v1/auth/account/deletion-request').set(bearer(token)).expect(200)).body.status).toBe('CANCELLED');
  });

  it('an owner\'s own request is not in their list, cannot be self-resolved, and goes to iamin365 support', async () => {
    const supportEmail = `support-${crypto.randomUUID()}@platform.test`;
    await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, 'x', 'Support', false) RETURNING id`, [supportEmail]);
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Owner Leaves Co') RETURNING id`)).id;
    const ownerEmail = `leaving-owner-${crypto.randomUUID()}@test.local`;
    await seedBase(org, ownerEmail);
    const o = await adminAgent(app, ownerEmail);
    const r = await o.agent.post('/api/v1/auth/account/deletion-request').set('x-csrf-token', o.csrf).send({ currentPassword: PASSWORD }).expect(201);
    expect((await o.agent.get('/api/v1/auth/deletion-requests?status=ALL').expect(200)).body.some((x: any) => x.id === r.body.id)).toBe(false);
    expect((await o.agent.post('/api/v1/auth/deletion-requests/resolve').set('x-csrf-token', o.csrf).send({ id: r.body.id, status: 'COMPLETED' }).expect(403)).body.error.code).toBe('SELF_APPROVAL');
    expect(notices(supportEmail, 'OWNER_DELETION_REQUESTED').length).toBe(1);
    // Sent without the company's org_id: the company login never sees the platform administrators' addresses.
    expect(await one(`SELECT org_id, status FROM email_messages WHERE to_address = $1`, [supportEmail])).toEqual({ org_id: null, status: 'SENT' });
  });
});
