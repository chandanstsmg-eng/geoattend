/**
 * E-mail delivery: provider webhooks (bounces, complaints) and the platform e-mail log
 * (docs/billing/API-CONTRACT-MAIL.md).
 *
 *  - POST /api/v1/email-events/ses       Amazon SNS (SES events). Signed; verified in ses-webhook.ts.
 *  - POST /api/v1/email-events/postmark  Postmark. Unsigned by design: HTTP Basic credentials (postmark-webhook.ts).
 *  - /api/v1/platform/email/*            platform super administrators: delivery history, retry, suppressions.
 *
 * All of it runs on the owner login: delivery is platform infrastructure across companies. The platform sees
 * subjects, addresses and the stored body of non-secret mail (billing and system notices about the subscription it
 * runs); secret mail (codes, reset links) has no stored body at all.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { one, q, tx } from '../../db/pool.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { isoDate, mount, route } from '../../lib/http.js';
import { platformAudit } from '../../lib/platform-auth.js';
import { emailProvider } from '../../lib/email/providers/index.js';
import { LOGO_CID, LOGO_PNG_BASE64 } from '../../lib/email/templates/logo.js';
import { isSuppressed, normalizeAddress, suppressAddress } from '../../lib/email/index.js';
import { handlePostmarkEvent, logWebhook, postmarkEvent, requireWebhookAuth } from './postmark-webhook.js';
import { handleSnsMessage, verifySnsMessage, type SnsMessage } from './ses-webhook.js';

const STATUSES = ['QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'] as const;
const TEMPLATES = [
  'welcome', 'otp', 'password_reset', 'password_changed', 'subscription_activated', 'subscription_renewed', 'invoice_generated', 'payment_reminder',
  'payment_successful', 'payment_failed', 'payment_overdue', 'subscription_expiring', 'subscription_suspended', 'subscription_reactivated',
  'refund_processed', 'email_change_verify', 'account_security_notice',
] as const;
const address = z.string().trim().min(3).max(320).regex(/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/, 'Expected an e-mail address');
const reason = z.string().trim().min(3).max(500);

// ── Webhooks ──

export const emailEventsRouter = Router();

/** SNS posts text/plain JSON; parse it here (the app's JSON parser only takes application/json). */
const snsBody = express.text({ type: () => true, limit: '256kb' });

mount(emailEventsRouter, '/api/v1/email-events', 'E-mail events', [
  route({
    method: 'post',
    path: '/ses',
    summary: 'Amazon SES bounce and complaint events through Amazon SNS (signature verified)',
    access: 'public',
    pre: [
      (req, _res, next) => (config.email.ses.snsTopicArn ? next() : next(new HttpError(404, 'NOT_FOUND', 'No such endpoint'))),
      snsBody,
    ],
    handler: async ({ req, res }) => {
      let m: SnsMessage;
      try {
        m = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      } catch {
        throw new HttpError(400, 'VALIDATION_FAILED', 'Not an SNS message');
      }
      await verifySnsMessage(m);
      const o = await handleSnsMessage(m);
      res.status(200).json({ ok: true, action: o.action });
    },
    raw: true,
  }),
  route({
    method: 'post',
    path: '/postmark',
    summary: 'Postmark bounce and spam-complaint webhooks (HTTP Basic credentials in the webhook URL)',
    access: 'public',
    pre: [requireWebhookAuth],
    body: postmarkEvent,
    handler: async ({ body }) => {
      const o = await handlePostmarkEvent(body);
      logWebhook(body, o);
      return { ok: true, action: o.action };
    },
  }),
]);

// ── Platform e-mail log ──

export const emailPlatformRouter = Router();

