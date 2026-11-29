import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { asSystem, one, q, tx } from '../../db/pool.js';
import { config, sampleData } from '../../config.js';
import { HttpError, badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { ALL_ADMINS, idParams, mount, route } from '../../lib/http.js';
import { DUMMY_HASH, hashPassword, needsRehash, passwordPolicyError, verifyPassword } from '../../lib/password.js';
import { audit } from '../../lib/audit.js';
import { checkDeviceAtLogin } from '../devices/devices.routes.js';
import { getSettings } from '../settings/settings.service.js';
import { writeNewCompanyPayrollSettings } from '../payroll/defaults.js';
import { companyUsage, getPlatformSettings, suspendedError } from '../../lib/company.js';
import { consumeAccountToken, findAccountToken, issueAccountToken, resetText, sendAccountMail } from '../../lib/account-tokens.js';
import { ceiling, refreshLimiters } from '../../lib/rate-limits.js';
import { destinationHash, issueOtp, resendOtp, verifyOtp } from '../../lib/otp.js';
import { smsAvailable } from '../../lib/sms/index.js';
import { normalizePhone } from '../../lib/sms/phone.js';
import { sendPasswordChanged, sendSecurityNotice } from './account-mail.js';
import { accountRoutes, assertCurrentPassword, otpLimiters } from './account.routes.js';
import {
  REFRESH_COOKIE,
  sha256,
  clearWebCookies,
  issueRefreshToken,
  revokeAllForUser,
  revokeRefreshToken,
  rotateRefreshToken,
  setWebCookies,
  signAccessToken,
  type AuthUser,
} from '../../lib/auth.js';

const tooMany = { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Try again in a few minutes.' } };
// Per account and address, so one person's mistakes (or a shared office network) do not block everyone.
const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: ceiling(20),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.email ?? '').toLowerCase()}`,
  message: tooMany,
});
// Per address across all accounts, against guessing one common password over many accounts.
const loginAddressLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: ceiling(200),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: tooMany,
});
const passwordLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: ceiling(10),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } },
});

const signupLimiter = rateLimit({
  windowMs: 60 * 60_000,
  limit: ceiling(10),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-ups from this network. Try again later.' } },
});

// Reset and invitation links: per address, against guessing tokens or flooding someone's inbox.
const linkLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: ceiling(10),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } },
});

// Reset e-mails per address, whatever network asks: nobody can flood an inbox or keep cancelling someone's link.
const resetPerAddressLimiter = rateLimit({
  windowMs: 60 * 60_000,
  limit: ceiling(5),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `reset|${String(req.body?.email ?? '').toLowerCase()}`,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } },
});

const LOCK_AFTER = 8;
const LOCK_MINUTES = 15;
/**
 * Wrong passwords tried while an account is locked. They do not stretch the lock, but past this many the right
 * password gets the same answer as a wrong one until the lock ends: otherwise the lock's own answer (423 only for
 * the right password) would let someone keep guessing from many addresses while the account is locked.
 */
const LOCKED_GUESSES = 10;

function publicUser(u: any) {
  return { id: u.id, email: u.email, fullName: u.full_name, role: u.role, isDemo: u.is_demo, mustChangePassword: u.must_change_password };
}

/**
 * What the dashboard may offer an administrator, for building its menus. The API enforces the same rules on
 * every route (lib/http.ts `allow`, docs/ROLES.md); this only saves the dashboard from offering what would be refused.
 */
async function adminPermissions(user: AuthUser) {
  const a = user.access!;
  const owner = a === 'OWNER';
  const pay = owner || a === 'ACCOUNTANT';
  const siteRole = a === 'SUPERVISOR' || a === 'MANAGER';
  return {
    publishAnnouncements: owner || (siteRole && (await getSettings(user.orgId)).workforce.supervisorAnnouncements),
    /** Attendance, live map, approvals, leave, roster, devices, tasks: owners, supervisors and managers. */
    attendance: owner || siteRole,
    /** Payroll pages, pay setup, adjustments, payslips, register, salary sheet, payroll settings. */
    viewPayroll: pay,
    editPayroll: pay,
    /** Approving, rejecting and reopening a month stay with the owner. */
    approvePayroll: owner,
    /** Sending a month for approval, and processing (publishing payslips) once approved: owners and accountants. */
    requestPayrollApproval: pay,
    processPayroll: pay,
    markPayrollPaid: pay,
    /** Employees' statutory numbers and bank details (and the audited reveal of a full account number). */
    viewPayIdentity: pay,
    editPayIdentity: pay,
    revealBankAccount: pay,
    /** Accountants see employees read-only. */
    employeesReadOnly: a === 'ACCOUNTANT',
    /** Administrators, company settings, workplaces, imports: owners only. */
    manageCompany: owner,
  };
}

export const authRouter = Router();
mount(authRouter, '/api/v1/auth', 'auth', [
  route({
    method: 'post',
    path: '/login',
    summary: 'Sign in (web: sets httpOnly cookies; mobile: returns tokens)',
    access: 'public',
    pre: [loginAddressLimiter, loginLimiter],
    body: z.object({
      email: z.email().max(200),
      password: z.string().min(1).max(200),
      client: z.enum(['web', 'mobile']),
      deviceId: z.string().min(8).max(128).optional(),
      platform: z.enum(['android', 'ios', 'web', 'simulator', 'unknown']).optional(),
      model: z.string().max(80).optional(),
      /** Where a sign-in code goes when the company requires one: SMS only to a verified mobile, otherwise e-mail. */
      otpChannel: z.enum(['EMAIL', 'SMS']).optional(),
    }),
    handler: async ({ body, res, req }) => {
      const u = await one('SELECT u.*, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE lower(u.email) = lower($1)', [body.email]);
      const generic = unauthorized('Incorrect email or password.');
      if (!u) {
        await verifyPassword(body.password, DUMMY_HASH).catch(() => false); // equalise timing
        throw generic;
      }
      const locked = !!u.locked_until && new Date(u.locked_until) > new Date();
      // Locked and guessed at past the budget: the password is not even compared (a dummy hash keeps the timing).
      const guessedOut = locked && u.failed_login_count >= LOCK_AFTER + LOCKED_GUESSES;
      if (!(await verifyPassword(body.password, guessedOut ? DUMMY_HASH : u.password_hash).catch(() => false)) || guessedOut) {
        // While locked the lock is never stretched; once it expires the count starts again.
        if (!locked) {
          const r = await one(
            `UPDATE users SET failed_login_count = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_login_count + 1 END,
               locked_until = CASE WHEN locked_until IS NULL AND failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) END
             WHERE id = $1 RETURNING locked_until`,
            [u.id, LOCK_AFTER, LOCK_MINUTES],
          );
          await audit({ actor: null, orgId: u.org_id, action: r?.locked_until ? 'auth.locked' : 'auth.login_failed', resourceType: 'user', resourceId: u.id, req });
        } else if (!guessedOut) {
          // Counted (not the lock's end), so guessing during a lock runs out; recorded once when it does.
          const r = await one('UPDATE users SET failed_login_count = failed_login_count + 1 WHERE id = $1 AND locked_until > now() RETURNING failed_login_count', [u.id]);
          if (r?.failed_login_count === LOCK_AFTER + LOCKED_GUESSES) await audit({ actor: null, orgId: u.org_id, action: 'auth.locked_guessing', resourceType: 'user', resourceId: u.id, req });
        }
        throw generic; // the same answer locked or not, so it does not confirm the account
      }
      // Only someone who knows the password learns that the account is locked.
      if (locked) throw new HttpError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.');
      if (!u.is_active) throw unauthorized('This account is deactivated.');
      if (u.org_status !== 'ACTIVE') {
        await audit({ actor: null, orgId: u.org_id, action: 'auth.login_company_suspended', resourceType: 'user', resourceId: u.id, req });
        throw suspendedError();
      }
      if (body.client === 'web' && u.role !== 'ADMIN') throw new HttpError(403, 'WRONG_APP', 'Employees sign in with the TimeSync mobile app.');
      if (body.client === 'mobile' && u.role !== 'EMPLOYEE') throw new HttpError(403, 'WRONG_APP', 'Administrators sign in to the web dashboard.');
      if (body.client === 'mobile') await checkDeviceAtLogin(u, body.deviceId, body.platform ?? 'unknown', body.model);
      if (needsRehash(u.password_hash)) await q('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await hashPassword(body.password)]);
      // The company asks for a one-time code after the password (Settings › security.loginOtp): no session yet.
      const loginOtp = (await getSettings(u.org_id)).security.loginOtp;
      if (loginOtp === 'ALL' || (loginOtp === 'ADMINS' && u.role === 'ADMIN')) {
        // The password was right: the lock count starts again, as for a completed sign-in.
        await q('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [u.id]);
        const sms = body.otpChannel === 'SMS' && !!u.phone && smsAvailable();
        const challenge = await issueOtp({
          purpose: 'LOGIN',
          channel: sms ? 'SMS' : 'EMAIL',
          to: sms ? u.phone : u.email,
          userId: u.id,
          context: { client: body.client, deviceId: body.deviceId ?? null },
          req,
          cooldown: false,
          fullName: u.full_name,
        });
        await audit({ actor: null, orgId: u.org_id, action: 'auth.login_otp_sent', resourceType: 'user', resourceId: u.id, after: { client: body.client, channel: challenge.channel }, req });
        return { otpRequired: true, challenge };
      }
      return completeLogin(u, body.client, body.deviceId ?? null, req, res);
    },
  }),
  route({
    method: 'post',
    path: '/login/verify-otp',
    summary: 'Second step of sign-in when the company requires a one-time code: answers as /login does',
    access: 'public',
    pre: [otpLimiters.verify],
    body: z.object({ challengeToken: z.string().min(20).max(100), code: z.string().max(12) }),
    handler: async ({ body, req, res }) => {
      const step = await verifyOtp(body.challengeToken, body.code, ['LOGIN'], async (row) => ({ userId: row.user_id!, context: row.context }));
      const u = await one('SELECT u.*, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [step.userId]);
      // Deactivated, or the company suspended, between the two steps.
      if (!u || !u.is_active) throw unauthorized('This account is deactivated.');
      if (u.org_status !== 'ACTIVE') throw suspendedError();
      const client = step.context.client === 'mobile' ? 'mobile' : 'web';
      return completeLogin(u, client, typeof step.context.deviceId === 'string' ? step.context.deviceId : null, req, res);
    },
  }),
  route({
    method: 'post',
    path: '/otp/resend',
    summary: 'Send a new one-time code for a challenge (new token; the old one stops working)',
    access: 'public',
    pre: [otpLimiters.send],
    body: z.object({ challengeToken: z.string().min(20).max(100) }),
    handler: async ({ body, req, res }) => {
      const challenge = await resendOtp(body.challengeToken, req);
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/refresh',
    summary: 'Rotate refresh token (mobile: body; web: cookie)',
    access: 'public',
    pre: refreshLimiters(REFRESH_COOKIE),
    body: z.object({
      refreshToken: z.string().min(20).max(200).optional(),
      /** One-time id for this refresh, repeated only when retrying it after a lost answer. */
      requestId: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
    }),
    handler: async ({ body, req, res }) => {
      const token = body.refreshToken ?? req.cookies?.[REFRESH_COOKIE];
      if (!token) throw unauthorized('No refresh token');
      const r = await rotateRefreshToken(token, body.requestId);
      if (r.client === 'web') {
        const csrfToken = setWebCookies(res, r.accessToken, r.refreshToken);
        return { ok: true, csrfToken };
      }
      return { accessToken: r.accessToken, refreshToken: r.refreshToken, accessTokenExpiresIn: config.accessTokenTtlSec };
    },
  }),
  route({
    method: 'post',
    path: '/logout',
    summary: 'Sign out and revoke the refresh token family',
    access: 'public',
    body: z.object({ refreshToken: z.string().max(200).optional() }),
    handler: async ({ body, req, res }) => {
      const token = body.refreshToken ?? req.cookies?.[REFRESH_COOKIE];
      const userId = token ? await revokeRefreshToken(token) : null;
      if (userId) await audit({ actor: null, action: 'auth.logout', resourceType: 'user', resourceId: userId, orgId: (await one('SELECT org_id FROM users WHERE id = $1', [userId]))?.org_id, req });
      clearWebCookies(res);
      return { ok: true };
    },
  }),
  route({
    method: 'get',
    path: '/me',
    summary: 'Current user',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user }) => {
      const u = await one('SELECT * FROM users WHERE id = $1', [user.id]);
      const org = await one('SELECT id, name FROM organizations WHERE id = $1', [user.orgId]);
      // The simulator only has something to drive in a company that has demo employees.
      const hasDemo = config.demoMode && !!(await one(`SELECT 1 FROM users WHERE org_id = $1 AND is_demo AND role = 'EMPLOYEE' LIMIT 1`, [user.orgId]));
      const access = user.access ? { role: user.access, sites: user.sites, awayUntil: (await one('SELECT away_until FROM administrator_profiles WHERE user_id = $1', [user.id]))?.away_until ?? null } : null;
      // What the dashboard may offer this administrator (the API enforces the same rules).
      const permissions = user.access ? await adminPermissions(user) : null;
      const c = user.company!;
      const edition = await asSystem(() => one('SELECT code, name FROM editions WHERE code = $1', [c.editionCode]));
      // Owners see the plan's limits against what is in use; everyone sees which modules are on (to hide what is not).
      const plan = {
        edition: edition ? { code: edition.code, name: edition.name } : { code: c.editionCode, name: c.editionCode },
        subscription: c.subscription,
        ...(user.access === 'OWNER' ? { limits: { employees: c.employeeLimit, supervisors: c.supervisorLimit }, usage: await companyUsage(user.orgId) } : {}),
      };
      const features = { ...c.features, payroll: config.payrollEnabled && c.features.payroll };
      return { user: publicUser(u), organization: org, access, permissions, demoMode: hasDemo && user.access === 'OWNER', sampleData, features, plan };
    },
  }),
  route({
    method: 'post',
    path: '/signup/request-otp',
    summary: 'E-mail a code that proves the future owner\'s address (same answer whether or not it already has an account)',
    access: 'public',
    pre: [signupLimiter, otpLimiters.send],
    body: z.object({ email: z.email().max(200) }),
    handler: async ({ body, req, res }) => {
      const signup = (await getPlatformSettings()).signup;
      if (!signup.enabled) throw new HttpError(403, 'SIGNUP_CLOSED', 'New companies are set up by TimeSync. Contact us to get started.');
      const existing = await one('SELECT id, full_name, org_id FROM users WHERE lower(email) = lower($1)', [body.email]);
      const challenge = await issueOtp({ purpose: 'SIGNUP', channel: 'EMAIL', to: body.email, userId: null, decoy: !!existing, req, background: true });
      // Taken: no code, but the owner of the address learns someone tried (in the background, like the code).
      if (existing) {
        const notice = sendSecurityNotice(body.email, 'SIGNUP_ATTEMPT_EXISTING', { fullName: existing.full_name }, existing.org_id);
        if (config.isTest) await notice;
      }
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/signup',
    summary: 'Create a new company and its first administrator, and sign in',
    access: 'public',
    pre: [signupLimiter],
    body: z.object({
      companyName: z.string().trim().min(2).max(200),
      fullName: z.string().trim().min(1).max(200),
      email: z.email().max(200),
      phone: z.string().trim().max(40).optional(),
      password: z.string().max(200),
      /** The code sent by POST /signup/request-otp to this e-mail (required unless SIGNUP_EMAIL_OTP=false). */
      otp: z.object({ challengeToken: z.string().min(20).max(100), code: z.string().max(12) }).optional(),
    }),
    handler: async ({ body, req, res }) => {
      const signup = (await getPlatformSettings()).signup;
      if (!signup.enabled) throw new HttpError(403, 'SIGNUP_CLOSED', 'New companies are set up by TimeSync. Contact us to get started.');
      const policy = passwordPolicyError(body.password);
      if (policy) throw badRequest('WEAK_PASSWORD', policy);
      if (config.otp.signupEmailOtp && !body.otp) throw badRequest('OTP_REQUIRED', 'Enter the code we e-mailed to you first.');
      const hash = await hashPassword(body.password);
      const create = async (db: any, verified: boolean) => {
        if (await one('SELECT 1 FROM users WHERE lower(email) = lower($1)', [body.email], db)) {
          throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
        }
        // A company that signs itself up starts on the platform's sign-up edition, as a trial.
        const edition = await one('SELECT * FROM editions WHERE code = $1 AND is_active', [signup.editionCode], db);
        const org = await one(
          `INSERT INTO organizations (name, phone, registration_source, edition_code, employee_limit, supervisor_limit, features, subscription_status, subscription_starts_on, subscription_ends_on)
           SELECT $1, $2, 'SELF_SIGNUP', e.code, e.employee_limit, e.supervisor_limit, e.features, 'TRIAL', current_date, current_date + $4::int - 1
           FROM editions e WHERE e.code = $3 RETURNING id`,
          [body.companyName, body.phone || null, edition?.code ?? 'STARTER', signup.trialDays],
          db,
        );
        const user = await one(
          `INSERT INTO users (email, password_hash, role, full_name, org_id, last_login_at) VALUES ($1,$2,'ADMIN',$3,$4, now()) RETURNING *`,
          [body.email, hash, body.fullName, org.id],
          db,
        );
        if (verified) await q('UPDATE users SET email_verified_at = now() WHERE id = $1', [user.id], db);
        await q('INSERT INTO administrator_profiles (user_id, phone) VALUES ($1, $2)', [user.id, body.phone || null], db);
        await writeNewCompanyPayrollSettings(org.id, db); // PF and PT on, TDS automatic (the client's rules)
        await audit({ actor: null, orgId: org.id, action: 'organization.signup', resourceType: 'organization', resourceId: org.id, after: { companyName: body.companyName, adminEmail: body.email, emailVerified: verified }, req }, db);
        return user;
      };
      // The code is used in the same transaction that creates the company: a refused sign-up does not spend it.
      const u = body.otp
        ? await verifyOtp(body.otp.challengeToken, body.otp.code, ['SIGNUP'], async (row, db) => {
            if (row.destination_hash !== destinationHash('EMAIL', body.email)) throw badRequest('OTP_INVALID', 'This code was sent to another e-mail address.');
            return create(db, true);
          })
        : await tx((db) => create(db, false));
      const refresh = await issueRefreshToken(u.id, 'web', null, undefined, req.headers['user-agent']);
      const accessToken = await signAccessToken(u, null, refresh.familyId);
      const csrfToken = setWebCookies(res, accessToken, refresh.token);
      res.status(201);
      return { user: publicUser(u), csrfToken };
    },
  }),
  route({
    method: 'post',
    path: '/change-password',
    summary: 'Change own password (revokes other sessions)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    pre: [passwordLimiter],
    body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }),
    handler: async ({ body, user, req, res }) => {
      await assertCurrentPassword(user, body.currentPassword, req, 'auth.change_password_failed');
      const policy = passwordPolicyError(body.newPassword);
      if (policy) throw badRequest('WEAK_PASSWORD', policy);
      await q('UPDATE users SET password_hash = $2, must_change_password = false, failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE id = $1', [user.id, await hashPassword(body.newPassword)]);
      await revokeAllForUser(user.id);
      await audit({ actor: user, action: 'auth.change_password', resourceType: 'user', resourceId: user.id, req });
      await sendPasswordChanged({ email: user.email, full_name: user.fullName, org_id: user.orgId }, 'CHANGED');
      // The dashboard signs in with cookies: give this browser a fresh sign-in, so it is not logged out minutes later.
      if (req.cookies?.[REFRESH_COOKIE]) {
        const refresh = await issueRefreshToken(user.id, 'web', null, undefined, req.headers['user-agent']);
        const accessToken = await signAccessToken({ id: user.id, role: user.role }, null, refresh.familyId);
        return { ok: true, csrfToken: setWebCookies(res, accessToken, refresh.token) };
      }
      return { ok: true };
    },
  }),

  // ── Forgotten passwords and invitations (one-time links, lib/account-tokens.ts) ──
  route({
    method: 'post',
    path: '/forgot-password',
    summary: 'E-mail a one-time password-reset link (the answer is the same whether or not the account exists)',
    access: 'public',
    pre: [linkLimiter, resetPerAddressLimiter],
    body: z.object({ email: z.email().max(200) }),
    handler: async ({ body, req, res }) => {
      const work = (async () => {
        const u = await one(`SELECT u.id, u.email, u.full_name, u.org_id, u.is_active, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE lower(u.email) = lower($1)`, [body.email]);
        if (!u || !u.is_active || u.org_status !== 'ACTIVE') return;
        const link = await tx((db) => issueAccountToken(u.id, 'PASSWORD_RESET', null, db));
        const sent = await sendAccountMail(u.email, 'Reset your TimeSync password', resetText({ fullName: u.full_name, url: link.url }));
        await audit({ actor: null, orgId: u.org_id, action: sent ? 'auth.password_reset_requested' : 'auth.password_reset_not_delivered', resourceType: 'user', resourceId: u.id, req });
      })();
      // The answer does not wait for the e-mail, so its timing does not reveal whether the account exists.
      if (config.isTest) await work;
      else work.catch((err) => req.log?.error({ err: (err as Error).message }, 'password reset request failed'));
      res.status(202);
      return { ok: true, message: 'If an account uses this address, a reset link is on its way. It works once, for 60 minutes.' };
    },
  }),
  route({
    method: 'post',
    path: '/reset-password',
    summary: 'Choose a new password with a reset link (ends every existing sign-in)',
    access: 'public',
    pre: [linkLimiter],
    body: z.object({ token: z.string().min(20).max(200), newPassword: z.string().max(200) }),
    handler: async ({ body, req }) => {
      const policy = passwordPolicyError(body.newPassword);
      if (policy) throw badRequest('WEAK_PASSWORD', policy);
      const hash = await hashPassword(body.newPassword);
      const done = await consumeAccountToken(body.token, 'PASSWORD_RESET', (row, db) => setChosenPassword(row, hash, 'auth.password_reset', db, req));
      if (!done) throw badRequest('LINK_INVALID', 'This reset link is no longer valid. Ask for a new one.');
      const u = await one('SELECT email, full_name, org_id FROM users WHERE id = $1', [done.userId]);
      if (u) await sendPasswordChanged(u, 'RESET_LINK');
      return { ok: true, role: done.role };
    },
  }),
  route({
    method: 'get',
    path: '/options',
    summary: 'What the sign-in and recovery screens may offer before anyone signs in (says nothing about any account)',
    access: 'public',
    // Server settings only: whether codes can go by SMS (hide "Mobile number" on forgot password when not) and the code length.
    handler: async () => ({ smsAvailable: smsAvailable(), codeLength: Math.min(10, Math.max(4, config.otp.length || 6)) }),
  }),
  route({
    method: 'post',
    path: '/password-reset/request-otp',
    summary: 'Send a password-reset code by e-mail or to the verified mobile (same answer whether or not the account exists)',
    access: 'public',
    pre: [linkLimiter, otpLimiters.send],
    body: z
      .object({ email: z.email().max(200).optional(), phone: z.string().trim().max(40).optional() })
      .refine((b) => !!b.email !== !!b.phone, { message: 'Give an e-mail address or a mobile number' }),
    handler: async ({ body, req, res }) => {
      let challenge;
      if (body.email) {
        const u = await one(`SELECT u.id, u.full_name, u.is_active, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE lower(u.email) = lower($1)`, [body.email]);
        const real = !!u && u.is_active && u.org_status === 'ACTIVE';
        challenge = await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'EMAIL', to: body.email, userId: real ? u.id : null, decoy: !real, req, background: true, fullName: real ? u.full_name : null });
        if (real) await audit({ actor: null, orgId: u.org_id, action: 'auth.password_reset_code_requested', resourceType: 'user', resourceId: u.id, after: { channel: 'EMAIL' }, req });
      } else {
        const phone = normalizePhone(body.phone!);
        if (!phone) throw badRequest('INVALID_PHONE', 'Enter a mobile number, e.g. 98765 43210 or +91 98765 43210.');
        const u = await one(`SELECT u.id, u.full_name, u.org_id, u.is_active, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.phone = $1 AND u.phone_verified_at IS NOT NULL`, [phone]);
        // No SMS provider: answered the same way, nothing is sent (the dashboard hides the option: GET /account smsAvailable).
        const real = !!u && u.is_active && u.org_status === 'ACTIVE' && smsAvailable();
        challenge = await issueOtp({ purpose: 'PASSWORD_RESET', channel: 'SMS', to: phone, userId: real ? u.id : null, decoy: !real, req, background: true, fullName: real ? u.full_name : null });
        if (real) await audit({ actor: null, orgId: u.org_id, action: 'auth.password_reset_code_requested', resourceType: 'user', resourceId: u.id, after: { channel: 'SMS' }, req });
      }
      res.status(202);
      return challenge;
    },
  }),
  route({
    method: 'post',
    path: '/password-reset/confirm-otp',
    summary: 'Choose a new password with a reset code (ends every existing sign-in; does not sign in)',
    access: 'public',
    pre: [linkLimiter, otpLimiters.verify],
    body: z.object({ challengeToken: z.string().min(20).max(100), code: z.string().max(12), newPassword: z.string().max(200) }),
    handler: async ({ body, req }) => {
      // Checked first, so a weak password does not spend the code.
      const policy = passwordPolicyError(body.newPassword);
      if (policy) throw badRequest('WEAK_PASSWORD', policy);
      const hash = await hashPassword(body.newPassword);
      const done = await verifyOtp(body.challengeToken, body.code, ['PASSWORD_RESET'], async (row, db) => {
        const u = row.user_id ? await one(`SELECT u.id, u.org_id, u.role, u.email, u.full_name, u.is_active, o.status AS org_status FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1 FOR UPDATE OF u`, [row.user_id], db) : null;
        if (!u || !u.is_active || u.org_status !== 'ACTIVE') throw badRequest('OTP_INVALID', 'This code is no longer valid. Ask for a new one.');
        await setChosenPassword({ user_id: u.id, org_id: u.org_id, role: u.role }, hash, 'auth.password_reset_code', db, req);
        // The code reached the inbox, so the address is proven.
        if (row.channel === 'EMAIL') await q('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [u.id], db);
        return u;
      });
      await sendPasswordChanged(done, 'RESET_CODE');
      return { ok: true, role: done.role };
    },
  }),
  route({
    method: 'post',
    path: '/invitation',
    summary: 'Who an invitation link is for (name, company, role), before choosing a password',
    access: 'public',
    pre: [linkLimiter],
    body: z.object({ token: z.string().min(20).max(200) }),
    handler: async ({ body }) => {
      const t = await findAccountToken(body.token, 'INVITE');
      if (!t || !t.is_active || t.org_status !== 'ACTIVE') throw badRequest('LINK_INVALID', 'This invitation is no longer valid. Ask whoever invited you to send a new one.');
      return { email: t.email, fullName: t.full_name, company: t.org_name, role: t.role === 'EMPLOYEE' ? 'EMPLOYEE' : (t.access ?? 'OWNER'), expiresAt: t.expires_at };
    },
  }),
  route({
    method: 'post',
    path: '/accept-invitation',
    summary: 'Accept an invitation by choosing a password; then sign in as usual',
    access: 'public',
    pre: [linkLimiter],
    body: z.object({ token: z.string().min(20).max(200), password: z.string().max(200) }),
    handler: async ({ body, req }) => {
      const policy = passwordPolicyError(body.password);
      if (policy) throw badRequest('WEAK_PASSWORD', policy);
      const hash = await hashPassword(body.password);
      const done = await consumeAccountToken(body.token, 'INVITE', (row, db) => setChosenPassword(row, hash, 'auth.invitation_accepted', db, req));
      if (!done) throw badRequest('LINK_INVALID', 'This invitation is no longer valid. Ask whoever invited you to send a new one.');
      return { ok: true, role: done.role };
    },
  }),

  // ── Session management: one entry per sign-in (a refresh-token family) ──
  route({
    method: 'get',
    path: '/sessions',
    summary: 'Your active sign-ins: browsers and phones',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user, req }) => {
      const current = await currentFamily(user, req);
      const rows = await q(
        `SELECT rt.family_id, rt.client, rt.device_id, min(rt.created_at) AS signed_in_at, max(rt.created_at) AS last_active_at, max(rt.expires_at) AS expires_at,
                (array_agg(rt.user_agent ORDER BY rt.created_at) FILTER (WHERE rt.user_agent IS NOT NULL))[1] AS user_agent,
                d.platform, COALESCE(d.model, d.model_hint) AS model, d.last_seen_at
         FROM refresh_tokens rt LEFT JOIN device_registrations d ON d.user_id = rt.user_id AND d.device_id = rt.device_id
         WHERE rt.user_id = $1 GROUP BY rt.family_id, rt.client, rt.device_id, d.platform, d.model, d.model_hint, d.last_seen_at
         HAVING bool_or(rt.revoked_at IS NULL AND rt.expires_at > now()) ORDER BY max(rt.created_at) DESC`,
        [user.id],
      );
      return rows.map((r) => {
        // The phone reports in between refreshes; whichever is later is when this sign-in was last used.
        const last = r.last_seen_at && new Date(r.last_seen_at) > new Date(r.last_active_at) ? r.last_seen_at : r.last_active_at;
        return {
          id: r.family_id, client: r.client, deviceId: r.device_id, platform: r.platform ?? (r.client === 'web' ? 'web' : null), model: r.model ?? null, userAgent: r.user_agent ?? null,
          signedInAt: r.signed_in_at, lastActiveAt: last, expiresAt: r.expires_at, current: current.includes(r.family_id),
        };
      });
    },
  }),
  route({
    method: 'post',
    path: '/sessions/:id/revoke',
    summary: 'Sign out one of your sign-ins (that browser or phone must sign in again)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    params: idParams,
    handler: async ({ user, params, req }) => {
      const ended = await q(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL RETURNING client, device_id`, [user.id, params.id]);
      if (!ended.length) throw notFound('Sign-in');
      for (const d of ended) if (d.client === 'mobile' && d.device_id) await q('UPDATE device_registrations SET push_token = NULL WHERE user_id = $1 AND device_id = $2', [user.id, d.device_id]);
      await audit({ actor: user, action: 'auth.session_revoked', resourceType: 'user', resourceId: user.id, after: { session: params.id }, req });
      return { ok: true };
    },
  }),
  route({
    method: 'post',
    path: '/sessions/revoke-others',
    summary: 'Sign out everywhere except here',
    access: 'authenticated',
    allow: ALL_ADMINS,
    handler: async ({ user, req }) => {
      const keep = await currentFamily(user, req);
      const ended = await q(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND NOT (family_id = ANY($2::uuid[])) RETURNING family_id`, [user.id, keep]);
      const count = new Set(ended.map((r) => r.family_id)).size;
      await audit({ actor: user, action: 'auth.sessions_revoked_others', resourceType: 'user', resourceId: user.id, after: { ended: count }, req });
      return { ok: true, ended: count };
    },
  }),
  route({
    method: 'post',
    path: '/sessions/revoke-all',
    summary: 'Sign out everywhere, including here (every browser and phone must sign in again)',
    access: 'authenticated',
    allow: ALL_ADMINS,
    // Ends this sign-in too: asked for explicitly, never by an empty request.
    body: z.object({ confirm: z.literal(true) }),
    handler: async ({ user, req, res }) => {
      const live = await q(`SELECT DISTINCT family_id, client, device_id FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`, [user.id]);
      await revokeAllForUser(user.id);
      for (const d of live) if (d.client === 'mobile' && d.device_id) await q('UPDATE device_registrations SET push_token = NULL WHERE user_id = $1 AND device_id = $2', [user.id, d.device_id]);
      const ended = new Set(live.map((r) => r.family_id)).size;
      await audit({ actor: user, action: 'auth.sessions_revoked_all', resourceType: 'user', resourceId: user.id, after: { ended }, req });
      clearWebCookies(res);
      return { ok: true, ended };
    },
  }),
]);
mount(authRouter, '/api/v1/auth', 'auth', accountRoutes);

/** Ends the sign-in: sessions are issued (web: cookies; mobile: tokens). After the password, or the password and the code. */
async function completeLogin(u: any, client: 'web' | 'mobile', deviceId: string | null, req: any, res: any) {
  await q('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
  // Signed in with a password they know: no unused invitation or reset link should still open the account.
  await q('UPDATE account_tokens SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [u.id]);
  const refresh = await issueRefreshToken(u.id, client, deviceId, undefined, req.headers['user-agent']);
  const accessToken = await signAccessToken(u, client === 'mobile' ? deviceId : null, refresh.familyId);
  await audit({ actor: { id: u.id, role: u.role, orgId: u.org_id }, action: 'auth.login', resourceType: 'user', resourceId: u.id, after: { client }, req });
  if (client === 'web') {
    const csrfToken = setWebCookies(res, accessToken, refresh.token);
    return { user: publicUser(u), csrfToken };
  }
  return { user: publicUser(u), accessToken, refreshToken: refresh.token, accessTokenExpiresIn: config.accessTokenTtlSec };
}

/** Sets the password a person chose from a one-time link, ends their sign-ins and records it. Returns their role. */
async function setChosenPassword(row: { user_id: string; org_id: string; role: string }, hash: string, action: string, db: any, req: any) {
  // A link that reached the inbox proves the address (invitation, reset link); a code by SMS does not (set by the caller).
  const viaLink = action !== 'auth.password_reset_code';
  await q(`UPDATE users SET password_hash = $2, must_change_password = false, failed_login_count = 0, locked_until = NULL, updated_at = now(),
             email_verified_at = CASE WHEN $3 THEN COALESCE(email_verified_at, now()) ELSE email_verified_at END WHERE id = $1`, [row.user_id, hash, viaLink], db);
  await q('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id], db);
  // Any other open link for this person (an older invitation, a reset) stops working too, and any open code.
  await q('UPDATE account_tokens SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [row.user_id], db);
  await q('UPDATE otp_challenges SET superseded_at = now() WHERE user_id = $1 AND consumed_at IS NULL AND superseded_at IS NULL', [row.user_id], db);
  await audit({ actor: null, orgId: row.org_id, action, resourceType: 'user', resourceId: row.user_id, req }, db);
  return { role: row.role, userId: row.user_id };
}

/**
 * The sign-in this request belongs to: the one its access token names (`sid`), else the browser's refresh cookie or
 * the phone the token was issued to. Without the first, a phone signed in without a device id ended its own sign-in
 * when it asked to sign out everywhere else.
 */
async function currentFamily(user: { id: string; deviceId?: string | null; sessionId?: string | null }, req: any): Promise<string[]> {
  if (user.sessionId) return [user.sessionId];
  const cookie = req.cookies?.[REFRESH_COOKIE];
  if (cookie) return (await q('SELECT family_id FROM refresh_tokens WHERE user_id = $1 AND token_hash = $2', [user.id, sha256(cookie)])).map((r) => r.family_id);
  if (user.deviceId) return (await q('SELECT DISTINCT family_id FROM refresh_tokens WHERE user_id = $1 AND device_id = $2 AND revoked_at IS NULL', [user.id, user.deviceId])).map((r) => r.family_id);
  return [];
}
