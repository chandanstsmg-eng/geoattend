/**
 * Platform super administrators: the people who run GeoAttend itself (create and suspend companies, manage
 * editions and subscriptions). They are not members of any company and sign in separately:
 *  - their own table (platform_admins), so no company owner can be promoted into one and none can see them;
 *  - access tokens signed with a key derived for the platform alone, and a different audience, so a company
 *    token is never accepted here and a platform token is never accepted by company routes;
 *  - their own cookies, scoped to /api/v1/platform, with their own CSRF token;
 *  - short sessions: refresh tokens rotate on use, re-use of a rotated one ends the sign-in, and every sign-in
 *    ends PLATFORM_SESSION_MAX_HOURS after it started, however active.
 * Platform work spans companies, so its routes run on the owner database login (asSystem); see
 * docs/COMPANY-ISOLATION.md.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';
import { asSystem, one, q, tx, type Queryable } from '../db/pool.js';
import { HttpError, unauthorized } from './errors.js';
import { getPlatformSettings } from './company.js';

export interface PlatformAdmin {
  id: string;
  email: string;
  fullName: string;
  mustChangePassword: boolean;
  via: 'cookie' | 'bearer';
}

export const PLATFORM_ACCESS_COOKIE = 'ga_pat';
export const PLATFORM_REFRESH_COOKIE = 'ga_prt';
export const PLATFORM_CSRF_COOKIE = 'ga_pcsrf';
export const PLATFORM_ACCESS_TTL_SEC = 10 * 60;
/** A refresh token unused this long expires (the dashboard was left alone). */
export const PLATFORM_IDLE_HOURS = 2;
/** No platform sign-in lasts longer than this. */
export const PLATFORM_SESSION_MAX_HOURS = 12;
const AUDIENCE = 'geoattend-platform';

const key = () => crypto.createHmac('sha256', config.jwtSecret).update('geoattend:platform-access-token').digest();
const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/**
 * An access token names the sign-in (session family) it belongs to (`sid`), and requirePlatform checks on each
 * request that this sign-in is still alive. So a sign-out, a password change, or turning the second factor on,
 * off or onto a new phone (each ends every sign-in) also stops the access tokens already handed out, at once
 * rather than up to PLATFORM_ACCESS_TTL_SEC later.
 */
