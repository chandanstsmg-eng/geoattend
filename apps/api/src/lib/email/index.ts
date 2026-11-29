/**
 * Email queue (docs/billing/DESIGN.md › Shared interfaces). STUB on the `billing` integration branch so other
 * areas can call it from day one; the mail agent replaces the body (outbox table, templates, retries,
 * delivery history, bounces) and keeps these exact names and signatures.
 *
 * Stub behaviour: sends a plain-text message at once through the existing SMTP transport when SMTP_URL is
 * set, otherwise does nothing. Never logs `data` (it can hold OTP codes and reset links).
 */
import { config } from '../../config.js';
import type { Queryable } from '../../db/pool.js';
import { mailer } from '../mailer.js';

export type EmailTemplate =
  | 'welcome' | 'otp' | 'password_reset' | 'password_changed'
  | 'subscription_activated' | 'subscription_renewed' | 'invoice_generated' | 'payment_reminder'
  | 'payment_successful' | 'payment_failed' | 'payment_overdue' | 'subscription_expiring'
  | 'subscription_suspended' | 'subscription_reactivated' | 'refund_processed'
  | 'email_change_verify' | 'account_security_notice';

export interface EmailAttachment { filename: string; contentType: string; content: Buffer }

export interface QueueEmailInput {
  template: EmailTemplate;
  to: string;
  data: Record<string, unknown>;
  orgId?: string | null;
  /** The same key is sent at most once (the stub cannot remember; the mail agent's outbox does). */
  dedupeKey?: string;
  attachments?: EmailAttachment[];
  category?: 'auth' | 'billing' | 'system';
}

/** Queues (or, for auth mail, sends at once) an email. Returns the message id, or null if deduplicated / not sent. */
export async function queueEmail(input: QueueEmailInput, _db?: Queryable): Promise<string | null> {
  if (!config.email.smtpUrl) return null;
  const subject = String(input.data.subject ?? `TimeSync: ${input.template.replace(/_/g, ' ')}`);
  const text = String(input.data.text ?? '');
  await mailer().sendMail({ from: config.email.from, to: input.to, subject, text, attachments: input.attachments });
  return null;
}
