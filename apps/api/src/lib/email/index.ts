/**
 * E-mail: outbox, delivery history, templates and providers (docs/billing/DESIGN.md › Email,
 * docs/billing/API-CONTRACT-MAIL.md). The exported names and signatures below are fixed by the design.
 *
 *  - queueEmail renders at once (bad data fails the caller, inside its transaction) and records the message in
 *    email_messages. dedupeKey is unique: a second call with the same key does nothing and answers null.
 *  - auth mail (and every secret template) is sent at once, with one immediate retry, and its outcome recorded.
 *    Secret templates (otp, password_reset, email_change_verify) keep no body and no data anywhere, and their
 *    subjects hold no code or link. Nothing here logs template data, bodies or recipient addresses.
 *  - billing and system mail is stored rendered and sent by the email-outbox job (sender.ts): exponential back-off,
 *    at most once per message even with several workers.
 *  - a suppressed address (hard bounce, complaint, manual) is never sent to; the attempt is recorded as SUPPRESSED.
 *
 * Which login: inside the caller's transaction (`db`) when given, so billing mail is queued only if the invoice
 * commits; that may be the restricted company login, which can insert its own company's rows only. Everything else
 * (auth mail records, suppression checks, status changes) uses the owner login: delivery is platform infrastructure.
 */
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { asSystem, currentOrg, one, q, type Queryable } from '../../db/pool.js';
import { logger } from '../logger.js';
import { errorText, redact } from '../redact.js';
import { emailProvider, EmailSendError, type OutgoingAttachment, type OutgoingEmail } from './providers/index.js';
import { EmailDataError, renderEmail, type RenderContext } from './templates/index.js';
import { LOGO_CID, LOGO_PNG_BASE64 } from './templates/logo.js';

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
  /** The same key is sent at most once (globally unique: include an id, e.g. `invoice:<uuid>:generated`). */
  dedupeKey?: string;
  attachments?: EmailAttachment[];
  category?: 'auth' | 'billing' | 'system';
}

export { EmailDataError } from './templates/index.js';
export { renderEmail, TEMPLATE_NAMES } from './templates/index.js';
export { emailOutbox, clearEmailOutbox, useEmailProvider, EmailSendError } from './providers/index.js';
export { processEmailOutbox, purgeEmailAttachments, backoffSeconds } from './sender.js';

/** Templates whose data is a secret (a code or a one-time link): never stored, never queued, always sent at once. */
export const SECRET_TEMPLATES: ReadonlySet<EmailTemplate> = new Set(['otp', 'password_reset', 'email_change_verify']);

export const DEFAULT_CATEGORY: Record<EmailTemplate, 'auth' | 'billing' | 'system'> = {
  welcome: 'auth',
  otp: 'auth',
  password_reset: 'auth',
  password_changed: 'auth',
  email_change_verify: 'auth',
  account_security_notice: 'auth',
  subscription_activated: 'billing',
  subscription_renewed: 'billing',
  invoice_generated: 'billing',
  payment_reminder: 'billing',
  payment_successful: 'billing',
  payment_failed: 'billing',
  payment_overdue: 'billing',
  subscription_expiring: 'billing',
  subscription_suspended: 'billing',
  subscription_reactivated: 'billing',
  refund_processed: 'billing',
};

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** How long a claimed message is held by the worker sending it (auth: this call; outbox: sender.ts). */
export const SEND_CLAIM_SECONDS = 300;

const ADDRESS = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]{2,}$/;
export const normalizeAddress = (a: string) => a.trim().toLowerCase();

/** The look of mail that is sent (cid: logo, or EMAIL_LOGO_URL) and of previews (data: logo). */
export function renderContext(kind: 'send' | 'preview' = 'send'): RenderContext {
  return {
    logoSrc: kind === 'preview' ? `data:image/png;base64,${LOGO_PNG_BASE64}` : config.email.logoUrl || `cid:${LOGO_CID}`,
    supportEmail: config.email.supportEmail || undefined,
    supportPhone: config.email.supportPhone || undefined,
    production: config.isProduction,
  };
}

/** The inline logo, when the HTML refers to it. */
export function inlineParts(html: string): OutgoingAttachment[] {
  return html.includes(`cid:${LOGO_CID}`) ? [{ filename: 'timesync-logo.png', contentType: 'image/png', content: Buffer.from(LOGO_PNG_BASE64, 'base64'), cid: LOGO_CID }] : [];
}

export const fromFor = (category: string) => (category === 'billing' ? config.email.fromBilling : config.email.from);

export async function isSuppressed(address: string): Promise<boolean> {
  return !!(await asSystem(() => one(`SELECT 1 FROM email_suppressions WHERE address = $1`, [normalizeAddress(address)])));
}

