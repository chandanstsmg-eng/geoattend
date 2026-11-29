/**
 * Payments API (docs/billing/API-CONTRACT-PAYMENTS.md).
 *  - billingPaymentsRouter  → /api/v1/billing             company owners: pay an invoice, verify checkout (the history
 *                                                         is billing-core's GET /api/v1/billing/payments)
 *  - paymentWebhooksRouter  → /api/v1/payments/webhooks   the gateway; raw body, mounted before the JSON parser
 *  - platformPaymentsRouter → /api/v1/platform/payments   platform administrators: all payments, manual transfers,
 *                                                         refunds, payment links, reconciliation, webhook log
 */
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config.js';
import { one, q } from '../../db/pool.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { idParams, isoDate, mount, paging, route, uuid } from '../../lib/http.js';
import { ceiling } from '../../lib/rate-limits.js';
import { DateTime } from 'luxon';
import { DEFAULT_TIMEZONE } from '../../lib/dates.js';
import { platformAudit } from '../../lib/platform-auth.js';
import { currentGateway } from './gateway.js';
import { mockGateway } from './mock.js';
import { reconcile } from './reconcile.js';
import { cancelCheckout, getPayment, listPayments, recordManualPayment, refundPayment, startPayment, syncPayment, verifyCheckout } from './service.js';
import { handleWebhook } from './webhooks.js';

const tooMany = { error: { code: 'RATE_LIMITED', message: 'Too many payment requests. Try again in a minute.' } };
/** Per signed-in owner: starting and verifying payments call the gateway. */
const payLimiter = rateLimit({ windowMs: 60_000, limit: ceiling(30), standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: (req) => `pay|${(req as any).user?.id ?? (req as any).platformAdmin?.id ?? 'anon'}`, message: tooMany });

const PAYMENT_STATUSES = ['CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'] as const;
const gatewayPaymentId = z.string().regex(/^pay_[A-Za-z0-9_]{1,60}$/, 'Expected a gateway payment id');
const gatewayOrderId = z.string().regex(/^order_[A-Za-z0-9_]{1,60}$/, 'Expected a gateway order id');

// ── Company owners ──
export const billingPaymentsRouter = Router();
const owner = (user: { id: string; orgId: string }, req: express.Request) => ({ kind: 'owner' as const, userId: user.id, orgId: user.orgId, req });

mount(billingPaymentsRouter, '/api/v1/billing', 'Billing payments', [
  route({
    method: 'post',
    path: '/invoices/:id/pay',
    summary: 'Start (or resume) paying an invoice: the amount is the outstanding balance, never chosen by the client',
    access: 'admin',
    ownerOnly: true,
    afterAuth: [payLimiter],
    params: idParams,
    scope: 'invoice',
    body: z.object({ mode: z.enum(['checkout', 'link']).default('checkout') }).strict(),
    handler: ({ user, params, body, req }) => startPayment(params.id, body.mode, owner(user, req)),
  }),
  route({
    method: 'post',
    path: '/invoices/:id/payment-link',
    summary: 'A payment link for an invoice (reused while the outstanding amount is unchanged)',
    access: 'admin',
    ownerOnly: true,
    afterAuth: [payLimiter],
    params: idParams,
    scope: 'invoice',
    body: z.object({}).strict(),
    handler: ({ user, params, req }) => startPayment(params.id, 'link', owner(user, req)),
  }),
  route({
    method: 'post',
    path: '/payments/verify',
    summary: 'Checkout callback: verifies the signature and the payment at the gateway before recording it',
    access: 'admin',
    ownerOnly: true,
    afterAuth: [payLimiter],
    body: z.object({ razorpay_order_id: gatewayOrderId, razorpay_payment_id: gatewayPaymentId, razorpay_signature: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Expected a hex signature') }),
    handler: ({ user, body, req }) => verifyCheckout({ orderId: body.razorpay_order_id, paymentId: body.razorpay_payment_id, signature: body.razorpay_signature }, owner(user, req)),
  }),
  route({
    method: 'post',
    path: '/payments/cancel',
    summary: 'The owner closed the checkout window: the invoice stays unpaid',
    access: 'admin',
    ownerOnly: true,
    body: z.object({ orderId: gatewayOrderId }),
    handler: async ({ user, body, req }) => {
      await cancelCheckout(body.orderId, owner(user, req));
    },
  }),
  route({
    method: 'post',
    path: '/payments/mock/complete',
    summary: 'Development only (mock gateway): what the checkout window would return after paying',
    access: 'admin',
    ownerOnly: true,
    body: z.object({ orderId: gatewayOrderId, outcome: z.enum(['success', 'failure']) }),
    handler: async ({ body }) => {
      if (config.isProduction || currentGateway()?.name !== 'MOCK') throw notFound('Endpoint');
      const order = await one(`SELECT 1 FROM payment_orders WHERE gateway = 'MOCK' AND gateway_order_id = $1`, [body.orderId]);
      if (!order) throw notFound('Payment order');
      return mockGateway.complete(body.orderId, body.outcome);
    },
  }),
]);

// ── Gateway webhooks (raw body; mounted before express.json) ──
export const paymentWebhooksRouter = Router();
paymentWebhooksRouter.post(
  '/:gateway',
  rateLimit({ windowMs: 60_000, limit: ceiling(600), standardHeaders: 'draft-8', legacyHeaders: false, message: tooMany }),
  express.raw({ type: () => true, limit: '256kb' }),
  async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const a = await handleWebhook(String(req.params.gateway), raw, req.headers);
      res.status(a.status).json(a.body);
    } catch (err) {
      next(err);
    }
  },
);

