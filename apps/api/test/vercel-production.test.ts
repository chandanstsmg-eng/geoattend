/**
 * Production mode on Vercel (deploy/vercel/api): photos in the database are accepted in production, the scheduled
 * jobs secret is strong and compared in constant time, and every other production refusal still holds.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROOT, REPO_ROOT, productionConfigErrors } from '../src/config.js';
import { bearerMatches } from '../src/lib/bearer.js';
import { escalationRoles, getPool } from '../src/db/pool.js';
import { createTestDatabase } from './helpers.js';

const run = promisify(execFile);

/** A complete Vercel production environment (throw-away values, never used anywhere). */
const vercel: Record<string, string> = {
  NODE_ENV: 'production',
  EMAIL_PROVIDER: 'smtp', SMTP_URL: 'smtps://mailer:Sm7pPassValue@smtp.timesync.in:465', EMAIL_FROM: 'iamin365 <no-reply@timesync.in>', // production needs a provider that sends (sign-up codes)
  VERCEL: '1',
  JWT_SECRET: 'Qm7vX2pL9tR4wZ8kN3bF6hJ1sD5gA0cYeU',
  STORAGE_SIGNING_KEY: 'Hn4Tq8Wz2Lp6Xv0Rb3Mk7Js1Fd9Gc5YaEu',
  FIELD_ENCRYPTION_KEY: 'I4k/RIBn7YjzoAXt2LHhyoIKLCQPz1kjPW0rUz+0AUU=',
  DATABASE_URL: 'postgresql://neondb_owner:Ownr9Pass@ep-calm-sky-123456.ap-southeast-1.aws.neon.tech/geoattend?sslmode=require',
  APP_DATABASE_URL: 'postgresql://geoattend_tenant:Tnnt7Pass@ep-calm-sky-123456.ap-southeast-1.aws.neon.tech/geoattend?sslmode=require',
  PUBLIC_API_URL: 'https://timesync-api.vercel.app',
  DASHBOARD_URL: 'https://timesync-admin.vercel.app',
  CORS_ORIGINS: 'https://timesync-admin.vercel.app',
  TRUST_PROXY: '1',
  COOKIE_SECURE: 'true',
  DEMO_MODE: 'false',
  STORAGE_DRIVER: 'db',
  CRON_SECRET: 'c0ffee11d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b',
};
const without = (k: string) => Object.fromEntries(Object.entries(vercel).filter(([key]) => key !== k));

describe('production configuration with database photo storage', () => {
  it('accepts a complete Vercel environment with STORAGE_DRIVER=db', () => {
    expect(productionConfigErrors(vercel)).toEqual([]);
  });

  it('accepts db storage on a self-hosted server too (no VERCEL, no CRON_SECRET)', () => {
    const { VERCEL: _v, CRON_SECRET: _c, ...selfHosted } = vercel;
    expect(productionConfigErrors(selfHosted)).toEqual([]);
  });

  it('still refuses local storage and unknown drivers in production', () => {
    expect(productionConfigErrors({ ...vercel, STORAGE_DRIVER: 'local' })).toContain('STORAGE_DRIVER must be s3 or db in production.');
    expect(productionConfigErrors({ ...vercel, STORAGE_DRIVER: 'ftp' })).toContain('STORAGE_DRIVER must be s3 or db in production.');
    expect(productionConfigErrors(without('STORAGE_DRIVER'))).toContain('STORAGE_DRIVER must be s3 or db in production.');
  });

  it('keeps the s3 rules for s3', () => {
    expect(productionConfigErrors({ ...vercel, STORAGE_DRIVER: 's3' })).toContain('S3_BUCKET is required.');
  });

  it('bounds the photo size the database stores', () => {
    expect(productionConfigErrors({ ...vercel, MAX_PHOTO_BYTES: '4194304' })).toEqual([]);
    for (const bad of ['0', '-1', 'lots', String(50 * 1024 * 1024)]) {
      expect(productionConfigErrors({ ...vercel, MAX_PHOTO_BYTES: bad }).join('\n')).toContain('MAX_PHOTO_BYTES');
    }
  });

  it('refuses a pooled (transaction mode) database address for either login', () => {
    const pooled = (url: string) => url.replace('ep-calm-sky-123456.', 'ep-calm-sky-123456-pooler.');
    expect(productionConfigErrors({ ...vercel, DATABASE_URL: pooled(vercel.DATABASE_URL) }).join('\n')).toMatch(/DATABASE_URL must be a direct connection/);
    expect(productionConfigErrors({ ...vercel, APP_DATABASE_URL: pooled(vercel.APP_DATABASE_URL) }).join('\n')).toMatch(/APP_DATABASE_URL must be a direct connection/);
  });
});

