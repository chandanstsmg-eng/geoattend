/**
 * Environment configuration. Everything secret comes from the environment
 * (root .env in development, a secret manager in production) — never from code.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const API_ROOT = path.resolve(here, '..');
export const REPO_ROOT = path.resolve(API_ROOT, '..', '..');

const envFile = process.env.GEOATTEND_ENV_FILE ?? path.join(REPO_ROOT, '.env');
if (fs.existsSync(envFile)) dotenv.config({ path: envFile, quiet: true });

const str = (name: string, fallback = '') => (process.env[name] ?? fallback).trim();
const int = (name: string, fallback: number) => {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) ? v : fallback;
};
const bool = (name: string, fallback = false) => {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};

const nodeEnv = str('NODE_ENV', 'development');
/** Express "trust proxy": a hop count, false, or a list of proxy addresses / ranges. */
export function parseTrustProxy(value: string): boolean | number | string[] {
  const v = value.trim();
  if (v === '' || v === 'false') return false;
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export const DATA_DIR = path.resolve(REPO_ROOT, str('DATA_DIR', 'data'));

export const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port: int('API_PORT', 4400),
  publicApiUrl: str('PUBLIC_API_URL', 'http://localhost:4400'),
  corsOrigins: str('CORS_ORIGINS', 'http://localhost:3400')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  trustProxy: parseTrustProxy(str('TRUST_PROXY', 'loopback')),

  /** The owner login: migrations, sign-in and listing companies for jobs. Never a superuser in production. */
  externalDatabaseUrl: str('DATABASE_URL'),
  /** The restricted login every signed-in request and every job runs on. Required in production. */
  tenantDatabaseUrl: str('APP_DATABASE_URL'),
  pgPort: int('PG_PORT', 54340),
  pgPassword: str('PG_PASSWORD'),
  pgUser: str('PG_USER') || 'geoattend',
  pgDataSubdir: str('PG_DATA_SUBDIR') || 'pg',
  pgMaxConnections: int('PG_MAX_CONNECTIONS', 60),
  dbName: str('PG_DATABASE', 'geoattend'),
  /**
   * The server cancels a statement running longer than this (statement_timeout), and ends a session left idle inside a
   * transaction for longer than dbIdleInTransactionMs, releasing its locks. Migrations run without the statement limit.
   */
  dbStatementTimeoutMs: int('DB_STATEMENT_TIMEOUT_MS', 30_000),
  dbIdleInTransactionMs: int('DB_IDLE_IN_TRANSACTION_TIMEOUT_MS', 120_000),

  jwtSecret: str('JWT_SECRET'),
  /**
   * Key for fields encrypted inside the database (employees' bank account numbers; lib/field-crypto.ts): 32 random
   * bytes, base64 (or 64 hex characters). Required in production. In development and tests a key derived from JWT_SECRET is used, with a warning.
   * Changing it makes every stored account number unreadable: keep it with the backups' secrets.
   */
  fieldEncryptionKey: str('FIELD_ENCRYPTION_KEY'),
  accessTokenTtlSec: int('ACCESS_TOKEN_TTL_SEC', 15 * 60),
  refreshTokenTtlDays: int('REFRESH_TOKEN_TTL_DAYS', 30),
  cookieSecure: bool('COOKIE_SECURE', nodeEnv === 'production'),

  demoMode: bool('DEMO_MODE', false),
  demoPassword: str('DEMO_PASSWORD'),
  /**
   * Payroll for the whole server (supported in production since the client release). Off by default so a server
   * only offers payroll when its operator turns it on; each company also needs the payroll module in its edition
   * (lib/company.ts FEATURE_BY_BASE). See modules/payroll/guard.ts.
   */
  payrollEnabled: bool('PAYROLL_ENABLED', false),
  /** Off until the retention rules have had legal review: nothing deletes employee photos automatically. */
  photoAutoDeleteEnabled: bool('PHOTO_AUTO_DELETE_ENABLED', false),

  storage: {
    driver: str('STORAGE_DRIVER', 'local') as 'local' | 's3' | 'db',
    signingKey: str('STORAGE_SIGNING_KEY'),
    localDir: path.resolve(REPO_ROOT, str('STORAGE_LOCAL_DIR', 'data/photos')),
    s3Bucket: str('S3_BUCKET'),
    s3Region: str('S3_REGION', 'us-east-1'),
    s3Endpoint: str('S3_ENDPOINT'),
    /** The address phones and browsers reach the bucket on, when the API uses a private one. */
    s3PublicEndpoint: str('S3_PUBLIC_ENDPOINT'),
    s3AccessKeyId: str('S3_ACCESS_KEY_ID'),
    s3SecretAccessKey: str('S3_SECRET_ACCESS_KEY'),
    s3ForcePathStyle: bool('S3_FORCE_PATH_STYLE', false),
    maxPhotoBytes: int('MAX_PHOTO_BYTES', 5 * 1024 * 1024),
    uploadUrlTtlSec: int('UPLOAD_URL_TTL_SEC', 300),
    downloadUrlTtlSec: int('DOWNLOAD_URL_TTL_SEC', 120),
  },

  push: {
    vapidPublicKey: str('VAPID_PUBLIC_KEY'),
    vapidPrivateKey: str('VAPID_PRIVATE_KEY'),
    vapidSubject: str('VAPID_SUBJECT', 'mailto:admin@example.com'),
    expoAccessToken: str('EXPO_ACCESS_TOKEN'),
    expoPushEnabled: bool('EXPO_PUSH_ENABLED', false),
  },

  email: {
    smtpUrl: str('SMTP_URL'),
    from: str('EMAIL_FROM', 'TimeSync <no-reply@example.com>'),
    adminRecipients: str('ALERT_EMAIL_RECIPIENTS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },

  // Daily summaries on WhatsApp go through Meta's WhatsApp Cloud API with a pre-approved
  // message template whose body has three variables: {{1}} company, {{2}} date and time, {{3}} summary.
  whatsapp: {
    token: str('WHATSAPP_TOKEN'),
    phoneNumberId: str('WHATSAPP_PHONE_NUMBER_ID'),
    template: str('WHATSAPP_SUMMARY_TEMPLATE', 'daily_summary'),
    language: str('WHATSAPP_TEMPLATE_LANGUAGE', 'en'),
  },
  // Face matching of shift photos against the employee's enrolled face: 'local' (default — an
  // open-source model running inside this server; photos never leave it) or 'off' (photos are
  // kept for manual review, nothing is compared). Threshold: similarity in % needed to match.
  faceMatch: {
    provider: str('FACE_MATCH_PROVIDER', 'local') as 'local' | 'off',
    threshold: int('FACE_MATCH_THRESHOLD', 60),
  },
  /** Link put in summaries so the owner can open the dashboard. */
  dashboardUrl: str('DASHBOARD_URL', 'http://localhost:3400'),

  sweeperIntervalMs: int('SWEEPER_INTERVAL_MS', 15_000),
  jobs: {
    /** false: this process serves requests only, and `npm run worker` runs the jobs. */
    enabled: bool('JOBS_ENABLED', true),
    /** Shared secret for GET /health/sweep (Vercel Cron sends it as a Bearer token). Unset: that endpoint does not exist. */
    cronSecret: str('CRON_SECRET'),
    leaseSeconds: int('JOB_LEASE_SECONDS', 300),
    /** A job still running after this is recorded as failed, so one stuck call cannot stop every job behind it. */
    timeoutMs: int('JOB_TIMEOUT_MS', 600_000),
  },
  backups: {
    dir: path.resolve(REPO_ROOT, str('BACKUP_DIR', path.join(DATA_DIR, 'backups'))),
    /** Alert when the newest proven backup is older than this. 0: backups are not monitored here. */
    maxAgeHours: int('BACKUP_MAX_AGE_HOURS', nodeEnv === 'production' ? 26 : 0),
    /** Proven backups `db:backup:prune` keeps. */
    keep: int('BACKUP_KEEP', 14),
  },
  /** Where operational alerts go. Neither set: they are logged and shown on the operations page only. */
  opsAlerts: {
    webhookUrl: str('ALERT_WEBHOOK_URL'),
    emails: str('OPS_ALERT_EMAILS').split(',').map((s) => s.trim()).filter(Boolean),
  },
  /** Bearer token for /health/jobs and /api/v1/ops. Unset: those endpoints do not exist. */
  opsToken: str('OPS_TOKEN'),
  /**
   * Online payments of TimeSync invoices (modules/payments, docs/billing/PAYMENT_GATEWAY_REPORT.md). `razorpay`, or
   * `mock` (development and tests only; refused in production). Unset: no online payments (in development and tests
   * the mock gateway is used); platform administrators can still record bank transfers.
   */
  payments: {
    gateway: (str('PAYMENT_GATEWAY') || (nodeEnv === 'production' ? '' : 'mock')).toLowerCase() as '' | 'razorpay' | 'mock',
    razorpayKeyId: str('RAZORPAY_KEY_ID'),
    razorpayKeySecret: str('RAZORPAY_KEY_SECRET'),
    razorpayWebhookSecret: str('RAZORPAY_WEBHOOK_SECRET'),
    /** Production only: accept rzp_test_ keys (a staging server that runs with NODE_ENV=production). */
    allowTestKeys: bool('RAZORPAY_ALLOW_TEST_KEYS', false),
    /** Seller name shown in the checkout window. */
    checkoutName: str('PAYMENT_CHECKOUT_NAME', 'TimeSync'),
  },
  logLevel: str('LOG_LEVEL', nodeEnv === 'test' ? 'silent' : 'info'),
};

/**
 * The generated sample company (npm run demo:seed) lives in its own local database whose name ends
 * in "_demo". Only then does the app show the sample-data banner and keep sample positions fresh.
 * Never in production, never on an external database.
 */
export const sampleData = config.demoMode && !config.isProduction && !config.externalDatabaseUrl && config.dbName.endsWith('_demo');

const PLACEHOLDER = /change[-_]?me|replace[-_]?me|your[-_]|example|placeholder|^secret|^password/i;
const isPublicHttps = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(u.hostname) && !u.hostname.endsWith('.example.com') && u.hostname !== 'example.com';
  } catch {
    return false;
  }
};

