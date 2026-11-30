/**
 * The platform console made client-ready (migration 035): background jobs and suspended or expired companies,
 * two console tabs refreshing at once, two-step sign-in for platform administrators, owner password resets,
 * company usage, and the platform audit trail.
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { FEATURE_BY_BASE, invalidatePlatformSettings } from '../src/lib/company.js';
import { testOutbox } from '../src/lib/account-tokens.js';
import { base32Decode, totp } from '../src/lib/totp.js';
import { registry } from '../src/lib/http.js';
import { companiesInScope } from '../src/modules/jobs/runner.js';
import { sweepExpiredWindows } from '../src/modules/jobs/sweeper.js';
import { sweepOverdueApprovals } from '../src/modules/jobs/escalation.js';
import { processDeliveries } from '../src/modules/notifications/delivery.js';
import { adminAgent, createEmployee, createTestDatabase, PASSWORD, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };

const uid = () => crypto.randomBytes(4).toString('hex');
const tokenFrom = (to: string) => {
  const m = [...testOutbox].reverse().find((x) => x.to.toLowerCase() === to.toLowerCase());
  return m?.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1] ?? null;
};
const cookieOf = (res: any, name: string) => ((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? null;

async function platformAdmin() {
  const email = `platform-${uid()}@geoattend.test`;
  const a = await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
  return { id: a.id as string, email };
}
async function platformAgent(email: string): Promise<Agent> {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { agent, csrf: r.body.csrfToken };
}
const send = (a: Agent, method: 'post' | 'put' | 'patch', url: string, body: unknown = {}) => (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf).send(body);

let P: Agent;

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  P = await platformAgent((await platformAdmin()).email);
});
afterAll(async () => {
  await db.drop();
});

/** A company created through the platform; its owner has accepted the invitation and signed in. */
async function companyViaPlatform(editionCode = 'PROFESSIONAL') {
  const ownerEmail = `owner-${uid()}@company.test`;
  const r = await send(P, 'post', '/api/v1/platform/companies', { name: `Company ${uid()}`, editionCode, owner: { fullName: 'First Owner', email: ownerEmail } }).expect(201);
  const orgId = r.body.company.id as string;
  await testSettings(orgId);
  await request(app).post('/api/v1/auth/accept-invitation').send({ token: tokenFrom(ownerEmail)!, password: PASSWORD }).expect(200);
  await adminAgent(app, ownerEmail);
  const ownerId = (await one('SELECT id FROM users WHERE lower(email) = lower($1)', [ownerEmail])).id as string;
  return { orgId, ownerEmail, ownerId };
}

// ── 1. Background jobs ──

