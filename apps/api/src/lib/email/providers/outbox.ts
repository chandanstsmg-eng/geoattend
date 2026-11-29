/**
 * Development and tests: nothing leaves the server. The rendered mail is kept in memory (the latest 200, for tests
 * and the developer), and in development also written to data/email-outbox/<id>.html and .txt so it can be opened
 * in a browser. Refused in production (config check and here): a server that never sends mail must not look healthy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config, DATA_DIR } from '../../../config.js';
import { logger } from '../../logger.js';
import { LOGO_CID, LOGO_PNG_BASE64 } from '../templates/logo.js';
import { EmailSendError, type EmailProvider, type OutgoingEmail } from './types.js';

export interface OutboxMail extends Omit<OutgoingEmail, 'attachments'> {
  attachments: Array<{ filename: string; contentType: string; sizeBytes: number; content: Buffer; cid?: string }>;
  at: Date;
}

/** Mail "sent" through the outbox provider, newest last. */
export const emailOutbox: OutboxMail[] = [];
export const clearEmailOutbox = () => {
  emailOutbox.length = 0;
};
const KEEP = 200;

export const outboxProvider: EmailProvider = {
  name: 'outbox',
  async send(m: OutgoingEmail) {
    if (config.isProduction) throw new EmailSendError('EMAIL_PROVIDER=outbox is refused in production: nothing would be sent', false);
    emailOutbox.push({ ...m, attachments: m.attachments.map((a) => ({ ...a, sizeBytes: a.content.length })), at: new Date() });
    if (emailOutbox.length > KEEP) emailOutbox.splice(0, emailOutbox.length - KEEP);
    if (!config.isTest) {
      try {
        const dir = path.join(DATA_DIR, 'email-outbox');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${m.id}.html`), m.html.replaceAll(`cid:${LOGO_CID}`, `data:image/png;base64,${LOGO_PNG_BASE64}`));
        fs.writeFileSync(path.join(dir, `${m.id}.txt`), `From: ${m.from}\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}`);
        logger.info({ messageId: m.id, template: m.template }, 'Development: e-mail kept in data/email-outbox, not sent (EMAIL_PROVIDER=outbox)');
      } catch {
        // Inspection copy only.
      }
    }
    return { providerMessageId: `outbox-${m.id}` };
  },
};
