import type { EmailProviderName } from '../../../config.js';

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
  /** Inline image referenced from the HTML as cid:<cid>. */
  cid?: string;
}

/** One rendered mail, ready to hand to a provider. */
export interface OutgoingEmail {
  /** Our email_messages.id, sent as metadata so webhooks and logs can be matched. */
  id: string;
  template: string;
  category: string;
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  attachments: OutgoingAttachment[];
}

export interface EmailProvider {
  readonly name: EmailProviderName;
  send(mail: OutgoingEmail): Promise<{ providerMessageId: string | null }>;
}

/**
 * A send that failed. `permanent`: retrying the same mail cannot succeed (invalid or inactive address, rejected
 * content). Otherwise it is temporary (network, rate limit, provider outage, credentials being fixed) and retried.
 * `suppress`: the provider says the address must not be mailed again. The message never holds the mail's content.
 */
export class EmailSendError extends Error {
  constructor(
    message: string,
    public readonly permanent: boolean,
    public readonly suppress: 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'PROVIDER_INACTIVE' | null = null,
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}
