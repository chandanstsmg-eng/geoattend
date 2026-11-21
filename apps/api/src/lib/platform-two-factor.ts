/**
 * Second factor for platform administrators (migration 035): an authenticator app code (TOTP, lib/totp.ts),
 * with one-time recovery codes for a lost phone.
 *
 *  - The secret is stored only encrypted (AES-256-GCM, key derived from JWT_SECRET for this purpose alone).
 *    Changing JWT_SECRET therefore makes every enrolled authenticator useless: recovery codes still work, and
 *    `npm run platform:admin -- reset-2fa <email>` clears the factor so it can be set up again.
 *  - Recovery codes (10, each 50 random bits) are shown once and stored only as SHA-256 hashes; each works once.
 *  - Signing in with a second factor is two steps. A correct password gives a short-lived single-use ticket
 *    (a "challenge", stored as a hash), not a session; the session starts only once the code is right.
 *    Wrong codes count towards the same lock as wrong passwords (5 in a row lock the account for 15 minutes),
 *    a ticket allows at most CHALLENGE_MAX_ATTEMPTS codes, and the route is rate-limited per address.
 *  - A code is accepted once: the step of the last accepted code is kept, and that code or an older one is refused.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import qrcode from 'qrcode-generator';
import { config } from '../config.js';
import { asSystem, one, q, tx, type Queryable } from '../db/pool.js';
import { base32Encode, newTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

export const CHALLENGE_MINUTES = 5;
export const CHALLENGE_MAX_ATTEMPTS = 5;
export const RECOVERY_CODE_COUNT = 10;
const ISSUER = 'GeoAttend Platform';

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const boxKey = () => crypto.createHmac('sha256', config.jwtSecret).update('geoattend:platform-totp-secret').digest();

function seal(secret: Buffer) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', boxKey(), iv);
  const body = Buffer.concat([c.update(secret), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}
function open(box: string): Buffer | null {
  try {
    const [iv, tag, body] = box.split('.').map((p) => Buffer.from(p, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', boxKey(), iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(body!), d.final()]);
  } catch {
    return null;
  }
}

/** Recovery codes look like `K7QF2-MX9DA`: base32 without look-alike confusion mattering, case and dashes ignored. */
const normalizeRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z2-7]/g, '');
const newRecoveryCode = () => {
  const raw = base32Encode(crypto.randomBytes(7)).slice(0, 10);
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
};

export async function twoFactorStatus(adminId: string, db?: Queryable) {
  const r = await asSystem(() =>
    one(
      `SELECT a.totp_enabled_at, (SELECT count(*)::int FROM platform_admin_recovery_codes c WHERE c.admin_id = a.id AND c.used_at IS NULL) AS recovery_left
       FROM platform_admins a WHERE a.id = $1`,
      [adminId],
      db,
    ),
  );
  return { enabled: !!r?.totp_enabled_at, enabledAt: r?.totp_enabled_at ?? null, recoveryCodesLeft: r?.totp_enabled_at ? r.recovery_left : 0 };
}

/** Starts setting up (or replacing) an authenticator: a new pending secret, shown once as a QR code and as text. */
export async function beginEnrolment(admin: { id: string; email: string }) {
  const secret = newTotpSecret();
  await asSystem(() => q('UPDATE platform_admins SET totp_pending_box = $2, totp_pending_at = now() WHERE id = $1', [admin.id, seal(secret)]));
  const url = otpauthUrl({ secret, account: admin.email, issuer: ISSUER });
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return { secret: base32Encode(secret).replace(/(.{4})/g, '$1 ').trim(), otpauthUrl: url, qrSvg: qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true }) };
}

/** A pending secret older than this must be started again. */
const PENDING_MINUTES = 30;

/**
 * Confirms a pending secret with a code from it. Turns the second factor on (or replaces the authenticator)
 * and issues a fresh set of recovery codes, returned once. Null when the code is wrong or nothing is pending.
 *
 * Replacing an authenticator that is on needs the current one (or a recovery code) at /two-factor/setup, so a
 * pending secret started before the factor was last turned on was never confirmed that way, and is refused.
 */
