/** Shared by the OTP and account-recovery tests: reading delivered codes and resetting the limits between tests. */
import request from 'supertest';
import type { Express } from 'express';
import { config } from '../src/config.js';
import { q } from '../src/db/pool.js';
import { otpTestOutbox } from '../src/lib/otp.js';

const defaults = { ...config.otp };
/** Generous limits for tests about something else; each limit test lowers its own. */
export function relaxOtpLimits() {
  // The sign-up switch is a test's own choice (describe-level), not a limit.
  Object.assign(config.otp, { ...defaults, signupEmailOtp: config.otp.signupEmailOtp, perDestinationHour: 1000, perAccountHour: 1000, perDeviceHour: 1000, perIpHour: 1000 });
}
export function restoreOtpDefaults() {
  Object.assign(config.otp, defaults);
}

/** The latest code delivered to an address or number (e-mail compared lower-case). */
export function lastCode(to: string, purpose?: string) {
  const want = to.includes('@') ? to.toLowerCase() : to;
  const m = [...otpTestOutbox].reverse().find((x) => x.to === want && (!purpose || x.purpose === purpose));
  if (!m) throw new Error(`no code delivered to ${to}${purpose ? ` for ${purpose}` : ''}`);
  return m.code;
}
export const deliveredTo = (to: string) => otpTestOutbox.filter((x) => x.to === (to.includes('@') ? to.toLowerCase() : to)).length;

/** A wrong code for `code` (same length, never equal). */
export const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

/** Lets a new code be asked for at once (the cooldown is tested on its own). */
export const skipCooldown = () => q(`UPDATE otp_challenges SET resend_after = now() - interval '1 second' WHERE resend_after > now()`);

/** A fresh network address per call, so per-address limiters of one test do not leak into the next. */
let n = 0;
export const nextIp = () => `198.18.${Math.floor(++n / 250) % 250}.${(n % 250) + 1}`;

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

export function post(app: Express, path: string, body: unknown, ip = nextIp()) {
  return request(app).post(`/api/v1/auth${path}`).set('X-Forwarded-For', ip).send(body as object);
}
