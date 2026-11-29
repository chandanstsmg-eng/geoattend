/**
 * Razorpay adapter (REST over fetch with HTTP basic auth key_id:key_secret; no SDK). Docs read on 29 Nov 2026 — see
 * docs/billing/PAYMENT_GATEWAY_REPORT.md › Sources:
 *  - Orders: POST /v1/orders { amount (paise), currency, receipt (≤ 40 chars), notes } (api/orders/create).
 *  - Standard Checkout signature: hex HMAC-SHA256(order_id + "|" + razorpay_payment_id, key_secret), with the order id we
 *    stored, not the one the browser sent (payments/payment-gateway/web-integration/standard/integration-steps).
 *  - Payments: GET /v1/payments/:id; POST /v1/payments/:id/capture { amount, currency }; GET /v1/payments?from&to&count
 *    (≤ 100)&skip (api/payments/fetch-with-id, capture, fetch-all-payments).
 *  - Payment links: POST /v1/payment_links { amount, currency, reference_id (≤ 40, unique), description, customer,
 *    notify, reminder_enable, notes, expire_by }; POST /v1/payment_links/:id/cancel (api/payments/payment-links).
 *  - Refunds: POST /v1/payments/:id/refund { amount, notes } with header X-Refund-Idempotency (api/refunds/create-normal).
 *  - Webhooks: X-Razorpay-Signature = hex HMAC-SHA256(raw body, webhook secret); x-razorpay-event-id for duplicates
 *    (webhooks/validate-test, webhooks).
 */
import crypto from 'node:crypto';
import {
  GatewayError,
  normalizePayment,
  normalizeRefund,
  parseRazorpayEvent,
  type GatewayPayment,
  type PaymentGateway,
} from './gateway.js';

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 15_000;

/** Constant-time comparison of two hex signatures (different lengths are simply unequal). */
export function safeEqualHex(expected: string, given: string | undefined | null): boolean {
  if (typeof given !== 'string' || !/^[0-9a-f]+$/i.test(given)) return false;
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(given.toLowerCase(), 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

export const hmacHex = (secret: string, data: string | Buffer) => crypto.createHmac('sha256', secret).update(data).digest('hex');

export function razorpayGateway(keys: { keyId: string; keySecret: string; webhookSecret: string }): PaymentGateway {
  const auth = 'Basic ' + Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64');

  async function call<T = any>(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(API + path, {
        method,
        headers: { Authorization: auth, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GatewayError(502, 'GATEWAY_UNREACHABLE', 'The payment gateway could not be reached. Please try again.');
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      // Razorpay errors: { error: { code, description, source, step, reason, field } }. Only the code and description travel on.
      const code = typeof json?.error?.code === 'string' ? json.error.code : `HTTP_${res.status}`;
      const description = typeof json?.error?.description === 'string' ? json.error.description.slice(0, 300) : 'The payment gateway refused the request.';
      throw new GatewayError(res.status === 401 ? 502 : res.status >= 500 ? 502 : res.status, code, description);
    }
    return json as T;
  }

  return {
    name: 'RAZORPAY',
    keyId: keys.keyId,

    async createOrder(o) {
      const r = await call('POST', '/orders', { amount: o.amountPaise, currency: o.currency, receipt: o.receipt, notes: o.notes, partial_payment: false });
      if (typeof r?.id !== 'string') throw new GatewayError(502, 'BAD_GATEWAY_RESPONSE', 'The gateway returned an unexpected order.');
      return { id: r.id, amountPaise: Number(r.amount), currency: String(r.currency), receipt: r.receipt ?? null, status: String(r.status) };
    },

    verifyCheckoutSignature({ orderId, paymentId, signature }) {
      if (!keys.keySecret) return false;
      return safeEqualHex(hmacHex(keys.keySecret, `${orderId}|${paymentId}`), signature);
    },

    verifyWebhook(rawBody, signature) {
      // No webhook secret configured: nothing can be verified, so nothing is accepted.
      if (!keys.webhookSecret) return false;
      return safeEqualHex(hmacHex(keys.webhookSecret, rawBody), signature);
    },

    parseEvent: parseRazorpayEvent,

    async fetchPayment(paymentId) {
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new GatewayError(400, 'BAD_PAYMENT_ID', 'Not a payment id.');
      return normalizePayment(await call('GET', `/payments/${paymentId}`));
    },

    async capturePayment(paymentId, amountPaise, currency) {
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new GatewayError(400, 'BAD_PAYMENT_ID', 'Not a payment id.');
      return normalizePayment(await call('POST', `/payments/${paymentId}/capture`, { amount: amountPaise, currency }));
    },

    async listPayments({ from, to }) {
      const out: GatewayPayment[] = [];
      const fromSec = Math.floor(from.getTime() / 1000);
      const toSec = Math.floor(to.getTime() / 1000);
      for (let skip = 0; skip < 100_000; skip += 100) {
        const r = await call('GET', `/payments?from=${fromSec}&to=${toSec}&count=100&skip=${skip}`);
        const items: any[] = Array.isArray(r?.items) ? r.items : [];
        out.push(...items.map(normalizePayment));
        if (items.length < 100) break;
      }
      return out;
    },

    async createPaymentLink(l) {
      const r = await call('POST', '/payment_links', {
        amount: l.amountPaise,
        currency: l.currency,
        accept_partial: false,
        reference_id: l.referenceId,
        description: l.description.slice(0, 2048),
        customer: l.customer,
        notify: { sms: false, email: false }, // our own reminder emails carry the link
        reminder_enable: false,
        notes: l.notes,
        ...(l.expireBy ? { expire_by: Math.floor(l.expireBy.getTime() / 1000) } : {}),
      });
      if (typeof r?.id !== 'string' || typeof r?.short_url !== 'string') throw new GatewayError(502, 'BAD_GATEWAY_RESPONSE', 'The gateway returned an unexpected payment link.');
      return { id: r.id, shortUrl: r.short_url, status: String(r.status), amountPaise: Number(r.amount) };
    },

    async cancelPaymentLink(linkId) {
      if (!/^plink_[A-Za-z0-9]+$/.test(linkId)) return;
      await call('POST', `/payment_links/${linkId}/cancel`);
    },

    async refund(r) {
      if (!/^pay_[A-Za-z0-9]+$/.test(r.paymentId)) throw new GatewayError(400, 'BAD_PAYMENT_ID', 'Not a payment id.');
      // X-Refund-Idempotency: ≥ 10 characters of letters, digits, "-" and "_"; a retry with the same key and body returns the same refund.
      return normalizeRefund(await call('POST', `/payments/${r.paymentId}/refund`, { amount: r.amountPaise, notes: r.notes }, { 'X-Refund-Idempotency': r.idempotencyKey }));
    },
  };
}
