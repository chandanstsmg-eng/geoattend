import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attemptsLeft,
  cleanOtp,
  codeLengthOf,
  cooldownUntil,
  formatCountdown,
  looksLikeEmail,
  maskEmail,
  maskMobile,
  needsNewCode,
  normalizeMobile,
  otpComplete,
  otpMessage,
  otpProblem,
  passwordProblem,
  passwordRules,
  passwordStrength,
  resendBlocked,
  resendAt,
  retryAfterSec,
  secondsLeft,
  sessionLabel,
  sortSessions,
} from './auth-flow.ts';

test('a code is reduced to its six digits, whatever was pasted', () => {
  assert.equal(cleanOtp('123 456'), '123456');
  assert.equal(cleanOtp('123-456'), '123456');
  assert.equal(cleanOtp('Your code is 012345.'), '012345');
  assert.equal(cleanOtp('12345678'), '123456');
  assert.equal(otpComplete('012345'), true);
  assert.equal(otpComplete('12345'), false);
  assert.equal(otpComplete('12345a'), false);
});

test('the code length comes from the challenge (OTP_LENGTH on the server)', () => {
  assert.equal(codeLengthOf({ codeLength: 8 }), 8);
  assert.equal(codeLengthOf({ codeLength: 4 }), 4);
  assert.equal(codeLengthOf({}), 6);
  assert.equal(codeLengthOf({ codeLength: 99 }), 6);
  assert.equal(codeLengthOf(null), 6);
  assert.equal(cleanOtp('1234 5678 9', 8), '12345678');
  assert.equal(otpComplete('12345678', 8), true);
  assert.equal(otpComplete('123456', 8), false);
  assert.equal(otpComplete('0123', 4), true);
});

test('the password rules are the API rule: 10+ characters, a letter and a number', () => {
  assert.deepEqual(passwordRules('abc').map((r) => r.ok), [false, true, false]);
  assert.deepEqual(passwordRules('abcdefghij1').map((r) => r.ok), [true, true, true]);
  assert.equal(passwordProblem('short1'), 'The password must be at least 10 characters.');
  assert.equal(passwordProblem('abcdefghijk'), 'The password must contain letters and numbers.');
  assert.equal(passwordProblem('1234567890'), 'The password must contain letters and numbers.');
  assert.equal(passwordProblem('abcdefghij1', 'abcdefghij2'), 'The two passwords are not the same.');
  assert.equal(passwordProblem('abcdefghij1', 'abcdefghij1'), null);
  assert.equal(passwordProblem('abcdefghij1'), null);
});

test('strength is 0 until the rules pass, and grows with length and variety', () => {
  assert.equal(passwordStrength('abc1'), 0);
  assert.equal(passwordStrength('abcdefghij1'), 1);
  assert.equal(passwordStrength('abcdefghijklm1'), 2);
  assert.equal(passwordStrength('Abcdefghijklm1!'), 3);
});

test('the resend countdown', () => {
  const now = 1_000_000;
  assert.equal(secondsLeft(now + 59_100, now), 60);
  assert.equal(secondsLeft(now - 5000, now), 0);
  assert.equal(secondsLeft(null, now), 0);
  assert.equal(formatCountdown(75), '1:15');
  assert.equal(formatCountdown(9), '0:09');
  assert.equal(formatCountdown(-3), '0:00');
});

test('resend uses the server time when plausible, otherwise a minute from now', () => {
  const now = Date.parse('2026-11-29T10:00:00Z');
  assert.equal(resendAt('2026-11-29T10:00:45Z', now), now + 45_000);
  assert.equal(resendAt('2026-11-29T09:59:00Z', now), now + 60_000, 'a clock behind the server');
  assert.equal(resendAt('2026-11-29T11:00:00Z', now), now + 60_000, 'a clock far ahead');
  assert.equal(resendAt(null, now, 30), now + 30_000);
  assert.equal(cooldownUntil(12, now), now + 12_000);
  assert.equal(cooldownUntil(null, now), now + 30_000);
});

test('mobile numbers: Indian forms become +91, others need the + form', () => {
  for (const raw of ['9876543210', '98765 43210', '098765 43210', '+91 98765-43210', '919876543210', '+919876543210']) {
    assert.equal(normalizeMobile(raw), '+919876543210', raw);
  }
  assert.equal(normalizeMobile('12345'), null);
  assert.equal(normalizeMobile('5876543210'), null, 'Indian mobiles start with 6-9');
  assert.equal(normalizeMobile('+44 7700 900123'), '+447700900123');
  assert.equal(normalizeMobile('+91 12345'), null);
  assert.equal(normalizeMobile(''), null);
});

test('masked destinations and e-mail shape', () => {
  assert.equal(maskMobile('+919876543210'), '+91 ••••• •3210');
  assert.equal(maskEmail('rahul@example.com'), 'ra•••@example.com');
  assert.equal(maskEmail('a@x.in'), 'a•••@x.in');
  assert.equal(looksLikeEmail(' owner@sample.test '), true);
  assert.equal(looksLikeEmail('owner@'), false);
});

