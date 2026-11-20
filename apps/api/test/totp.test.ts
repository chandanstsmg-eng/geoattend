/** The authenticator-code arithmetic behind platform two-step sign-in (lib/totp.ts), against the RFC test vectors. */
import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUrl, totp, totpStep, verifyTotp } from '../src/lib/totp.js';

// RFC 4226 appendix D and RFC 6238 appendix B use this ASCII secret for HMAC-SHA1.
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC 4226 HOTP test values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(RFC_SECRET, counter)).toBe(code));
  });

  it('matches the RFC 6238 SHA-1 test values (8 digits)', () => {
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];
    for (const [t, code] of vectors) expect(totp(RFC_SECRET, t * 1000, 8)).toBe(code);
  });

  it('base32 round-trips, ignoring case, spaces and padding', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('mzxw 6ytb oi==').toString()).toBe('foobar');
    const random = Buffer.from(Array.from({ length: 20 }, (_, i) => (i * 37) % 256));
    expect(base32Decode(base32Encode(random))).toEqual(random);
    expect(() => base32Decode('not base32!')).toThrow();
  });

  it('accepts the current code and one step either side, nothing further, and never the same step twice', () => {
    const at = 1_700_000_000_000;
    const now = totpStep(at);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at), { atMs: at })).toBe(now);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at - 30_000), { atMs: at })).toBe(now - 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at + 30_000), { atMs: at })).toBe(now + 1);
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at - 90_000), { atMs: at })).toBeNull();
    // Already used (or older than the last used): refused.
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at), { atMs: at, lastStep: now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at - 30_000), { atMs: at, lastStep: now - 1 })).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', { atMs: at })).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', { atMs: at })).toBeNull();
  });

  it('builds the otpauth link authenticator apps read', () => {
    const url = otpauthUrl({ secret: Buffer.from('foobar'), account: 'ops@example.com', issuer: 'GeoAttend Platform' });
    expect(url).toBe('otpauth://totp/GeoAttend%20Platform%3Aops%40example.com?secret=MZXW6YTBOI&issuer=GeoAttend+Platform&algorithm=SHA1&digits=6&period=30');
  });
});
