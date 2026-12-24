/**
 * Signed-in account management (phase 16; contract docs/billing/API-CONTRACT-AUTH.md): verified e-mail and mobile,
 * changing either with a code sent to the NEW address or number, and account deletion requests. Mounted on the auth
 * router (auth.routes.ts), so every path is under /api/v1/auth.
 *
 * Every change that adds or moves a way into the account asks for the current password first (held to the sign-in
 * lock), and the old address is told when the e-mail changes.
 */
import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { asSystem, one, q } from '../../db/pool.js';
import { config } from '../../config.js';
import { HttpError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ALL_ADMINS, route, type RouteDef } from '../../lib/http.js';
import { failedUnlessBusy, verifyPassword } from '../../lib/password.js';
import { audit } from '../../lib/audit.js';
import { revokeAccountTokens } from '../../lib/account-tokens.js';
import { ceiling } from '../../lib/rate-limits.js';
import { destinationHash, issueOtp, verifyOtp, type ChallengeView } from '../../lib/otp.js';
import { SmsSendError, SmsUnavailableError, smsAvailable } from '../../lib/sms/index.js';
import { normalizePhone } from '../../lib/sms/phone.js';
import type { AuthUser } from '../../lib/auth.js';
import { sendSecurityNotice } from './account-mail.js';

export const LOCK_AFTER = 8;
export const LOCK_MINUTES = 15;

const tooMany = { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } };
/** Per network address, on top of the database counts in lib/otp.ts. */
export const otpLimiters = {
  send: rateLimit({ windowMs: 15 * 60_000, limit: ceiling(20), standardHeaders: 'draft-8', legacyHeaders: false, message: tooMany }),
  verify: rateLimit({ windowMs: 15 * 60_000, limit: ceiling(30), standardHeaders: 'draft-8', legacyHeaders: false, message: tooMany }),
};

/**
 * The signed-in person's current password, held to the sign-in lock: wrong ones count toward it, and while locked the
 * password is not compared at all, so the answer is the same right or wrong.
 */
export async function assertCurrentPassword(user: Pick<AuthUser, 'id' | 'role' | 'orgId'>, password: string, req: Request, failedAction = 'auth.reauth_failed') {
  const u = await one('SELECT password_hash, locked_until FROM users WHERE id = $1', [user.id]);
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.');
  // failedUnlessBusy: a sign-in queue that is full (503 SIGN_IN_BUSY) is not a wrong password and must not count.
  if (!(await verifyPassword(password, u.password_hash).catch(failedUnlessBusy))) {
    const r = await one(
      `UPDATE users SET failed_login_count = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_login_count + 1 END,
         locked_until = CASE WHEN locked_until IS NULL AND failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) END
       WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING locked_until`,
      [user.id, LOCK_AFTER, LOCK_MINUTES],
    );
    await audit({ actor: user, action: r?.locked_until ? 'auth.locked' : failedAction, resourceType: 'user', resourceId: user.id, req });
    throw badRequest('WRONG_PASSWORD', 'Current password is incorrect.');
  }
}

/** SMS problems of signed-in flows as answers: no provider 503, provider failure 502. */
async function viaSms<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SmsUnavailableError) throw new HttpError(503, 'SMS_UNAVAILABLE', 'Text messages are not set up on this server.');
    if (err instanceof SmsSendError) throw new HttpError(502, 'SMS_FAILED', 'The text message could not be sent. Try again later.');
    throw err;
  }
}

const otpBody = z.object({ challengeToken: z.string().min(20).max(100), code: z.string().max(12) });
const invalid = () => badRequest('OTP_INVALID', 'This code is no longer valid. Ask for a new one.');

function deletionView(r: any) {
  return r ? { id: r.id, status: r.status, reason: r.reason, requestedAt: r.requested_at, resolvedAt: r.resolved_at, resolutionNote: r.resolution_note } : null;
}

/** Records the pending change for a new code (cancelling an older pending change of the same kind). */
const recordChange = (userId: string, kind: 'EMAIL' | 'PHONE', value: string) => async (challengeId: string, db: any) => {
  await q(`UPDATE account_contact_changes SET cancelled_at = now() WHERE user_id = $1 AND kind = $2 AND completed_at IS NULL AND cancelled_at IS NULL`, [userId, kind], db);
  await q(`INSERT INTO account_contact_changes (user_id, kind, new_value, challenge_id, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`, [userId, kind, value, challengeId, config.otp.ttlSec], db);
};