/** Why a FIELD_ENCRYPTION_KEY value cannot be used (null when it can). Never includes the value. */
export function fieldKeyProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return 'FIELD_ENCRYPTION_KEY is required: 32 random bytes, base64 (e.g. openssl rand -base64 32).';
  if (PLACEHOLDER.test(v)) return 'FIELD_ENCRYPTION_KEY is still a placeholder value.';
  if (!fieldKeyBytes(v)) return 'FIELD_ENCRYPTION_KEY must be exactly 32 bytes, base64-encoded (openssl rand -base64 32) or as 64 hex characters (openssl rand -hex 32).';
  return null;
}

/** The 32 key bytes of a FIELD_ENCRYPTION_KEY value: base64, or 64 hex characters (what deploy/staging-bootstrap.sh generates). */
export function fieldKeyBytes(value: string): Buffer | null {
  const v = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, 'hex');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const b = Buffer.from(v, 'base64');
  return b.length === 32 ? b : null;
}

/** Everything wrong with a production environment, as readable lines. Takes the raw variables so each rule can be tested. */
export function productionConfigErrors(env: Record<string, string | undefined>) {
  const e: string[] = [];
  const get = (k: string) => (env[k] ?? '').trim();
  for (const k of ['JWT_SECRET', 'STORAGE_SIGNING_KEY']) {
    if (get(k).length < 32) e.push(`${k} must be at least 32 characters.`);
    else if (PLACEHOLDER.test(get(k))) e.push(`${k} is still a placeholder value.`);
  }
  if (get('JWT_SECRET') && get('JWT_SECRET') === get('STORAGE_SIGNING_KEY')) e.push('JWT_SECRET and STORAGE_SIGNING_KEY must be different.');
  const fieldKey = fieldKeyProblem(get('FIELD_ENCRYPTION_KEY'));
  if (fieldKey) e.push(fieldKey);
  if (!get('DATABASE_URL')) e.push('DATABASE_URL is required: the built-in database is for development only.');
  else if (PLACEHOLDER.test(get('DATABASE_URL'))) e.push('DATABASE_URL still contains a placeholder value.');
  if (!get('APP_DATABASE_URL')) e.push('APP_DATABASE_URL is required: the restricted database login for requests and jobs (see docs/COMPANY-ISOLATION.md).');
  else if (PLACEHOLDER.test(get('APP_DATABASE_URL'))) e.push('APP_DATABASE_URL still contains a placeholder value.');
  else if (get('APP_DATABASE_URL') === get('DATABASE_URL')) e.push('APP_DATABASE_URL must be a different login from DATABASE_URL.');
  if (!isPublicHttps(get('PUBLIC_API_URL'))) e.push('PUBLIC_API_URL must be the public https:// address of the API.');
  if (!isPublicHttps(get('DASHBOARD_URL'))) e.push('DASHBOARD_URL must be the public https:// address of the dashboard.');
  const origins = get('CORS_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origins.length || !origins.every(isPublicHttps)) e.push('CORS_ORIGINS must list the public https:// dashboard origins.');
  const proxy = get('TRUST_PROXY');
  if (!proxy) e.push('TRUST_PROXY is required: the number of proxies in front of the API, or their addresses.');
  else if (proxy === 'true') e.push('TRUST_PROXY=true trusts any client-supplied address. Use the proxy count or addresses.');
  if (get('NODE_ENV') === 'production' && !bool2(env.COOKIE_SECURE, true)) e.push('COOKIE_SECURE must be true in production (serve over HTTPS).');
  // A stolen access token works until it expires (sign-out ends it at once, a stolen copy kept offline does not).
  const accessTtl = get('ACCESS_TOKEN_TTL_SEC') ? Number(get('ACCESS_TOKEN_TTL_SEC')) : 900;
  if (!Number.isInteger(accessTtl) || accessTtl < 60 || accessTtl > 3600) e.push('ACCESS_TOKEN_TTL_SEC must be between 60 and 3600 seconds (default 900).');
  const refreshTtl = get('REFRESH_TOKEN_TTL_DAYS') ? Number(get('REFRESH_TOKEN_TTL_DAYS')) : 30;
  if (!Number.isInteger(refreshTtl) || refreshTtl < 1 || refreshTtl > 90) e.push('REFRESH_TOKEN_TTL_DAYS must be between 1 and 90 days (default 30).');
  if (bool2(env.DEMO_MODE, false)) e.push('DEMO_MODE must not be enabled when NODE_ENV=production.');
  if (get('OPS_TOKEN') && (get('OPS_TOKEN').length < 32 || PLACEHOLDER.test(get('OPS_TOKEN')))) e.push('OPS_TOKEN must be at least 32 random characters.');
  if (get('ALERT_WEBHOOK_URL') && !isPublicHttps(get('ALERT_WEBHOOK_URL'))) e.push('ALERT_WEBHOOK_URL must be a public https:// address.');
  // The scheduled-jobs endpoint (GET /health/sweep). Optional on a server that keeps the API (or `npm run worker`)
  // running; required on Vercel, whose daily cron is the only caller when nobody uses the app.
  const cron = get('CRON_SECRET');
  if (cron) {
    if (cron.length < 32 || PLACEHOLDER.test(cron)) e.push('CRON_SECRET must be at least 32 random characters.');
    else if (!/^[A-Za-z0-9_-]+$/.test(cron)) e.push('CRON_SECRET must use letters, digits, "-" and "_" only (it is sent in an HTTP header).');
    else if ([get('JWT_SECRET'), get('STORAGE_SIGNING_KEY'), get('OPS_TOKEN')].includes(cron)) e.push('CRON_SECRET must be different from every other secret.');
  } else if (get('VERCEL')) e.push('CRON_SECRET is required on Vercel: its cron sends it to /health/sweep (openssl rand -hex 32).');
  // The company setting lives on the connection, so transaction pooling (Neon's "-pooler" address, PgBouncer in
  // transaction mode) could hand one company's setting to another request. docs/COMPANY-ISOLATION.md.
  for (const k of ['DATABASE_URL', 'APP_DATABASE_URL']) {
    try {
      if (get(k) && new URL(get(k)).hostname.includes('-pooler.')) e.push(`${k} must be a direct connection (a Neon host without "-pooler"): transaction pooling mixes up the company setting.`);
    } catch {
      e.push(`${k} is not a valid connection URL.`);
    }
  }
  const driver = get('STORAGE_DRIVER');
  // s3: a private bucket. db: the stored_objects table (migration 040), for hosts without a lasting disk (Vercel).
  // Both serve photos only through short-lived signed links issued by company-scoped routes. local: development only.
  if (driver === 'db') {
    if (get('MAX_PHOTO_BYTES') && !(Number(get('MAX_PHOTO_BYTES')) > 0 && Number(get('MAX_PHOTO_BYTES')) <= 10 * 1024 * 1024)) e.push('MAX_PHOTO_BYTES must be between 1 and 10485760 with STORAGE_DRIVER=db.');
  } else if (driver !== 's3') e.push('STORAGE_DRIVER must be s3 or db in production.');
  else {
    if (!get('S3_BUCKET')) e.push('S3_BUCKET is required.');
    if (get('S3_ACCESS_KEY_ID') && PLACEHOLDER.test(get('S3_SECRET_ACCESS_KEY'))) e.push('S3_SECRET_ACCESS_KEY is still a placeholder value.');
    if (Boolean(get('S3_ACCESS_KEY_ID')) !== Boolean(get('S3_SECRET_ACCESS_KEY'))) e.push('S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together.');
    if (get('S3_ENDPOINT') && !isPublicHttps(get('S3_PUBLIC_ENDPOINT') || get('S3_ENDPOINT'))) e.push('S3_PUBLIC_ENDPOINT must be the https:// address phones can reach the bucket on.');
  }
  e.push(...paymentConfigErrors(env, true));
  return e;
}
/**
 * Everything wrong with the payment settings (PAYMENT_GATEWAY, RAZORPAY_*). Never includes a key or secret.
 * Production: the mock gateway is refused; Razorpay needs its key id, key secret and webhook secret, and live keys
 * (rzp_live_) unless RAZORPAY_ALLOW_TEST_KEYS=true says this production-mode server is a staging one.
 * Anywhere else: live keys are refused, so development and tests can never move real money.
 */
export function paymentConfigErrors(env: Record<string, string | undefined>, production: boolean) {
  const e: string[] = [];
  const get = (k: string) => (env[k] ?? '').trim();
  const gateway = get('PAYMENT_GATEWAY').toLowerCase();
  if (gateway && !['razorpay', 'mock'].includes(gateway)) e.push('PAYMENT_GATEWAY must be razorpay or mock (or unset for no online payments).');
  if (gateway === 'mock' && production) e.push('PAYMENT_GATEWAY=mock is for development and tests only; it is refused in production.');
  if (gateway !== 'razorpay') return e;
  const keyId = get('RAZORPAY_KEY_ID');
  const secret = get('RAZORPAY_KEY_SECRET');
  const hook = get('RAZORPAY_WEBHOOK_SECRET');
  if (!keyId) e.push('RAZORPAY_KEY_ID is required with PAYMENT_GATEWAY=razorpay.');
  else if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) e.push('RAZORPAY_KEY_ID must look like rzp_test_… or rzp_live_….');
  else if (production && keyId.startsWith('rzp_test_') && !bool2(env.RAZORPAY_ALLOW_TEST_KEYS, false)) e.push('RAZORPAY_KEY_ID is a test key: production needs a live key (rzp_live_…), or RAZORPAY_ALLOW_TEST_KEYS=true on a staging server.');
  else if (!production && keyId.startsWith('rzp_live_')) e.push('RAZORPAY_KEY_ID is a live key: live keys are accepted only with NODE_ENV=production. Use test keys (rzp_test_…) here.');
  if (!secret) e.push('RAZORPAY_KEY_SECRET is required with PAYMENT_GATEWAY=razorpay.');
  else if (PLACEHOLDER.test(secret)) e.push('RAZORPAY_KEY_SECRET is still a placeholder value.');
  if (!hook) e.push('RAZORPAY_WEBHOOK_SECRET is required with PAYMENT_GATEWAY=razorpay (Dashboard › Webhooks › Secret).');
  else if (hook.length < 16 || PLACEHOLDER.test(hook)) e.push('RAZORPAY_WEBHOOK_SECRET must be at least 16 random characters.');
  else if (hook === secret) e.push('RAZORPAY_WEBHOOK_SECRET must be different from RAZORPAY_KEY_SECRET.');
  return e;
}
function bool2(v: string | undefined, fallback: boolean) {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export function assertRuntimeConfig() {
  const missing: string[] = [];
  if (!config.jwtSecret || config.jwtSecret.length < 32) missing.push('JWT_SECRET (≥ 32 chars)');
  if (!config.storage.signingKey || config.storage.signingKey.length < 32) missing.push('STORAGE_SIGNING_KEY (≥ 32 chars)');
  if (!config.externalDatabaseUrl && !config.pgPassword) missing.push('PG_PASSWORD or DATABASE_URL');
  if (missing.length) {
    throw new Error(`Missing configuration: ${missing.join(', ')}.\nRun "npm run setup" to create .env, or see .env.example.`);
  }
  // Set but unusable is refused everywhere (a typo must not silently fall back to the development key).
  if (config.fieldEncryptionKey) {
    const problem = fieldKeyProblem(config.fieldEncryptionKey);
    if (problem) throw new Error(`Invalid configuration: ${problem}`);
  }
  if (!config.isProduction) {
    const errors = paymentConfigErrors(process.env, false);
    if (errors.length) throw new Error(`Invalid payment configuration:\n - ${errors.join('\n - ')}`);
  }
  if (config.isProduction) {
    const errors = productionConfigErrors(process.env);
    if (errors.length) throw new Error(`Refusing to start in production:\n - ${errors.join('\n - ')}`);
  }
}
