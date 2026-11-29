import { config } from '../../../config.js';
import { outboxProvider } from './outbox.js';
import { postmarkProvider } from './postmark.js';
import { sesProvider } from './ses.js';
import { smtpProvider } from './smtp.js';
import { EmailSendError, type EmailProvider } from './types.js';

export { EmailSendError, type EmailProvider, type OutgoingEmail, type OutgoingAttachment } from './types.js';
export { emailOutbox, clearEmailOutbox, type OutboxMail } from './outbox.js';

const none: EmailProvider = {
  name: 'none',
  async send() {
    throw new EmailSendError('No e-mail provider is configured (EMAIL_PROVIDER / SMTP_URL)', false);
  },
};

let override: EmailProvider | null = null;
/** Tests: send through `p` (a fake that records or fails) instead of the configured provider. null restores it. */
export const useEmailProvider = (p: EmailProvider | null) => {
  override = p;
};

/** The provider for this process, from config.email.provider. */
export function emailProvider(): EmailProvider {
  if (override) return override;
  switch (config.email.provider) {
    case 'smtp':
      return config.email.smtpUrl ? smtpProvider : none;
    case 'ses':
      return sesProvider;
    case 'postmark':
      return postmarkProvider;
    case 'outbox':
      return outboxProvider;
    default:
      return none;
  }
}
