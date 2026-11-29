/**
 * The email-outbox job (modules/jobs/sweeper.ts): sends QUEUED billing and system mail.
 *
 *  - One message is claimed at a time with FOR UPDATE SKIP LOCKED and moved to SENDING with a claim time, in its own
 *    short transaction. Two workers never claim the same row, so each message (and each dedupe key) is sent once.
 *  - A temporary failure goes back to QUEUED with exponential back-off (1, 4, 16, 64 min … capped at 6 h) and ±10 %
 *    jitter; a permanent one, or the last allowed attempt, ends FAILED. The provider saying an address is inactive
 *    also suppresses it.
 *  - A message still SENDING past its claim belonged to a worker that died mid-send. Whether the provider accepted
 *    it is unknown, so it is NOT sent again (at most once): it is marked FAILED with that reason, and a platform
 *    administrator can re-queue it from the e-mail log after checking the provider's activity.
 *  - With no provider configured (production without EMAIL_PROVIDER / SMTP_URL) nothing is claimed: mail waits.
 *
 * Runs on the owner login: delivery spans companies, and a suspended company must still receive its billing mail.
 */
import { config } from '../../config.js';
import { asSystem, one, q, tx } from '../../db/pool.js';
import { logger } from '../logger.js';
import { errorText, redact } from '../redact.js';
import { jobsStopping } from '../../modules/jobs/runner.js';
import { emailProvider, EmailSendError, type OutgoingEmail } from './providers/index.js';
import { inlineParts, isSuppressed, SEND_CLAIM_SECONDS, suppressAddress } from './index.js';

const BACKOFF_BASE_SECONDS = 60;
const BACKOFF_MAX_SECONDS = 6 * 3600;

/** Wait before attempt `attempts + 1`, after `attempts` failed ones (jitter 0 for tests). */
export function backoffSeconds(attempts: number, jitter = Math.random()) {
  const base = Math.min(BACKOFF_MAX_SECONDS, BACKOFF_BASE_SECONDS * 4 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.9 + 0.2 * jitter));
}

export interface OutboxRun {
  sent: number;
  retried: number;
  failed: number;
  suppressed: number;
  interrupted: number;
}

/** Sends up to `limit` due messages. */
export async function processEmailOutbox(opts: { limit?: number; jitter?: number } = {}): Promise<OutboxRun> {
  const run: OutboxRun = { sent: 0, retried: 0, failed: 0, suppressed: 0, interrupted: 0 };
  const provider = emailProvider();
  return asSystem(async () => {
    const stale = await q(
      `UPDATE email_messages SET status = 'FAILED', updated_at = now(),
              last_error = 'Interrupted while sending: the outcome is unknown, so it was not sent again. Check the provider''s activity before re-queueing.'
       WHERE status = 'SENDING' AND next_attempt_at < now() RETURNING id`,
    );
    run.interrupted = stale.length;
    if (provider.name === 'none') return run;
    for (let i = 0; i < (opts.limit ?? 50) && !jobsStopping(); i++) {
      const m = await claim();
      if (!m) break;
      await deliver(m, provider, run, opts.jitter);
    }
    return run;
  });
}

async function claim() {
  return tx(async (db) => {
    const row = await one(`SELECT id FROM email_messages WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY next_attempt_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED`, [], db);
    if (!row) return null;
    return one(
      `UPDATE email_messages SET status = 'SENDING', attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => $2), updated_at = now() WHERE id = $1 RETURNING *`,
      [row.id, SEND_CLAIM_SECONDS],
      db,
    );
  });
}

async function deliver(m: any, provider: ReturnType<typeof emailProvider>, run: OutboxRun, jitter?: number) {
  const finish = (status: string, error: string | null, extra = '') =>
    q(`UPDATE email_messages SET status = $2, last_error = $3, provider = $4, updated_at = now()${extra} WHERE id = $1 AND status = 'SENDING'`, [m.id, status, error?.slice(0, 500) ?? null, provider.name]);
  if (await isSuppressed(m.to_address)) {
    run.suppressed++;
    return finish('SUPPRESSED', 'Not sent: the address is on the suppression list');
  }
  if (m.body_html === null && m.body_text === null) {
    // A secret mail never reaches the queue; a row without a body cannot be sent.
    run.failed++;
    return finish('FAILED', 'Nothing to send: no stored body');
  }
  const files = await q(`SELECT filename, content_type, content FROM email_attachments WHERE message_id = $1 ORDER BY position`, [m.id]);
  if (files.some((f) => f.content === null)) {
    run.failed++;
    return finish('FAILED', 'An attachment was removed by the retention rule; queue the mail again from billing');
  }
  const html = m.body_html ?? '';
  const mail: OutgoingEmail = {
    id: m.id,
    template: m.template,
    category: m.category,
    from: m.from_address,
    to: m.to_address,
    replyTo: m.reply_to,
    subject: m.subject,
    html,
    text: m.body_text ?? '',
    attachments: [...inlineParts(html), ...files.map((f) => ({ filename: f.filename, contentType: f.content_type, content: f.content as Buffer }))],
  };
  try {
    const r = await provider.send(mail);
    await q(`UPDATE email_messages SET status = 'SENT', provider = $2, provider_message_id = $3, sent_at = now(), last_error = NULL, updated_at = now() WHERE id = $1`, [m.id, provider.name, r.providerMessageId]);
    run.sent++;
  } catch (err) {
    const e = err instanceof EmailSendError ? err : new EmailSendError(redact(errorText(err)).slice(0, 300), false);
    const last = e.permanent || m.attempts >= m.max_attempts;
    if (last) {
      run.failed++;
      await finish('FAILED', e.message);
      if (e.suppress) await suppressAddress(m.to_address, e.suppress, `${provider.name}-send`, { details: e.message, messageId: m.id });
    } else {
      run.retried++;
      await q(
        `UPDATE email_messages SET status = 'QUEUED', last_error = $2, provider = $3, next_attempt_at = now() + make_interval(secs => $4), updated_at = now() WHERE id = $1 AND status = 'SENDING'`,
        [m.id, e.message.slice(0, 500), provider.name, backoffSeconds(m.attempts, jitter)],
      );
    }
    logger.warn({ messageId: m.id, template: m.template, attempt: m.attempts, permanent: e.permanent, gaveUp: last, err: e.message }, 'e-mail delivery failed');
  }
}

/** Removes attachment bytes of finished messages older than EMAIL_ATTACHMENT_RETENTION_DAYS (hourly job). */
export async function purgeEmailAttachments(days = config.email.attachmentRetentionDays) {
  return asSystem(async () => {
    const rows = await q(
      `UPDATE email_attachments a SET content = NULL, purged_at = now()
       FROM email_messages m
       WHERE m.id = a.message_id AND a.content IS NOT NULL AND m.status NOT IN ('QUEUED', 'SENDING') AND m.updated_at < now() - make_interval(days => $1)
       RETURNING a.id`,
      [days],
    );
    return { purged: rows.length };
  });
}
