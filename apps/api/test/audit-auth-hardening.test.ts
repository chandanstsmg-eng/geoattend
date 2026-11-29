/**
 * Production-readiness audit (Nov 2026): authentication and HTTP hardening, through the API.
 * docs/audit/API_SECURITY_REPORT.md lists each check; the ids (AUTH-xx, HTTP-xx) match the report.
 */
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { config, productionConfigErrors } from '../src/config.js';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { realLimitsInTests } from '../src/lib/rate-limits.js';
import { testOutbox } from '../src/lib/account-tokens.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
});
afterAll(async () => {
  await db.drop();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const login = (email: string, password: string, ip = '203.0.113.10') => request(app).post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email, password, client: 'mobile' });
const cookies = (res: request.Response) => ([] as string[]).concat(res.headers['set-cookie'] ?? []);
const cookie = (res: request.Response, name: string) => cookies(res).find((c) => c.startsWith(`${name}=`));

describe('AUTH-05 lockout cannot be used as a password oracle', () => {
  it('after the lock, guesses still count; past a small budget even the right password gets the generic answer', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    for (let i = 0; i < 8; i++) await login(emp.email, 'wrong-password-1').expect(401);
    // The account's own user still learns it is locked (existing behaviour, test/security.test.ts).
    expect((await login(emp.email, PASSWORD).expect(423)).body.error.code).toBe('ACCOUNT_LOCKED');
    // Someone guessing from many addresses during the lock...
    for (let i = 0; i < 10; i++) await login(emp.email, `guess-${i}-password`, `198.51.100.${i + 1}`).expect(401);
    // ...cannot tell the right password from a wrong one any more.
    const right = await login(emp.email, PASSWORD, '198.51.100.77');
    expect(right.status).toBe(401);
    expect(right.body.error.code).toBe('UNAUTHENTICATED');
    const wrong = await login(emp.email, 'another-wrong-1', '198.51.100.78');
    expect(wrong.body).toEqual(right.body);
    // The lock is not stretched by the guessing: once it has passed, the right password works again.
    await q(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [emp.id]);
    await login(emp.email, PASSWORD).expect(200);
    expect(await one('SELECT failed_login_count, locked_until FROM users WHERE id = $1', [emp.id])).toEqual({ failed_login_count: 0, locked_until: null });
  });
});

describe('AUTH-02/03 rate limits (production ceilings)', () => {
  beforeAll(() => {
    realLimitsInTests.on = true;
  });
  afterAll(() => {
    realLimitsInTests.on = false;
  });

  it('sign-in: 20 tries per account and address in 15 minutes, then 429; another account from the same address is unaffected', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const ip = '192.0.2.21';
    for (let i = 0; i < 20; i++) expect((await login(emp.email, `nope-${i}-password`, ip)).status).not.toBe(429);
    const limited = await login(emp.email, PASSWORD, ip).expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    const other = await createEmployee({ workplaceId: base.workplaceId });
    await login(other.email, PASSWORD, ip).expect(200);
  });

  it('sign-in: 200 tries per address across accounts, then 429 for any account', async () => {
    const ip = '192.0.2.22';
    for (let i = 0; i < 200; i++) expect((await login(`nobody-${i}@spray.test`, 'Some-password-1', ip)).status).toBe(401);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await login(emp.email, PASSWORD, ip).expect(429);
    await login(emp.email, PASSWORD, '192.0.2.23').expect(200);
  });

  it('password reset e-mails: 5 per address an hour, whatever network asks; reset links: 10 tries per network', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    for (let i = 0; i < 5; i++) await request(app).post('/api/v1/auth/forgot-password').set('X-Forwarded-For', `192.0.2.${100 + i}`).send({ email: emp.email }).expect(202);
    await request(app).post('/api/v1/auth/forgot-password').set('X-Forwarded-For', '192.0.2.120').send({ email: emp.email }).expect(429);
    for (let i = 0; i < 10; i++) await request(app).post('/api/v1/auth/reset-password').set('X-Forwarded-For', '192.0.2.130').send({ token: crypto.randomBytes(32).toString('base64url'), newPassword: 'Brand-new-password-1' }).expect(400);
    await request(app).post('/api/v1/auth/reset-password').set('X-Forwarded-For', '192.0.2.130').send({ token: crypto.randomBytes(32).toString('base64url'), newPassword: 'Brand-new-password-1' }).expect(429);
  });
});

