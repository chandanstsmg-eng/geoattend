/**
 * lib/sms: number normalisation and masking, the request each real provider would receive (fetch mocked: no
 * credentials exist, so real sending is BLOCKED — docs/billing/OTP_AUTHENTICATION_REPORT.md), the development `log`
 * provider (kept in memory, never printed), and the production configuration rules for SMS and codes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { config, otpSmsConfigErrors, productionConfigErrors } from '../src/config.js';
import { logger } from '../src/lib/logger.js';
import { sendSms, smsAvailable, smsOutbox, smsTransport, SmsSendError, SmsUnavailableError } from '../src/lib/sms/index.js';
import { maskEmail, maskPhone, normalizePhone } from '../src/lib/sms/phone.js';

const saved = { ...config.sms };
const realFetch = smsTransport.fetch;
afterEach(() => {
  Object.assign(config.sms, saved);
  smsTransport.fetch = realFetch;
});

function mockFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  smsTransport.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

const msg = { to: '+919876543210', template: 'otp' as const, data: { code: '042917', expiresInMinutes: 5, purpose: 'PASSWORD_RESET' } };

describe('mobile numbers', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['0091 9876543210', '+919876543210'],
    ['+1 (415) 555-0134', '+14155550134'],
    ['+44 7700 900123', '+447700900123'],
  ])('%s → %s', (input, out) => expect(normalizePhone(input)).toBe(out));

  it.each(['', '12345', '5876543210', '+91 12345 67890', 'abc9876543210', '+0123456789', '9'.repeat(41)])('refuses %j', (input) => expect(normalizePhone(input)).toBeNull());

  it('masks numbers and addresses', () => {
    expect(maskPhone('+919876543210')).toBe('+91 ••••••3210');
    expect(maskEmail('Asha.Rao@example.com')).toBe('A•••@example.com');
  });
});

describe('providers (request shapes, fetch mocked)', () => {
  it('msg91: Flow API with the DLT template id, authkey header, number without +, code in the template variable', async () => {
    Object.assign(config.sms, { provider: 'msg91', msg91AuthKey: 'test-auth-key', msg91OtpTemplateId: 'tmpl-123', msg91OtpVar: 'otp' });
    const calls = mockFetch(200, { type: 'success', message: '3763646c3058313530393234' });
    expect(await sendSms(msg)).toEqual({ providerMessageId: '3763646c3058313530393234' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://control.msg91.com/api/v5/flow');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ authkey: 'test-auth-key', 'content-type': 'application/json' });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ template_id: 'tmpl-123', short_url: '0', recipients: [{ mobiles: '919876543210', otp: '042917', minutes: '5' }] });
  });

  it('msg91: an error answer is a send error (the code is not in its message)', async () => {
    Object.assign(config.sms, { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't' });
    mockFetch(200, { type: 'error', message: 'Invalid authkey' });
    const err = await sendSms(msg).catch((e) => e);
    expect(err).toBeInstanceOf(SmsSendError);
    expect(String(err.message)).not.toContain('042917');
  });

  it('twilio: Messages API, basic auth, form body with To, From and the text', async () => {
    const sid = 'AC' + '0'.repeat(32);
    Object.assign(config.sms, { provider: 'twilio', twilioAccountSid: sid, twilioAuthToken: 'tok', twilioFrom: '+15005550006' });
    const calls = mockFetch(201, { sid: 'SM' + '1'.repeat(32), status: 'queued' });
    expect(await sendSms(msg)).toEqual({ providerMessageId: 'SM' + '1'.repeat(32) });
    expect(calls[0]!.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`);
    expect(calls[0]!.init.headers).toMatchObject({ authorization: `Basic ${Buffer.from(`${sid}:tok`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' });
    const form = new URLSearchParams(String(calls[0]!.init.body));
    expect(form.get('To')).toBe('+919876543210');
    expect(form.get('From')).toBe('+15005550006');
    expect(form.get('Body')).toContain('042917');
    expect(form.get('Body')).toContain('5 minutes');
  });

  it('twilio: a messaging service SID is sent as MessagingServiceSid; HTTP errors are send errors', async () => {
    Object.assign(config.sms, { provider: 'twilio', twilioAccountSid: 'AC' + 'a'.repeat(32), twilioAuthToken: 'tok', twilioFrom: 'MG' + 'b'.repeat(32) });
    const calls = mockFetch(400, { code: 21211, message: 'Invalid To' });
    await expect(sendSms(msg)).rejects.toBeInstanceOf(SmsSendError);
    const form = new URLSearchParams(String(calls[0]!.init.body));
    expect(form.get('MessagingServiceSid')).toBe('MG' + 'b'.repeat(32));
    expect(form.has('From')).toBe(false);
  });

  it('an unreachable provider is a send error', async () => {
    Object.assign(config.sms, { provider: 'twilio', twilioAccountSid: 'AC' + 'a'.repeat(32), twilioAuthToken: 'tok', twilioFrom: '+15005550006' });
    smsTransport.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(sendSms(msg)).rejects.toBeInstanceOf(SmsSendError);
  });

  it('none: no SMS at all', async () => {
    config.sms.provider = 'none';
    expect(smsAvailable()).toBe(false);
    await expect(sendSms(msg)).rejects.toBeInstanceOf(SmsUnavailableError);
  });
});

describe('the log provider (development and tests)', () => {
  it('keeps the message in memory and never writes the code to the log', async () => {
    config.sms.provider = 'log';
    const lines: string[] = [];
    const original = logger.info.bind(logger);
    (logger as any).info = (...args: unknown[]) => {
      lines.push(JSON.stringify(args));
      return original(...(args as [any]));
    };
    try {
      const before = smsOutbox.length;
      await sendSms(msg);
      expect(smsOutbox.length).toBe(before + 1);
      expect(smsOutbox.at(-1)).toMatchObject({ to: '+919876543210', data: { code: '042917' } });
    } finally {
      (logger as any).info = original;
    }
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).not.toContain('042917');
      expect(l).not.toContain('9876543210');
    }
  });
});

describe('production configuration', () => {
  const good = {
    JWT_SECRET: 'a'.repeat(20) + 'Xk39fjq0pq2mz8vbn4',
    STORAGE_SIGNING_KEY: 'b'.repeat(20) + 'Hq72ksl1x9wq0zma3c',
  };
  it('refuses SMS_PROVIDER=log, and lists what each real provider needs', () => {
    expect(productionConfigErrors({ ...good, SMS_PROVIDER: 'log' }).join('\n')).toContain('SMS_PROVIDER=log is for development and tests only');
    expect(otpSmsConfigErrors({ SMS_PROVIDER: 'msg91' })).toEqual([expect.stringContaining('MSG91_AUTH_KEY'), expect.stringContaining('MSG91_OTP_TEMPLATE_ID')]);
    expect(otpSmsConfigErrors({ SMS_PROVIDER: 'msg91', MSG91_AUTH_KEY: 'real-key-1', MSG91_OTP_TEMPLATE_ID: '64f0c0ffee' })).toEqual([]);
    expect(otpSmsConfigErrors({ SMS_PROVIDER: 'twilio' })).toHaveLength(3);
    expect(otpSmsConfigErrors({ SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC' + 'f'.repeat(32), TWILIO_AUTH_TOKEN: 'tok3n', TWILIO_FROM: '+15005550006' })).toEqual([]);
    expect(otpSmsConfigErrors({ SMS_PROVIDER: 'carrier-pigeon' })).toEqual([expect.stringContaining('none, msg91 or twilio')]);
    // Unset: no SMS, which is allowed (phone features are simply off).
    expect(otpSmsConfigErrors({})).toEqual([]);
  });

  it('refuses turning off the sign-up e-mail code, weak or reused OTP secrets, and out-of-range timings', () => {
    expect(otpSmsConfigErrors({ SIGNUP_EMAIL_OTP: 'false' })).toEqual([expect.stringContaining('SIGNUP_EMAIL_OTP')]);
    expect(otpSmsConfigErrors({ SIGNUP_EMAIL_OTP: 'true' })).toEqual([]);
    expect(otpSmsConfigErrors({ OTP_SECRET: 'short' })).toEqual([expect.stringContaining('OTP_SECRET')]);
    expect(otpSmsConfigErrors({ OTP_SECRET: 'z'.repeat(40), JWT_SECRET: 'z'.repeat(40) })).toEqual([expect.stringContaining('different')]);
    expect(otpSmsConfigErrors({ OTP_TTL_SEC: '30' })).toEqual([expect.stringContaining('OTP_TTL_SEC')]);
    expect(otpSmsConfigErrors({ OTP_MAX_ATTEMPTS: '50' })).toEqual([expect.stringContaining('OTP_MAX_ATTEMPTS')]);
    expect(otpSmsConfigErrors({ OTP_RESEND_COOLDOWN_SEC: '5' })).toEqual([expect.stringContaining('OTP_RESEND_COOLDOWN_SEC')]);
  });

  it('the log provider sends nothing in production even if the check were bypassed', async () => {
    Object.assign(config.sms, { provider: 'log' });
    const prod = config.isProduction;
    (config as any).isProduction = true;
    try {
      expect(smsAvailable()).toBe(false);
      await expect(sendSms(msg)).rejects.toBeInstanceOf(SmsUnavailableError);
    } finally {
      (config as any).isProduction = prod;
    }
  });
});
