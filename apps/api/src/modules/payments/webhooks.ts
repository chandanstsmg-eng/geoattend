/**
 * Gateway webhooks (POST /api/v1/payments/webhooks/:gateway, raw body). Each delivery:
 *  1. Signature: HMAC-SHA256 of the raw bytes with the webhook secret, compared in constant time. An invalid one is kept
 *     (hash only, never the body) and refused with 400; nothing is applied.
 *  2. Stored once per event id (x-razorpay-event-id) and processed in the same transaction: a duplicate delivery of an
 *     event already processed answers 200 without doing anything; a delivery that failed part way rolled back, is
 *     marked with its error, and is processed again when the gateway retries.
 *  3. Applied through the same code as checkout verification (service.ts recordGatewayPayment), so a payment is
 *     recorded against its invoice once however many paths report it.
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import { asSystem, one, q, tx } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { audit } from '../../lib/audit.js';
import { currentGateway, type GatewayEvent, type PaymentGateway } from './gateway.js';
import { billingLock } from '../billing/subscriptions.js';
import { applyRefundOnce, recordGatewayPayment } from './service.js';

export interface WebhookAnswer {
  status: number;
  body: Record<string, unknown>;
}

const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export async function handleWebhook(gatewayParam: string, raw: Buffer, headers: Record<string, string | string[] | undefined>): Promise<WebhookAnswer> {
  return asSystem(async () => {
    const g = currentGateway();
    if (!g || g.name.toLowerCase() !== gatewayParam.toLowerCase()) return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No such endpoint' } } };
    const header = (k: string) => {
      const v = headers[k];
      return Array.isArray(v) ? v[0] : v;
    };
    const hash = sha256(raw);
    const eventId = (header('x-razorpay-event-id') ?? '').slice(0, 200) || `sha256:${hash}`;
    const valid = g.verifyWebhook(raw, header('x-razorpay-signature'));

    let body: any = null;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      /* recorded below */
    }
    const eventType = typeof body?.event === 'string' ? body.event.slice(0, 100) : null;

    if (!valid) {
      await q(`INSERT INTO webhook_events (gateway, event_id, event_type, signature_valid, payload_sha256, processed_at, result) VALUES ($1,$2,$3,false,$4,now(),'INVALID_SIGNATURE')`, [g.name, eventId, eventType, hash]);
      logger.warn({ gateway: g.name, eventType }, 'payment webhook with an invalid signature refused');
      return { status: 400, body: { error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature' } } };
    }
    if (!body || typeof body !== 'object') {
      await q(
        `INSERT INTO webhook_events (gateway, event_id, event_type, signature_valid, payload_sha256, processed_at, result) VALUES ($1,$2,NULL,true,$3,now(),'BAD_JSON') ON CONFLICT (gateway, event_id) WHERE signature_valid DO NOTHING`,
        [g.name, eventId, hash],
      );
      return { status: 200, body: { ok: true, result: 'BAD_JSON' } };
    }

    try {
      const out = await tx(async (c) => {
        const ev = await one(
          `INSERT INTO webhook_events (gateway, event_id, event_type, signature_valid, payload_sha256, payload) VALUES ($1,$2,$3,true,$4,$5)
           ON CONFLICT (gateway, event_id) WHERE signature_valid DO UPDATE SET attempts = webhook_events.attempts + 1 WHERE webhook_events.processed_at IS NULL
           RETURNING id`,
          [g.name, eventId, eventType, hash, body],
          c,
        );
        if (!ev) return { duplicate: true, result: 'DUPLICATE' };
        const r = await processEvent(c, g, g.parseEvent(body));
        await q(`UPDATE webhook_events SET processed_at = now(), result = $2, org_id = $3, last_error = NULL WHERE id = $1`, [ev.id, r.result, r.orgId], c);
        return { duplicate: false, result: r.result };
      });
      return { status: 200, body: { ok: true, ...out } };
    } catch (err) {
      logger.error({ err, gateway: g.name, eventType }, 'payment webhook processing failed');
      const message = String((err as Error)?.message ?? err).slice(0, 300);
      await q(
        `INSERT INTO webhook_events (gateway, event_id, event_type, signature_valid, payload_sha256, payload, result, last_error) VALUES ($1,$2,$3,true,$4,$5,'ERROR',$6)
         ON CONFLICT (gateway, event_id) WHERE signature_valid DO UPDATE SET result = 'ERROR', last_error = EXCLUDED.last_error WHERE webhook_events.processed_at IS NULL`,
        [g.name, eventId, eventType, hash, body, message],
      ).catch(() => undefined);
      // 5xx: the gateway retries (Razorpay: with back-off for 24 hours).
      return { status: 500, body: { error: { code: 'PROCESSING_FAILED', message: 'The event could not be processed; it will be retried.' } } };
    }
  });
}

