/**
 * One-time codes (docs/billing/DESIGN.md › OTP; contract: docs/billing/API-CONTRACT-AUTH.md).
 *
 *  - 6 digits from crypto.randomInt. Never stored, never logged: code_hash = HMAC-SHA256(k, "code:<challenge id>:<code>"),
 *    k derived from OTP_SECRET (or JWT_SECRET). Compared in constant time.
 *  - The client holds a challenge token (256 random bits; stored as its SHA-256), not the challenge id.
 *  - Expires after OTP_TTL_SEC (300). Works once. A new code for the same purpose and destination supersedes the older.
 *    After OTP_MAX_ATTEMPTS (5) wrong codes the challenge is locked; asking again before OTP_RESEND_COOLDOWN_SEC (60) is 429.
 *  - Rate limits from database counts over the last hour: per destination, per account, per device id, per network address
 *    (plus express-rate-limit on the routes).
 *  - No account enumeration: for an unknown account the caller issues a DECOY challenge — the same rows, limits and answer;
 *    its code is never sent and never matches.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import { config } from '../config.js';
import { asSystem, one, q, tx, type Queryable } from '../db/pool.js';
import { HttpError, badRequest } from './errors.js';
import { logger } from './logger.js';
import { encryptField, decryptField } from './field-crypto.js';
import { queueEmail, type EmailTemplate } from './email/index.js';
import { sendSms, SmsUnavailableError } from './sms/index.js';
import { maskEmail, maskPhone } from './sms/phone.js';

export type OtpPurpose = 'SIGNUP' | 'EMAIL_VERIFY' | 'PHONE_VERIFY' | 'LOGIN' | 'PASSWORD_RESET' | 'SENSITIVE_CHANGE';
export type OtpChannel = 'EMAIL' | 'SMS';
/** Digits per code (OTP_LENGTH, default 6; 4–10). */
const otpLength = () => Math.min(10, Math.max(4, config.otp.length || 6));

export interface ChallengeView {
  challengeToken: string;
  channel: OtpChannel;
  destination: string;
  expiresAt: string;
  resendAfter: string;
  codeLength: number;
}

// ── keys and hashes ──
const key = () => crypto.createHmac('sha256', config.otp.secret || config.jwtSecret).update('timesync:otp:v1').digest();
const hmac = (v: string) => crypto.createHmac('sha256', key()).update(v).digest('hex');
const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

/** Normalised destination: e-mail lower-cased, phone already E.164. */
export const normalizeDestination = (channel: OtpChannel, to: string) => (channel === 'EMAIL' ? to.trim().toLowerCase() : to.trim());
export const destinationHash = (channel: OtpChannel, to: string) => hmac(`dest:${channel}:${normalizeDestination(channel, to)}`);
const codeHash = (id: string, code: string) => hmac(`code:${id}:${code}`);
const BOX_CONTEXT = (id: string) => `otp_destination:${id}`;

const mask = (channel: OtpChannel, to: string) => (channel === 'EMAIL' ? maskEmail(to) : maskPhone(to));

/** Codes delivered while tests run, so tests can enter them. Only ever filled when NODE_ENV=test. */
export const otpTestOutbox: Array<{ challengeId: string; purpose: OtpPurpose; channel: OtpChannel; to: string; code: string }> = [];

/** The device id a request names: the mobile app's install id (body `deviceId`) or header `x-device-id`. */
export function deviceIdOf(req: Request | undefined): string | null {
  const v = (req?.body as any)?.deviceId ?? req?.headers?.['x-device-id'];
  return typeof v === 'string' && v.length >= 8 && v.length <= 128 ? v : null;
}

const tooManyFailures = () => new HttpError(429, 'OTP_TOO_MANY_FAILURES', 'Too many wrong codes for this address or number. Try again in an hour.');
const rateLimited = () => new HttpError(429, 'RATE_LIMITED', 'Too many codes were requested. Try again later.');

export interface IssueOtpInput {
  purpose: OtpPurpose;
  channel: OtpChannel;
  /** E-mail address or E.164 number. */
  to: string;
  userId: string | null;
  /** An unknown account: same answer and limits, nothing is sent and no code matches. */
  decoy?: boolean;
  /** Non-secret details the next step needs. */
  context?: Record<string, unknown>;
  req?: Request;
  /** Refuse a new code before the previous one's resend time (default true; sign-in skips it: the password is the gate). */
  cooldown?: boolean;
  /**
   * Public flows: deliver after answering, so the answer's timing does not depend on the account (tests still wait).
   * Signed-in flows: wait, so a missing SMS provider answers 503.
   */
  background?: boolean;
  /** For the message: the person's name. */
  fullName?: string | null;
  /** Runs inside the issuing transaction with the new challenge id (e.g. records a pending e-mail change). */
  onIssued?: (challengeId: string, db: Queryable) => Promise<void>;
}

