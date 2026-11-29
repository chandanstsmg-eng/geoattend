/**
 * Amazon SES bounce and complaint events, delivered by Amazon SNS to POST /api/v1/email-events/ses.
 *
 * Every SNS message is verified before anything in it is used
 * (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html, read 2026-11-29):
 *  - SignatureVersion 1 (SHA1withRSA) or 2 (SHA256withRSA, recommended), over "Name\nvalue\n" pairs in byte order:
 *    Notification: Message, MessageId, Subject (if present), Timestamp, TopicArn, Type; SubscriptionConfirmation /
 *    UnsubscribeConfirmation: Message, MessageId, SubscribeURL, Timestamp, Token, TopicArn, Type
 *    (https://docs.aws.amazon.com/sns/latest/dg/sns-example-code-endpoint-java-servlet.html).
 *  - SigningCertURL must be https:// on sns.<region>.amazonaws.com and end in .pem; the certificate is fetched over
 *    HTTPS (so TLS proves it came from SNS), must name that host and be within its validity dates, and is cached.
 *  - TopicArn must equal EMAIL_WEBHOOK_SNS_TOPIC_ARN ("Reject any message with an unexpected TopicArn").
 *  - Timestamp must be within the last 24 hours (old captured messages cannot be replayed).
 * A verified SubscriptionConfirmation is confirmed by fetching its SubscribeURL (on the same SNS host pattern) once.
 *
 * SES event contents (https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html): notificationType
 * (SNS notifications) or eventType (configuration-set event publishing) = Bounce | Complaint | Delivery | …;
 * mail.messageId = the id SendEmail returned; mail.tags.timesync_message = our id; bounce.bounceType Permanent |
 * Transient | Undetermined with bouncedRecipients[].emailAddress; complaint.complainedRecipients[].emailAddress.
 * Permanent bounce → BOUNCED + suppression; complaint → COMPLAINED + suppression; transient/undetermined → recorded.
 */
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { one } from '../../db/pool.js';
import { HttpError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { suppressAddress } from '../../lib/email/index.js';

export interface SnsMessage {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
}

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const MAX_AGE_MS = 24 * 3600_000;

/** https:// on an SNS host, else null. */
export function snsUrl(raw: unknown, pem: boolean): URL | null {
  try {
    const u = new URL(String(raw));
    if (u.protocol !== 'https:' || !SNS_HOST.test(u.hostname) || u.username || u.password || u.port) return null;
    if (pem && !u.pathname.endsWith('.pem')) return null;
    return u;
  } catch {
    return null;
  }
}

export function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', ...(m.Subject !== undefined && m.Subject !== null ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.map((k) => `${k}\n${(m as any)[k]}\n`).join('');
}

type CertFetcher = (url: URL) => Promise<string>;
const defaultFetcher: CertFetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!res.ok) throw new Error(`certificate download failed: HTTP ${res.status}`);
  return res.text();
};
let fetchCert: CertFetcher = defaultFetcher;
const certCache = new Map<string, crypto.X509Certificate>();
/** Tests: serve certificates (and record SubscribeURL visits) without the network. null restores the default. */
export function useSnsFetcher(f: CertFetcher | null) {
  fetchCert = f ?? defaultFetcher;
  certCache.clear();
}
const defaultVisit = async (url: URL) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!res.ok) throw new Error(`subscription confirmation failed: HTTP ${res.status}`);
};
let visit: (url: URL) => Promise<void> = defaultVisit;
/** Tests: record SubscribeURL visits instead of making them. null restores the default. */
export function useSnsSubscribeVisitor(v: ((url: URL) => Promise<void>) | null) {
  visit = v ?? defaultVisit;
}

async function certificate(url: URL): Promise<crypto.X509Certificate> {
  const cached = certCache.get(url.href);
  if (cached) return cached;
  const cert = new crypto.X509Certificate(await fetchCert(url));
  const now = Date.now();
  if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) throw new Error('certificate is not valid now');
  if (!cert.checkHost(url.hostname)) throw new Error('certificate does not name the SNS host');
  if (certCache.size > 20) certCache.clear();
  certCache.set(url.href, cert);
  return cert;
}

