/**
 * Amazon SES API v2 SendEmail (https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html), called
 * with fetch and SigV4 (sigv4.ts). The mail is built as MIME by nodemailer (stream transport: nothing is sent by it)
 * and sent as Content.Raw, so the inline logo and PDF attachments travel exactly as with SMTP. Recommended region
 * ap-south-1 (Mumbai). Bounces and complaints come back through SNS (modules/email-events/ses-webhook.ts), matched by
 * the MessageId returned here and the timesync_message tag.
 *
 * Errors (same page): 429 TooManyRequestsException, 5xx, network and the account-level ones (SendingPaused,
 * AccountSuspended, MailFromDomainNotVerified, NotFound: configuration set) are temporary for this mail — it waits
 * until the account is fixed. MessageRejected and BadRequest are permanent.
 */
import nodemailer from 'nodemailer';
import { config } from '../../../config.js';
import { errorText, redact } from '../../redact.js';
import { signV4 } from './sigv4.js';
import { EmailSendError, type EmailProvider, type OutgoingEmail } from './types.js';

const SEND_TIMEOUT_MS = 15_000;
const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });

/** The MIME message, as SES Raw content wants it. */
export async function buildMime(m: OutgoingEmail): Promise<Buffer> {
  const info = await composer.sendMail({
    from: m.from,
    to: m.to,
    replyTo: m.replyTo ?? undefined,
    subject: m.subject,
    html: m.html,
    text: m.text,
    headers: { 'X-TimeSync-Message': m.id },
    attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content, ...(a.cid ? { cid: a.cid, contentDisposition: 'inline' as const } : {}) })),
  });
  return info.message as Buffer;
}

export function classifySes(status: number, type: string, message: string): EmailSendError {
  const what = `SES HTTP ${status}${type ? ` ${type}` : ''}${message ? `: ${redact(message).slice(0, 200)}` : ''}`;
  if (status === 429 || status >= 500 || status === 408 || status === 403) return new EmailSendError(what, false);
  if (/SendingPaused|AccountSuspended|MailFromDomainNotVerified|NotFound|LimitExceeded|Throttl|ExpiredToken|InvalidClientTokenId|SignatureDoesNotMatch/i.test(type)) return new EmailSendError(what, false);
  if (status === 400 && /MessageRejected|BadRequest/i.test(type)) return new EmailSendError(what, true);
  return new EmailSendError(what, status >= 400 && status < 500 && status !== 401);
}

export const sesProvider: EmailProvider = {
  name: 'ses',
  async send(m: OutgoingEmail) {
    const s = config.email.ses;
    if (!s.accessKeyId || !s.secretAccessKey) throw new EmailSendError('AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are not set', false);
    const raw = await buildMime(m);
    const body = JSON.stringify({
      FromEmailAddress: m.from,
      Destination: { ToAddresses: [m.to] },
      ...(m.replyTo ? { ReplyToAddresses: [m.replyTo] } : {}),
      Content: { Raw: { Data: raw.toString('base64') } },
      ...(s.configurationSet ? { ConfigurationSetName: s.configurationSet } : {}),
      // Ids only: tags come back in every event notification. Never a code or a link.
      EmailTags: [
        { Name: 'timesync_message', Value: m.id },
        { Name: 'template', Value: m.template },
      ],
    });
    const url = `${s.apiUrl || `https://email.${s.region}.amazonaws.com`}/v2/email/outbound-emails`;
    const headers = signV4({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body, region: s.region, service: 'ses', accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey, sessionToken: s.sessionToken || undefined });
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    } catch (err) {
      throw new EmailSendError(`SES unreachable: ${redact(errorText(err)).slice(0, 200)}`, false);
    }
    const json: any = await res.json().catch(() => ({}));
    if (res.ok && typeof json?.MessageId === 'string') return { providerMessageId: json.MessageId };
    const type = String(res.headers.get('x-amzn-errortype') ?? json?.__type ?? json?.code ?? '').split(':')[0].split('#').pop() ?? '';
    throw classifySes(res.status, type, String(json?.message ?? json?.Message ?? ''));
  },
};
