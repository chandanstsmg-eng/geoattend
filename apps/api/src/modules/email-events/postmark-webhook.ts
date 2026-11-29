/**
 * Postmark bounce and spam-complaint webhooks → delivery history and suppression list.
 *
 * Authentication: Postmark does not sign webhooks ("Postmark does not currently support HMAC webhook signature
 * verification", https://postmarkapp.com/developer/webhooks/webhooks-overview). Its documented protection is HTTP
 * Basic credentials in the webhook URL over HTTPS (https://<user>:<password>@host/path), optionally plus a firewall
 * allow-list of Postmark's webhook IPs. We require Basic credentials (EMAIL_WEBHOOK_USER / EMAIL_WEBHOOK_PASSWORD),
 * compared in constant time, and check the payload's shape.
 *
 * Answers follow Postmark's retry rules: 200 when handled or deliberately ignored; 4xx (dropped, not retried) for bad
 * credentials or a malformed payload; 5xx (retried 1, 5, 10, 10, 10, 15 minutes later) when our database fails.
 *
 * Payloads: https://postmarkapp.com/developer/webhooks/bounce-webhook and …/spam-complaint-webhook; bounce types:
 * https://postmarkapp.com/developer/api/bounce-api (HardBounce 1, Transient 2, SoftBounce 4096, BadEmailAddress 100000,
 * SpamComplaint 100001, ManuallyDeactivated 100002, …). Inactive: true means Postmark itself stopped sending there.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { one } from '../../db/pool.js';
import { HttpError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { suppressAddress } from '../../lib/email/index.js';

const digest = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest();

/** Constant-time check of an "Authorization: Basic …" header against the configured webhook credentials. */
export function webhookAuthorized(header: string | undefined): boolean {
  const { webhookUser, webhookPassword } = config.email;
  if (!webhookUser || !webhookPassword) return false;
  const expected = `Basic ${Buffer.from(`${webhookUser}:${webhookPassword}`, 'utf8').toString('base64')}`;
  return crypto.timingSafeEqual(digest(String(header ?? '')), digest(expected));
}

/** Route guard: 404 while not configured (the endpoint does not exist), 401 on wrong credentials. */
export function requireWebhookAuth(req: Request, res: Response, next: NextFunction) {
  if (!config.email.webhookUser || !config.email.webhookPassword) return next(new HttpError(404, 'NOT_FOUND', 'No such endpoint'));
  if (!webhookAuthorized(req.headers.authorization)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="email-events"');
    return next(new HttpError(401, 'UNAUTHENTICATED', 'Invalid webhook credentials'));
  }
  next();
}

export const postmarkEvent = z
  .object({
    RecordType: z.string().min(1).max(40),
    Type: z.string().max(60).optional(),
    TypeCode: z.number().int().optional(),
    MessageID: z.string().max(200).optional(),
    Email: z.string().max(320).optional(),
    Recipient: z.string().max(320).optional(),
    Inactive: z.boolean().optional(),
    SuppressSending: z.boolean().optional(),
    Description: z.string().max(2000).optional(),
    Metadata: z.record(z.string(), z.unknown()).optional(),
    ID: z.union([z.number(), z.string()]).optional(),
  })
  .loose();
export type PostmarkEvent = z.infer<typeof postmarkEvent>;

const HARD_TYPES = new Set(['HardBounce', 'BadEmailAddress']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WebhookOutcome = { handled: boolean; action: 'BOUNCED' | 'COMPLAINED' | 'SUPPRESSED' | 'RECORDED' | 'IGNORED'; messageId: string | null };

/** Finds our message: our id in Metadata (set when sending), else Postmark's MessageID. */
async function findMessage(e: PostmarkEvent) {
  const ours = e.Metadata?.timesync_message;
  if (typeof ours === 'string' && UUID.test(ours)) {
    const m = await one(`SELECT id, to_address FROM email_messages WHERE id = $1`, [ours]);
    if (m) return m;
  }
  if (e.MessageID) return one(`SELECT id, to_address FROM email_messages WHERE provider = 'postmark' AND provider_message_id = $1`, [e.MessageID]);
  return null;
}

export async function handlePostmarkEvent(e: PostmarkEvent): Promise<WebhookOutcome> {
  const address = (e.Email ?? e.Recipient ?? '').trim();
  const m = await findMessage(e);
  const messageId: string | null = m?.id ?? null;
  const details = `${e.Type ?? e.RecordType}${e.TypeCode !== undefined ? ` (${e.TypeCode})` : ''}`;

  if (e.RecordType === 'SpamComplaint' || e.TypeCode === 100001) {
    if (messageId) await one(`UPDATE email_messages SET status = 'COMPLAINED', bounced_at = now(), bounce_type = 'SpamComplaint', updated_at = now() WHERE id = $1 RETURNING id`, [messageId]);
    if (address) await suppressAddress(address, 'SPAM_COMPLAINT', 'postmark-webhook', { details, messageId });
    return { handled: true, action: 'COMPLAINED', messageId };
  }

  if (e.RecordType === 'Bounce') {
    const hard = HARD_TYPES.has(e.Type ?? '') || e.TypeCode === 1 || e.TypeCode === 100000;
    const stops = hard || e.Inactive === true;
    if (messageId) {
      await one(
        stops
          ? `UPDATE email_messages SET status = CASE WHEN status = 'COMPLAINED' THEN status ELSE 'BOUNCED' END, bounced_at = now(), bounce_type = $2, updated_at = now() WHERE id = $1 RETURNING id`
          : `UPDATE email_messages SET bounce_type = $2, updated_at = now() WHERE id = $1 RETURNING id`,
        [messageId, (e.Type ?? 'Bounce').slice(0, 60)],
      );
    }
    if (stops && address) await suppressAddress(address, hard ? 'HARD_BOUNCE' : 'PROVIDER_INACTIVE', 'postmark-webhook', { details, messageId });
    return { handled: true, action: stops ? 'BOUNCED' : 'RECORDED', messageId };
  }

  if (e.RecordType === 'SubscriptionChange' && e.SuppressSending === true && address) {
    await suppressAddress(address, 'PROVIDER_INACTIVE', 'postmark-webhook', { details: 'Suppressed in Postmark', messageId });
    return { handled: true, action: 'SUPPRESSED', messageId };
  }

  // Delivery, Open, Click, SubscriptionChange (reactivation: a platform administrator removes ours by hand).
  return { handled: false, action: 'IGNORED', messageId };
}

/** Logs the event without the address. */
export function logWebhook(e: PostmarkEvent, o: WebhookOutcome) {
  logger.info({ provider: 'postmark', recordType: e.RecordType, type: e.Type, typeCode: e.TypeCode, action: o.action, messageId: o.messageId }, 'e-mail provider event');
}