describe('CRON_SECRET', () => {
  const errs = (v: string | undefined, extra: Record<string, string> = {}) => productionConfigErrors({ ...(v === undefined ? without('CRON_SECRET') : { ...vercel, CRON_SECRET: v }), ...extra }).join('\n');

  it('must be at least 32 characters and not a placeholder', () => {
    expect(errs('a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P')).toMatch(/CRON_SECRET must be at least 32/); // 31
    expect(errs('a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6')).toBe(''); // 32
    expect(errs('change-me-change-me-change-me-change-me')).toMatch(/CRON_SECRET must be at least 32/);
  });

  it('must be safe to send in an HTTP header', () => {
    expect(errs('a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6 with space')).toMatch(/letters, digits/);
    expect(errs('a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6+/=')).toMatch(/letters, digits/);
  });

  it('must differ from the other secrets', () => {
    const shared = 'Zx9Cv8Bn7Mm6Ll5Kk4Jj3Hh2Gg1Ff0DdSs';
    expect(errs(shared, { JWT_SECRET: shared })).toMatch(/CRON_SECRET must be different/);
    expect(errs(shared, { OPS_TOKEN: shared })).toMatch(/CRON_SECRET must be different/);
  });

  it('is required on Vercel and optional elsewhere', () => {
    expect(errs(undefined)).toMatch(/CRON_SECRET is required on Vercel/);
    expect(productionConfigErrors(Object.fromEntries(Object.entries(vercel).filter(([k]) => k !== 'CRON_SECRET' && k !== 'VERCEL')))).toEqual([]);
  });

  it('is compared as a whole Bearer value, whatever the lengths', () => {
    const s = vercel.CRON_SECRET;
    expect(bearerMatches(`Bearer ${s}`, s)).toBe(true);
    expect(bearerMatches(`Bearer ${s.slice(0, -1)}x`, s)).toBe(false); // same length, last character wrong
    expect(bearerMatches(`Bearer ${s.slice(0, -1)}`, s)).toBe(false); // shorter
    expect(bearerMatches(`Bearer ${s}0`, s)).toBe(false); // longer
    expect(bearerMatches(s, s)).toBe(false); // no Bearer prefix
    expect(bearerMatches(`bearer ${s}`, s)).toBe(false);
    expect(bearerMatches(undefined, s)).toBe(false);
    expect(bearerMatches('Bearer ', '')).toBe(false); // an unset secret never matches
    expect(bearerMatches('', '')).toBe(false);
  });

  it('the endpoint compares through bearerMatches, not a plain string comparison', () => {
    const src = fs.readFileSync(path.join(API_ROOT, 'src', 'app.ts'), 'utf8');
    const sweep = src.slice(src.indexOf("app.get('/health/sweep'"), src.indexOf("app.use('/api/v1/auth'"));
    expect(sweep).toContain('bearerMatches(req.headers.authorization, config.jobs.cronSecret)');
    expect(sweep).not.toMatch(/===\s*`Bearer|cronSecret\s*===/);
  });
});

describe('every other production refusal still applies with db storage', () => {
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    ['short JWT_SECRET', { JWT_SECRET: 'short' }, /JWT_SECRET must be at least 32/],
    ['placeholder JWT_SECRET', { JWT_SECRET: 'change-me-at-least-32-characters-long-random' }, /JWT_SECRET is still a placeholder/],
    ['short STORAGE_SIGNING_KEY', { STORAGE_SIGNING_KEY: 'x'.repeat(31) }, /STORAGE_SIGNING_KEY must be at least 32/],
    ['equal JWT and storage keys', { STORAGE_SIGNING_KEY: vercel.JWT_SECRET }, /must be different/],
    ['missing FIELD_ENCRYPTION_KEY', { FIELD_ENCRYPTION_KEY: '' }, /FIELD_ENCRYPTION_KEY is required/],
    ['missing DATABASE_URL', { DATABASE_URL: '' }, /DATABASE_URL is required/],
    ['missing APP_DATABASE_URL', { APP_DATABASE_URL: '' }, /APP_DATABASE_URL is required/],
    ['one login for both', { APP_DATABASE_URL: vercel.DATABASE_URL }, /must be a different login/],
    ['http API address', { PUBLIC_API_URL: 'http://timesync-api.vercel.app' }, /PUBLIC_API_URL must be the public https/],
    ['http dashboard', { DASHBOARD_URL: 'http://localhost:3400' }, /DASHBOARD_URL must be the public https/],
    ['http CORS origin', { CORS_ORIGINS: 'http://timesync-admin.vercel.app' }, /CORS_ORIGINS/],
    ['TRUST_PROXY missing', { TRUST_PROXY: '' }, /TRUST_PROXY is required/],
    ['TRUST_PROXY=true', { TRUST_PROXY: 'true' }, /TRUST_PROXY=true trusts any client-supplied address/],
    ['insecure cookies', { COOKIE_SECURE: 'false' }, /COOKIE_SECURE must be true/],
    ['demo mode', { DEMO_MODE: 'true' }, /DEMO_MODE must not be enabled/],
    ['weak OPS_TOKEN', { OPS_TOKEN: 'short' }, /OPS_TOKEN must be at least 32/],
  ];
  for (const [name, change, message] of cases) {
    it(`refuses ${name}`, () => {
      expect(productionConfigErrors({ ...vercel, ...change }).join('\n')).toMatch(message);
    });
  }
});

describe('start-up refusals in a real process', () => {
  const env = (vars: Record<string, string>) => ({ PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', LOG_LEVEL: 'silent', GEOATTEND_ENV_FILE: path.join(API_ROOT, 'no-such.env'), ...vars });
  const start = async (args: string[], cwd: string, vars: Record<string, string>) => {
    try {
      const r = await run(process.execPath, args, { cwd, env: env(vars), windowsHide: true, timeout: 60_000 });
      return { code: 0, out: r.stdout + r.stderr };
    } catch (err: any) {
      return { code: err.code as number, out: `${err.stdout}${err.stderr}` };
    }
  };

  it('the self-hosted server refuses a placeholder secret before touching the database', async () => {
    const r = await start(['--import', 'tsx', 'src/server.ts'], API_ROOT, { ...vercel, LOG_LEVEL: 'error', JWT_SECRET: 'change-me-at-least-32-characters-long-random' });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('Refusing to start in production');
    expect(r.out).toContain('JWT_SECRET is still a placeholder value.');
    expect(r.out).not.toContain('change-me-at-least'); // names the setting, never prints its value
  }, 60_000);

  // The Vercel entry forces NODE_ENV=production, so a project left on "development" still gets every refusal.
  const vercelDir = path.join(REPO_ROOT, 'deploy', 'vercel', 'api');
  const haveVercelDeps = fs.existsSync(path.join(vercelDir, 'node_modules', '@vercel', 'functions'));
  it.skipIf(!haveVercelDeps)('the Vercel entry runs in production even when NODE_ENV says development, and refuses weak settings', async () => {
    const r = await start(['--import', 'tsx', 'src/entry.ts'], vercelDir, { ...vercel, NODE_ENV: 'development', JWT_SECRET: 'too-short', CRON_SECRET: 'short', COOKIE_SECURE: 'false' });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('Missing configuration: JWT_SECRET (≥ 32 chars)'); // the general check runs first
    const r2 = await start(['--import', 'tsx', 'src/entry.ts'], vercelDir, { ...vercel, NODE_ENV: 'development', CRON_SECRET: 'short', COOKIE_SECURE: 'false' });
    expect(r2.code).not.toBe(0);
    expect(r2.out).toContain('CRON_SECRET must be at least 32 random characters.');
    expect(r2.out).toContain('COOKIE_SECURE must be true in production');
  }, 60_000);
});

describe('restricted login escalation check', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  const probe = `esc_probe_${process.pid}`;
  const power = `esc_power_${process.pid}`;
  const middle = `esc_middle_${process.pid}`;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    for (const r of [probe, middle, power]) await getPool().query(`DROP ROLE IF EXISTS ${r}`).catch(() => undefined);
    await db.drop();
  });

  it('finds a role that can create roles, also through another role (as neon_superuser would be)', async () => {
    const pool = getPool();
    await pool.query(`CREATE ROLE ${probe} NOLOGIN`);
    expect(await escalationRoles(probe)).toEqual([]);
    await pool.query(`CREATE ROLE ${power} NOLOGIN CREATEROLE`);
    await pool.query(`CREATE ROLE ${middle} NOLOGIN`);
    await pool.query(`GRANT ${power} TO ${middle}`);
    await pool.query(`GRANT ${middle} TO ${probe}`);
    expect(await escalationRoles(probe)).toEqual([power]);
    await pool.query(`REVOKE ${middle} FROM ${probe}`);
    expect(await escalationRoles(probe)).toEqual([]);
  });

  it('the real restricted login of the test server has none', async () => {
    expect(await escalationRoles('geoattend_tenant')).toEqual([]);
  });
});
