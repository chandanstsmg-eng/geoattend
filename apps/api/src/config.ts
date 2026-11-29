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
  /** One-time codes (lib/otp.ts, docs/billing/DESIGN.md › OTP). */
  otp: {
    /** Key material for code and destination hashes. Unset: derived from JWT_SECRET (DESIGN.md allows either). */
    secret: str('OTP_SECRET'),
    ttlSec: int('OTP_TTL_SEC', 300),
    resendCooldownSec: int('OTP_RESEND_COOLDOWN_SEC', 60),
    maxAttempts: int('OTP_MAX_ATTEMPTS', 5),
    /**
     * Wrong codes per destination and purpose per hour, across resent codes (NIST SP 800-63B: a resend must not reset
     * the guess budget), counted per SOURCE: the network address or device that asked for the codes. Past it, that
     * source gets no more codes for that address/number until the hour has passed (429 OTP_TOO_MANY_FAILURES); another
     * source (the real owner) is not blocked by it.
     */
    maxFailuresPerDestinationHour: int('OTP_MAX_FAILURES_PER_DESTINATION_HOUR', 10),
    /**
     * Wrong codes per destination and purpose per hour from ALL sources together (someone rotating addresses and
     * devices). Past it nobody is refused outright: new codes for that address/number go into a strict mode with one
     * code per OTP_STRICT_COOLDOWN_SEC, which caps guessing at a few codes an hour without locking the owner out.
     */
    destinationFailureCeilingHour: int('OTP_DESTINATION_FAILURE_CEILING_HOUR', 30),
    strictCooldownSec: int('OTP_STRICT_COOLDOWN_SEC', 900),
    /**
     * Sign-in codes per account per hour. They follow a correct password (which has its own limits and lock), so they
     * have their own, higher budget and do not count toward the other per-account, per-address and per-device limits.
     */
    loginPerAccountHour: int('OTP_MAX_LOGIN_PER_ACCOUNT_HOUR', 30),
    /** Digits per code (4–10; production 6–10). 6 is below OWASP ASVS 5.0's 20 bits: see OTP_AUTHENTICATION_REPORT.md. */
    length: int('OTP_LENGTH', 6),
    /** Codes issued per hour (database counts, all purposes) before 429 RATE_LIMITED. */
    perDestinationHour: int('OTP_MAX_PER_DESTINATION_HOUR', 5),
    perAccountHour: int('OTP_MAX_PER_ACCOUNT_HOUR', 10),
    perDeviceHour: int('OTP_MAX_PER_DEVICE_HOUR', 10),
    perIpHour: int('OTP_MAX_PER_IP_HOUR', 30),
    /** Country code for national numbers without one (10 digits, or 0 + 10 digits). */
    defaultCountryCode: str('OTP_DEFAULT_COUNTRY_CODE', '91'),
    /** Company sign-up needs the owner's e-mail code. Off only in tests by default; refused off in production. */
    signupEmailOtp: bool('SIGNUP_EMAIL_OTP', nodeEnv !== 'test'),
  },
  /** Text messages (lib/sms): none (no SMS), log (development/test only), msg91 or twilio. */
  sms: {
    provider: (str('SMS_PROVIDER') || (nodeEnv === 'production' ? 'none' : 'log')) as 'none' | 'log' | 'msg91' | 'twilio',
    msg91AuthKey: str('MSG91_AUTH_KEY'),
    msg91OtpTemplateId: str('MSG91_OTP_TEMPLATE_ID'),
    /** The variable name the DLT-approved MSG91 template uses for the code (##otp## by default). */
    msg91OtpVar: str('MSG91_OTP_VAR', 'otp'),
    /** The DLT-registered sender header (e.g. TMSYNC), sent with each message when set. */
    msg91SenderId: str('MSG91_SENDER_ID'),
    twilioAccountSid: str('TWILIO_ACCOUNT_SID'),
    twilioAuthToken: str('TWILIO_AUTH_TOKEN'),
    twilioFrom: str('TWILIO_FROM'),
    timeoutMs: int('SMS_TIMEOUT_MS', 10_000),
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
  e.push(...otpSmsConfigErrors(env));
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
  return e;
}
/** One-time codes and SMS in production (phase 16). Separate so the rules can be tested on their own. */
export function otpSmsConfigErrors(env: Record<string, string | undefined>) {
  const e: string[] = [];
  const get = (k: string) => (env[k] ?? '').trim();
  const otpSecret = get('OTP_SECRET');
  if (otpSecret) {
    if (otpSecret.length < 32 || PLACEHOLDER.test(otpSecret)) e.push('OTP_SECRET must be at least 32 random characters (or leave it unset to derive one from JWT_SECRET).');
    else if ([get('JWT_SECRET'), get('STORAGE_SIGNING_KEY'), get('CRON_SECRET'), get('OPS_TOKEN')].includes(otpSecret)) e.push('OTP_SECRET must be different from every other secret.');
  }
  const ttl = get('OTP_TTL_SEC') ? Number(get('OTP_TTL_SEC')) : 300;
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > 900) e.push('OTP_TTL_SEC must be between 60 and 900 seconds (default 300).');
  const attempts = get('OTP_MAX_ATTEMPTS') ? Number(get('OTP_MAX_ATTEMPTS')) : 5;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) e.push('OTP_MAX_ATTEMPTS must be between 1 and 10 (default 5).');
  const length = get('OTP_LENGTH') ? Number(get('OTP_LENGTH')) : 6;
  if (!Number.isInteger(length) || length < 6 || length > 10) e.push('OTP_LENGTH must be between 6 and 10 digits in production (default 6).');
  const failures = get('OTP_MAX_FAILURES_PER_DESTINATION_HOUR') ? Number(get('OTP_MAX_FAILURES_PER_DESTINATION_HOUR')) : 10;
  if (!Number.isInteger(failures) || failures < 3 || failures > 50) e.push('OTP_MAX_FAILURES_PER_DESTINATION_HOUR must be between 3 and 50 (default 10).');
  const ceilingHour = get('OTP_DESTINATION_FAILURE_CEILING_HOUR') ? Number(get('OTP_DESTINATION_FAILURE_CEILING_HOUR')) : 30;
  if (!Number.isInteger(ceilingHour) || ceilingHour < failures || ceilingHour > 200) e.push('OTP_DESTINATION_FAILURE_CEILING_HOUR must be at least OTP_MAX_FAILURES_PER_DESTINATION_HOUR and at most 200 (default 30).');
  const strictCooldown = get('OTP_STRICT_COOLDOWN_SEC') ? Number(get('OTP_STRICT_COOLDOWN_SEC')) : 900;
  if (!Number.isInteger(strictCooldown) || strictCooldown < 300 || strictCooldown > 3600) e.push('OTP_STRICT_COOLDOWN_SEC must be between 300 and 3600 seconds (default 900).');
  const cooldown = get('OTP_RESEND_COOLDOWN_SEC') ? Number(get('OTP_RESEND_COOLDOWN_SEC')) : 60;
  if (!Number.isInteger(cooldown) || cooldown < 30 || cooldown > 600) e.push('OTP_RESEND_COOLDOWN_SEC must be between 30 and 600 seconds (default 60).');
  if (get('SIGNUP_EMAIL_OTP') && !bool2(env.SIGNUP_EMAIL_OTP, true)) e.push('SIGNUP_EMAIL_OTP must not be turned off in production: a company owner must prove their e-mail address.');
  const sms = get('SMS_PROVIDER') || 'none';
  if (sms === 'log') e.push('SMS_PROVIDER=log is for development and tests only: it sends nothing. Use msg91 or twilio, or leave it unset (no SMS).');
  else if (sms === 'msg91') {
    if (!get('MSG91_AUTH_KEY') || PLACEHOLDER.test(get('MSG91_AUTH_KEY'))) e.push('MSG91_AUTH_KEY is required with SMS_PROVIDER=msg91.');
    if (!get('MSG91_OTP_TEMPLATE_ID')) e.push('MSG91_OTP_TEMPLATE_ID (the DLT-approved OTP template) is required with SMS_PROVIDER=msg91.');
  } else if (sms === 'twilio') {
    if (!/^AC[0-9a-fA-F]{32}$/.test(get('TWILIO_ACCOUNT_SID'))) e.push('TWILIO_ACCOUNT_SID must be an account SID (AC followed by 32 hex characters) with SMS_PROVIDER=twilio.');
    if (!get('TWILIO_AUTH_TOKEN') || PLACEHOLDER.test(get('TWILIO_AUTH_TOKEN'))) e.push('TWILIO_AUTH_TOKEN is required with SMS_PROVIDER=twilio.');
    if (!/^(\+[1-9]\d{7,14}|MG[0-9a-fA-F]{32})$/.test(get('TWILIO_FROM'))) e.push('TWILIO_FROM must be an E.164 number (+1…) or a messaging service SID (MG…) with SMS_PROVIDER=twilio.');
  } else if (sms !== 'none') e.push('SMS_PROVIDER must be none, msg91 or twilio in production.');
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
  if (config.isProduction) {
    const errors = productionConfigErrors(process.env);
    if (errors.length) throw new Error(`Refusing to start in production:\n - ${errors.join('\n - ')}`);
  }
}
