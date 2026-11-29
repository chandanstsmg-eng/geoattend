/**
 * Pure helpers for the sign-in, sign-up, password and account screens (OTP steps, password rules, resend
 * countdowns, error wording). No React, no fetch: tested with node --test in auth-flow.test.ts.
 * The API contract is docs/billing/API-CONTRACT-AUTH.md.
 */

/** Default code length; the API sends the real one as `codeLength` (OTP_LENGTH on the server). */
export const OTP_LENGTH = 6;

/** The challenge's code length, kept to a sane range (4–10), else the default. */
export const codeLengthOf = (c: { codeLength?: number | null } | null | undefined) => {
  const n = c?.codeLength;
  return typeof n === 'number' && Number.isInteger(n) && n >= 4 && n <= 10 ? n : OTP_LENGTH;
};

/** What the person typed or pasted, reduced to the code: digits only, at most `length` ("123 456" and "123-456" work). */
export function cleanOtp(raw: string, length = OTP_LENGTH): string {
  return raw.replace(/\D/g, '').slice(0, length);
}

export const otpComplete = (code: string, length = OTP_LENGTH) => code.length === length && /^\d+$/.test(code);

// ── Passwords (the API's rule: lib/password.ts passwordPolicyError) ──

export interface PasswordRule { id: 'length' | 'letter' | 'digit'; label: string; ok: boolean }

export function passwordRules(pw: string): PasswordRule[] {
  return [
    { id: 'length', label: 'At least 10 characters', ok: pw.length >= 10 },
    { id: 'letter', label: 'At least one letter', ok: /[A-Za-z]/.test(pw) },
    { id: 'digit', label: 'At least one number', ok: /\d/.test(pw) },
  ];
}

/** Why the new password cannot be saved yet, or null. `again` is the repeated entry (omit where there is none). */
export function passwordProblem(pw: string, again?: string): string | null {
  const failed = passwordRules(pw).find((r) => !r.ok);
  if (failed) return failed.id === 'length' ? 'The password must be at least 10 characters.' : 'The password must contain letters and numbers.';
  if (again !== undefined && pw !== again) return 'The two passwords are not the same.';
  return null;
}

/** A rough strength for the meter: 0 weak … 3 strong. The rules above decide what is accepted. */
export function passwordStrength(pw: string): 0 | 1 | 2 | 3 {
  if (passwordRules(pw).some((r) => !r.ok)) return 0;
  let score = 1;
  if (pw.length >= 14) score++;
  if (/[^A-Za-z0-9]/.test(pw) || (/[a-z]/.test(pw) && /[A-Z]/.test(pw))) score++;
  return Math.min(score, 3) as 1 | 2 | 3;
}

// ── Resend countdown ──

/** Whole seconds until `until` (epoch ms), never below zero. */
export function secondsLeft(until: number | null | undefined, now: number): number {
  if (!until) return 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/** 75 → "1:15", 9 → "0:09". */
export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The answer of every "send a code" call (API-CONTRACT-AUTH.md). */
export interface Challenge {
  challengeToken: string;
  channel: 'EMAIL' | 'SMS';
  destination: string;
  expiresAt: string;
  resendAfter: string;
  codeLength?: number;
}

/**
 * When "Resend code" may be pressed, as a time on this computer's clock. The server's `resendAfter` is used when it
 * is plausible; a clock that is far off (in the past, or more than 10 minutes ahead) falls back to `fallbackSec`.
 */
export function resendAt(resendAfter: string | null | undefined, now: number, fallbackSec = 60): number {
  const t = resendAfter ? Date.parse(resendAfter) : NaN;
  if (Number.isFinite(t) && t > now && t - now <= 10 * 60_000) return t;
  return now + fallbackSec * 1000;
}

/** Resend wait after a 429 OTP_RESEND_COOLDOWN (`details.retryAfterSec`). */
export const cooldownUntil = (sec: number | null, now: number) => now + Math.max(1, sec ?? 30) * 1000;

// ── Mobile numbers (India first; other countries in full international form) ──

/** "98765 43210", "+91 98765-43210", "098765 43210" → "+919876543210". Other countries need the + form. Null if not a mobile number. */
export function normalizeMobile(raw: string): string | null {
  const t = raw.trim();
  const plus = t.startsWith('+');
  let d = t.replace(/\D/g, '');
  if (!plus) {
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
  }
  if (d.startsWith('91')) return /^91[6-9]\d{9}$/.test(d) ? `+${d}` : null;
  return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;
}

/** "+919876543210" → "+91 ••••• •3210" for "we sent a code to …" when the API gives no masked form. */
export function maskMobile(e164: string): string {
  const d = e164.replace(/\D/g, '');
  if (d.length < 4) return '••••';
  return `${e164.startsWith('+91') ? '+91 ' : '+'}••••• •${d.slice(-4)}`;
}

/** "rahul.sharma@example.com" → "ra•••@example.com". */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '•••';
  return `${local.slice(0, Math.min(2, local.length))}•••@${domain}`;
}

export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

// ── Error wording (API-CONTRACT-AUTH.md, "OTP errors") ──

/** What went wrong with a code, as the screens show it. */
export type OtpProblem = 'wrong' | 'expired' | 'locked' | 'too_many_failures' | 'cooldown' | 'rate_limited' | 'sms_unavailable' | 'other';

