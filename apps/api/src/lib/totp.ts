/**
 * Time-based one-time codes (RFC 6238 TOTP over RFC 4226 HOTP): HMAC-SHA1, 6 digits, 30-second steps — what
 * Google Authenticator, Microsoft Authenticator, 1Password, Authy and the like expect from an otpauth:// link.
 *
 * Small enough to read in full and checked against the RFC test vectors (test/totp.test.ts), so no dependency.
 * A secret is 160 random bits. One step either side of now is accepted, for a phone clock up to 30 s off.
 */
import crypto from 'node:crypto';

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps either side of the current one that are still accepted. */
export const TOTP_WINDOW = 1;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 secret');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => crypto.randomBytes(20);

/** RFC 4226 HOTP value for `counter`, as a zero-padded string of `digits` digits. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', secret).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (atMs = Date.now()) => Math.floor(atMs / 1000 / TOTP_STEP_SECONDS);

export const totp = (secret: Buffer, atMs = Date.now(), digits = TOTP_DIGITS) => hotp(secret, totpStep(atMs), digits);

/**
 * The step a code belongs to, if it is right for now (± TOTP_WINDOW) and later than `lastStep` (a code already
 * used, or an older one, is refused: one code signs in once). Null when it is not accepted.
 */
export function verifyTotp(secret: Buffer, code: string, opts: { atMs?: number; lastStep?: number | null } = {}): number | null {
  const given = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const now = totpStep(opts.atMs);
  let match: number | null = null;
  // Every candidate is compared (constant work), and the comparison itself is constant-time.
  for (let step = now - TOTP_WINDOW; step <= now + TOTP_WINDOW; step++) {
    const ok = crypto.timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(given));
    if (ok && match === null && (opts.lastStep == null || step > opts.lastStep)) match = step;
  }
  return match;
}

/** The otpauth:// link an authenticator app reads from the QR code. */
export function otpauthUrl(o: { secret: Buffer; account: string; issuer: string }) {
  const label = encodeURIComponent(`${o.issuer}:${o.account}`);
  const params = new URLSearchParams({ secret: base32Encode(o.secret), issuer: o.issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}
