/**
 * The pre-deployment check (scripts/config-check.ts) that deploy/staging-deploy.sh runs before it switches
 * anything: it must refuse what the API would refuse, and never print a secret.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { API_ROOT } from '../src/config.js';

const run = promisify(execFile);
const good: Record<string, string> = {
  NODE_ENV: 'production',
  EMAIL_PROVIDER: 'smtp', SMTP_URL: 'smtps://mailer:Sm7pPassValue@smtp.timesync.in:465', EMAIL_FROM: 'iamin365 <no-reply@timesync.in>', // production needs a provider that sends (sign-up codes)
  JWT_SECRET: 'k3Vq9xPz1LmT7wRb2YcN8dFh4JsG6aUe0QoZ',
  STORAGE_SIGNING_KEY: 'Yt5Rn2Kd8WqB3vLx7PzH1cMf9SgJ4aEu6ToI',
  FIELD_ENCRYPTION_KEY: 'I4k/RIBn7YjzoAXt2LHhyoIKLCQPz1kjPW0rUz+0AUU=', // required since migration 036 (bank account numbers)
  DATABASE_URL: 'postgresql://geoattend_owner:Str0ngPassOwner@db:5432/geoattend',
  APP_DATABASE_URL: 'postgresql://geoattend_tenant:An0therPassTenant@db:5432/geoattend',
  PUBLIC_API_URL: 'https://api.geoattend.in',
  DASHBOARD_URL: 'https://app.geoattend.in',
  CORS_ORIGINS: 'https://app.geoattend.in',
  TRUST_PROXY: '1',
  COOKIE_SECURE: 'true',
  DEMO_MODE: 'false',
  PAYROLL_ENABLED: 'false',
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'geoattend-photos',
  S3_ENDPOINT: 'http://minio:9000',
  S3_PUBLIC_ENDPOINT: 'https://photos.geoattend.in',
  S3_ACCESS_KEY_ID: 'minioKeyValue123',
  S3_SECRET_ACCESS_KEY: 'm1n10SecretValueThatMustNotLeak',
};

/** Runs the check in a fresh process that sees ONLY these variables (no .env from the machine). */
async function check(vars: Record<string, string>) {
  const env = { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', GEOATTEND_ENV_FILE: path.join(API_ROOT, 'no-such.env'), LOG_LEVEL: 'silent', ...vars };
  try {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', 'scripts/config-check.ts'], { cwd: API_ROOT, env, windowsHide: true });
    return { code: 0, out: stdout };
  } catch (err: any) {
    return { code: err.code as number, out: String(err.stdout) };
  }
}

describe('pre-deployment configuration check', () => {
  it('accepts a complete production environment and lists what is not configured', async () => {
    const r = await check(good);
    expect(r.code).toBe(0);
    expect(r.out).toContain('OK');
    expect(r.out).toMatch(/configured\s+E-mail \(EMAIL_PROVIDER=smtp, SMTP_URL\)/);
    expect(r.out).not.toMatch(/NOT configured\s+E-mail \(/);
    expect(r.out).toMatch(/NOT configured\s+Online payments \(PAYMENT_GATEWAY=unset\)/);
    expect(r.out).toMatch(/NOT configured\s+SMS codes \(SMS_PROVIDER=unset\)/);
    expect(r.out).toContain('payroll off');
  }, 60_000);

  it('understands EMAIL_PROVIDER, PAYMENT_GATEWAY / RAZORPAY_* and SMS_PROVIDER, never printing their secrets', async () => {
    const r = await check({
      ...good,
      EMAIL_PROVIDER: 'postmark',
      EMAIL_FROM: 'iamin365 <no-reply@geoattend.in>',
      POSTMARK_SERVER_TOKEN: 'pm-token-that-must-not-leak',
      EMAIL_WEBHOOK_USER: 'hook',
      EMAIL_WEBHOOK_PASSWORD: 'hook-password-that-must-not-leak',
      PAYMENT_GATEWAY: 'razorpay',
      RAZORPAY_KEY_ID: 'rzp_live_ABCDEFGHIJ1234',
      RAZORPAY_KEY_SECRET: 'rzp-secret-that-must-not-leak',
      RAZORPAY_WEBHOOK_SECRET: 'rzp-webhook-secret-that-must-not-leak',
      SMS_PROVIDER: 'msg91',
      MSG91_AUTH_KEY: 'msg91-key-that-must-not-leak',
      MSG91_OTP_TEMPLATE_ID: '64f0c0ffee0123456789abcd',
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/configured\s+E-mail \(EMAIL_PROVIDER=postmark, POSTMARK_SERVER_TOKEN\)/);
    expect(r.out).toMatch(/configured\s+E-mail bounce webhook/);
    expect(r.out).toMatch(/configured\s+Online payments \(PAYMENT_GATEWAY=razorpay/);
    expect(r.out).toMatch(/configured\s+SMS codes \(SMS_PROVIDER=msg91, MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID\)/);
    expect(r.out).not.toMatch(/NOT configured\s+(E-mail|Online payments|SMS)/);
    for (const secret of ['pm-token-that', 'hook-password-that', 'rzp-secret-that', 'rzp-webhook-secret-that', 'msg91-key-that']) expect(r.out).not.toContain(secret);
  }, 60_000);

  it('refuses a production server without an e-mail provider (nobody could sign up)', async () => {
    const { EMAIL_PROVIDER: _p, SMTP_URL: _s, ...noMail } = good;
    const r = await check(noMail);
    expect(r.code).toBe(1);
    expect(r.out).toContain('EMAIL_PROVIDER is required in production');
    expect(r.out).toMatch(/NOT configured\s+E-mail \(EMAIL_PROVIDER=none\)/);
  }, 60_000);

  it('refuses the development-only e-mail outbox and mock gateway in production', async () => {
    const r = await check({ ...good, EMAIL_PROVIDER: 'outbox', PAYMENT_GATEWAY: 'mock' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('EMAIL_PROVIDER=outbox');
    expect(r.out).toContain('PAYMENT_GATEWAY=mock');
  }, 60_000);

  it('accepts payroll switched on in production and says so', async () => {
    const r = await check({ ...good, PAYROLL_ENABLED: 'true' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('payroll ON');
  }, 60_000);

  it('refuses what the API would refuse, naming settings and never printing their values', async () => {
    const r = await check({ ...good, JWT_SECRET: 'change-me-at-least-32-characters-long-random', DEMO_MODE: 'true', TRUST_PROXY: 'true', PUBLIC_API_URL: 'http://localhost:4400' });
    expect(r.code).toBe(1);
    for (const name of ['JWT_SECRET', 'DEMO_MODE', 'TRUST_PROXY', 'PUBLIC_API_URL']) expect(r.out).toContain(name);
    for (const secret of ['change-me-at-least', 'Str0ngPassOwner', 'An0therPassTenant', 'm1n10SecretValueThatMustNotLeak', 'Yt5Rn2Kd8WqB3vLx7PzH1cMf9SgJ4aEu6ToI']) expect(r.out).not.toContain(secret);
  }, 60_000);

  it('refuses a server that is not running in production mode', async () => {
    const r = await check({ ...good, NODE_ENV: 'development' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('NODE_ENV must be production');
  }, 60_000);
});