/** The pending change a code was sent for, locked; null when it was replaced, cancelled or is of another kind. */
const pendingChange = (challengeId: string, userId: string, kind: 'EMAIL' | 'PHONE', db: any) =>
  one(`SELECT * FROM account_contact_changes WHERE challenge_id = $1 AND user_id = $2 AND kind = $3 AND completed_at IS NULL AND cancelled_at IS NULL FOR UPDATE`, [challengeId, userId, kind], db);

export const accountRoutes: RouteDef<any, any, any>[] = [
  route({
    method: 'get',
    path: '/account',
    summary: 'Your sign-in e-mail and verified mobile, pending changes and deletion request',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user }) => {
      const u = await one('SELECT email, email_verified_at, phone, phone_verified_at FROM users WHERE id = $1', [user.id]);
      const pending = await q(
        `SELECT kind, new_value, expires_at FROM account_contact_changes WHERE user_id = $1 AND completed_at IS NULL AND cancelled_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
        [user.id],
      );
      const email = pending.find((p) => p.kind === 'EMAIL');
      const phone = pending.find((p) => p.kind === 'PHONE');
      const del = await one('SELECT * FROM account_deletion_requests WHERE user_id = $1 ORDER BY requested_at DESC LIMIT 1', [user.id]);
      return {
        email: u.email,
        emailVerifiedAt: u.email_verified_at,
        phone: u.phone,
        phoneVerifiedAt: u.phone_verified_at,
        pendingEmailChange: email ? { newEmail: email.new_value, expiresAt: email.expires_at } : null,
        pendingPhoneChange: phone ? { phone: phone.new_value, expiresAt: phone.expires_at } : null,
        deletionRequest: deletionView(del),
        smsAvailable: smsAvailable(),
      };
    },
  }),

  // ── E-mail ──
  route({
    method: 'post',
    path: '/account/email/request-verify',
    summary: 'E-mail a code to your current address to verify it',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.send],
    handler: async ({ user, req, res }) => {
      const u = await one('SELECT email, email_verified_at FROM users WHERE id = $1', [user.id]);
      if (u.email_verified_at) throw conflict('ALREADY_VERIFIED', 'Your e-mail address is already verified.');
      const challenge = await issueOtp({ purpose: 'EMAIL_VERIFY', channel: 'EMAIL', to: u.email, userId: user.id, req, fullName: user.fullName });
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/account/email/verify',
    summary: 'Verify your e-mail address with the code',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.verify],
    body: otpBody,
    handler: async ({ user, body, req }) => {
      const at = await verifyOtp(body.challengeToken, body.code, ['EMAIL_VERIFY'], async (row, db) => {
        const u = await one('SELECT email FROM users WHERE id = $1', [user.id], db);
        // Someone else's code, or the address changed since it was sent.
        if (row.user_id !== user.id || row.destination_hash !== destinationHash('EMAIL', u.email)) throw invalid();
        const r = await one('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1 RETURNING email_verified_at', [user.id], db);
        await audit({ actor: user, action: 'auth.email_verified', resourceType: 'user', resourceId: user.id, req }, db);
        return r.email_verified_at;
      });
      return { ok: true, emailVerifiedAt: at };
    },
  }),
  route({
    method: 'post',
    path: '/account/email/request-change',
    summary: 'Change your sign-in e-mail: a code goes to the NEW address',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.send],
    body: z.object({ newEmail: z.email().max(200), currentPassword: z.string().min(1).max(200) }),
    handler: async ({ user, body, req, res }) => {
      await assertCurrentPassword(user, body.currentPassword, req);
      const newEmail = body.newEmail.trim();
      if (newEmail.toLowerCase() === user.email.toLowerCase()) throw badRequest('SAME_EMAIL', 'That is already your e-mail address.');
      // Across companies (an address signs in to one account only), so on the owner login.
      const taken = await asSystem(() => one('SELECT id, full_name, org_id FROM users WHERE lower(email) = lower($1)', [newEmail]));
      // Taken: the same answer, no code (the address's owner is told), so this cannot test which addresses have accounts.
      const challenge = await issueOtp({
        purpose: 'SENSITIVE_CHANGE',
        channel: 'EMAIL',
        to: newEmail,
        userId: user.id,
        decoy: !!taken,
        req,
        fullName: user.fullName,
        onIssued: taken ? undefined : recordChange(user.id, 'EMAIL', newEmail),
      });
      if (taken) await sendSecurityNotice(newEmail, 'EMAIL_CHANGE_ATTEMPT_EXISTING', { fullName: taken.full_name }, taken.org_id);
      await audit({ actor: user, action: 'auth.email_change_requested', resourceType: 'user', resourceId: user.id, req });
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/account/email/confirm-change',
    summary: 'Confirm the new e-mail with the code sent to it (the old address is told)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.verify],
    body: otpBody,
    handler: async ({ user, body, req }) => {
      const done = await verifyOtp(body.challengeToken, body.code, ['SENSITIVE_CHANGE'], async (row, db) => {
        if (row.user_id !== user.id) throw invalid();
        const change = await pendingChange(row.id, user.id, 'EMAIL', db);
        if (!change) throw invalid();
        if (await one('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [change.new_value, user.id], db)) throw conflict('EMAIL_TAKEN', 'That address now belongs to another account.');
        const old = await one('SELECT email, full_name, org_id FROM users WHERE id = $1 FOR UPDATE', [user.id], db);
        try {
          await q('UPDATE users SET email = $2, email_verified_at = now(), updated_at = now() WHERE id = $1', [user.id, change.new_value], db);
        } catch (err: any) {
          if (err?.code === '23505') throw conflict('EMAIL_TAKEN', 'That address now belongs to another account.');
          throw err;
        }
        await q('UPDATE account_contact_changes SET completed_at = now() WHERE id = $1', [change.id], db);
        // Links sent to the old address must not open the account any more.
        await revokeAccountTokens(user.id, db);
        await audit({ actor: user, action: 'auth.email_changed', resourceType: 'user', resourceId: user.id, before: { email: old.email }, after: { email: change.new_value }, req }, db);
        return { old, email: change.new_value as string };
      });
      await sendSecurityNotice(done.old.email, 'EMAIL_CHANGED', { fullName: done.old.full_name, newEmail: done.email }, done.old.org_id);
      return { ok: true, email: done.email };
    },
  }),

  // ── Mobile ──
  route({
    method: 'post',
    path: '/account/phone/request-change',
    summary: 'Add or change your verified mobile: a code goes by SMS to the NEW number',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.send],
    body: z.object({ phone: z.string().trim().min(1).max(40), currentPassword: z.string().min(1).max(200) }),
    handler: async ({ user, body, req, res }) => {
      if (!smsAvailable()) throw new HttpError(503, 'SMS_UNAVAILABLE', 'Text messages are not set up on this server.');
      await assertCurrentPassword(user, body.currentPassword, req);
      const phone = normalizePhone(body.phone);
      if (!phone) throw badRequest('INVALID_PHONE', 'Enter a mobile number, e.g. 98765 43210 or +91 98765 43210.');
      const u = await one('SELECT phone FROM users WHERE id = $1', [user.id]);
      if (u.phone === phone) throw badRequest('SAME_PHONE', 'That is already your verified mobile number.');
      const taken = !!(await asSystem(() => one('SELECT 1 FROM users WHERE phone = $1 AND id <> $2', [phone, user.id])));
      const challenge: ChallengeView = await viaSms(() =>
        issueOtp({
          purpose: u.phone ? 'SENSITIVE_CHANGE' : 'PHONE_VERIFY',
          channel: 'SMS',
          to: phone,
          userId: user.id,
          decoy: taken,
          req,
          fullName: user.fullName,
          onIssued: taken ? undefined : recordChange(user.id, 'PHONE', phone),
        }),
      );
      await audit({ actor: user, action: 'auth.phone_change_requested', resourceType: 'user', resourceId: user.id, req });
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/account/phone/confirm-change',
    summary: 'Confirm the new mobile with the code sent to it by SMS',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [otpLimiters.verify],
    body: otpBody,
    handler: async ({ user, body, req }) => {
      const done = await verifyOtp(body.challengeToken, body.code, ['PHONE_VERIFY', 'SENSITIVE_CHANGE'], async (row, db) => {
        if (row.user_id !== user.id) throw invalid();
        const change = await pendingChange(row.id, user.id, 'PHONE', db);
        if (!change) throw invalid();
        if (await one('SELECT 1 FROM users WHERE phone = $1 AND id <> $2', [change.new_value, user.id], db)) throw conflict('PHONE_TAKEN', 'That number is verified on another account.');
        const old = await one('SELECT phone, email, full_name, org_id FROM users WHERE id = $1 FOR UPDATE', [user.id], db);
        try {
          await q('UPDATE users SET phone = $2, phone_verified_at = now(), updated_at = now() WHERE id = $1', [user.id, change.new_value], db);
        } catch (err: any) {
          if (err?.code === '23505') throw conflict('PHONE_TAKEN', 'That number is verified on another account.');
          throw err;
        }
        await q('UPDATE account_contact_changes SET completed_at = now() WHERE id = $1', [change.id], db);
        await audit({ actor: user, action: old.phone ? 'auth.phone_changed' : 'auth.phone_verified', resourceType: 'user', resourceId: user.id, after: { phoneLast4: String(change.new_value).slice(-4) }, req }, db);
        return { old, phone: change.new_value as string };
      });
      await sendSecurityNotice(done.old.email, 'PHONE_CHANGED', { fullName: done.old.full_name, phoneLast4: done.phone.slice(-4) }, done.old.org_id);
      return { ok: true, phone: done.phone };
    },
  }),
  route({
    method: 'post',
    path: '/account/phone/remove',
    summary: 'Remove your verified mobile (password reset by SMS stops working)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    body: z.object({ currentPassword: z.string().min(1).max(200) }),
    handler: async ({ user, body, req }) => {
      await assertCurrentPassword(user, body.currentPassword, req);
      const r = await one('UPDATE users SET phone = NULL, phone_verified_at = NULL, updated_at = now() WHERE id = $1 AND phone IS NOT NULL RETURNING email, full_name, org_id', [user.id]);
      if (!r) throw notFound('Verified mobile');
      await audit({ actor: user, action: 'auth.phone_removed', resourceType: 'user', resourceId: user.id, req });
      await sendSecurityNotice(r.email, 'PHONE_REMOVED', { fullName: r.full_name }, r.org_id);
      return { ok: true };
    },
  }),

  // ── Account deletion requests (recorded; never executed by the API: legal retention of attendance and payroll) ──
  route({
    method: 'post',
    path: '/account/deletion-request',
    summary: 'Ask for your account to be deleted (the company owner decides; records with legal retention are kept)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    body: z.object({ currentPassword: z.string().min(1).max(200), reason: z.string().trim().max(1000).optional() }),
    handler: async ({ user, body, req, res }) => {
      await assertCurrentPassword(user, body.currentPassword, req);
      let r;
      try {
        r = await one(`INSERT INTO account_deletion_requests (org_id, user_id, reason) VALUES ($1, $2, $3) RETURNING *`, [user.orgId, user.id, body.reason || null]);
      } catch (err: any) {
        if (err?.code === '23505') throw conflict('ALREADY_REQUESTED', 'You already asked for your account to be deleted.');
        throw err;
      }
      await audit({ actor: user, action: 'account.deletion_requested', resourceType: 'user', resourceId: user.id, after: { requestId: r.id, reason: body.reason ?? null }, req });
      // The company's owners are told (not the requester).
      const owners = await q(
        `SELECT u.email, u.full_name FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id
         WHERE u.org_id = $1 AND u.role = 'ADMIN' AND u.is_active AND COALESCE(ap.access, 'OWNER') = 'OWNER' AND u.id <> $2`,
        [user.orgId, user.id],
      );
      for (const o of owners) await sendSecurityNotice(o.email, 'DELETION_REQUESTED', { fullName: o.full_name, requesterName: user.fullName, requesterEmail: user.email }, user.orgId);
      // An owner's own request is handled by iamin365 support (the account page says so): the platform administrators
      // are told, and it is left out of the owners' list below (nobody resolves their own request).
      if (user.access === 'OWNER') {
        const company = (await one(`SELECT name FROM organizations WHERE id = $1`, [user.orgId]))?.name ?? '';
        const support = await asSystem(() => q(`SELECT email, full_name FROM platform_admins WHERE is_active ORDER BY created_at`));
        for (const p of support) await sendSecurityNotice(p.email, 'OWNER_DELETION_REQUESTED', { fullName: p.full_name, requesterName: user.fullName, requesterEmail: user.email, company }, null); // no org_id: platform admins' addresses stay out of the company's mail rows
      }
      res.status(201);
      return deletionView(r);
    },
  }),
  route({
    method: 'get',
    path: '/account/deletion-request',
    summary: 'Your latest account deletion request',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user }) => deletionView(await one('SELECT * FROM account_deletion_requests WHERE user_id = $1 ORDER BY requested_at DESC LIMIT 1', [user.id])),
  }),
  route({
    method: 'post',
    path: '/account/deletion-request/cancel',
    summary: 'Withdraw your open account deletion request',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user, req }) => {
      const r = await one(
        `UPDATE account_deletion_requests SET status = 'CANCELLED', resolved_at = now(), resolved_by = $1 WHERE user_id = $1 AND status IN ('REQUESTED', 'ACKNOWLEDGED') RETURNING id`,
        [user.id],
      );
      if (!r) throw notFound('Open deletion request');
      await audit({ actor: user, action: 'account.deletion_cancelled', resourceType: 'user', resourceId: user.id, after: { requestId: r.id }, req });
      return { ok: true };
    },
  }),
  route({
    method: 'get',
    path: '/deletion-requests',
    summary: 'Account deletion requests in your company (owner). Your own request is not listed: iamin365 support handles it',
    access: 'admin',
    ownerOnly: true,
    query: z.object({ status: z.enum(['OPEN', 'ALL']).default('OPEN') }),
    handler: async ({ query, user }) => {
      const rows = await q(
        `SELECT r.*, u.email, u.full_name, u.role FROM account_deletion_requests r JOIN users u ON u.id = r.user_id
         WHERE ($1 = 'ALL' OR r.status IN ('REQUESTED', 'ACKNOWLEDGED')) AND r.user_id <> $2 ORDER BY r.requested_at DESC LIMIT 500`,
        [query.status, user.id],
      );
      return rows.map((r) => ({ ...deletionView(r), user: { id: r.user_id, email: r.email, fullName: r.full_name, role: r.role } }));
    },
  }),
  route({
    method: 'post',
    // The id is in the body (row-level security limits it to the company): no path id to declare a scope for.
    path: '/deletion-requests/resolve',
    summary: 'Acknowledge, complete or reject an account deletion request (owner; nothing is deleted by the API)',
    access: 'admin',
    ownerOnly: true,
    body: z.object({ id: z.guid(), status: z.enum(['ACKNOWLEDGED', 'COMPLETED', 'REJECTED']), note: z.string().trim().max(1000).optional() }),
    handler: async ({ user, body, req }) => {
      const params = { id: body.id };
      const before = await one('SELECT * FROM account_deletion_requests WHERE id = $1', [params.id]);
      if (!before) throw notFound('Deletion request');
      if (before.user_id === user.id) throw new HttpError(403, 'SELF_APPROVAL', 'You cannot decide your own deletion request: iamin365 support handles it.');
      if (!['REQUESTED', 'ACKNOWLEDGED'].includes(before.status)) throw conflict('ALREADY_RESOLVED', 'This request is already closed.');
      const final = body.status !== 'ACKNOWLEDGED';
      const r = await one(
        `UPDATE account_deletion_requests SET status = $2, resolution_note = COALESCE($3, resolution_note), resolved_by = $4, resolved_at = CASE WHEN $5 THEN now() END WHERE id = $1 RETURNING *`,
        [params.id, body.status, body.note || null, user.id, final],
      );
      await audit({ actor: user, action: `account.deletion_${body.status.toLowerCase()}`, resourceType: 'account_deletion_request', resourceId: params.id, before: { status: before.status }, after: { status: body.status, note: body.note ?? null }, req });
      return deletionView(r);
    },
  }),
];