/** Adds an address to the suppression list (idempotent). */
export async function suppressAddress(address: string, reason: 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'PROVIDER_INACTIVE' | 'MANUAL', source: string, opts: { details?: string | null; messageId?: string | null; createdBy?: string | null } = {}, db?: Queryable) {
  return asSystem(() =>
    one(
      `INSERT INTO email_suppressions (address, reason, source, details, message_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (address) DO NOTHING RETURNING address`,
      [normalizeAddress(address), reason, source.slice(0, 60), opts.details ? redact(opts.details).slice(0, 500) : null, opts.messageId ?? null, opts.createdBy ?? null],
      db,
    ),
  );
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Queues (or, for auth mail, sends at once) an email. Returns the message id, or null if deduplicated / not sent. */
export async function queueEmail(input: QueueEmailInput, db?: Queryable): Promise<string | null> {
  const template = input.template;
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_CATEGORY, template)) throw new EmailDataError(`Unknown e-mail template ${String(template).slice(0, 40)}`);
  const to = String(input.to ?? '').trim();
  if (!ADDRESS.test(to) || to.length > 320) throw new EmailDataError(`${template}: to must be one e-mail address`);
  const secret = SECRET_TEMPLATES.has(template);
  const category = secret ? 'auth' : (input.category ?? DEFAULT_CATEGORY[template]);
  const attachments = input.attachments ?? [];
  if (secret && attachments.length) throw new EmailDataError(`${template}: attachments are not allowed on this template`);
  if (attachments.length > MAX_ATTACHMENTS) throw new EmailDataError(`${template}: at most ${MAX_ATTACHMENTS} attachments`);
  if (attachments.reduce((s, a) => s + (Buffer.isBuffer(a.content) ? a.content.length : Infinity), 0) > MAX_ATTACHMENT_BYTES) throw new EmailDataError(`${template}: attachments over 10 MB`);
  for (const a of attachments) {
    if (!a.filename || /[\\/\r\n\u0000]/.test(a.filename) || a.filename.length > 200) throw new EmailDataError(`${template}: attachment filename is not allowed`);
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(a.contentType ?? '')) throw new EmailDataError(`${template}: attachment contentType is not a media type`);
  }
  const dedupeKey = input.dedupeKey === undefined ? null : String(input.dedupeKey);
  if (dedupeKey !== null && (dedupeKey.length < 1 || dedupeKey.length > 300)) throw new EmailDataError(`${template}: dedupeKey must be 1–300 characters`);

  const rendered = renderEmail(template, input.data ?? {}, renderContext('send'));
  const orgId = input.orgId !== undefined ? input.orgId : currentOrg();
  const from = fromFor(category);
  const replyTo = config.email.replyTo || null;
  const suppressed = await isSuppressed(to);
  const immediate = category === 'auth';
  const status = suppressed ? 'SUPPRESSED' : immediate ? 'SENDING' : 'QUEUED';
  const meta = attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, sizeBytes: a.content.length, sha256: sha256(a.content) }));

  // Auth mail is recorded on its own (it is sent before the caller commits, so the record must survive a rollback).
  // Other mail joins the caller's transaction when that transaction may write this company's row.
  const scope = currentOrg();
  if (scope && orgId && scope !== orgId) throw new EmailDataError(`${template}: a company can only queue mail for itself`);
  const inCallerTx = !immediate && db && (scope === null || scope === orgId);
  const insert = async (conn: Queryable | undefined) => {
    const row = await one<{ id: string }>(
      `INSERT INTO email_messages (org_id, template, category, to_address, from_address, reply_to, subject, dedupe_key, status, attempts, max_attempts,
                                   next_attempt_at, contains_secret, body_html, body_text, attachments, last_error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(secs => $12), $13,$14,$15,$16,$17)
       ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
      [
        orgId ?? null, template, category, to, from, replyTo, rendered.subject, dedupeKey, status, status === 'SENDING' ? 1 : 0, config.email.maxAttempts,
        status === 'SENDING' ? SEND_CLAIM_SECONDS : 0, secret, secret ? null : rendered.html, secret ? null : rendered.text, JSON.stringify(meta),
        suppressed ? 'Not sent: the address is on the suppression list' : null,
      ],
      conn,
    );
    if (row) {
      for (const [i, a] of attachments.entries()) {
        await q(`INSERT INTO email_attachments (message_id, position, filename, content_type, size_bytes, sha256, content) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [row.id, i, a.filename, a.contentType, a.content.length, meta[i].sha256, a.content], conn);
      }
    }
    return row?.id ?? null;
  };
  const id = inCallerTx ? await insert(db) : await asSystem(() => insert(undefined));
  if (!id) return null; // already queued or sent under this key
  if (suppressed) {
    logger.info({ messageId: id, template }, 'e-mail not sent: the address is suppressed');
    return null;
  }
  if (!immediate) return id;

  const mail: OutgoingEmail = {
    id, template, category, from, to, replyTo, subject: rendered.subject, html: rendered.html, text: rendered.text,
    attachments: [...inlineParts(rendered.html), ...attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content }))],
  };
  return (await sendNow(mail)) ? id : null;
}

/** Sends an auth mail now: one immediate retry on a temporary failure, then the outcome is recorded. */
async function sendNow(mail: OutgoingEmail): Promise<boolean> {
  const provider = emailProvider();
  let attempts = 0;
  let last: EmailSendError | null = null;
  while (attempts < 2) {
    attempts++;
    try {
      const r = await provider.send(mail);
      await asSystem(() =>
        q(`UPDATE email_messages SET status = 'SENT', attempts = $2, provider = $3, provider_message_id = $4, sent_at = now(), last_error = NULL, next_attempt_at = now(), updated_at = now() WHERE id = $1`, [mail.id, attempts, provider.name, r.providerMessageId]),
      );
      return true;
    } catch (err) {
      last = err instanceof EmailSendError ? err : new EmailSendError(redact(errorText(err)).slice(0, 300), false);
      if (last.permanent) break;
      if (attempts < 2) await new Promise((r) => setTimeout(r, config.isTest ? 5 : 750));
    }
  }
  await asSystem(async () => {
    await q(`UPDATE email_messages SET status = 'FAILED', attempts = $2, provider = $3, last_error = $4, next_attempt_at = now(), updated_at = now() WHERE id = $1`, [mail.id, attempts, provider.name, last!.message.slice(0, 500)]);
    if (last!.suppress) await suppressAddress(mail.to, last!.suppress, `${provider.name}-send`, { details: last!.message, messageId: mail.id });
  });
  logger.warn({ messageId: mail.id, template: mail.template, attempts, permanent: last!.permanent, err: last!.message }, 'auth e-mail could not be sent');
  return false;
}