test('OTP errors map to plain messages; attempts left are shown', () => {
  const wrong = { status: 400, code: 'OTP_INVALID', message: 'x', details: { attemptsLeft: 3 } };
  assert.equal(otpProblem(wrong), 'wrong');
  assert.equal(attemptsLeft(wrong), 3);
  assert.match(otpMessage(wrong), /not right.*3 tries left/);
  assert.match(otpMessage({ code: 'OTP_INVALID', details: { attemptsLeft: 1 } }), /1 try left/);
  assert.doesNotMatch(otpMessage({ code: 'OTP_INVALID' }), /left/);
  assert.equal(needsNewCode(wrong), false);
  assert.equal(needsNewCode({ code: 'OTP_INVALID', details: { attemptsLeft: 0 } }), true);

  assert.equal(otpProblem({ code: 'OTP_EXPIRED' }), 'expired');
  assert.equal(needsNewCode({ code: 'OTP_EXPIRED' }), true);
  assert.equal(otpProblem({ code: 'OTP_LOCKED' }), 'locked');
  assert.equal(needsNewCode({ code: 'OTP_LOCKED' }), true);
  assert.match(otpMessage({ code: 'OTP_LOCKED' }), /Too many wrong codes/);

  const cool = { status: 429, code: 'OTP_RESEND_COOLDOWN', details: { retryAfterSec: 40 } };
  assert.equal(otpProblem(cool), 'cooldown');
  assert.equal(retryAfterSec(cool), 40);
  assert.equal(otpProblem({ status: 429, code: 'HTTP_429' }), 'rate_limited');
  assert.equal(otpProblem({ status: 503, code: 'SMS_UNAVAILABLE' }), 'sms_unavailable');

  const failures = { status: 429, code: 'OTP_TOO_MANY_FAILURES' };
  assert.equal(otpProblem(failures), 'too_many_failures');
  assert.match(otpMessage(failures), /try again in an hour/);
  assert.equal(needsNewCode(failures), true);
  assert.equal(resendBlocked(failures), true);
  assert.equal(resendBlocked({ code: 'OTP_LOCKED' }), false);
  assert.equal(otpMessage({ status: 400, code: 'WEAK_PASSWORD', message: 'Password must be at least 10 characters.' }), 'Password must be at least 10 characters.');
});

test('no OTP message says whether an account exists', () => {
  for (const code of ['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED', 'OTP_TOO_MANY_FAILURES', 'OTP_RESEND_COOLDOWN', 'RATE_LIMITED']) {
    assert.doesNotMatch(otpMessage({ code }), /account|not found|no user|registered/i, code);
  }
});

test('sessions: names from the phone or the browser, this device first', () => {
  const base = { signedInAt: '2026-11-01T00:00:00Z', current: false };
  assert.deepEqual(sessionLabel({ ...base, id: '1', client: 'mobile', platform: 'android', model: 'Pixel 7', lastActiveAt: '2026-11-02T00:00:00Z' }), { title: 'Pixel 7', platform: 'Phone app · Android' });
  assert.deepEqual(sessionLabel({ ...base, id: '1', client: 'mobile', platform: null, lastActiveAt: '2026-11-02T00:00:00Z' }), { title: 'iamin365 phone app', platform: 'Phone app' });
  const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0';
  assert.deepEqual(sessionLabel({ ...base, id: '2', client: 'web', userAgent: edge, lastActiveAt: '2026-11-02T00:00:00Z' }), { title: 'Edge on Windows', platform: 'Web · Windows' });
  assert.deepEqual(sessionLabel({ ...base, id: '2', client: 'web', userAgent: null, lastActiveAt: '2026-11-02T00:00:00Z' }), { title: 'Web browser', platform: 'Web' });

  const rows = [
    { ...base, id: 'old', client: 'web' as const, lastActiveAt: '2026-11-01T00:00:00Z' },
    { ...base, id: 'new', client: 'web' as const, lastActiveAt: '2026-11-05T00:00:00Z' },
    { ...base, id: 'me', client: 'web' as const, lastActiveAt: '2026-11-03T00:00:00Z', current: true },
  ];
  assert.deepEqual(sortSessions(rows).map((r) => r.id), ['me', 'new', 'old']);
});

test('signed out: 401 is an expired sign-in, 403 COMPANY_SUSPENDED a suspended company, other errors are not', async () => {
  const { signedOutReason, signInNotice } = await import('./auth-flow.ts');
  assert.equal(signedOutReason(401, 'UNAUTHENTICATED'), 'expired');
  assert.equal(signedOutReason(403, 'COMPANY_SUSPENDED'), 'suspended');
  assert.equal(signedOutReason(403, 'FORBIDDEN'), null);
  assert.equal(signedOutReason(403, 'COMPANY_READ_ONLY'), null);
  assert.match(signInNotice('suspended')!, /suspended/);
  assert.equal(signInNotice(null), null);
});

test('forgot password offers the mobile number only when the server can send SMS', async () => {
  const { recoveryChannels } = await import('./auth-flow.ts');
  assert.deepEqual(recoveryChannels({ smsAvailable: true }), ['email', 'phone']);
  assert.deepEqual(recoveryChannels({ smsAvailable: false }), ['email']);
  assert.deepEqual(recoveryChannels(null), ['email']);
});