/** Issues a code (after the rate limits and cooldown), supersedes older ones, delivers it, and returns the challenge. */
export async function issueOtp(input: IssueOtpInput): Promise<ChallengeView> {
  const to = normalizeDestination(input.channel, input.to);
  const destHash = destinationHash(input.channel, to);
  const ip = input.req?.ip ?? null;
  const deviceId = deviceIdOf(input.req);
  const id = crypto.randomUUID();
  const length = otpLength();
  const code = String(crypto.randomInt(0, 10 ** length)).padStart(length, '0');
  const ticket = crypto.randomBytes(32).toString('base64url');
  const o = config.otp;

  const row = await asSystem(() =>
    tx(async (db) => {
      // One issuer at a time per destination, so two simultaneous requests cannot both pass the limits.
      await q('SELECT pg_advisory_xact_lock(hashtextextended($1, 50))', [destHash], db);
      // Sign-in codes (after a correct password) have their own per-account budget and are left out of the other counts,
      // so signing in a few times does not use up the codes for a reset or a change, nor an office's shared address.
      const counts = await one(
        `SELECT count(*) FILTER (WHERE destination_hash = $1 AND purpose <> 'LOGIN')::int AS dest,
                count(*) FILTER (WHERE $2::uuid IS NOT NULL AND user_id = $2::uuid AND purpose <> 'LOGIN')::int AS account,
                count(*) FILTER (WHERE $2::uuid IS NOT NULL AND user_id = $2::uuid AND purpose = 'LOGIN')::int AS login_account,
                count(*) FILTER (WHERE $3::text IS NOT NULL AND device_id = $3 AND purpose <> 'LOGIN')::int AS device,
                count(*) FILTER (WHERE $4::text IS NOT NULL AND ip = $4 AND purpose <> 'LOGIN')::int AS ip,
                COALESCE(sum(attempts) FILTER (WHERE destination_hash = $1 AND purpose = $5
                  AND (ip IS NOT DISTINCT FROM $4 OR ($3::text IS NOT NULL AND device_id = $3))), 0)::int AS source_failures,
                COALESCE(sum(attempts) FILTER (WHERE destination_hash = $1 AND purpose = $5), 0)::int AS failures,
                extract(epoch FROM now() - max(created_at) FILTER (WHERE destination_hash = $1 AND purpose = $5))::float AS since_last
         FROM otp_challenges
         WHERE created_at > now() - interval '1 hour'
           AND (destination_hash = $1 OR user_id = $2::uuid OR device_id = $3 OR ip = $4)`,
        [destHash, input.userId, deviceId, ip, input.purpose],
        db,
      );
      // Wrong codes from THIS network address or device for this address/number: only this source is refused, so whoever
      // guesses cannot lock the owner out (the owner asks from elsewhere). See OTP_AUTHENTICATION_REPORT.md › trade-offs.
      if (counts.source_failures >= o.maxFailuresPerDestinationHour) throw tooManyFailures();
      if (input.purpose === 'LOGIN') {
        if (counts.login_account >= o.loginPerAccountHour) throw rateLimited();
      } else if (counts.dest >= o.perDestinationHour || counts.account >= o.perAccountHour || counts.device >= o.perDeviceHour || counts.ip >= o.perIpHour) throw rateLimited();
      // Many wrong codes from many sources: strict mode, one code per strictCooldownSec for everyone, never a hard block.
      const strict = counts.failures >= o.destinationFailureCeilingHour;
      if (strict && counts.since_last !== null && counts.since_last < o.strictCooldownSec) {
        throw new HttpError(429, 'OTP_RESEND_COOLDOWN', 'A code was sent a moment ago. Wait before asking for another.', { retryAfterSec: Math.max(1, Math.ceil(o.strictCooldownSec - counts.since_last)) });
      }
      if (input.cooldown !== false) {
        const open = await one(
          `SELECT ceil(extract(epoch FROM resend_after - now()))::int AS wait FROM otp_challenges
           WHERE purpose = $1 AND destination_hash = $2 AND consumed_at IS NULL AND superseded_at IS NULL AND resend_after > now()
           ORDER BY created_at DESC LIMIT 1`,
          [input.purpose, destHash],
          db,
        );
        if (open) throw new HttpError(429, 'OTP_RESEND_COOLDOWN', 'A code was sent a moment ago. Wait before asking for another.', { retryAfterSec: Math.max(1, open.wait) });
      }
      await q(
        `UPDATE otp_challenges SET superseded_at = now() WHERE purpose = $1 AND destination_hash = $2 AND consumed_at IS NULL AND superseded_at IS NULL`,
        [input.purpose, destHash],
        db,
      );
      const r = await one(
        `INSERT INTO otp_challenges (id, purpose, channel, destination_hash, user_id, ticket_hash, code_hash, destination_box, expires_at, max_attempts, resend_after, decoy, context, ip, device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9), $10, now() + make_interval(secs => $11), $12, $13, $14, $15)
         RETURNING expires_at, resend_after`,
        [id, input.purpose, input.channel, destHash, input.userId, sha256(ticket), codeHash(id, code), encryptField(to, BOX_CONTEXT(id)), o.ttlSec, o.maxAttempts, strict ? Math.max(o.strictCooldownSec, o.resendCooldownSec) : o.resendCooldownSec, !!input.decoy, JSON.stringify(input.context ?? {}), ip, deviceId],
        db,
      );
      if (input.onIssued) await input.onIssued(id, db);
      return r!;
    }),
  );

  if (!input.decoy) {
    const send = deliver({ id, purpose: input.purpose, channel: input.channel, to, code, fullName: input.fullName ?? null });
    if (input.background && !config.isTest) send.catch((err) => logger.error({ err: (err as Error).message, purpose: input.purpose, channel: input.channel }, 'one-time code could not be delivered'));
    else await send;
  }
  return { challengeToken: ticket, channel: input.channel, destination: mask(input.channel, to), expiresAt: new Date(row.expires_at).toISOString(), resendAfter: new Date(row.resend_after).toISOString(), codeLength: length };
}