// ── Platform administrators ──
export const platformPaymentsRouter = Router();
const day = isoDate;
const orgOfInvoice = async (invoiceId: string) => ((await one(`SELECT org_id FROM invoices WHERE id = $1`, [invoiceId])) as { org_id: string } | null)?.org_id ?? null;

mount(platformPaymentsRouter, '/api/v1/platform/payments', 'Platform payments', [
  route({
    method: 'get',
    path: '/',
    summary: 'All payments, with filters',
    access: 'platform',
    query: z.object({ orgId: uuid.optional(), invoiceId: uuid.optional(), status: z.enum(PAYMENT_STATUSES).optional(), gateway: z.enum(['RAZORPAY', 'MOCK', 'MANUAL']).optional(), from: day.optional(), to: day.optional(), ...paging }),
    handler: ({ query }) => listPayments(query, true),
  }),
  route({
    method: 'get',
    path: '/reconciliation',
    summary: 'Our payments against the gateway’s for a date range (at most 31 days): every difference',
    access: 'platform',
    query: z.object({ from: day, to: day }),
    handler: ({ query }) => reconcile(query.from, query.to),
  }),
  route({
    method: 'get',
    path: '/webhook-events',
    summary: 'Webhook deliveries received (signature check, processing result)',
    access: 'platform',
    query: z.object({ gateway: z.enum(['RAZORPAY', 'MOCK']).optional(), signatureValid: z.enum(['true', 'false']).optional(), result: z.string().max(60).optional(), ...paging }),
    handler: async ({ query }) => {
      const where: string[] = [];
      const args: unknown[] = [];
      if (query.gateway) where.push(`gateway = $${args.push(query.gateway)}`);
      if (query.signatureValid) where.push(`signature_valid = $${args.push(query.signatureValid === 'true')}`);
      if (query.result) where.push(`result = $${args.push(query.result)}`);
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number((await one(`SELECT count(*)::int AS n FROM webhook_events ${w}`, args))!.n);
      const rows = await q(
        `SELECT id, gateway, event_id, event_type, signature_valid, payload_sha256, org_id, received_at, processed_at, result, attempts, last_error FROM webhook_events ${w}
         ORDER BY received_at DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
        [...args, query.limit, query.offset],
      );
      return {
        items: rows.map((r) => ({ id: r.id, gateway: r.gateway, eventId: r.event_id, eventType: r.event_type, signatureValid: r.signature_valid, payloadSha256: r.payload_sha256, orgId: r.org_id, receivedAt: r.received_at, processedAt: r.processed_at, result: r.result, attempts: r.attempts, lastError: r.last_error })),
        total,
      };
    },
  }),
  route({
    method: 'post',
    path: '/manual',
    summary: 'Record money received outside the gateway (bank transfer, cheque) against an invoice',
    access: 'platform',
    body: z.object({
      invoiceId: uuid,
      amountPaise: z.number().int().positive().max(1_000_000_000_00),
      reference: z.string().trim().min(3).max(100),
      receivedOn: day,
      proofNote: z.string().trim().min(3).max(1000),
      method: z.enum(['bank_transfer', 'cheque', 'cash', 'upi_direct']).default('bank_transfer'),
    }),
    handler: async ({ body, platform, req, res }) => {
      // Received dates are Indian bank dates (the platform bills in India).
      if (body.receivedOn > DateTime.now().setZone(DEFAULT_TIMEZONE).toISODate()!) throw new HttpError(400, 'VALIDATION_FAILED', 'The date received cannot be in the future.');
      const m = await recordManualPayment(body, platform.id, req);
      await platformAudit({ adminId: platform.id, action: 'payment.manual_recorded', orgId: m.orgId, targetType: 'payment', targetId: m.id, after: m.after, reason: body.proofNote, req });
      res.status(201);
      return getPayment(m.id, true);
    },
  }),
  route({
    method: 'post',
    path: '/links',
    summary: 'A payment link for an invoice (e.g. to send with a reminder)',
    access: 'platform',
    afterAuth: [payLimiter],
    body: z.object({ invoiceId: uuid }),
    handler: async ({ body, platform, req }) => {
      const l = await startPayment(body.invoiceId, 'link', { kind: 'platform', adminId: platform.id, req });
      if (!l.reused) await platformAudit({ adminId: platform.id, action: 'payment.link_created', orgId: await orgOfInvoice(l.invoiceId), targetType: 'payment_order', targetId: l.attemptId, after: { invoiceId: l.invoiceId, amountPaise: l.amountPaise }, req });
      return l;
    },
  }),
  route({
    method: 'post',
    path: '/sync',
    summary: 'Fetch one payment from the gateway and record it like a verified capture (recovery)',
    access: 'platform',
    afterAuth: [payLimiter],
    body: z.object({ gatewayPaymentId }),
    handler: async ({ body, platform, req }) => {
      const r = await syncPayment(body.gatewayPaymentId, platform.id, req);
      await platformAudit({ adminId: platform.id, action: 'payment.synced', orgId: r.orgId, targetType: 'payment', targetId: r.paymentId, after: { gatewayPaymentId: body.gatewayPaymentId, status: r.status, applied: r.applied }, req });
      return r;
    },
  }),
  route({
    method: 'get',
    path: '/:id',
    summary: 'One payment, with refunds and the manual-transfer record',
    access: 'platform',
    params: idParams,
    handler: ({ params }) => getPayment(params.id, true),
  }),
  route({
    method: 'post',
    path: '/:id/refund',
    summary: 'Refund all or part of a captured payment (gateway first, then the credit note)',
    access: 'platform',
    afterAuth: [payLimiter],
    params: idParams,
    body: z.object({ amountPaise: z.number().int().positive().optional(), reason: z.string().trim().min(3).max(500) }),
    handler: async ({ params, body, platform, req, res }) => {
      const refund = await refundPayment(params.id, body, platform.id);
      await platformAudit({ adminId: platform.id, action: 'payment.refund_requested', orgId: refund.org_id, targetType: 'refund', targetId: refund.id, after: { paymentId: params.id, amountPaise: Number(refund.amount_paise), status: refund.status }, reason: body.reason, req });
      res.status(201);
      return {
        refund: { id: refund.id, gatewayRefundId: refund.gateway_refund_id, amountPaise: Number(refund.amount_paise), status: refund.status },
        payment: await getPayment(params.id, true),
      };
    },
  }),
]);
