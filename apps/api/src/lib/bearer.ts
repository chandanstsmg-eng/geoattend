import crypto from 'node:crypto';

/**
 * Whether an Authorization header carries `Bearer <secret>`. Constant time whatever the lengths: both sides are
 * hashed first, so neither the secret's value nor its length can be learnt from response times. An empty secret
 * never matches.
 */
export function bearerMatches(header: string | undefined, secret: string): boolean {
  if (!secret) return false;
  const given = String(header ?? '');
  const digest = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest();
  return crypto.timingSafeEqual(digest(given), digest(`Bearer ${secret}`));
}