const PURPOSE_TEXT: Record<OtpPurpose, string> = {
  SIGNUP: 'to confirm your e-mail address and create your company on TimeSync',
  EMAIL_VERIFY: 'to verify your e-mail address',
  PHONE_VERIFY: 'to verify your mobile number',
  LOGIN: 'to finish signing in',
  PASSWORD_RESET: 'to reset your password',
  SENSITIVE_CHANGE: 'to confirm the change to your account',
};

async function deliver(m: { id: string; purpose: OtpPurpose; channel: OtpChannel; to: string; code: string; fullName: string | null }) {
  const minutes = Math.round(config.otp.ttlSec / 60);
  if (config.isTest) otpTestOutbox.push({ challengeId: m.id, purpose: m.purpose, channel: m.channel, to: m.to, code: m.code });
  if (m.channel === 'SMS') {
    await sendSms({ to: m.to, template: 'otp', data: { code: m.code, expiresInMinutes: minutes, purpose: m.purpose } });
    return;
  }
  const template: EmailTemplate = m.purpose === 'SENSITIVE_CHANGE' ? 'email_change_verify' : 'otp';
  const hello = m.fullName ? `Hello ${m.fullName},\n\n` : 'Hello,\n\n';
  await queueEmail({
    template,
    to: m.to,
    category: 'auth',
    dedupeKey: `otp:${m.id}`,
    data: {
      subject: `${m.code} is your TimeSync code`,
      text: `${hello}Your TimeSync code ${PURPOSE_TEXT[m.purpose]} is:\n\n    ${m.code}\n\nIt works once and expires in ${minutes} minutes. Never share it: TimeSync staff will never ask for it.\nIf you did not ask for it, ignore this e-mail.\n`,
      code: m.code,
      purpose: m.purpose,
      expiresInMinutes: minutes,
      fullName: m.fullName,
      recipientName: m.fullName,
      ...(template === 'email_change_verify' ? { newEmail: m.to } : {}),
    },
  });
}

export interface ChallengeRow {
  id: string;
  purpose: OtpPurpose;
  channel: OtpChannel;
  user_id: string | null;
  destination_hash: string;
  context: Record<string, any>;
  decoy: boolean;
}

/**
 * Checks a code against the challenge behind `challengeToken`, once. On success `apply` runs in the same transaction
 * as marking the code used (owner login, under a row lock), so two simultaneous uses cannot both succeed and a failing
 * `apply` (an HttpError) leaves the code unused. A wrong code is counted even though the call fails.
 */