export interface ErrLike { status?: number; code?: string; message?: string; details?: unknown }

export function otpProblem(err: ErrLike | null | undefined): OtpProblem {
  switch (err?.code) {
    case 'OTP_INVALID':
      return 'wrong';
    case 'OTP_EXPIRED':
      return 'expired';
    case 'OTP_LOCKED':
      return 'locked';
    case 'OTP_TOO_MANY_FAILURES':
      return 'too_many_failures';
    case 'OTP_RESEND_COOLDOWN':
      return 'cooldown';
    case 'SMS_UNAVAILABLE':
      return 'sms_unavailable';
    case 'RATE_LIMITED':
      return 'rate_limited';
  }
  return err?.status === 429 ? 'rate_limited' : 'other';
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const attemptsLeft = (err: ErrLike | null | undefined) => num((err?.details as { attemptsLeft?: unknown } | undefined)?.attemptsLeft);
export const retryAfterSec = (err: ErrLike | null | undefined) => num((err?.details as { retryAfterSec?: unknown } | undefined)?.retryAfterSec);

/**
 * The message for a failed code. It never says whether an account exists: the "send a code" answers are the
 * same either way, so a code for an unknown address simply "is not right".
 */
export function otpMessage(err: ErrLike | null | undefined): string {
  switch (otpProblem(err)) {
    case 'wrong': {
      const left = attemptsLeft(err);
      if (left === 0) return 'That code is not right, and no tries are left. Ask for a new code.';
      return `That code is not right. Check the latest message and try again.${left ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}`;
    }
    case 'expired':
      return 'This code has expired. Ask for a new code.';
    case 'locked':
      return 'Too many wrong codes. Ask for a new code to try again.';
    case 'too_many_failures':
      return 'Too many wrong codes in the last hour. For your security, try again in an hour.';
    case 'cooldown':
      return 'A code was sent a moment ago. Wait for the timer, then ask again.';
    case 'rate_limited':
      return 'Too many codes asked for in a short time. Wait a few minutes, then try again.';
    case 'sms_unavailable':
      return 'Text messages cannot be sent right now. Use e-mail instead, or try again later.';
    default:
      return err?.message || 'Something went wrong. Try again.';
  }
}

/** No new code can be asked for either (too many wrong codes for this address in the last hour): hide "Resend". */
export const resendBlocked = (err: ErrLike | null | undefined) => otpProblem(err) === 'too_many_failures';

/** After this answer the code box is useless until a new code is sent. */
export function needsNewCode(err: ErrLike | null | undefined): boolean {
  const p = otpProblem(err);
  return p === 'expired' || p === 'locked' || p === 'too_many_failures' || (p === 'wrong' && attemptsLeft(err) === 0);
}

// ── Sessions ──

export interface SessionRow {
  id: string;
  client: 'web' | 'mobile';
  deviceId?: string | null;
  platform?: string | null;
  model?: string | null;
  userAgent?: string | null;
  signedInAt: string;
  lastActiveAt: string;
  current: boolean;
}

const PLATFORM: Record<string, string> = { android: 'Android', ios: 'iOS', simulator: 'Simulator' };

export function browserFromAgent(ua?: string | null): string | null {
  if (!ua) return null;
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return null;
}

export function osFromAgent(ua?: string | null): string | null {
  if (!ua) return null;
  if (/Windows/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

/** A short name for a sign-in: "Edge on Windows" / "Web browser", "Pixel 7" / "TimeSync phone app", and its platform. */
export function sessionLabel(s: SessionRow): { title: string; platform: string } {
  if (s.client === 'mobile') {
    const p = s.platform && s.platform !== 'unknown' ? (PLATFORM[s.platform] ?? s.platform) : null;
    return { title: s.model || 'TimeSync phone app', platform: p ? `Phone app · ${p}` : 'Phone app' };
  }
  const browser = browserFromAgent(s.userAgent);
  const os = osFromAgent(s.userAgent);
  return { title: browser ? (os ? `${browser} on ${os}` : browser) : 'Web browser', platform: os ? `Web · ${os}` : 'Web' };
}

/** This device first, then the most recently used. */
export function sortSessions<T extends SessionRow>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt));
}

/**
 * Why an answer means this browser is no longer signed in: `expired` (401, after a refresh failed) or `suspended`
 * (403 COMPANY_SUSPENDED: the platform suspended the company and ended its sessions). Anything else is an ordinary error.
 */
export function signedOutReason(status: number, code: string | null | undefined): 'expired' | 'suspended' | null {
  if (status === 401) return 'expired';
  if (status === 403 && code === 'COMPANY_SUSPENDED') return 'suspended';
  return null;
}

/** The note on the sign-in screen for `/login?reason=…`. */
export function signInNotice(reason: string | null | undefined): string | null {
  if (reason === 'suspended') return 'Your company’s TimeSync account is suspended, so you have been signed out. Contact TimeSync support to reactivate it.';
  return null;
}

/** What the public sign-in screens may offer (GET /auth/options); without an answer, assume no SMS. */
export function recoveryChannels(options: { smsAvailable?: boolean } | null | undefined): Array<'email' | 'phone'> {
  return options?.smsAvailable === true ? ['email', 'phone'] : ['email'];
}