const view = (r: any) => ({
  id: r.id,
  orgId: r.org_id,
  companyName: r.company_name ?? null,
  template: r.template,
  category: r.category,
  to: r.to_address,
  from: r.from_address,
  subject: r.subject,
  status: r.status,
  attempts: r.attempts,
  maxAttempts: r.max_attempts,
  nextAttemptAt: r.status === 'QUEUED' ? r.next_attempt_at : null,
  lastError: r.last_error,
  provider: r.provider,
  providerMessageId: r.provider_message_id,
  sentAt: r.sent_at,
  bouncedAt: r.bounced_at,
  bounceType: r.bounce_type,
  containsSecret: r.contains_secret,
  hasBody: r.has_body,
  attachments: (r.attachment_rows ?? []).map((a: any) => ({ filename: a.filename, contentType: a.content_type, sizeBytes: a.size_bytes, kept: a.kept })),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const SELECT = `SELECT m.id, m.org_id, o.name AS company_name, m.template, m.category, m.to_address, m.from_address, m.subject, m.status, m.attempts, m.max_attempts,
       m.next_attempt_at, m.last_error, m.provider, m.provider_message_id, m.sent_at, m.bounced_at, m.bounce_type, m.contains_secret,
       (m.body_html IS NOT NULL OR m.body_text IS NOT NULL) AS has_body, m.created_at, m.updated_at,
       COALESCE((SELECT json_agg(json_build_object('filename', a.filename, 'content_type', a.content_type, 'size_bytes', a.size_bytes, 'kept', a.content IS NOT NULL) ORDER BY a.position)
                 FROM email_attachments a WHERE a.message_id = m.id), '[]'::json) AS attachment_rows
  FROM email_messages m LEFT JOIN organizations o ON o.id = m.org_id`;

const byId = (id: string) => one(`${SELECT} WHERE m.id = $1`, [id]);
const messageParams = z.object({ id: z.guid() });

mount(emailPlatformRouter, '/api/v1/platform/email', 'Platform e-mail', [
  route({
    method: 'get',
    path: '/messages',
    summary: 'E-mail delivery history, newest first, filtered by company, template, status, category, address and day',
    access: 'platform',
    query: z.object({
      orgId: z.guid().optional(),
      template: z.enum(TEMPLATES).optional(),
      status: z.enum(STATUSES).optional(),
      category: z.enum(['auth', 'billing', 'system']).optional(),
      to: address.optional(),
      from: isoDate.optional(),
      until: isoDate.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: async ({ query }) => {
      const where: string[] = [];
      const p: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        p.push(v);
        where.push(sql.replace('?', `$${p.length}`));
      };
      if (query.orgId) add('m.org_id = ?', query.orgId);
      if (query.template) add('m.template = ?', query.template);
      if (query.status) add('m.status = ?', query.status);
      if (query.category) add('m.category = ?', query.category);
      if (query.to) add('lower(m.to_address) = ?', normalizeAddress(query.to));
      if (query.from) add(`m.created_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`, query.from);
      if (query.until) add(`m.created_at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`, query.until);
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM email_messages m ${w}`, p))!.n;
      const rows = await q(`${SELECT} ${w} ORDER BY m.created_at DESC, m.id LIMIT $${p.length + 1} OFFSET $${p.length + 2}`, [...p, query.limit, query.offset]);
      return { total, items: rows.map(view) };
    },
  }),
  route({
    method: 'get',
    path: '/messages/:id',
    summary: 'One e-mail with its delivery state and attachment list',
    access: 'platform',
    params: messageParams,
    handler: async ({ params }) => {
      const r = await byId(params.id);
      if (!r) throw notFound('E-mail');
      return view(r);
    },
  }),
  route({
    method: 'get',
    path: '/messages/:id/preview',
    summary: 'The stored rendered mail (HTML, or text with format=text), for a sandboxed frame. None for secret mail',
    access: 'platform',
    params: messageParams,
    query: z.object({ format: z.enum(['html', 'text']).default('html') }),
    raw: true,
    handler: async ({ params, query, res }) => {
      const r = await one(`SELECT body_html, body_text FROM email_messages WHERE id = $1`, [params.id]);
      const body = query.format === 'text' ? r?.body_text : r?.body_html;
      if (!r || body == null) throw notFound('Stored e-mail body');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (query.format === 'text') res.type('text/plain; charset=utf-8').send(body);
      else res.type('text/html; charset=utf-8').send(String(body).replaceAll(`cid:${LOGO_CID}`, `data:image/png;base64,${LOGO_PNG_BASE64}`));
    },
  }),
  route({
    method: 'post',
    path: '/messages/:id/retry',
    summary: 'Queue a FAILED e-mail again (not secret mail, not when its attachments were removed or the address is suppressed)',
    access: 'platform',
    params: messageParams,
    body: z.object({ reason }),
    handler: async ({ params, body, platform, req }) => {
      await tx(async (db) => {
        const m = await one(`SELECT id, org_id, status, contains_secret, body_html, body_text, to_address, attempts FROM email_messages WHERE id = $1 FOR UPDATE`, [params.id], db);
        if (!m) throw notFound('E-mail');
        if (m.status !== 'FAILED') throw conflict('NOT_RETRYABLE', 'Only a failed e-mail can be queued again.');
        if (m.contains_secret || (m.body_html == null && m.body_text == null)) throw conflict('NOT_RETRYABLE', 'This e-mail holds a one-time code or link and is not stored: ask the person to request a new one.');
        if (await one(`SELECT 1 FROM email_attachments WHERE message_id = $1 AND content IS NULL`, [m.id], db)) throw conflict('NOT_RETRYABLE', 'An attachment was removed by the retention rule: send the document again from billing.');
        if (await isSuppressed(m.to_address)) throw conflict('SUPPRESSED', 'The address is on the suppression list. Remove it first if it works again.');
        await q(`UPDATE email_messages SET status = 'QUEUED', attempts = 0, next_attempt_at = now(), last_error = NULL, updated_at = now() WHERE id = $1`, [m.id], db);
        await platformAudit({ adminId: platform.id, action: 'email.retry', orgId: m.org_id, targetType: 'email_message', targetId: m.id, before: { status: m.status, attempts: m.attempts }, after: { status: 'QUEUED' }, reason: body.reason, req }, db);
      });
      return view(await byId(params.id));
    },
  }),
  route({
    method: 'get',
    path: '/suppressions',
    summary: 'Addresses that are never mailed (hard bounces, complaints, manual)',
    access: 'platform',
    query: z.object({
      q: z.string().trim().max(320).optional(),
      reason: z.enum(['HARD_BOUNCE', 'SPAM_COMPLAINT', 'PROVIDER_INACTIVE', 'MANUAL']).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: async ({ query }) => {
      const where: string[] = [];
      const p: unknown[] = [];
      if (query.q) {
        p.push(`%${query.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`address LIKE $${p.length}`);
      }
      if (query.reason) {
        p.push(query.reason);
        where.push(`reason = $${p.length}`);
      }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM email_suppressions ${w}`, p))!.n;
      const rows = await q(`SELECT address, reason, source, details, message_id, created_at FROM email_suppressions ${w} ORDER BY created_at DESC, address LIMIT $${p.length + 1} OFFSET $${p.length + 2}`, [...p, query.limit, query.offset]);
      return { total, items: rows.map((r) => ({ address: r.address, reason: r.reason, source: r.source, details: r.details, messageId: r.message_id, createdAt: r.created_at })) };
    },
  }),
  route({
    method: 'post',
    path: '/suppressions',
    summary: 'Stop mailing an address',
    access: 'platform',
    body: z.object({ address, details: z.string().trim().max(500).optional() }),
    handler: async ({ body, platform, req, res }) => {
      const added = await suppressAddress(body.address, 'MANUAL', 'platform', { details: body.details ?? null, createdBy: platform.id });
      if (!added) throw conflict('ALREADY_SUPPRESSED', 'This address is already suppressed.');
      await platformAudit({ adminId: platform.id, action: 'email.suppression.add', targetType: 'email_suppression', targetId: normalizeAddress(body.address), after: { reason: 'MANUAL' }, reason: body.details ?? null, req });
      const r = await one(`SELECT address, reason, source, details, message_id, created_at FROM email_suppressions WHERE address = $1`, [normalizeAddress(body.address)]);
      res.status(201);
      return { address: r.address, reason: r.reason, source: r.source, details: r.details, messageId: r.message_id, createdAt: r.created_at };
    },
  }),
  route({
    method: 'post',
    path: '/suppressions/remove',
    summary: 'Mail an address again (after the person confirms it works)',
    access: 'platform',
    body: z.object({ address, reason }),
    handler: async ({ body, platform, req }) => {
      const r = await one(`DELETE FROM email_suppressions WHERE address = $1 RETURNING address, reason, source, details`, [normalizeAddress(body.address)]);
      if (!r) throw notFound('Suppression');
      await platformAudit({ adminId: platform.id, action: 'email.suppression.remove', targetType: 'email_suppression', targetId: r.address, before: { reason: r.reason, source: r.source }, reason: body.reason, req });
      const providerNote =
        r.source === 'postmark-webhook' || r.source === 'postmark-send'
          ? 'Postmark also deactivated this address: reactivate it in Postmark (Suppressions) as well, or it stays undeliverable there.'
          : r.source === 'ses-sns' || r.source === 'ses-send'
            ? 'If the address is also on the SES account-level suppression list, remove it there too (SES console › Suppression list).'
            : undefined;
      return { removed: true, ...(providerNote ? { providerNote } : {}) };
    },
  }),
  route({
    method: 'get',
    path: '/status',
    summary: 'Which provider sends mail, the sender addresses and the last 24 hours by status (never credentials)',
    access: 'platform',
    handler: async () => {
      const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<string, number>;
      for (const r of await q(`SELECT status, count(*)::int AS n FROM email_messages WHERE created_at > now() - interval '24 hours' GROUP BY status`)) counts[r.status] = r.n;
      const p = emailProvider().name;
      return {
        provider: p,
        ready: p !== 'none' && !(p === 'outbox' && config.isProduction),
        fromAuth: config.email.from,
        fromBilling: config.email.fromBilling,
        replyTo: config.email.replyTo || null,
        supportEmail: config.email.supportEmail || null,
        webhook:
          p === 'ses'
            ? { path: '/api/v1/email-events/ses', configured: !!config.email.ses.snsTopicArn }
            : p === 'postmark'
              ? { path: '/api/v1/email-events/postmark', configured: !!(config.email.webhookUser && config.email.webhookPassword) }
              : { path: null, configured: false },
        last24h: counts,
      };
    },
  }),
]);
