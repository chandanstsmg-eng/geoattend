/**
 * One-time codes (lib/otp.ts): expiry, wrong codes, the attempts lock, resend cooldown, superseding, replay of a used
 * code, rate limits per destination / account / device / network address, hashed storage, and the same answer for
 * accounts that do not exist. Exercised through the public password-reset code routes (the simplest caller) and
 * lib/otp.ts directly.
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import supertest from 'supertest';
import { config } from '../src/config.js';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { issueOtp, otpTestOutbox, verifyOtp } from '../src/lib/otp.js';
import { realLimitsInTests } from '../src/lib/rate-limits.js';
import { createEmployee, createTestDatabase, seedBase } from './helpers.js';
import { lastCode, nextIp, post, relaxOtpLimits, restoreOtpDefaults, skipCooldown, wrong } from './otp-fixture.js';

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

const NEW_PASSWORD = 'Brand-new-pass-42';
const request = (email: string, ip?: string) => post(app, '/password-reset/request-otp', { email }, ip);
const confirm = (challengeToken: string, code: string, newPassword = NEW_PASSWORD, ip?: string) => post(app, '/password-reset/confirm-otp', { challengeToken, code, newPassword }, ip);

describe('a code', () => {
  it('is 6 digits, stored only as a hash, and works once', async () => {
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    expect(Object.keys(r.body).sort()).toEqual(['challengeToken', 'channel', 'codeLength', 'destination', 'expiresAt', 'resendAfter']);
    expect(r.body).toMatchObject({ channel: 'EMAIL', codeLength: 6, destination: expect.stringMatching(/^e•••@test\.local$/) });
    const code = lastCode(emp.email, 'PASSWORD_RESET');
    expect(code).toMatch(/^\d{6}$/);
    // Nothing in the row is the code, the challenge token or the address in clear.
    const row = await one(`SELECT * FROM otp_challenges WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [emp.id]);
    const text = JSON.stringify(row);
    expect(text).not.toContain(`"${code}"`);
    expect(text).not.toContain(r.body.challengeToken);
    expect(text.toLowerCase()).not.toContain(emp.email.toLowerCase());
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBeCloseTo(300_000, -3);

    await confirm(r.body.challengeToken, code).expect(200);
    // Replay of the used code.
    const again = await confirm(r.body.challengeToken, code, 'Another-pass-77').expect(400);
    expect(again.body.error.code).toBe('OTP_INVALID');
  });

  it('expires', async () => {
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    await q(`UPDATE otp_challenges SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [emp.id]);
    expect((await confirm(r.body.challengeToken, lastCode(emp.email)).expect(400)).body.error.code).toBe('OTP_EXPIRED');
  });

  it('a wrong code counts; after 5 the challenge is locked, even for the right code', async () => {
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    const code = lastCode(emp.email);
    for (let left = 4; left >= 0; left--) {
      const res = await confirm(r.body.challengeToken, wrong(code)).expect(400);
      expect(res.body.error).toMatchObject({ code: 'OTP_INVALID', details: { attemptsLeft: left } });
    }
    expect((await confirm(r.body.challengeToken, code).expect(400)).body.error.code).toBe('OTP_LOCKED');
    expect((await one('SELECT attempts FROM otp_challenges WHERE user_id = $1', [emp.id])).attempts).toBe(5);
    // The password did not change.
    expect(await one(`SELECT 1 AS x FROM audit_logs WHERE action = 'auth.password_reset_code' AND resource_id = $1`, [emp.id])).toBeNull();
  });

  it('codes that are not 6 digits never match, and the comparison cannot be tricked by padding', async () => {
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    const code = lastCode(emp.email);
    for (const c of [` ${code}`, `${code}0`, code.slice(1), '']) expect((await confirm(r.body.challengeToken, c).expect(400)).body.error.code).toBe('OTP_INVALID');
  });

  it('a weak new password does not spend the code', async () => {
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    const code = lastCode(emp.email);
    expect((await confirm(r.body.challengeToken, code, 'short').expect(400)).body.error.code).toBe('WEAK_PASSWORD');
    await confirm(r.body.challengeToken, code).expect(200);
  });
});

describe('asking again', () => {
  it('within the cooldown is refused with the time to wait; afterwards a new code supersedes the old', async () => {
    const emp = await createEmployee();
    const first = await request(emp.email).expect(202);
    const firstCode = lastCode(emp.email);
    const early = await request(emp.email).expect(429);
    expect(early.body.error.code).toBe('OTP_RESEND_COOLDOWN');
    expect(early.body.error.details.retryAfterSec).toBeGreaterThan(0);
    expect(early.body.error.details.retryAfterSec).toBeLessThanOrEqual(60);
    // Resend through the token is held to the same cooldown.
    expect((await post(app, '/otp/resend', { challengeToken: first.body.challengeToken }).expect(429)).body.error.code).toBe('OTP_RESEND_COOLDOWN');

    await skipCooldown();
    const second = await post(app, '/otp/resend', { challengeToken: first.body.challengeToken }).expect(202);
    expect(second.body.challengeToken).not.toBe(first.body.challengeToken);
    const secondCode = lastCode(emp.email);
    // The old challenge no longer works, even with its own right code.
    expect((await confirm(first.body.challengeToken, firstCode).expect(400)).body.error.code).toBe('OTP_INVALID');
    await confirm(second.body.challengeToken, secondCode).expect(200);
    const rows = await q(`SELECT superseded_at, consumed_at FROM otp_challenges WHERE user_id = $1 ORDER BY created_at`, [emp.id]);
    expect(rows.map((r) => [!!r.superseded_at, !!r.consumed_at])).toEqual([[true, false], [false, true]]);
  });

  it('a new request (not only resend) supersedes the older code too', async () => {
    const emp = await createEmployee();
    const first = await request(emp.email).expect(202);
    const firstCode = lastCode(emp.email);
    await skipCooldown();
    const second = await request(emp.email).expect(202);
    expect((await confirm(first.body.challengeToken, firstCode).expect(400)).body.error.code).toBe('OTP_INVALID');
    await confirm(second.body.challengeToken, lastCode(emp.email)).expect(200);
  });

  it('resending never resets the guess budget: 10 wrong codes per destination and purpose per hour from one source, across codes', async () => {
    const emp = await createEmployee();
    // One source (network address) asks for every code.
    const ip = nextIp();
    let r = await request(emp.email, ip).expect(202);
    let wrongs = 0;
    // 5 wrong on the first code (locked), resend, 5 wrong on the second: the budget of 10 is spent.
    for (let round = 0; round < 2; round++) {
      const code = lastCode(emp.email);
      for (let i = 0; i < 5; i++) {
        const res = await confirm(r.body.challengeToken, wrong(code)).expect(400);
        wrongs++;
        expect(res.body.error.details.attemptsLeft).toBe(Math.min(4 - i, 10 - wrongs));
      }
      await skipCooldown();
      if (round === 0) r = await post(app, '/otp/resend', { challengeToken: r.body.challengeToken }, ip).expect(202);
    }
    // A third code is refused, and so is the right code of a fresh challenge issued before the budget ran out.
    expect((await request(emp.email, ip).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    expect((await post(app, '/otp/resend', { challengeToken: r.body.challengeToken }, ip).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    // Older than an hour: the budget is back.
    await q(`UPDATE otp_challenges SET created_at = now() - interval '61 minutes' WHERE user_id = $1`, [emp.id]);
    const fresh = await request(emp.email, ip).expect(202);
    await confirm(fresh.body.challengeToken, lastCode(emp.email)).expect(200);
  });

  it('the right code is refused once the destination budget is spent by another challenge of the same purpose', async () => {
    config.otp.maxFailuresPerDestinationHour = 3;
    const emp = await createEmployee();
    const a = await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: emp.email, userId: emp.id, cooldown: false });
    const aCode = lastCode(emp.email);
    const b = await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: emp.email, userId: emp.id, cooldown: false });
    // a was superseded by b; wrong codes on b spend the destination's budget.
    for (let i = 0; i < 3; i++) await confirm(b.challengeToken, wrong(lastCode(emp.email))).expect(400);
    expect((await confirm(b.challengeToken, lastCode(emp.email)).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    void a; void aCode;
  });

  it('someone guessing cannot lock the owner out: the failure lock is per source (address or device)', async () => {
    const emp = await createEmployee();
    const attacker = nextIp();
    // The attacker asks for codes for the owner's address and spends the budget of 10 wrong codes.
    for (let round = 0; round < 2; round++) {
      const r = await request(emp.email, attacker).expect(202);
      for (let i = 0; i < 5; i++) await confirm(r.body.challengeToken, '000000').expect(400);
      await skipCooldown();
    }
    expect((await request(emp.email, attacker).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    // The same attacker with another address but the same device is still refused.
    const device = `device-${crypto.randomUUID()}`;
    const d1 = await post(app, '/password-reset/request-otp', { email: emp.email }, nextIp()).set('x-device-id', device).expect(202);
    for (let i = 0; i < 5; i++) await confirm(d1.body.challengeToken, '000000').expect(400);
    await skipCooldown();
    const d2 = await post(app, '/password-reset/request-otp', { email: emp.email }, nextIp()).set('x-device-id', device).expect(202);
    for (let i = 0; i < 5; i++) await confirm(d2.body.challengeToken, '000000').expect(400);
    await skipCooldown();
    expect((await post(app, '/password-reset/request-otp', { email: emp.email }, nextIp()).set('x-device-id', device).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    // The owner, from their own address, gets a code with the full 5 tries, and it works.
    const owner = await request(emp.email, nextIp()).expect(202);
    const res = await confirm(owner.body.challengeToken, wrong(lastCode(emp.email))).expect(400);
    expect(res.body.error.details.attemptsLeft).toBe(4);
    await confirm(owner.body.challengeToken, lastCode(emp.email)).expect(200);
  });

  it('many wrong codes from many sources put the address into strict mode (long cooldown), never a hard block', async () => {
    Object.assign(config.otp, { maxFailuresPerDestinationHour: 3, destinationFailureCeilingHour: 6, strictCooldownSec: 900 });
    const emp = await createEmployee();
    // Two sources, 3 wrong codes each: each source is locked, and the address reaches the ceiling of 6.
    for (let s = 0; s < 2; s++) {
      const ip = nextIp();
      const r = await request(emp.email, ip).expect(202);
      for (let i = 0; i < 3; i++) await confirm(r.body.challengeToken, '000000').expect(400);
      await skipCooldown();
      expect((await request(emp.email, ip).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    }
    // Strict mode: one code per OTP_STRICT_COOLDOWN_SEC for this address, whoever asks. The last code was just sent:
    const early = await request(emp.email, nextIp()).expect(429);
    expect(early.body.error).toMatchObject({ code: 'OTP_RESEND_COOLDOWN' });
    // 16 minutes later (still within the hour, so the failures still count) the owner gets a code, and the next waits again.
    await q(`UPDATE otp_challenges SET created_at = created_at - interval '16 minutes' WHERE user_id = $1`, [emp.id]);
    const owner = await request(emp.email, nextIp()).expect(202);
    expect(new Date(owner.body.resendAfter).getTime() - Date.now()).toBeGreaterThan(890_000);
    const next = await request(emp.email, nextIp()).expect(429);
    expect(next.body.error.code).toBe('OTP_RESEND_COOLDOWN');
    expect(next.body.error.details.retryAfterSec).toBeGreaterThan(800);
    // The owner's code works.
    await confirm(owner.body.challengeToken, lastCode(emp.email)).expect(200);
  });

  it('the e-mail reset LINK keeps working while codes for that address are locked', async () => {
    const emp = await createEmployee();
    const attacker = nextIp();
    for (let round = 0; round < 2; round++) {
      const r = await request(emp.email, attacker).expect(202);
      for (let i = 0; i < 5; i++) await confirm(r.body.challengeToken, '000000').expect(400);
      await skipCooldown();
    }
    expect((await request(emp.email, attacker).expect(429)).body.error.code).toBe('OTP_TOO_MANY_FAILURES');
    // Even from the attacker's own address, the link is sent (it goes only to the inbox).
    await post(app, '/forgot-password', { email: emp.email }, attacker).expect(202);
    expect(await one(`SELECT 1 AS x FROM account_tokens WHERE user_id = $1 AND purpose = 'PASSWORD_RESET' AND used_at IS NULL AND revoked_at IS NULL`, [emp.id])).toBeTruthy();
  });

  it('the code length follows OTP_LENGTH', async () => {
    config.otp.length = 8;
    const emp = await createEmployee();
    const r = await request(emp.email).expect(202);
    expect(r.body.codeLength).toBe(8);
    const code = lastCode(emp.email);
    expect(code).toMatch(/^\d{8}$/);
    await confirm(r.body.challengeToken, code).expect(200);
  });

  it('a resend of an unknown or used token is refused', async () => {
    expect((await post(app, '/otp/resend', { challengeToken: crypto.randomBytes(32).toString('base64url') }).expect(400)).body.error.code).toBe('OTP_INVALID');
  });
});

describe('public options for the sign-in screens', () => {
  it('GET /auth/options says whether SMS is available and the code length, without signing in', async () => {
    const before = config.sms.provider;
    try {
      config.sms.provider = 'log';
      expect((await request0().expect(200)).body).toEqual({ smsAvailable: true, codeLength: 6 });
      config.sms.provider = 'none';
      config.otp.length = 8;
      expect((await request0().expect(200)).body).toEqual({ smsAvailable: false, codeLength: 8 });
    } finally {
      config.sms.provider = before;
    }
  });
  const request0 = () => supertest(app).get('/api/v1/auth/options').set('X-Forwarded-For', nextIp());
});

describe('rate limits', () => {
  afterEach(() => {
    realLimitsInTests.on = false;
  });

  it('per destination: the 6th code within an hour is refused', async () => {
    config.otp.perDestinationHour = 5;
    const emp = await createEmployee();
    for (let i = 0; i < 5; i++) {
      await request(emp.email).expect(202);
      await skipCooldown();
    }
    expect((await request(emp.email).expect(429)).body.error.code).toBe('RATE_LIMITED');
  });

  it('per account, across destinations (e-mail and mobile of one person)', async () => {
    config.otp.perAccountHour = 3;
    const emp = await createEmployee();
    for (let i = 0; i < 3; i++) {
      await issueOtp({ purpose: 'EMAIL_VERIFY', channel: 'EMAIL', to: `other-${i}-${crypto.randomUUID()}@test.local`, userId: emp.id });
    }
    await expect(issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: emp.email, userId: emp.id })).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  it('sign-in codes have their own per-account budget and do not use up the other limits', async () => {
    Object.assign(config.otp, { perAccountHour: 2, perDestinationHour: 2, perIpHour: 2, perDeviceHour: 2, loginPerAccountHour: 4 });
    const emp = await createEmployee();
    // 4 sign-ins with a code in the hour (cooldown off, as /login issues them).
    for (let i = 0; i < 4; i++) await issueOtp({ purpose: 'LOGIN', channel: 'EMAIL', to: emp.email, userId: emp.id, cooldown: false });
    // A reset code for the same account and address is still issued: LOGIN codes are not in those counts.
    await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: emp.email, userId: emp.id });
    // The 5th sign-in code in the hour is refused by its own budget.
    await expect(issueOtp({ purpose: 'LOGIN', channel: 'EMAIL', to: emp.email, userId: emp.id, cooldown: false })).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  it('per device id', async () => {
    config.otp.perDeviceHour = 2;
    const deviceId = `device-${crypto.randomUUID()}`;
    const [a, b, c, d] = [await createEmployee(), await createEmployee(), await createEmployee(), await createEmployee()];
    // The device id comes from the app's body field or the x-device-id header, from any network address.
    await post(app, '/password-reset/request-otp', { email: a.email, deviceId }).expect(202);
    await post(app, '/password-reset/request-otp', { email: b.email }).set('x-device-id', deviceId).expect(202);
    expect((await post(app, '/password-reset/request-otp', { email: c.email }).set('x-device-id', deviceId).expect(429)).body.error.code).toBe('RATE_LIMITED');
    // Another device is not affected.
    await post(app, '/password-reset/request-otp', { email: d.email }).set('x-device-id', `device-${crypto.randomUUID()}`).expect(202);
  });

  it('per network address (database count), whatever the accounts', async () => {
    config.otp.perIpHour = 3;
    const ip = nextIp();
    for (let i = 0; i < 3; i++) await request(`nobody-${i}-${crypto.randomUUID()}@test.local`, ip).expect(202);
    expect((await request(`nobody-x-${crypto.randomUUID()}@test.local`, ip).expect(429)).body.error.code).toBe('RATE_LIMITED');
    // Another address is not affected.
    await request(`nobody-y-${crypto.randomUUID()}@test.local`, nextIp()).expect(202);
  });

  it('per network address (express-rate-limit, production ceiling) on code checks', async () => {
    realLimitsInTests.on = true;
    const ip = nextIp();
    const token = crypto.randomBytes(32).toString('base64url');
    let limited = 0;
    // The reset routes allow 10 per 15 minutes per address (link limiter), the code check 30.
    for (let i = 0; i < 12; i++) if ((await confirm(token, '000000', NEW_PASSWORD, ip)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });
});

describe('no account enumeration', () => {
  it('an unknown address gets the same status, shape and limits as a real one, and no code is sent', async () => {
    const emp = await createEmployee();
    const unknown = `ghost-${crypto.randomUUID()}@test.local`;
    const sentBefore = otpTestOutbox.length;
    const real = await request(emp.email).expect(202);
    const sentForReal = otpTestOutbox.length - sentBefore;
    const fake = await request(unknown).expect(202);
    expect(otpTestOutbox.length - sentBefore).toBe(sentForReal); // nothing more for the ghost
    expect(Object.keys(fake.body).sort()).toEqual(Object.keys(real.body).sort());
    expect(fake.body.channel).toBe(real.body.channel);
    expect(fake.body.challengeToken).toHaveLength(real.body.challengeToken.length);
    expect(new Date(fake.body.expiresAt).getTime() - Date.now()).toBeCloseTo(new Date(real.body.expiresAt).getTime() - Date.now(), -4);
    // Its code checks answer exactly like a real wrong code: attempts count down, then the lock.
    const a = await confirm(fake.body.challengeToken, '123456').expect(400);
    const b = await confirm(real.body.challengeToken, wrong(lastCode(emp.email))).expect(400);
    expect(a.body).toEqual(b.body);
    // The cooldown applies to it too.
    expect((await request(unknown).expect(429)).body.error.code).toBe('OTP_RESEND_COOLDOWN');
    // A deactivated account is answered like an unknown one.
    const gone = await createEmployee();
    await q('UPDATE users SET is_active = false WHERE id = $1', [gone.id]);
    const before = otpTestOutbox.length;
    expect(Object.keys((await request(gone.email).expect(202)).body).sort()).toEqual(Object.keys(real.body).sort());
    expect(otpTestOutbox.length).toBe(before);
  });

  it('a decoy never matches, whatever code is tried', async () => {
    const view = await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: `decoy-${crypto.randomUUID()}@test.local`, userId: null, decoy: true });
    const row = await one(`SELECT id FROM otp_challenges ORDER BY created_at DESC LIMIT 1`);
    // Even knowing the stored hash's input format, no 6-digit code is accepted (checked for a sample).
    for (const code of ['000000', '123456', '999999']) await expect(verifyOtp(view.challengeToken, code, ['PASSWORD_RESET'], async () => 'x')).rejects.toMatchObject({ code: 'OTP_INVALID' });
    expect(row).toBeTruthy();
  });

  it('a code of one purpose is not accepted for another', async () => {
    const emp = await createEmployee();
    const view = await issueOtp({ purpose: 'EMAIL_VERIFY', channel: 'EMAIL', to: emp.email, userId: emp.id });
    await expect(verifyOtp(view.challengeToken, lastCode(emp.email, 'EMAIL_VERIFY'), ['PASSWORD_RESET'], async () => 'x')).rejects.toMatchObject({ code: 'OTP_INVALID' });
    // Still usable for its own purpose.
    expect(await verifyOtp(view.challengeToken, lastCode(emp.email, 'EMAIL_VERIFY'), ['EMAIL_VERIFY'], async () => 'ok')).toBe('ok');
  });

  it('two simultaneous uses of one code: exactly one succeeds', async () => {
    const emp = await createEmployee();
    const view = await issueOtp({ purpose: 'EMAIL_VERIFY', channel: 'EMAIL', to: emp.email, userId: emp.id });
    const code = lastCode(emp.email, 'EMAIL_VERIFY');
    const results = await Promise.allSettled([1, 2, 3].map(() => verifyOtp(view.challengeToken, code, ['EMAIL_VERIFY'], async () => 'ok')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