describe('background jobs and a company’s standing', () => {
  async function co(standing: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'GRACE') {
    const org = (await one(`INSERT INTO organizations (name) VALUES ($1) RETURNING id`, [`Jobs ${standing} ${uid()}`])).id as string;
    const base = await seedBase(org, `jobs-${uid()}@test.local`);
    await testSettings(org);
    if (standing === 'SUSPENDED') await q(`UPDATE organizations SET status = 'SUSPENDED', status_reason = 'test' WHERE id = $1`, [org]);
    if (standing === 'EXPIRED') await q(`UPDATE organizations SET subscription_ends_on = current_date - 30, subscription_starts_on = current_date - 400 WHERE id = $1`, [org]);
    if (standing === 'GRACE') await q(`UPDATE organizations SET subscription_ends_on = current_date - 2, subscription_starts_on = current_date - 400 WHERE id = $1`, [org]);
    return { ...base, org };
  }
  let active: Awaited<ReturnType<typeof co>>;
  let suspended: typeof active;
  let expired: typeof active;
  let grace: typeof active;
  beforeAll(async () => {
    invalidatePlatformSettings();
    [active, suspended, expired, grace] = [await co('ACTIVE'), await co('SUSPENDED'), await co('EXPIRED'), await co('GRACE')];
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await q('DELETE FROM job_state');
  });

  it('each kind of job visits the companies it serves', async () => {
    const all = [active.org, suspended.org, expired.org, grace.org];
    expect(await companiesInScope(all, 'upkeep')).toEqual(all);
    expect(await companiesInScope(all, 'serving')).toEqual([active.org, expired.org, grace.org]);
    expect(await companiesInScope(all, 'messaging')).toEqual([active.org, grace.org]);
  });

  async function overdueRecord(c: typeof active) {
    const emp = await createEmployee({ workplaceId: c.workplaceId, shiftId: c.shiftId, orgId: c.org });
    const s = await one(
      `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at)
       VALUES ($1,$2,$3,current_date - 3,now() - interval '3 days',now() - interval '3 days' + interval '8 hours','PRESENT',now() - interval '3 days') RETURNING id`,
      [emp.id, c.shiftId, c.workplaceId],
    );
    await one(
      `INSERT INTO attendance_records (session_id, employee_id, workplace_id, shift_id, shift_date, recorded_at, idempotency_key, radius_m_at_record, verification_status, created_at)
       VALUES ($1,$2,$3,$4,current_date - 3,now() - interval '3 days',$5,100,'PENDING_VERIFICATION',now() - interval '3 days') RETURNING id`,
      [s.id, emp.id, c.workplaceId, c.shiftId, crypto.randomUUID()],
    );
    return { emp, sessionId: s.id as string };
  }

  it('reminders and escalations go to active companies only: not to a suspended one, nor one past its grace period', async () => {
    const made = { active: await overdueRecord(active), suspended: await overdueRecord(suspended), expired: await overdueRecord(expired), grace: await overdueRecord(grace) };
    await sweepOverdueApprovals();
    const raised = async (empId: string) => (await q(`SELECT 1 FROM notifications WHERE type = 'APPROVAL_OVERDUE' AND employee_id = $1`, [empId])).length;
    expect(await raised(made.active.emp.id)).toBe(1);
    expect(await raised(made.grace.emp.id)).toBe(1);
    expect(await raised(made.suspended.emp.id)).toBe(0);
    expect(await raised(made.expired.emp.id)).toBe(0);
    // Nothing was changed or removed: the records are as they were.
    expect((await one(`SELECT count(*)::int AS n FROM attendance_records WHERE employee_id = $1 AND verification_status = 'PENDING_VERIFICATION'`, [made.suspended.emp.id])).n).toBe(1);
  });

  it('a suspended company’s shifts still close when their window ends, so a reactivation does not add days of work', async () => {
    const emp = await createEmployee({ workplaceId: suspended.workplaceId, shiftId: suspended.shiftId, orgId: suspended.org });
    const s = await one(
      `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at)
       VALUES ($1,$2,$3,current_date,now() - interval '10 hours',now() - interval '2 hours','PRESENT',now() - interval '10 hours') RETURNING id`,
      [emp.id, suspended.shiftId, suspended.workplaceId],
    );
    await sweepExpiredWindows();
    const row = await one('SELECT ended_at, authorization_status FROM tracking_sessions WHERE id = $1', [s.id]);
    expect(row.ended_at).not.toBeNull();
    expect(row.authorization_status).toBe('EXPIRED');
  });

  it('push and e-mail for a suspended or expired company are dropped, not kept to go out in a burst later', async () => {
    await q('DELETE FROM notification_deliveries');
    const delivery = async (org: string, type = 'NO_SHOW') => {
      const n = await one(`INSERT INTO notifications (type, severity, title, body, org_id) VALUES ($2,'INFO','t','b',$1) RETURNING id`, [org, type]);
      return (await one(`INSERT INTO notification_deliveries (notification_id, channel, target) VALUES ($1,'EXPO_PUSH',$2) RETURNING id`, [n.id, `ExponentPushToken[${uid()}]`])).id as string;
    };
    const ids = { active: await delivery(active.org), suspended: await delivery(suspended.org), expired: await delivery(expired.org), expiredSos: await delivery(expired.org, 'SOS') };
    const sendPush = vi.fn(async () => new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = sendPush as any;
    try {
      await processDeliveries();
    } finally {
      globalThis.fetch = realFetch;
    }
    // The active company's message, and the read-only company's SOS: a safety alert never waits on a renewal.
    expect(sendPush).toHaveBeenCalledTimes(2);
    const status = async (id: string) => one('SELECT status, last_error FROM notification_deliveries WHERE id = $1', [id]);
    expect((await status(ids.active)).status).toBe('SENT');
    expect((await status(ids.expiredSos)).status).toBe('SENT');
    expect(await status(ids.suspended)).toMatchObject({ status: 'GAVE_UP', last_error: expect.stringMatching(/suspended/) });
    expect((await status(ids.expired)).status).toBe('GAVE_UP');
    // The notification itself stays in the company's inbox.
    expect((await one(`SELECT count(*)::int AS n FROM notifications WHERE org_id = $1`, [suspended.org])).n).toBeGreaterThan(0);
  });
});

// ── 2. Two console tabs refreshing at once ──

describe('platform sessions: refresh retries', () => {
  async function signIn() {
    const a = await platformAdmin();
    const r = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    return { admin: a, refresh: cookieOf(r, 'ga_prt')! };
  }
  const refresh = (cookie: string, body: unknown = {}) => request(app).post('/api/v1/platform/auth/refresh').set('Cookie', cookie).send(body as object);

  it('two tabs refreshing with the same cookie at the same instant both stay signed in', async () => {
    const { admin, refresh: cookie } = await signIn();
    const [a, b] = await Promise.all([refresh(cookie), refresh(cookie)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const ca = cookieOf(a, 'ga_prt')!;
    const cb = cookieOf(b, 'ga_prt')!;
    expect(ca).not.toBe(cb);
    // Whichever cookie the browser kept goes on working; the sign-in was not ended as a stolen token.
    await refresh(cb).expect(200);
    await refresh(ca).expect(200);
    expect(await q(`SELECT 1 FROM platform_audit_logs WHERE action = 'platform.auth.refresh_reuse' AND admin_id = $1`, [admin.id])).toEqual([]);
  });

  it('an old token after the grace period still ends the whole sign-in', async () => {
    const { admin, refresh: cookie } = await signIn();
    const next = cookieOf(await refresh(cookie).expect(200), 'ga_prt')!;
    await q(`UPDATE platform_sessions SET revoked_at = now() - interval '2 minutes' WHERE token_hash = $1`, [crypto.createHash('sha256').update(cookie.split('=')[1]!).digest('hex')]);
    await refresh(cookie).expect(401);
    await refresh(next).expect(401);
    expect(await q(`SELECT 1 FROM platform_audit_logs WHERE action = 'platform.auth.refresh_reuse' AND admin_id = $1`, [admin.id])).toHaveLength(1);
  });

  it('after signing out, the previous token cannot bring the sign-in back, even within the grace period', async () => {
    const { refresh: cookie } = await signIn();
    const next = cookieOf(await refresh(cookie).expect(200), 'ga_prt')!;
    await request(app).post('/api/v1/platform/auth/logout').set('Cookie', next).expect(200);
    await refresh(cookie).expect(401);
  });

  it('a refresh whose answer was lost, repeated with the same request id, gets the same token again', async () => {
    const { refresh: cookie } = await signIn();
    const requestId = crypto.randomBytes(16).toString('base64url');
    const first = cookieOf(await refresh(cookie, { requestId }).expect(200), 'ga_prt');
    const again = cookieOf(await refresh(cookie, { requestId }).expect(200), 'ga_prt');
    expect(again).toBe(first);
    expect((await one(`SELECT count(*)::int AS n FROM platform_sessions WHERE family_id = (SELECT family_id FROM platform_sessions WHERE token_hash = $1)`, [crypto.createHash('sha256').update(cookie.split('=')[1]!).digest('hex')])).n).toBe(2);
  });
});

// ── 5. Two-step sign-in ──

describe('two-step sign-in for platform administrators', () => {
  const nextCode = (secret: Buffer, k = 1) => totp(secret, Date.now() + k * 30_000);

  async function enrol(agent: Agent) {
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: 'Wrong-password-1' }).expect(400);
    const setup = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD }).expect(200);
    expect(setup.body.qrSvg).toMatch(/^<svg/);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const secret = base32Decode(setup.body.secret);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/enable', { code: '000000' === totp(secret) ? '111111' : '000000' }).expect(400);
    const on = await send(agent, 'post', '/api/v1/platform/auth/two-factor/enable', { code: totp(secret) }).expect(200);
    expect(on.body.recoveryCodes).toHaveLength(10);
    agent.csrf = on.body.csrfToken;
    return { secret, recoveryCodes: on.body.recoveryCodes as string[] };
  }

  it('once set up, a password alone gives no session: the code is needed, works once, and wrong codes lock the account', async () => {
    const a = await platformAdmin();
    const agent = await platformAgent(a.email);
    const { secret, recoveryCodes } = await enrol(agent);
    // The secret is stored only encrypted, and the recovery codes only as hashes.
    const row = await one('SELECT totp_secret_box FROM platform_admins WHERE id = $1', [a.id]);
    expect(row.totp_secret_box).not.toContain(Buffer.from(secret).toString('base64'));
    expect((await q('SELECT code_hash FROM platform_admin_recovery_codes WHERE admin_id = $1', [a.id])).map((r) => r.code_hash)).not.toContain(recoveryCodes[0]);
    expect((await agent.agent.get('/api/v1/platform/auth/me').expect(200)).body.admin.twoFactor).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });

    const step1 = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    expect(step1.body).toMatchObject({ twoFactorRequired: true });
    expect(cookieOf(step1, 'ga_pat')).toBeNull();
    expect(step1.body.csrfToken).toBeUndefined();
    const wrong = await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step1.body.challenge, code: totp(secret) === '123456' ? '654321' : '123456' }).expect(401);
    expect(wrong.body.error.code).toBe('WRONG_CODE');
    const code = nextCode(secret);
    const ok = await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step1.body.challenge, code }).expect(200);
    expect(cookieOf(ok, 'ga_pat')).not.toBeNull();
    // The ticket is used up, and the same code is never accepted twice.
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step1.body.challenge, code }).expect(400);
    const step2 = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step2.body.challenge, code }).expect(401);

    // A recovery code works once.
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step2.body.challenge, recoveryCode: recoveryCodes[0]!.toLowerCase() }).expect(200);
    const step3 = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step3.body.challenge, recoveryCode: recoveryCodes[0] }).expect(401);

    // Wrong codes count towards the same lock as wrong passwords: five in a row lock the account.
    // One wrong so far (the reused recovery code above); four more make five.
    for (let i = 0; i < 4; i++) {
      const s = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
      await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: '999999' === nextCode(secret, 0) ? '888888' : '999999' }).expect(401);
    }
    const locked = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    const actions = (await q('SELECT action FROM platform_audit_logs WHERE target_id = $1 ORDER BY id', [a.id])).map((r) => r.action);
    for (const x of ['platform.auth.two_factor_enabled', 'platform.auth.password_ok_code_required', 'platform.auth.code_failed', 'platform.auth.locked']) expect(actions, x).toContain(x);
  });

  it('a ticket allows a few codes only, then a fresh password sign-in is needed', async () => {
    const a = await platformAdmin();
    const agent = await platformAgent(a.email);
    const { secret } = await enrol(agent);
    await q('UPDATE platform_admins SET failed_login_count = -100 WHERE id = $1', [a.id]); // keep the account lock out of this test
    const s = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    const bad = nextCode(secret, 0) === '000001' ? '000002' : '000001';
    for (let i = 0; i < 5; i++) await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: bad }).expect(401);
    const gone = await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: nextCode(secret) }).expect(400);
    expect(gone.body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('turning it off and replacing recovery codes need the password and a current code', async () => {
    const a = await platformAdmin();
    const agent = await platformAgent(a.email);
    const { secret } = await enrol(agent);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/recovery-codes', { password: PASSWORD, code: '000000' === nextCode(secret) ? '111111' : '000000' }).expect(400);
    const fresh = await send(agent, 'post', '/api/v1/platform/auth/two-factor/recovery-codes', { password: PASSWORD, code: nextCode(secret) }).expect(200);
    expect(fresh.body.recoveryCodes).toHaveLength(10);
    // A code is accepted for the current step or one either side, and each step only once: start the clock again.
    await q('UPDATE platform_admins SET totp_last_step = NULL WHERE id = $1', [a.id]);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/disable', { password: 'Wrong-password-1', code: nextCode(secret, 0) }).expect(400);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/disable', { password: PASSWORD, code: nextCode(secret, 0) }).expect(200);
    const back = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    expect(back.body.csrfToken).toBeTruthy();
    expect(await q('SELECT 1 FROM platform_admin_recovery_codes WHERE admin_id = $1', [a.id])).toEqual([]);
  });

  it('moving it to a new phone needs a current code or an unused recovery code, not just the password', async () => {
    const a = await platformAdmin();
    const agent = await platformAgent(a.email);
    const { secret, recoveryCodes } = await enrol(agent);
    // A stolen session with a phished password: no code, a wrong code, or a made-up recovery code are refused.
    const none = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD }).expect(400);
    expect(none.body.error.code).toBe('CURRENT_CODE_REQUIRED');
    const wrong = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, code: nextCode(secret) === '000000' ? '111111' : '000000' }).expect(400);
    expect(wrong.body.error.code).toBe('WRONG_CODE');
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, recoveryCode: 'AAAAA-BBBBB' }).expect(400);
    // The code does not stand in for the password.
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: 'Wrong-password-1', code: nextCode(secret) }).expect(400);
    // Nothing was set up by the refused attempts: the old authenticator is still the one in use.
    expect((await one('SELECT totp_pending_box FROM platform_admins WHERE id = $1', [a.id])).totp_pending_box).toBeNull();

    // A pending secret from before the factor was (re-)enabled cannot be confirmed: set one up by hand and age it.
    const setup = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, code: nextCode(secret) }).expect(200);
    const fresh = base32Decode(setup.body.secret);
    await q(`UPDATE platform_admins SET totp_pending_at = totp_enabled_at - interval '1 second' WHERE id = $1`, [a.id]);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/enable', { code: totp(fresh) }).expect(400);

    // With an unused recovery code (used up by this), the new phone is set up and the old authenticator stops working.
    const viaRecovery = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, recoveryCode: recoveryCodes[0] }).expect(200);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, recoveryCode: recoveryCodes[0] }).expect(400);
    const newPhone = base32Decode(viaRecovery.body.secret);
    const on = await send(agent, 'post', '/api/v1/platform/auth/two-factor/enable', { code: totp(newPhone) }).expect(200);
    agent.csrf = on.body.csrfToken;
    const s = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: nextCode(secret, -1) }).expect(401);
    const actions = (await q('SELECT action FROM platform_audit_logs WHERE target_id = $1', [a.id])).map((r) => r.action);
    expect(actions).toContain('platform.auth.two_factor_replaced');
  });

  it('the platform can require it: without it set up, an administrator can do nothing but set it up', async () => {
    const owner = await platformAdmin();
    const ownerAgent = await platformAgent(owner.email);
    // Whoever switches the requirement on must have it themselves.
    const refused = await send(ownerAgent, 'put', '/api/v1/platform/settings', { security: { requireTwoFactor: true } }).expect(409);
    expect(refused.body.error.code).toBe('TWO_FACTOR_NOT_SET_UP');
    const { secret } = await enrol(ownerAgent);
    await send(ownerAgent, 'put', '/api/v1/platform/settings', { security: { requireTwoFactor: true } }).expect(200);
    try {
      invalidatePlatformSettings();
      const other = await platformAdmin();
      const otherAgent = await platformAgent(other.email);
      const blocked = await otherAgent.agent.get('/api/v1/platform/companies').expect(403);
      expect(blocked.body.error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect((await otherAgent.agent.get('/api/v1/platform/auth/me').expect(200)).body.admin.twoFactor).toMatchObject({ enabled: false, required: true, setupRequired: true });
      await enrol(otherAgent);
      await otherAgent.agent.get('/api/v1/platform/companies').expect(200);
      // While it is required, it cannot be switched off (only set up again on a new phone).
      const off = await send(ownerAgent, 'post', '/api/v1/platform/auth/two-factor/disable', { password: PASSWORD, code: nextCode(secret) }).expect(409);
      expect(off.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    } finally {
      await send(ownerAgent, 'put', '/api/v1/platform/settings', { security: { requireTwoFactor: false } }).expect(200);
      invalidatePlatformSettings();
    }
  });

  // Access tokens name their sign-in; ending the sign-in stops them at once, not 10 minutes later.
  const accessOf = (res: any) => cookieOf(res, 'ga_pat')!.split('=')[1]!;
  const me = (token: string) => request(app).get('/api/v1/platform/auth/me').set('Authorization', `Bearer ${token}`);

  it('access tokens from before a password change, sign-out, or turning the second factor on, off or onto a new phone stop working', async () => {
    const a = await platformAdmin();
    const signIn = async () => accessOf(await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200));
    const agent = await platformAgent(a.email);

    // Sign-out ends that sign-in's access token.
    const loggedIn = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    await me(accessOf(loggedIn)).expect(200);
    await request(app).post('/api/v1/platform/auth/logout').set('Cookie', cookieOf(loggedIn, 'ga_prt')!).expect(200);
    expect((await me(accessOf(loggedIn)).expect(401)).body.error.code).toBe('TOKEN_EXPIRED');

    // Password change: the other sign-in's token stops; the one that changed it gets a fresh one.
    let other = await signIn();
    const changed = await send(agent, 'post', '/api/v1/platform/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-password-42' }).expect(200);
    agent.csrf = changed.body.csrfToken;
    await me(other).expect(401);
    await me(accessOf(changed)).expect(200);
    await agent.agent.get('/api/v1/platform/auth/me').expect(200);
    agent.csrf = (await send(agent, 'post', '/api/v1/platform/auth/change-password', { currentPassword: 'Another-password-42', newPassword: PASSWORD }).expect(200)).body.csrfToken;

    // Turning it on.
    other = await signIn();
    const { secret } = await enrol(agent);
    await me(other).expect(401);
    await agent.agent.get('/api/v1/platform/auth/me').expect(200);

    // Moving it to a new phone.
    const signInWithCode = async (k: number) => {
      const s = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
      return accessOf(await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: nextCode(secret, k) }).expect(200));
    };
    other = await signInWithCode(1);
    await q('UPDATE platform_admins SET totp_last_step = NULL WHERE id = $1', [a.id]); // each step's code works once
    const setup = await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD, code: nextCode(secret, 0) }).expect(200);
    const newPhone = base32Decode(setup.body.secret);
    agent.csrf = (await send(agent, 'post', '/api/v1/platform/auth/two-factor/enable', { code: totp(newPhone) }).expect(200)).body.csrfToken;
    await me(other).expect(401);

    // Turning it off.
    await q('UPDATE platform_admins SET totp_last_step = NULL WHERE id = $1', [a.id]);
    const s = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    other = accessOf(await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: s.body.challenge, code: nextCode(newPhone, 1) }).expect(200));
    await q('UPDATE platform_admins SET totp_last_step = NULL WHERE id = $1', [a.id]);
    const off = await send(agent, 'post', '/api/v1/platform/auth/two-factor/disable', { password: PASSWORD, code: nextCode(newPhone, 0) }).expect(200);
    agent.csrf = off.body.csrfToken;
    await me(other).expect(401);
    await agent.agent.get('/api/v1/platform/auth/me').expect(200);
    await send(agent, 'post', '/api/v1/platform/auth/two-factor/setup', { password: PASSWORD }).expect(200);
  });

  it('an access token after a refresh keeps working; one without a sign-in named in it is refused', async () => {
    const a = await platformAdmin();
    const login = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    const r = await request(app).post('/api/v1/platform/auth/refresh').set('Cookie', cookieOf(login, 'ga_prt')!).send({}).expect(200);
    // The sign-in lives on in the new refresh token, so both access tokens of it still work.
    await me(accessOf(r)).expect(200);
    await me(accessOf(login)).expect(200);
    const { SignJWT } = await import('jose');
    const { config } = await import('../src/config.js');
    const key = crypto.createHmac('sha256', config.jwtSecret).update('geoattend:platform-access-token').digest();
    const noSid = await new SignJWT({ typ: 'platform' }).setProtectedHeader({ alg: 'HS256' }).setSubject(a.id).setIssuedAt().setIssuer('geoattend').setAudience('geoattend-platform').setExpirationTime('5m').sign(key);
    await me(noSid).expect(401);
  });

  it('a second-step ticket won before a password change cannot finish signing in after it', async () => {
    const a = await platformAdmin();
    const agent = await platformAgent(a.email);
    const { secret } = await enrol(agent);
    const step1 = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: PASSWORD }).expect(200);
    await send(agent, 'post', '/api/v1/platform/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-password-42' }).expect(200);
    const gone = await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step1.body.challenge, code: nextCode(secret) }).expect(400);
    expect(gone.body.error.code).toBe('CHALLENGE_EXPIRED');
    // A ticket won with the new password works.
    await q('UPDATE platform_admins SET totp_last_step = NULL WHERE id = $1', [a.id]);
    const step2 = await request(app).post('/api/v1/platform/auth/login').send({ email: a.email, password: 'Another-password-42' }).expect(200);
    await request(app).post('/api/v1/platform/auth/login/verify').send({ challenge: step2.body.challenge, code: nextCode(secret) }).expect(200);
  });
});