/** One verified event. Returns what happened (stored on the event) and the company it concerned. */
async function processEvent(c: pg.PoolClient, g: PaymentGateway, e: GatewayEvent): Promise<{ result: string; orgId: string | null }> {
  switch (e.type) {
    case 'payment.authorized':
    case 'payment.captured':
    case 'payment.failed':
    case 'order.paid':
    case 'payment_link.paid': {
      if (!e.payment) return { result: 'IGNORED_NO_PAYMENT', orgId: null };
      // Lock order (service.ts): the company's billing lock before any row lock; recordGatewayPayment locks the order.
      let order = e.linkId ? await one(`SELECT * FROM payment_orders WHERE gateway = $1 AND gateway_link_id = $2`, [g.name, e.linkId], c) : null;
      if (order && e.payment.orderId && !order.gateway_order_id) {
        await billingLock(c, order.org_id);
        // A payment link's payments run on an order the gateway made for the link; remember it.
        await q(`UPDATE payment_orders SET gateway_order_id = $2, updated_at = now() WHERE id = $1`, [order.id, e.payment.orderId], c);
        order = { ...order, gateway_order_id: e.payment.orderId };
      }
      if (!order && e.payment.orderId) order = await one(`SELECT * FROM payment_orders WHERE gateway = $1 AND gateway_order_id = $2`, [g.name, e.payment.orderId], c);
      // Not an order of ours (another integration on the same gateway account, or a link payment before payment_link.paid).
      if (!order) return { result: 'IGNORED_UNKNOWN_ORDER', orgId: null };
      const r = await recordGatewayPayment(c, order, e.payment, 'WEBHOOK');
      return { result: r.status === 'PAID' ? (r.applied ? 'APPLIED' : 'ALREADY_APPLIED') : r.status === 'MISMATCH' ? 'AMOUNT_MISMATCH' : r.status, orgId: r.orgId };
    }
    case 'refund.processed':
    case 'refund.failed': {
      if (!e.refund) return { result: 'IGNORED_NO_REFUND', orgId: null };
      // Lock order (service.ts): find the company first, take its billing lock, then lock rows.
      let refund = e.refund.notes.refund_id && /^[0-9a-f-]{36}$/.test(e.refund.notes.refund_id) ? await one(`SELECT id, org_id FROM refunds WHERE id = $1 AND gateway = $2`, [e.refund.notes.refund_id, g.name], c) : null;
      refund ??= await one(`SELECT id, org_id FROM refunds WHERE gateway = $1 AND gateway_refund_id = $2`, [g.name, e.refund.id], c);
      if (refund) {
        await billingLock(c, refund.org_id);
        refund = await one(`SELECT * FROM refunds WHERE id = $1 FOR UPDATE`, [refund.id], c);
      }
      if (!refund) {
        // Made on the gateway's dashboard, not through TimeSync: recorded so the books follow the money.
        let p = await one(`SELECT * FROM payments WHERE gateway = $1 AND gateway_payment_id = $2`, [g.name, e.refund.paymentId], c);
        // Webhooks may arrive out of order: a refund of a payment on one of our orders whose capture we have not heard of
        // yet. The event carries the payment (contains ["refund","payment"]): record it first, then the refund.
        if (!p && e.payment && e.payment.id === e.refund.paymentId && e.payment.orderId) {
          const order = await one(`SELECT * FROM payment_orders WHERE gateway = $1 AND gateway_order_id = $2`, [g.name, e.payment.orderId], c);
          if (order) {
            await recordGatewayPayment(c, order, e.payment, 'WEBHOOK');
            p = await one(`SELECT * FROM payments WHERE gateway = $1 AND gateway_payment_id = $2`, [g.name, e.refund.paymentId], c);
          }
        }
        if (!p) return { result: 'IGNORED_UNKNOWN_PAYMENT', orgId: null };
        await billingLock(c, p.org_id);
        p = await one(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [p.id], c);
        if (!p.applied_at) return { result: 'IGNORED_PAYMENT_NOT_APPLIED', orgId: p.org_id };
        if (e.type === 'refund.failed') return { result: 'IGNORED_FAILED_UNKNOWN_REFUND', orgId: p.org_id };
        refund = await one(
          `INSERT INTO refunds (org_id, payment_id, invoice_id, gateway, gateway_refund_id, amount_paise, status, reason) VALUES ($1,$2,$3,$4,$5,$6,'PENDING','Refunded on the payment gateway dashboard') RETURNING *`,
          [p.org_id, p.id, p.invoice_id, g.name, e.refund.id, e.refund.amountPaise],
          c,
        );
        await audit({ actor: null, orgId: p.org_id, action: 'payment.refund_seen_on_gateway', resourceType: 'refund', resourceId: refund.id, after: { gatewayRefundId: e.refund.id, amountPaise: e.refund.amountPaise } }, c);
      }
      if (!refund.gateway_refund_id) await q(`UPDATE refunds SET gateway_refund_id = $2, updated_at = now() WHERE id = $1`, [refund.id, e.refund.id], c);
      if (e.type === 'refund.failed') {
        if (refund.status === 'PENDING') await q(`UPDATE refunds SET status = 'FAILED', error = 'The gateway reported the refund failed', updated_at = now() WHERE id = $1`, [refund.id], c);
        return { result: 'REFUND_FAILED', orgId: refund.org_id };
      }
      if (e.refund.amountPaise !== Number(refund.amount_paise)) return { result: 'AMOUNT_MISMATCH', orgId: refund.org_id };
      const r = await applyRefundOnce(c, refund.id);
      return { result: r.applied ? 'REFUND_APPLIED' : 'REFUND_ALREADY_APPLIED', orgId: refund.org_id };
    }
    default:
      return { result: 'IGNORED_EVENT', orgId: null };
  }
}
