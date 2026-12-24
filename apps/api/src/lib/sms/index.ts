/**
 * Text messages (docs/billing/DESIGN.md › Shared interfaces › SMS).
 *
 *   sendSms({ to, template: 'otp', data }) → { providerMessageId }
 *
 * Providers, chosen by SMS_PROVIDER:
 *  - `none`   no SMS (production default): sendSms throws SmsUnavailableError; phone features are hidden.
 *  - `log`    development and tests only (refused in production by productionConfigErrors): the message is kept in
 *             an in-memory outbox (`smsOutbox`) that tests read. Nothing is sent and the text is NEVER logged.
 *  - `msg91`  MSG91 Flow API with a DLT-approved template (India).
 *  - `twilio` Twilio Programmable Messaging. UNVERIFIED for India: DLT handling through Twilio is not confirmed
 *             (docs/billing/research/OTP_SMS_INDIA.md); MSG91 is the recommended provider.
 * Real sending has not been run against either provider (no credentials): see docs/billing/OTP_AUTHENTICATION_REPORT.md.
 */
import { config } from '../../config.js';
import { logger } from '../logger.js';
import { maskPhone } from './phone.js';

export type SmsTemplate = 'otp';
export interface SendSmsInput {
  /** E.164, e.g. +919876543210 (normalizePhone). */
  to: string;
  template: SmsTemplate;
  data: { code: string; expiresInMinutes: number; purpose?: string };
}
export interface SendSmsResult { providerMessageId: string | null }

export class SmsUnavailableError extends Error {
  constructor() {
    super('No SMS provider is configured (SMS_PROVIDER).');
  }
}
export class SmsSendError extends Error {}

/** Messages "sent" by the `log` provider (development/test only). Holds codes, so it is never written to logs. */
export const smsOutbox: Array<SendSmsInput & { at: Date }> = [];

export const smsAvailable = () => config.sms.provider !== 'none' && !(config.isProduction && config.sms.provider === 'log');

/** The message text, for providers that take free text (Twilio). MSG91 renders its own DLT template. */
export function smsText(input: SendSmsInput) {
  // Exactly the DLT-registered text (docs/billing/OTP_AUTHENTICATION_REPORT.md): carriers block any difference.
  return `${input.data.code} is your iamin365 verification code. It is valid for ${input.data.expiresInMinutes} minutes. Do not share it with anyone.`;
}

type Fetch = typeof fetch;
/** Swappable in tests (request shapes are checked with a mocked fetch). */
export const smsTransport: { fetch: Fetch } = { fetch: (...a) => fetch(...a) };

async function post(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.sms.timeoutMs);
  try {
    return await smsTransport.fetch(url, { ...init, signal: ctrl.signal });
  } catch (err) {
    throw new SmsSendError(`SMS provider unreachable: ${(err as Error).name}`);
  } finally {
    clearTimeout(timer);
  }
}

/** MSG91 Flow API: the template (registered on DLT) holds the text; the code goes in its variable. */
export async function sendMsg91(input: SendSmsInput): Promise<SendSmsResult> {
  const { msg91AuthKey, msg91OtpTemplateId, msg91OtpVar, msg91SenderId } = config.sms;
  if (!msg91AuthKey || !msg91OtpTemplateId) throw new SmsUnavailableError();
  const res = await post('https://control.msg91.com/api/v5/flow', {
    method: 'POST',
    headers: { authkey: msg91AuthKey, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      template_id: msg91OtpTemplateId,
      short_url: '0',
      ...(msg91SenderId ? { sender: msg91SenderId } : {}),
      recipients: [{ mobiles: input.to.replace(/^\+/, ''), [msg91OtpVar]: input.data.code, minutes: String(input.data.expiresInMinutes) }],
    }),
  });
  const body: any = await res.json().catch(() => null);
  if (!res.ok || body?.type === 'error') throw new SmsSendError(`MSG91 refused the message (HTTP ${res.status})`);
  return { providerMessageId: typeof body?.message === 'string' ? body.message : body?.request_id ?? null };
}

/** Twilio Messages API (form-encoded, basic auth with the account SID and auth token). */
export async function sendTwilio(input: SendSmsInput): Promise<SendSmsResult> {
  const { twilioAccountSid: sid, twilioAuthToken: token, twilioFrom: from } = config.sms;
  if (!sid || !token || !from) throw new SmsUnavailableError();
  const form = new URLSearchParams({ To: input.to, Body: smsText(input) });
  form.set(from.startsWith('MG') ? 'MessagingServiceSid' : 'From', from);
  const res = await post(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString(),
  });
  const body: any = await res.json().catch(() => null);
  if (!res.ok) throw new SmsSendError(`Twilio refused the message (HTTP ${res.status}${body?.code ? `, code ${body.code}` : ''})`);
  return { providerMessageId: body?.sid ?? null };
}

export async function sendSms(input: SendSmsInput): Promise<SendSmsResult> {
  const provider = config.sms.provider;
  if (provider === 'log') {
    if (config.isProduction) throw new SmsUnavailableError();
    smsOutbox.push({ ...input, at: new Date() });
    // Never the text or the code: only that a message would have gone, and to which masked number.
    logger.info({ to: maskPhone(input.to), template: input.template }, 'SMS kept in the development outbox (SMS_PROVIDER=log); nothing was sent');
    return { providerMessageId: null };
  }
  if (provider === 'msg91') return sendMsg91(input);
  if (provider === 'twilio') return sendTwilio(input);
  throw new SmsUnavailableError();
}