export async function signPlatformAccessToken(adminId: string, familyId: string) {
  return new SignJWT({ typ: 'platform', sid: familyId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(adminId)
    .setIssuedAt()
    .setIssuer('geoattend')
    .setAudience(AUDIENCE)
    .setExpirationTime(`${PLATFORM_ACCESS_TTL_SEC}s`)
    .sign(key());
}

/** Starts a platform sign-in: a refresh token (a new session family) and an access token bound to it. */
export async function issuePlatformSession(adminId: string, req: Request) {
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  const row = await asSystem(() =>
    one(
      `INSERT INTO platform_sessions (admin_id, token_hash, family_id, expires_at, family_expires_at, ip, user_agent)
       VALUES ($1, $2, gen_random_uuid(), LEAST(now() + make_interval(hours => $3), now() + make_interval(hours => $4)), now() + make_interval(hours => $4), $5, $6)
       RETURNING family_id`,
      [adminId, sha256(refreshToken), PLATFORM_IDLE_HOURS, PLATFORM_SESSION_MAX_HOURS, req.ip ?? null, req.headers['user-agent']?.slice(0, 300) ?? null],
    ),
  );
  return { refreshToken, accessToken: await signPlatformAccessToken(adminId, row.family_id as string) };
}

/** A rotated token presented again this soon is a second tab (or a retry after a lost answer), not theft. Same as company sign-ins (lib/auth.ts). */
export const PLATFORM_REFRESH_GRACE_MS = 60_000;
/** How long a lost refresh answer can be asked for again with the same request id: no longer than the idle limit. */
const REDELIVERY_MS = PLATFORM_IDLE_HOURS * 3600_000;

/**
 * Re-delivery after a lost answer (the fix migration 030 made for company sign-ins; migration 035 here): a client may
 * send a one-time request id with a refresh and repeat it only when retrying that same refresh. The new token is kept
 * encrypted with a key derived from the OLD raw token and that id, so a copy of the database cannot open it.
 */
const boxKey = (oldToken: string, requestId: string) => crypto.createHash('sha256').update(`geoattend:platform-refresh-redelivery:${oldToken}:${requestId}`).digest();
function sealSuccessor(fresh: string, oldToken: string, requestId: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', boxKey(oldToken, requestId), iv);
  const body = Buffer.concat([c.update(fresh, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}
function openSuccessor(box: string, oldToken: string, requestId: string): string | null {
  try {
    const [iv, tag, body] = box.split('.').map((p) => Buffer.from(p, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', boxKey(oldToken, requestId), iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(body!), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Rotates a platform refresh token under a row lock. A rotated token presented again ends that whole sign-in,
 * except within PLATFORM_REFRESH_GRACE_MS while the sign-in is still alive: two console tabs that refresh at the
 * same instant both send the same cookie, and the second must not be taken for a stolen token. The second gets
 * a token of its own in the same sign-in (same absolute end); the browser keeps whichever cookie arrives last,
 * and the other token simply idles out.
 */
export async function rotatePlatformSession(token: string, requestId?: string) {
  const out = await asSystem(() =>
    tx(async (db) => {
      const row = await one(
        `SELECT s.*, a.is_active FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id WHERE s.token_hash = $1 FOR UPDATE OF s`,
        [sha256(token)],
        db,
      );
      if (!row) return null;
      const ended = !row.is_active || new Date(row.family_expires_at) <= new Date();
      // The same refresh repeated (same old token, same request id) while its new token is unused: the same answer again.
      if (!ended && row.revoked_at && row.replaced_by && requestId && row.successor_box && row.rotation_key_hash === sha256(requestId) && Date.now() - new Date(row.revoked_at).getTime() < REDELIVERY_MS) {
        const next = await one('SELECT token_hash, revoked_at, expires_at FROM platform_sessions WHERE id = $1 FOR UPDATE', [row.replaced_by], db);
        const same = next && !next.revoked_at && new Date(next.expires_at) > new Date() ? openSuccessor(row.successor_box, token, requestId) : null;
        if (same && sha256(same) === next.token_hash) return { adminId: row.admin_id as string, familyId: row.family_id as string, refreshToken: same, used: null };
      }
      if (row.revoked_at) {
        // Only while the sign-in is alive: after a sign-out or a password change the newer token is revoked too,
        // and the old one must not bring the sign-in back.
        const alive = row.replaced_by ? await one('SELECT 1 FROM platform_sessions WHERE id = $1 AND revoked_at IS NULL', [row.replaced_by], db) : null;
        if (!(alive && Date.now() - new Date(row.revoked_at).getTime() < PLATFORM_REFRESH_GRACE_MS)) {
          await q('UPDATE platform_sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [row.family_id], db);
          if (row.replaced_by) await q(`INSERT INTO platform_audit_logs (admin_id, action, target_type, target_id) VALUES ($1, 'platform.auth.refresh_reuse', 'platform_admin', $2)`, [row.admin_id, row.admin_id], db);
          return null;
        }
      } else if (new Date(row.expires_at) <= new Date()) return null;
      if (ended) return null;
      const fresh = crypto.randomBytes(32).toString('base64url');
      const next = await one(
        `INSERT INTO platform_sessions (admin_id, token_hash, family_id, expires_at, family_expires_at, ip, user_agent)
         VALUES ($1, $2, $3, LEAST(now() + make_interval(hours => $4), $5::timestamptz), $5, $6, $7) RETURNING id`,
        [row.admin_id, sha256(fresh), row.family_id, PLATFORM_IDLE_HOURS, row.family_expires_at, row.ip, row.user_agent],
        db,
      );
      if (!row.revoked_at) {
        await q('UPDATE platform_sessions SET revoked_at = now(), replaced_by = $2, rotation_key_hash = $3, successor_box = $4 WHERE id = $1', [row.id, next.id, requestId ? sha256(requestId) : null, requestId ? sealSuccessor(fresh, token, requestId) : null], db);
      }
      return { adminId: row.admin_id as string, familyId: row.family_id as string, refreshToken: fresh, used: row.id as string };
    }),
  );
  if (!out) throw unauthorized('Your platform session has ended. Please sign in again.');
  // This token is now in use, so the answer that delivered it is no longer needed. After the commit, as in lib/auth.ts.
  if (out.used) await asSystem(() => q('UPDATE platform_sessions SET successor_box = NULL WHERE replaced_by = $1 AND successor_box IS NOT NULL', [out.used])).catch(() => undefined);
  return { adminId: out.adminId, refreshToken: out.refreshToken, accessToken: await signPlatformAccessToken(out.adminId, out.familyId) };
}

export async function revokePlatformSession(token: string) {
  return asSystem(async () => {
    const row = await one('SELECT family_id, admin_id FROM platform_sessions WHERE token_hash = $1', [sha256(token)]);
    if (row) await q('UPDATE platform_sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [row.family_id]);
    return (row?.admin_id as string | undefined) ?? null;
  });
}

/**
 * Ends every sign-in of an administrator (password changed, second factor turned on, off or moved): their refresh
 * tokens, the access tokens bound to them (see signPlatformAccessToken), and any open second-step ticket, so a
 * password checked before the change cannot finish signing in after it.
 */
export const revokeAllPlatformSessions = (adminId: string) =>
  asSystem(async () => {
    await q('UPDATE platform_sessions SET revoked_at = now() WHERE admin_id = $1 AND revoked_at IS NULL', [adminId]);
    await q('UPDATE platform_login_challenges SET used_at = now() WHERE admin_id = $1 AND used_at IS NULL', [adminId]);
  });

const base = () => ({ httpOnly: true, secure: config.cookieSecure, sameSite: 'strict' as const });

export function setPlatformCookies(res: Response, accessToken: string, refreshToken: string) {
  res.cookie(PLATFORM_ACCESS_COOKIE, accessToken, { ...base(), path: '/api/v1/platform', maxAge: PLATFORM_ACCESS_TTL_SEC * 1000 });
  res.cookie(PLATFORM_REFRESH_COOKIE, refreshToken, { ...base(), path: '/api/v1/platform/auth', maxAge: PLATFORM_SESSION_MAX_HOURS * 3600_000 });
  const csrf = crypto.randomBytes(24).toString('base64url');
  res.cookie(PLATFORM_CSRF_COOKIE, csrf, { httpOnly: false, secure: config.cookieSecure, sameSite: 'strict', path: '/' });
  return csrf;
}

export function clearPlatformCookies(res: Response) {
  res.clearCookie(PLATFORM_ACCESS_COOKIE, { path: '/api/v1/platform' });
  res.clearCookie(PLATFORM_REFRESH_COOKIE, { path: '/api/v1/platform/auth' });
  res.clearCookie(PLATFORM_CSRF_COOKIE, { path: '/' });
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
/** On a temporary password, or before setting up a required second factor: sign-in and out, the session, the password and the second factor only. */
const allowedAuthOnly = (url: string) => url.startsWith('/api/v1/platform/auth/');

/** Guard for platform routes. Re-reads the administrator each time, so deactivation takes effect at once. */
export function requirePlatform() {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      let token: string | undefined;
      let via: PlatformAdmin['via'] = 'bearer';
      if (header?.startsWith('Bearer ')) token = header.slice(7);
      else if (req.cookies?.[PLATFORM_ACCESS_COOKIE]) {
        token = req.cookies[PLATFORM_ACCESS_COOKIE];
        via = 'cookie';
      }
      if (!token) throw unauthorized();
      let sub: string;
      let sid: string;
      try {
        const { payload } = await jwtVerify(token, key(), { issuer: 'geoattend', audience: AUDIENCE, algorithms: ['HS256'], requiredClaims: ['exp', 'sub'] });
        if (payload.typ !== 'platform' || typeof payload.sid !== 'string') throw new Error('not a platform token');
        sub = payload.sub as string;
        sid = payload.sid;
      } catch {
        throw new HttpError(401, 'TOKEN_EXPIRED', 'Access token expired or invalid');
      }
      // Same read as before plus one indexed lookup (platform_sessions_family_idx): is this token's sign-in still alive?
      const a = await asSystem(() =>
        one(
          `SELECT id, email, full_name, is_active, must_change_password, totp_enabled_at,
                  EXISTS (SELECT 1 FROM platform_sessions s WHERE s.family_id = $2::uuid AND s.admin_id = a.id AND s.revoked_at IS NULL AND s.family_expires_at > now()) AS live
           FROM platform_admins a WHERE id = $1`,
          [sub, sid],
        ),
      );
      if (!a || !a.is_active) throw unauthorized('Account is inactive');
      // Signed out, or every sign-in ended (password or second factor changed): the console refreshes, fails, and signs in again.
      if (!a.live) throw new HttpError(401, 'TOKEN_EXPIRED', 'Your platform session has ended. Please sign in again.');
      if (via === 'cookie' && !SAFE.has(req.method)) {
        const h = req.headers['x-csrf-token'];
        const c = req.cookies?.[PLATFORM_CSRF_COOKIE];
        if (!c || typeof h !== 'string' || h.length !== c.length || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(c))) throw new HttpError(403, 'CSRF_FAILED', 'Missing or invalid CSRF token');
      }
      if (a.must_change_password && !SAFE.has(req.method) && !allowedAuthOnly(req.originalUrl)) {
        throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password first.');
      }
      // A required second factor not set up yet: nothing else, not even reading companies, until it is.
      if (!a.totp_enabled_at && !allowedAuthOnly(req.originalUrl) && (await getPlatformSettings()).security.requireTwoFactor) {
        throw new HttpError(403, 'TWO_FACTOR_SETUP_REQUIRED', 'Set up two-step sign-in with an authenticator app to continue.');
      }
      (req as any).platformAdmin = { id: a.id, email: a.email, fullName: a.full_name, mustChangePassword: a.must_change_password, via } satisfies PlatformAdmin;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Appends to the platform audit log (append-only at the database level). Pass `db` to write inside that transaction. */
export async function platformAudit(e: { adminId: string | null; action: string; orgId?: string | null; targetType: string; targetId?: string | null; before?: unknown; after?: unknown; reason?: string | null; req?: Request }, db?: Queryable) {
  await asSystem(() =>
    q(
      `INSERT INTO platform_audit_logs (admin_id, action, org_id, target_type, target_id, before_data, after_data, reason, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        e.adminId,
        e.action,
        e.orgId ?? null,
        e.targetType,
        e.targetId ?? null,
        e.before === undefined ? null : JSON.stringify(e.before),
        e.after === undefined ? null : JSON.stringify(e.after),
        e.reason ?? null,
        e.req?.ip ?? null,
        e.req?.headers['user-agent']?.slice(0, 300) ?? null,
      ],
      db,
    ),
  );
}
