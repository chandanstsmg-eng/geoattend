/**
 * Postmark Email API (https://postmarkapp.com/developer/user-guide/send-email-with-api), called with fetch.
 * POST {POSTMARK_API_URL}/email with the server token in X-Postmark-Server-Token. Open and link tracking are off:
 * reset and payment links must reach the reader unchanged, and nobody is tracked.
 *
 * Errors (https://postmarkapp.com/developer/api/overview#error-codes): HTTP 422 carries an ErrorCode. 300 (invalid
 * e-mail / request) and 406 (inactive recipient: bounced, complained or suppressed in Postmark) are permanent; 406 also
 * suppresses the address here. 10 (bad token), 412/413 (account pending / not approved), 429, 5xx and network errors
 * are temporary: the mail waits and is retried once the account or the service is back.
 */
import { config } from '../../../config.js';
import { errorText, redact } from '../../redact.js';
import { EmailSendError, type EmailProvider, type OutgoingEmail } from './types.js';

const SEND_TIMEOUT_MS = 15_000;

export function classifyPostmark(status: number, body: any): EmailSendError {
  const code = Number(body?.ErrorCode);
  // Postmark's message can quote the recipient's address: redact it.
  const message = redact(String(body?.Message ?? '')).slice(0, 200);
  const what = `Postmark HTTP ${status}${Number.isFinite(code) ? ` ErrorCode ${code}` : ''}${message ? `: ${message}` : ''}`;
  if (status === 422 && code === 406) return new EmailSendError(what, true, 'PROVIDER_INACTIVE');
  if (status === 422 && [10, 412, 413].includes(code)) return new EmailSendError(what, false);
  if (status === 401 || status === 429 || status >= 500 || status === 408) return new EmailSendError(what, false);
  if (status === 422 || status === 413 || status === 415 || status === 400) return new EmailSendError(what, true);
  return new EmailSendError(what, false);
}

export const postmarkProvider: EmailProvider = {
  name: 'postmark',
  async send(m: OutgoingEmail) {
    const token = config.email.postmark.serverToken;
    if (!token) throw new EmailSendError('POSTMARK_SERVER_TOKEN is not set', false);
    const body = {
      From: m.from,
      To: m.to,
      ...(m.replyTo ? { ReplyTo: m.replyTo } : {}),
      Subject: m.subject,
      HtmlBody: m.html,
      TextBody: m.text,
      MessageStream: config.email.postmark.messageStream,
      Tag: m.template,
      Metadata: { timesync_message: m.id, category: m.category },
      TrackOpens: false,
      TrackLinks: 'None',
      Attachments: m.attachments.map((a) => ({ Name: a.filename, Content: a.content.toString('base64'), ContentType: a.contentType, ...(a.cid ? { ContentID: `cid:${a.cid}` } : {}) })),
    };
    let res: Response;
    try {
      res = await fetch(`${config.email.postmark.apiUrl.replace(/\/+$/, '')}/email`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': token },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (err) {
      throw new EmailSendError(`Postmark unreachable: ${redact(errorText(err)).slice(0, 200)}`, false);
    }
    const json: any = await res.json().catch(() => ({}));
    if (res.ok && Number(json?.ErrorCode ?? 0) === 0) return { providerMessageId: typeof json?.MessageID === 'string' ? json.MessageID : null };
    throw classifyPostmark(res.status, json);
  },
};
