/**
 * Rate-limit ceilings. Tests sign in hundreds of times, so they run with a ceiling they never reach, except a test that
 * sets `realLimitsInTests.on` to check the production numbers themselves (test/audit-auth-hardening.test.ts).
 * The ceiling is read on every request (express-rate-limit accepts a function), so a test can switch it.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';

export const realLimitsInTests = { on: false };

/** `limit` for express-rate-limit: the production ceiling, or 1000 while tests run (unless they ask for the real one). */
export const ceiling = (production: number) => () => (config.isTest && !realLimitsInTests.on ? 1000 : production);

const tooMany = { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } };

/**
 * Refreshing a sign-in: per network address (a phone refreshes about every 15 minutes, so 300 in 15 minutes leaves
 * room for a whole office behind one address), and per refresh token. A refresh token works once (plus a retry
 * after a lost answer), so more than 10 uses of the same one in a minute is a stolen copy or a broken client.
 * `cookieName`: where a browser keeps the token (`ga_rt` for companies, `ga_prt` for the platform console).
 */
export function refreshLimiters(cookieName: string) {
  const tokenOf = (req: Request) => String((req.body as any)?.refreshToken ?? req.cookies?.[cookieName] ?? '');
  return [
    rateLimit({ windowMs: 15 * 60_000, limit: ceiling(300), standardHeaders: 'draft-8', legacyHeaders: false, message: tooMany }),
    rateLimit({
      windowMs: 60_000,
      limit: ceiling(10),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      // Hashed: the limiter's memory never holds a usable token.
      keyGenerator: (req) => `refresh|${crypto.createHash('sha256').update(tokenOf(req)).digest('hex')}`,
      skip: (req) => !tokenOf(req),
      message: tooMany,
    }),
  ];
}