describe('AUTH-11 refresh has its own limits (integrator item 2)', () => {
  beforeAll(() => {
    realLimitsInTests.on = true;
  });
  afterAll(() => {
    realLimitsInTests.on = false;
  });

  it('one refresh token: at most 10 uses a minute, then 429 (company sign-ins)', async () => {
    const t = crypto.randomBytes(32).toString('base64url'); // unknown: each use is a plain 401 until the limit
    for (let i = 0; i < 10; i++) await request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', `192.0.2.${150 + i}`).send({ refreshToken: t }).expect(401);
    expect((await request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', '192.0.2.170').send({ refreshToken: t }).expect(429)).body.error.code).toBe('RATE_LIMITED');
    // Another token is not affected.
    await request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', '192.0.2.170').send({ refreshToken: crypto.randomBytes(32).toString('base64url') }).expect(401);
  });

  it('one network address: at most 300 refreshes in 15 minutes', async () => {
    const ip = '192.0.2.180';
    for (let i = 0; i < 300; i++) expect((await request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', ip).send({ refreshToken: crypto.randomBytes(32).toString('base64url') })).status).toBe(401);
    await request(app).post('/api/v1/auth/refresh').set('X-Forwarded-For', ip).send({ refreshToken: crypto.randomBytes(32).toString('base64url') }).expect(429);
  });

  it('the platform console’s refresh too (cookie)', async () => {
    const t = crypto.randomBytes(32).toString('base64url');
    for (let i = 0; i < 10; i++) await request(app).post('/api/v1/platform/auth/refresh').set('X-Forwarded-For', `192.0.2.${190 + i}`).set('Cookie', `ga_prt=${t}`).send({}).expect(401);
    await request(app).post('/api/v1/platform/auth/refresh').set('X-Forwarded-For', '192.0.2.201').set('Cookie', `ga_prt=${t}`).send({}).expect(429);
  });
});

describe('AUTH-04 client address behind one proxy (integrator item 5)', () => {
  it('with TRUST_PROXY=1 a forged X-Forwarded-For entry cannot dodge the sign-in limit', async () => {
    const saved = config.trustProxy;
    config.trustProxy = 1;
    realLimitsInTests.on = true;
    try {
      const behindProxy = createApp();
      const emp = await createEmployee({ workplaceId: base.workplaceId });
      // The proxy appends (or replaces with) the address it saw: always the last entry. Anything before it is the client's own.
      const attempt = (forged: string) => request(behindProxy).post('/api/v1/auth/login').set('X-Forwarded-For', `${forged}, 198.51.100.200`).send({ email: emp.email, password: 'Not-the-password-1', client: 'mobile' });
      for (let i = 0; i < 20; i++) expect((await attempt(`10.0.0.${i}`)).status).not.toBe(429);
      expect((await attempt('10.9.9.9')).status).toBe(429);
    } finally {
      config.trustProxy = saved;
      realLimitsInTests.on = false;
    }
  });
});

describe('AUTH-13 existing access tokens end with the sign-in (integrator item 3)', () => {
  it('sign-out, a password change elsewhere, deactivation: the 15-minute access token stops at once', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const r = (await login(emp.email, PASSWORD).expect(200)).body;
    await request(app).get('/api/v1/me/assignment').set(bearer(r.accessToken)).expect(200);
    await request(app).post('/api/v1/auth/logout').send({ refreshToken: r.refreshToken }).expect(200);
    expect((await request(app).get('/api/v1/me/assignment').set(bearer(r.accessToken)).expect(401)).body.error.code).toBe('TOKEN_EXPIRED');

    const a = await mobileLogin(app, emp.email);
    const b = await mobileLogin(app, emp.email);
    await request(app).post('/api/v1/auth/change-password').set(bearer(a)).send({ currentPassword: PASSWORD, newPassword: 'Brand-new-password-1' }).expect(200);
    await request(app).get('/api/v1/me/assignment').set(bearer(b)).expect(401);
    await request(app).get('/api/v1/me/assignment').set(bearer(a)).expect(401); // a phone signs in again with the new password

    const c = (await login(emp.email, 'Brand-new-password-1').expect(200)).body.accessToken;
    await q('UPDATE users SET is_active = false WHERE id = $1', [emp.id]);
    await request(app).get('/api/v1/me/assignment').set(bearer(c)).expect(401);
  });
});

describe('HTTP-02 API answers are never cached (integrator item 1)', () => {
  it('signed-in answers, sign-in answers and errors carry private, no-store and vary on the credentials', async () => {
    const owner = await adminAgent(app);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const t = await mobileLogin(app, emp.email);
    const answers = [
      await owner.agent.get('/api/v1/auth/me').expect(200),
      await request(app).get('/api/v1/me/assignment').set(bearer(t)).expect(200),
      await request(app).post('/api/v1/auth/login').send({ email: base.adminEmail, password: PASSWORD, client: 'web' }).expect(200),
      await request(app).get('/api/v1/employees').expect(401),
      await request(app).get('/api/v1/nothing-here').expect(404),
    ];
    for (const [i, r] of answers.entries()) {
      expect(r.headers['cache-control'], String(i)).toBe('private, no-store');
      expect(r.headers.vary, String(i)).toMatch(/Authorization/);
      expect(r.headers.vary, String(i)).toMatch(/Cookie/);
    }
    // A download sets its own header and stays uncacheable.
    const csv = await owner.agent.get('/api/v1/reports/hours.csv?from=2026-01-01&to=2026-01-31').expect(200);
    expect(csv.headers['cache-control']).toMatch(/no-store/);
    // CORS still varies on Origin.
    const cors = await owner.agent.get('/api/v1/auth/me').set('Origin', config.corsOrigins[0]!).expect(200);
    expect(cors.headers.vary).toMatch(/Origin/);
  });
});

describe('AUTH-06 password reset links', () => {
  it('expire: a link past its 60 minutes is refused and changes nothing', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await request(app).post('/api/v1/auth/forgot-password').send({ email: emp.email }).expect(202);
    const token = [...testOutbox].reverse().find((m) => m.to === emp.email)!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
    const row = await one(`SELECT expires_at - created_at AS ttl FROM account_tokens WHERE user_id = $1 AND purpose = 'PASSWORD_RESET' AND used_at IS NULL`, [emp.id]);
    expect(row.ttl.hours ?? 0).toBe(1);
    await q(`UPDATE account_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [emp.id]);
    expect((await request(app).post('/api/v1/auth/reset-password').send({ token, newPassword: 'Brand-new-password-1' }).expect(400)).body.error.code).toBe('LINK_INVALID');
    await login(emp.email, PASSWORD).expect(200);
  });

  it('end every existing sign-in once used', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const t = await mobileLogin(app, emp.email);
    await request(app).get('/api/v1/me/assignment').set(bearer(t)).expect(200);
    await request(app).post('/api/v1/auth/forgot-password').send({ email: emp.email }).expect(202);
    const token = [...testOutbox].reverse().find((m) => m.to === emp.email)!.text.match(/#token=([A-Za-z0-9_-]+)/)![1]!;
    await request(app).post('/api/v1/auth/reset-password').send({ token, newPassword: 'Brand-new-password-1' }).expect(200);
    await request(app).get('/api/v1/me/assignment').set(bearer(t)).expect(401);
  });
});

describe('AUTH-09 changing a password', () => {
  it('needs the current password and the policy, and ends every other sign-in', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const t = await mobileLogin(app, emp.email);
    const other = await mobileLogin(app, emp.email);
    expect((await request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword: 'Wrong-password-1', newPassword: 'Brand-new-password-1' }).expect(400)).body.error.code).toBe('WRONG_PASSWORD');
    expect((await request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword: PASSWORD, newPassword: 'short1' }).expect(400)).body.error.code).toBe('WEAK_PASSWORD');
    await request(app).post('/api/v1/auth/change-password').set(bearer(t)).send({ currentPassword: PASSWORD, newPassword: 'Brand-new-password-1' }).expect(200);
    await request(app).get('/api/v1/me/assignment').set(bearer(other)).expect(401);
  });
});

describe('AUTH-12 "sign out everywhere else" keeps the sign-in it is asked from', () => {
  it('for a phone signed in without a device id, and the list marks that sign-in as current', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const here = await mobileLogin(app, emp.email);
    const elsewhere = await mobileLogin(app, emp.email);
    const list = (await request(app).get('/api/v1/auth/sessions').set(bearer(here)).expect(200)).body;
    expect(list).toHaveLength(2);
    expect(list.filter((s: any) => s.current)).toHaveLength(1);
    expect((await request(app).post('/api/v1/auth/sessions/revoke-others').set(bearer(here)).expect(200)).body.ended).toBe(1);
    await request(app).get('/api/v1/me/assignment').set(bearer(here)).expect(200);
    await request(app).get('/api/v1/me/assignment').set(bearer(elsewhere)).expect(401);
  });
});

describe('AUTH-14 session cookies', () => {
  afterEach(() => {
    config.cookieSecure = false;
  });

  it('are HttpOnly, SameSite=Strict, scoped (refresh token to /api/v1/auth) and Secure when configured; the CSRF cookie is readable', async () => {
    config.cookieSecure = true;
    const r = await request(app).post('/api/v1/auth/login').send({ email: base.adminEmail, password: PASSWORD, client: 'web' }).expect(200);
    const at = cookie(r, 'ga_at')!;
    const rt = cookie(r, 'ga_rt')!;
    const csrf = cookie(r, 'ga_csrf')!;
    for (const c of [at, rt]) {
      expect(c).toMatch(/; HttpOnly/i);
      expect(c).toMatch(/; SameSite=Strict/i);
      expect(c).toMatch(/; Secure/i);
    }
    expect(at).toMatch(/; Path=\/(;|$)/);
    expect(rt).toMatch(/; Path=\/api\/v1\/auth(;|$)/);
    expect(csrf).not.toMatch(/HttpOnly/i);
    expect(csrf).toMatch(/; SameSite=Strict/i);
    expect(csrf).toMatch(/; Secure/i);
    // Nothing secret in the body of a dashboard sign-in: tokens live in the cookies only.
    expect(r.body.accessToken).toBeUndefined();
    expect(r.body.refreshToken).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toMatch(/password_hash|scrypt\$/);
  });

  it('production turns Secure on by default (COOKIE_SECURE unset)', () => {
    expect(productionConfigErrors({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }).some((e) => e.includes('COOKIE_SECURE'))).toBe(true);
    expect(productionConfigErrors({ NODE_ENV: 'production' }).some((e) => e.includes('COOKIE_SECURE'))).toBe(false);
  });
});

describe('AUTH-15 CSRF on cookie sign-ins', () => {
  it('a cookie-authenticated change needs the X-CSRF-Token header matching the cookie', async () => {
    const owner = await adminAgent(app);
    expect((await owner.agent.put('/api/v1/team/me/away').send({ awayUntil: null }).expect(403)).body.error.code).toBe('CSRF_FAILED');
    expect((await owner.agent.put('/api/v1/team/me/away').set('X-CSRF-Token', 'x'.repeat(owner.csrf.length)).send({ awayUntil: null }).expect(403)).body.error.code).toBe('CSRF_FAILED');
    await owner.agent.put('/api/v1/team/me/away').set('X-CSRF-Token', owner.csrf).send({ awayUntil: null }).expect(200);
    // Reading needs no header.
    await owner.agent.get('/api/v1/auth/me').expect(200);
  });

  it('a cross-site form cannot sign in or post: only JSON bodies are read', async () => {
    const r = await request(app).post('/api/v1/auth/login').type('form').send({ email: base.adminEmail, password: PASSWORD, client: 'web' });
    expect(r.status).toBe(400);
    expect(cookie(r, 'ga_at')).toBeUndefined();
    const t = await request(app).post('/api/v1/auth/login').set('Content-Type', 'text/plain').send(JSON.stringify({ email: base.adminEmail, password: PASSWORD, client: 'web' }));
    expect(t.status).toBe(400);
  });
});

describe('AUTH-16 token lifetimes', () => {
  it('production refuses access tokens longer than an hour and refresh tokens longer than 90 days', () => {
    const errs = (env: Record<string, string>) => productionConfigErrors({ NODE_ENV: 'production', ...env });
    expect(errs({ ACCESS_TOKEN_TTL_SEC: '86400' }).some((e) => e.includes('ACCESS_TOKEN_TTL_SEC'))).toBe(true);
    expect(errs({ ACCESS_TOKEN_TTL_SEC: '0' }).some((e) => e.includes('ACCESS_TOKEN_TTL_SEC'))).toBe(true);
    expect(errs({ ACCESS_TOKEN_TTL_SEC: '900' }).some((e) => e.includes('ACCESS_TOKEN_TTL_SEC'))).toBe(false);
    expect(errs({ REFRESH_TOKEN_TTL_DAYS: '365' }).some((e) => e.includes('REFRESH_TOKEN_TTL_DAYS'))).toBe(true);
    expect(errs({ REFRESH_TOKEN_TTL_DAYS: '30' }).some((e) => e.includes('REFRESH_TOKEN_TTL_DAYS'))).toBe(false);
    expect(errs({}).some((e) => /TOKEN_TTL/.test(e))).toBe(false); // defaults: 15 minutes and 30 days
  });

  it('defaults: 15-minute access tokens, 30-day refresh tokens rotated on every use', async () => {
    expect(config.accessTokenTtlSec).toBe(900);
    expect(config.refreshTokenTtlDays).toBe(30);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const first = (await login(emp.email, PASSWORD).expect(200)).body;
    expect(first.accessTokenExpiresIn).toBe(900);
    const [, payload] = (first.accessToken as string).split('.');
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
    expect(claims.exp - claims.iat).toBe(900);
    expect(claims.sid).toEqual(expect.any(String));
    const next = (await request(app).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200)).body;
    expect(next.refreshToken).not.toBe(first.refreshToken);
  });
});

describe('HTTP-01 headers, CORS and what production publishes', () => {
  it('sends security headers and no framework banner', async () => {
    const r = await request(app).get('/health');
    expect(r.headers['x-powered-by']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['content-security-policy']).toContain("default-src 'self'");
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['strict-transport-security']).toBeUndefined(); // development: HTTPS is the proxy's job
  });

  it('CORS answers only listed origins, with credentials', async () => {
    const good = config.corsOrigins[0]!;
    const ok = await request(app).options('/api/v1/auth/me').set('Origin', good).expect(204);
    expect(ok.headers['access-control-allow-origin']).toBe(good);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const bad = await request(app).options('/api/v1/auth/me').set('Origin', 'https://evil.example').expect(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    const get = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(get.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('in production: HSTS on, no API map, no API docs, no demo routes', async () => {
    const saved = { isProduction: config.isProduction, demoMode: config.demoMode };
    config.isProduction = true;
    config.demoMode = false;
    try {
      const prod = createApp();
      const r = await request(prod).get('/health');
      expect(r.headers['strict-transport-security']).toMatch(/max-age=31536000/);
      for (const url of ['/api/v1/openapi.json', '/api/docs', '/api/docs/init.js', '/api/docs/assets/swagger-ui.css', '/api/v1/demo/status']) {
        const res = await request(prod).get(url);
        expect(res.status, url).toBe(404);
        expect(res.text, url).not.toContain('swagger');
      }
    } finally {
      Object.assign(config, saved);
    }
  });

  it('errors never carry a stack trace or SQL', async () => {
    const owner = await adminAgent(app);
    // A value the database itself refuses (an out-of-range date) comes back as a plain refusal.
    const r = await owner.agent.get('/api/v1/attendance?from=2026-02-31&to=2026-03-01');
    expect([400, 200]).toContain(r.status);
    for (const res of [r, await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":')]) {
      expect(res.text).not.toMatch(/at \w+ \(|node_modules|SELECT |INSERT |syntax error|stack/i);
    }
  });
});
