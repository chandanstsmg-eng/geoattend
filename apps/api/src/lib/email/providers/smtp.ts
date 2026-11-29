/**
 * SMTP through the existing nodemailer transport (lib/mailer.ts, SMTP_URL). Works with any company mail server,
 * Zoho Mail, Google Workspace (smtp-relay.gmail.com or smtp.gmail.com with an app password) and Amazon SES SMTP.
 * Bounces arrive later as mail to the envelope sender (no webhook): use the provider's own bounce handling or
 * EMAIL_PROVIDER=postmark for automatic suppression.
 */
import { mailer } from '../../mailer.js';
import { errorText, redact } from '../../redact.js';
import { EmailSendError, type EmailProvider, type OutgoingEmail } from './types.js';

/** Connection-level failures that a later attempt may get past. */
const TEMPORARY_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'EAUTH', 'ETLS', 'EPROTOCOL']);

export function classifySmtpError(err: any): EmailSendError {
  const message = redact(errorText(err)).slice(0, 300);
  const rc = Number(err?.responseCode);
  if (Number.isFinite(rc) && rc >= 500 && rc < 600) {
    // 550/551/553: mailbox unknown or refused. 552/554: content or policy rejected. Not worth repeating.
    return new EmailSendError(`SMTP ${rc}: ${message}`, true, rc === 550 || rc === 551 || rc === 553 ? 'HARD_BOUNCE' : null);
  }
  if (Number.isFinite(rc) && rc >= 400 && rc < 500) return new EmailSendError(`SMTP ${rc}: ${message}`, false);
  if (err?.code === 'EENVELOPE') return new EmailSendError(`SMTP envelope refused: ${message}`, true);
  if (TEMPORARY_CODES.has(err?.code)) return new EmailSendError(`SMTP ${err.code}: ${message}`, false);
  return new EmailSendError(`SMTP: ${message}`, false);
}

export const smtpProvider: EmailProvider = {
  name: 'smtp',
  async send(m: OutgoingEmail) {
    try {
      const info = await mailer().sendMail({
        from: m.from,
        to: m.to,
        replyTo: m.replyTo ?? undefined,
        subject: m.subject,
        html: m.html,
        text: m.text,
        headers: { 'X-TimeSync-Message': m.id },
        attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content, ...(a.cid ? { cid: a.cid, contentDisposition: 'inline' as const } : {}) })),
      });
      const rejected = (info as any)?.rejected;
      if (Array.isArray(rejected) && rejected.length) throw Object.assign(new Error('recipient refused'), { code: 'EENVELOPE' });
      return { providerMessageId: typeof info?.messageId === 'string' ? info.messageId.slice(0, 300) : null };
    } catch (err) {
      throw err instanceof EmailSendError ? err : classifySmtpError(err);
    }
  },
};