// ── 6. Company hand-over from the console ──

describe('running a client company from the console', () => {
  it('shows usage: active people, workplaces and last activity', async () => {
    const c = await companyViaPlatform();
    const site = await one(`SELECT id FROM workplaces WHERE org_id = $1 LIMIT 1`, [c.orgId]);
    expect(site).toBeNull();
    await q(`INSERT INTO workplaces (name, latitude, longitude, radius_m, timezone, org_id) VALUES ('Site', 12.97, 77.59, 50, 'UTC', $1)`, [c.orgId]);
    const d = (await P.agent.get(`/api/v1/platform/companies/${c.orgId}`).expect(200)).body;
    expect(d.usage).toMatchObject({ employees: 0, owners: 1, workplaces: 1 });
    expect(d.usage.lastActivityAt).toBeTruthy();
    expect(d.usage.lastSignInAt).toBeTruthy();
  });

  it('e-mails an owner a password reset link without the platform ever seeing it or the password', async () => {
    const c = await companyViaPlatform();
    const before = testOutbox.length;
    const r = await send(P, 'post', `/api/v1/platform/companies/${c.orgId}/owners/${c.ownerId}/password-reset`).expect(200);
    expect(r.body).toMatchObject({ emailed: true, to: c.ownerEmail });
    expect(JSON.stringify(r.body)).not.toMatch(/token|#/);
    expect(testOutbox.length).toBe(before + 1);
    const token = tokenFrom(c.ownerEmail)!;
    await request(app).post('/api/v1/auth/reset-password').send({ token, newPassword: 'Another-password-456' }).expect(200);
    await request(app).post('/api/v1/auth/login').send({ email: c.ownerEmail, password: 'Another-password-456', client: 'web' }).expect(200);
    const log = await one(`SELECT org_id, target_id FROM platform_audit_logs WHERE action = 'platform.company.owner_password_reset' ORDER BY id DESC LIMIT 1`);
    expect(log).toMatchObject({ org_id: c.orgId, target_id: c.ownerId });
    expect(await q(`SELECT 1 FROM audit_logs WHERE org_id = $1 AND action = 'platform.company.owner_password_reset'`, [c.orgId])).toHaveLength(1);
  });

  it('a reset is refused for an owner who never signed in (send the invitation again), and for another company’s owner', async () => {
    const ownerEmail = `owner-${uid()}@company.test`;
    const created = await send(P, 'post', '/api/v1/platform/companies', { name: `Company ${uid()}`, editionCode: 'STARTER', owner: { fullName: 'New Owner', email: ownerEmail } }).expect(201);
    const r = await send(P, 'post', `/api/v1/platform/companies/${created.body.company.id}/owners/${created.body.owner.id}/password-reset`).expect(409);
    expect(r.body.error.code).toBe('NOT_SIGNED_IN_YET');
    const other = await companyViaPlatform();
    await send(P, 'post', `/api/v1/platform/companies/${created.body.company.id}/owners/${other.ownerId}/password-reset`).expect(404);
  });

  it('the company page lists its own platform history, and the audit log can be filtered to one company', async () => {
    const c = await companyViaPlatform();
    await send(P, 'post', `/api/v1/platform/companies/${c.orgId}/status`, { status: 'SUSPENDED', reason: 'Unpaid invoice 42' }).expect(200);
    await send(P, 'post', `/api/v1/platform/companies/${c.orgId}/status`, { status: 'ACTIVE', reason: 'Paid' }).expect(200);
    const d = (await P.agent.get(`/api/v1/platform/companies/${c.orgId}`).expect(200)).body;
    expect(d.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['platform.company.create', 'platform.company.suspend', 'platform.company.activate']));
    expect(d.history.find((h: any) => h.action === 'platform.company.suspend').reason).toBe('Unpaid invoice 42');
    const filtered = (await P.agent.get(`/api/v1/platform/audit?orgId=${c.orgId}`).expect(200)).body;
    expect(filtered.length).toBeGreaterThanOrEqual(3);
    expect(filtered.every((r: any) => r.org_id === c.orgId)).toBe(true);
  });

  it('reports and exports are in every edition, also once read-only; payroll is an Enterprise module only', async () => {
    const editions = await q('SELECT code, features FROM editions ORDER BY sort_order');
    expect(editions.filter((e) => e.features.payroll === true).map((e) => e.code)).toEqual(['ENTERPRISE']);
    expect(Object.keys(FEATURE_BY_BASE).filter((b) => /reports|export/.test(b))).toEqual([]);
    const c = await companyViaPlatform('STARTER');
    const owner = await adminAgent(app, c.ownerEmail);
    const range = `from=${new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`;
    await owner.agent.get(`/api/v1/reports/hours?${range}`).expect(200);
    await owner.agent.get(`/api/v1/reports/hours.csv?${range}`).expect(200);
    await q(`UPDATE organizations SET subscription_starts_on = current_date - 400, subscription_ends_on = current_date - 60 WHERE id = $1`, [c.orgId]);
    await owner.agent.get(`/api/v1/reports/hours.csv?${range}`).expect(200);
  });

  it('every platform route that changes something writes the platform audit log', () => {
    // Read-only routes, and sign-in plumbing whose audit entries depend on the outcome (logout, refresh reuse), are listed here on purpose.
    // The administrator's own view settings (dashboard layout, which notifications they have read) change no platform data.
    const NOT_A_CHANGE = new Set([
      '/api/v1/platform/auth/refresh',
      '/api/v1/platform/auth/two-factor/setup',
      '/api/v1/platform/notifications/read',
      '/api/v1/platform/preferences/dashboard',
    ]);
    const missing = registry
      .filter((r) => r.fullPath.startsWith('/api/v1/platform') && r.def.method !== 'get' && !NOT_A_CHANGE.has(r.fullPath))
      .filter((r) => !/\b(record|platformAudit)\b/.test(String(r.def.handler)))
      .map((r) => `${r.def.method.toUpperCase()} ${r.fullPath}`);
    expect(missing).toEqual([]);
  });
});