export async function verifyOtp<T>(challengeToken: string, code: string, purposes: OtpPurpose[], apply: (row: ChallengeRow, db: Queryable) => Promise<T>): Promise<T> {
  const outcome = await asSystem(() =>
    tx(async (db) => {
      const row = await one(
        `SELECT id, purpose, channel, user_id, destination_hash, code_hash, context, decoy, attempts, max_attempts, ip, device_id,
                consumed_at, superseded_at, expires_at <= now() AS expired
         FROM otp_challenges WHERE ticket_hash = $1 FOR UPDATE`,
        [sha256(String(challengeToken))],
        db,
      );
      if (!row || !purposes.includes(row.purpose) || row.consumed_at || row.superseded_at) return { error: 'INVALID' as const };
      if (row.expired) return { error: 'EXPIRED' as const };
      if (row.attempts >= row.max_attempts) return { error: 'LOCKED' as const };
      // Wrong codes for this destination and purpose over the last hour from the source that asked for this code (its
      // network address or device), across resent codes: a resend never gives a fresh guess budget. Only the holder of a
      // challenge token can try codes on it, so a challenge's attempts belong to whoever asked for it; someone else's
      // guesses therefore never count against the owner's own code. Decoys count the same way.
      const budget = config.otp.maxFailuresPerDestinationHour;
      const prior = await one(
        `SELECT COALESCE(sum(attempts), 0)::int AS n FROM otp_challenges
         WHERE destination_hash = $1 AND purpose = $2 AND created_at > now() - interval '1 hour'
           AND (ip IS NOT DISTINCT FROM $3 OR ($4::text IS NOT NULL AND device_id = $4))`,
        [row.destination_hash, row.purpose, row.ip, row.device_id],
        db,
      );
      if (prior.n >= budget) return { error: 'DESTINATION_LOCKED' as const };
      const given = Buffer.from(codeHash(row.id, String(code)), 'hex');
      const match = crypto.timingSafeEqual(given, Buffer.from(row.code_hash, 'hex')) && /^\d{4,10}$/.test(String(code)) && !row.decoy;
      if (!match) {
        const r = await one('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1 RETURNING max_attempts - attempts AS left', [row.id], db);
        return { error: 'WRONG' as const, attemptsLeft: Math.max(0, Math.min(r.left as number, budget - prior.n - 1)) };
      }
      await q('UPDATE otp_challenges SET consumed_at = now() WHERE id = $1', [row.id], db);
      return { value: await apply(row as ChallengeRow, db) };
    }),
  );
  if ('value' in outcome) return outcome.value as T;
  if (outcome.error === 'EXPIRED') throw badRequest('OTP_EXPIRED', 'This code has expired. Ask for a new one.');
  if (outcome.error === 'DESTINATION_LOCKED') throw tooManyFailures();
  if (outcome.error === 'LOCKED') throw badRequest('OTP_LOCKED', 'Too many wrong codes. Ask for a new one.');
  if (outcome.error === 'WRONG') throw badRequest('OTP_INVALID', 'That code is not right.', { attemptsLeft: outcome.attemptsLeft });
  throw badRequest('OTP_INVALID', 'This code is no longer valid. Ask for a new one.');
}

/**
 * "Resend code": a new challenge (new token, new code) for the same purpose, destination and account; the old one stops
 * working. Refused before its resend time. A decoy stays a decoy. Unknown or used tokens: OTP_INVALID.
 */
export async function resendOtp(challengeToken: string, req?: Request): Promise<ChallengeView> {
  const row = await asSystem(() => one(`SELECT * FROM otp_challenges WHERE ticket_hash = $1`, [sha256(String(challengeToken))]));
  if (!row || row.consumed_at) throw badRequest('OTP_INVALID', 'This code is no longer valid. Start again.');
  const to = decryptField(row.destination_box, BOX_CONTEXT(row.id));
  const fullName = row.user_id ? (await asSystem(() => one('SELECT full_name FROM users WHERE id = $1', [row.user_id])))?.full_name ?? null : null;
  return issueOtp({
    purpose: row.purpose,
    channel: row.channel,
    to,
    userId: row.user_id,
    decoy: row.decoy,
    context: row.context,
    req,
    cooldown: true,
    background: true,
    fullName,
    // A pending e-mail or mobile change follows its new code.
    onIssued: async (id, db) => {
      await q('UPDATE account_contact_changes SET challenge_id = $2, expires_at = now() + make_interval(secs => $3) WHERE challenge_id = $1 AND completed_at IS NULL AND cancelled_at IS NULL', [row.id, id, config.otp.ttlSec], db);
    },
  });
}

/** Thrown by signed-in phone flows when no SMS provider is configured. */
export const smsUnavailable = () => new HttpError(503, 'SMS_UNAVAILABLE', 'Text messages are not set up on this server.');
export { SmsUnavailableError };
