/**
 * Runs before the API's own config.ts reads the environment (it is the entry's first import, and esbuild keeps
 * import order). Nothing here holds a value: they all come from the Vercel project's environment variables.
 */

// The Neon integration owns DATABASE_URL (and points it at the pooled address, which the API must not use:
// docs/COMPANY-ISOLATION.md). The API's own logins are kept under GA_* names and mapped here.
if (process.env.GA_DATABASE_URL) process.env.DATABASE_URL = process.env.GA_DATABASE_URL;
if (process.env.GA_APP_DATABASE_URL) process.env.APP_DATABASE_URL = process.env.GA_APP_DATABASE_URL;

// Always production on Vercel: the production refusals (config.ts productionConfigErrors, db/pool.ts
// databaseRoleProblems) apply, the API map (/api/v1/openapi.json, /api/docs) is not served, cookies are Secure.
// A Vercel project setting cannot switch this off; a demo that needs development mode runs elsewhere.
process.env.NODE_ENV = 'production';

// There is no .env on Vercel; never read one from wherever the bundle happens to sit.
process.env.GEOATTEND_ENV_FILE = '/nonexistent/.env';

if (process.env.VERCEL) {
  // Vercel's edge replaces any client-sent X-Forwarded-For with the one address it saw (docs: "we overwrite the
  // X-Forwarded-For header and do not forward external IPs"), so exactly one proxy is trusted: req.ip, and every
  // rate limit keyed on it, is the real client address. Set TRUST_PROXY=1 in the project anyway (config:check).
  process.env.TRUST_PROXY ||= '1';
  // A Vercel function refuses request bodies over 4.5 MB before the API sees them; offer phones a limit that fits.
  process.env.MAX_PHOTO_BYTES ||= String(4 * 1024 * 1024);
  // No backup folder exists on Vercel; Neon's point-in-time restore is the backup. Without this, the hourly
  // backup check (production default 26 h) would fail and raise a critical alert every hour.
  process.env.BACKUP_MAX_AGE_HOURS ||= '0';
}

export {};
