/** Mobile numbers in E.164 (+919876543210), and how they are shown back (masked). */
import { config } from '../../config.js';

/**
 * The E.164 form of a number typed by a person, or null when it is not a plausible mobile number.
 * Accepted: +<country><number>; 00<country><number>; a national number of 10 digits or 0 + 10 digits (the default
 * country, +91 unless OTP_DEFAULT_COUNTRY_CODE says otherwise); 91 + 10 digits. Spaces, dashes, dots and brackets are ignored.
 */
export function normalizePhone(input: string, defaultCountry = config.otp.defaultCountryCode): string | null {
  const raw = String(input ?? '').trim();
  if (!raw || raw.length > 40 || !/^[+\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/[\s().-]/g, '');
  if (digits.startsWith('00')) digits = '+' + digits.slice(2);
  let e164: string;
  if (digits.startsWith('+')) e164 = digits;
  else if (/^\d{10}$/.test(digits)) e164 = `+${defaultCountry}${digits}`;
  else if (/^0\d{10}$/.test(digits)) e164 = `+${defaultCountry}${digits.slice(1)}`;
  else if (defaultCountry === '91' && /^91\d{10}$/.test(digits)) e164 = `+${digits}`;
  else return null;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) return null;
  // Indian mobiles are 10 digits starting 6–9.
  if (e164.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(e164)) return null;
  return e164;
}

/** +91 ••••••3210 */
export function maskPhone(e164: string) {
  const cc = e164.startsWith('+91') ? '+91' : e164.slice(0, Math.min(3, e164.length - 4));
  const rest = e164.slice(cc.length);
  return `${cc} ${'•'.repeat(Math.max(0, rest.length - 4))}${rest.slice(-4)}`;
}

/** a•••@example.com */
export function maskEmail(email: string) {
  const [local = '', domain = ''] = String(email).split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}