/** Verifies an SNS message (signature, certificate source, topic, age). Throws HttpError 401/400; resolves when valid. */
export async function verifySnsMessage(m: SnsMessage, now = Date.now()): Promise<void> {
  const bad = (why: string) => new HttpError(401, 'INVALID_SIGNATURE', `SNS message refused: ${why}`);
  if (!m || typeof m !== 'object' || !['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation'].includes(m.Type)) throw new HttpError(400, 'VALIDATION_FAILED', 'Not an SNS message');
  for (const k of ['MessageId', 'TopicArn', 'Message', 'Timestamp', 'Signature', 'SigningCertURL', 'SignatureVersion'] as const) if (typeof m[k] !== 'string') throw new HttpError(400, 'VALIDATION_FAILED', `SNS message without ${k}`);
  if (m.Type !== 'Notification' && (typeof m.SubscribeURL !== 'string' || typeof m.Token !== 'string')) throw new HttpError(400, 'VALIDATION_FAILED', 'SNS confirmation without SubscribeURL or Token');
  if (!config.email.ses.snsTopicArn || m.TopicArn !== config.email.ses.snsTopicArn) throw bad('unexpected topic');
  const at = Date.parse(m.Timestamp);
  if (!Number.isFinite(at) || now - at > MAX_AGE_MS || at - now > 5 * 60_000) throw bad('timestamp out of range');
  const algorithm = m.SignatureVersion === '2' ? 'RSA-SHA256' : m.SignatureVersion === '1' ? 'RSA-SHA1' : null;
  if (!algorithm) throw bad('unknown signature version');
  const certUrl = snsUrl(m.SigningCertURL, true);
  if (!certUrl) throw bad('certificate is not from Amazon SNS');
  let cert: crypto.X509Certificate;
  try {
    cert = await certificate(certUrl);
  } catch (err) {
    throw bad((err as Error).message.slice(0, 100));
  }
  const ok = crypto.verify(algorithm, Buffer.from(stringToSign(m), 'utf8'), cert.publicKey, Buffer.from(m.Signature, 'base64'));
  if (!ok) throw bad('signature does not match');
}

export type SesOutcome = { action: 'BOUNCED' | 'COMPLAINED' | 'RECORDED' | 'IGNORED' | 'SUBSCRIBED'; messageId: string | null; recipients: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findMessage(mail: any) {
  const tag = mail?.tags?.timesync_message;
  const ours = Array.isArray(tag) ? tag[0] : tag;
  if (typeof ours === 'string' && UUID.test(ours)) {
    const m = await one(`SELECT id FROM email_messages WHERE id = $1`, [ours]);
    if (m) return m.id as string;
  }
  if (typeof mail?.messageId === 'string') return ((await one(`SELECT id FROM email_messages WHERE provider = 'ses' AND provider_message_id = $1`, [mail.messageId])) as any)?.id ?? null;
  return null;
}

/** Handles a verified SNS message. */
export async function handleSnsMessage(m: SnsMessage): Promise<SesOutcome> {
  if (m.Type === 'SubscriptionConfirmation') {
    const url = snsUrl(m.SubscribeURL, false);
    if (!url) throw new HttpError(400, 'VALIDATION_FAILED', 'SubscribeURL is not an Amazon SNS address');
    await visit(url);
    logger.info({ provider: 'ses', topic: m.TopicArn }, 'SNS subscription confirmed');
    return { action: 'SUBSCRIBED', messageId: null, recipients: 0 };
  }
  if (m.Type !== 'Notification') return { action: 'IGNORED', messageId: null, recipients: 0 };
  let event: any;
  try {
    event = JSON.parse(m.Message);
  } catch {
    return { action: 'IGNORED', messageId: null, recipients: 0 }; // e.g. the SES "test notification" text
  }
  const kind = event?.notificationType ?? event?.eventType;
  const messageId = await findMessage(event?.mail);
  const addresses = (list: unknown) => (Array.isArray(list) ? list.map((r: any) => String(r?.emailAddress ?? '').trim()).filter((a) => a.includes('@')) : []);

  if (kind === 'Complaint') {
    const who = addresses(event?.complaint?.complainedRecipients);
    if (event?.complaint?.complaintFeedbackType === 'not-spam') return { action: 'RECORDED', messageId, recipients: who.length };
    if (messageId) await one(`UPDATE email_messages SET status = 'COMPLAINED', bounced_at = now(), bounce_type = 'Complaint', updated_at = now() WHERE id = $1 RETURNING id`, [messageId]);
    for (const a of who) await suppressAddress(a, 'SPAM_COMPLAINT', 'ses-sns', { details: `Complaint${event?.complaint?.complaintFeedbackType ? ` (${event.complaint.complaintFeedbackType})` : ''}`, messageId });
    return { action: 'COMPLAINED', messageId, recipients: who.length };
  }
  if (kind === 'Bounce') {
    const type = String(event?.bounce?.bounceType ?? 'Undetermined').slice(0, 30);
    const sub = String(event?.bounce?.bounceSubType ?? '').slice(0, 29);
    const label = `${type}${sub ? `/${sub}` : ''}`.slice(0, 60);
    const who = addresses(event?.bounce?.bouncedRecipients);
    const permanent = type === 'Permanent';
    if (messageId) {
      await one(
        permanent
          ? `UPDATE email_messages SET status = CASE WHEN status = 'COMPLAINED' THEN status ELSE 'BOUNCED' END, bounced_at = now(), bounce_type = $2, updated_at = now() WHERE id = $1 RETURNING id`
          : `UPDATE email_messages SET bounce_type = $2, updated_at = now() WHERE id = $1 RETURNING id`,
        [messageId, label],
      );
    }
    if (permanent) for (const a of who) await suppressAddress(a, 'HARD_BOUNCE', 'ses-sns', { details: `Bounce ${label}`, messageId });
    if (type === 'Undetermined') logger.warn({ provider: 'ses', messageId }, 'SES bounce of undetermined type: check the SES console');
    return { action: permanent ? 'BOUNCED' : 'RECORDED', messageId, recipients: who.length };
  }
  return { action: 'IGNORED', messageId, recipients: 0 };
}