export async function confirmEnrolment(adminId: string, code: string): Promise<string[] | null> {
  return asSystem(() =>
    tx(async (db) => {
      const a = await one('SELECT totp_pending_box, totp_pending_at, totp_enabled_at FROM platform_admins WHERE id = $1 FOR UPDATE', [adminId], db);
      if (!a?.totp_pending_box || Date.now() - new Date(a.totp_pending_at).getTime() > PENDING_MINUTES * 60_000) return null;
      if (a.totp_enabled_at && new Date(a.totp_pending_at) <= new Date(a.totp_enabled_at)) return null;
      const secret = open(a.totp_pending_box);
      const step = secret ? verifyTotp(secret, code) : null;
      if (step === null) return null;
      await q(
        `UPDATE platform_admins SET totp_secret_box = totp_pending_box, totp_enabled_at = now(), totp_last_step = $2, totp_pending_box = NULL, totp_pending_at = NULL, updated_at = now() WHERE id = $1`,
        [adminId, step],
        db,
      );
      return replaceRecoveryCodes(adminId, db);
    }),
  );
}

async function replaceRecoveryCodes(adminId: string, db: Queryable) {
  await q('DELETE FROM platform_admin_recovery_codes WHERE admin_id = $1', [adminId], db);
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  for (const c of codes) await q('INSERT INTO platform_admin_recovery_codes (admin_id, code_hash) VALUES ($1, $2)', [adminId, sha256(normalizeRecovery(c))], db);
  return codes;
}

export const regenerateRecoveryCodes = (adminId: string) => asSystem(() => tx((db) => replaceRecoveryCodes(adminId, db)));

export async function disableTwoFactor(adminId: string, db?: Queryable) {
  await asSystem(async () => {
    await q(`UPDATE platform_admins SET totp_secret_box = NULL, totp_enabled_at = NULL, totp_last_step = NULL, totp_pending_box = NULL, totp_pending_at = NULL, updated_at = now() WHERE id = $1`, [adminId], db);
    await q('DELETE FROM platform_admin_recovery_codes WHERE admin_id = $1', [adminId], db);
    await q('UPDATE platform_login_challenges SET used_at = now() WHERE admin_id = $1 AND used_at IS NULL', [adminId], db);
  });
}

/**
 * Checks a code from the authenticator, or a recovery code, for an administrator with the second factor on.
 * An accepted authenticator code is remembered (never accepted again); an accepted recovery code is used up.
 */
export async function checkSecondFactor(adminId: string, input: { code?: string; recoveryCode?: string }, db: Queryable): Promise<'CODE' | 'RECOVERY' | null> {
  const a = await one('SELECT totp_secret_box, totp_last_step FROM platform_admins WHERE id = $1 FOR UPDATE', [adminId], db);
  if (!a?.totp_secret_box) return null;
  if (input.code) {
    const secret = open(a.totp_secret_box);
    const step = secret ? verifyTotp(secret, input.code, { lastStep: a.totp_last_step === null ? null : Number(a.totp_last_step) }) : null;
    if (step === null) return null;
    await q('UPDATE platform_admins SET totp_last_step = $2 WHERE id = $1', [adminId, step], db);
    return 'CODE';
  }
  if (input.recoveryCode) {
    const used = await one(
      `UPDATE platform_admin_recovery_codes SET used_at = now() WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
      [adminId, sha256(normalizeRecovery(input.recoveryCode))],
      db,
    );
    return used ? 'RECOVERY' : null;
  }
  return null;
}

/** After a correct password: a single-use ticket for the code step. Returns the raw ticket once. */
export async function issueChallenge(adminId: string, req: Request) {
  const token = crypto.randomBytes(32).toString('base64url');
  await asSystem(() =>
    q(
      `INSERT INTO platform_login_challenges (admin_id, token_hash, expires_at, ip, user_agent) VALUES ($1, $2, now() + make_interval(mins => $3), $4, $5)`,
      [adminId, sha256(token), CHALLENGE_MINUTES, req.ip ?? null, req.headers['user-agent']?.slice(0, 300) ?? null],
    ),
  );
  return { token, expiresInSeconds: CHALLENGE_MINUTES * 60 };
}

/** The open challenge behind `raw`, locked for the rest of the transaction, or null. */
export async function lockChallenge(raw: string, db: Queryable) {
  return one(
    `SELECT c.*, a.is_active, a.locked_until FROM platform_login_challenges c JOIN platform_admins a ON a.id = c.admin_id
     WHERE c.token_hash = $1 AND c.used_at IS NULL AND c.expires_at > now() AND c.attempts < $2 FOR UPDATE OF c`,
    [sha256(raw), CHALLENGE_MAX_ATTEMPTS],
    db,
  );
}
