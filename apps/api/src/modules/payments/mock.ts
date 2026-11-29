/**
 * Mock gateway: deterministic, for tests and local demos. It speaks Razorpay's formats (ids, signatures, webhook bodies)
 * with fixed, public development secrets, so the same code paths run as with Razorpay. Never used in production
 * (gateway.ts currentGateway and config.ts paymentConfigErrors refuse it). Moves no money.
 *
 * State lives in this process only: orders, links and payments made here. Ids are derived from their inputs, so a
 * restarted server still recognises a payment id (`pay_mock_<C|F><amount>_<order>`).
 */
import crypto from 'node:crypto';
import { GatewayError, normalizePayment, parseRazorpayEvent, type GatewayPayment, type GatewayRefund, type PaymentGateway } from './gateway.js';
import { hmacHex, safeEqualHex } from './razorpay.js';

/** Public on purpose: the mock gateway protects nothing. */
export const MOCK_KEY_ID = 'rzp_test_mockgateway';
export const MOCK_KEY_SECRET = 'mock-gateway-key-secret-not-a-secret';
export const MOCK_WEBHOOK_SECRET = 'mock-gateway-webhook-secret-not-a-secret';

const h = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 14);

interface MockState {
  orders: Map<string, { id: string; amountPaise: number; currency: string; receipt: string }>;
  links: Map<string, { id: string; amountPaise: number; currency: string; referenceId: string; status: string; orderId: string }>;
  payments: Map<string, any>;
  refunds: Map<string, GatewayRefund>;
  /** Tests: changes applied to what fetchPayment returns for a payment id. */
  overrides: Map<string, Partial<any>>;
  /** Tests: the next calls of these methods fail with this error. */
  failNext: Partial<Record<'createOrder' | 'fetchPayment' | 'refund' | 'createPaymentLink', GatewayError>>;
  calls: Record<string, number>;
}
const state: MockState = { orders: new Map(), links: new Map(), payments: new Map(), refunds: new Map(), overrides: new Map(), failNext: {}, calls: {} };

const count = (m: string) => (state.calls[m] = (state.calls[m] ?? 0) + 1);
function maybeFail(m: keyof MockState['failNext']) {
  const e = state.failNext[m];
  if (e) {
    delete state.failNext[m];
    throw e;
  }
}

/** Razorpay-shaped payment entity for an id made by this gateway. */
function entityFor(paymentId: string): any {
  const stored = state.payments.get(paymentId);
  let e = stored;
  if (!e) {
    const m = /^pay_mock_([CF])(\d+)_([0-9a-f]{14})$/.exec(paymentId);
    if (!m) throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'The id provided does not exist');
    e = {
      id: paymentId,
      entity: 'payment',
      amount: Number(m[2]),
      currency: 'INR',
      status: m[1] === 'C' ? 'captured' : 'failed',
      order_id: `order_mock_${m[3]}`,
      method: 'upi',
      vpa: m[1] === 'C' ? 'success@razorpay' : 'failure@razorpay',
      captured: m[1] === 'C',
      amount_refunded: 0,
      fee: m[1] === 'C' ? Math.round(Number(m[2]) * 0.02) : null,
      tax: m[1] === 'C' ? Math.round(Number(m[2]) * 0.0036) : null,
      error_code: m[1] === 'F' ? 'BAD_REQUEST_ERROR' : null,
      error_description: m[1] === 'F' ? 'Payment failed (mock)' : null,
      error_reason: m[1] === 'F' ? 'payment_failed' : null,
      created_at: Math.floor(Date.now() / 1000),
      notes: {},
    };
  }
  return { ...e, ...(state.overrides.get(paymentId) ?? {}) };
}

export const mockGateway: PaymentGateway & {
  /** What the checkout window would hand the browser after paying (or failing to pay) an order. */
  complete(orderId: string, outcome: 'success' | 'failure'): { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
  /** A payment made on a payment link; returns the webhook body Razorpay would send (`payment_link.paid`). */
  payLink(linkId: string): { paymentId: string; body: any };
  /** A signed webhook body, as Razorpay would send it. */
  webhook(event: string, payload: Record<string, unknown>): { raw: Buffer; signature: string; body: any };
  state: MockState;
  reset(): void;
} = {
  name: 'MOCK',
  keyId: MOCK_KEY_ID,

  async createOrder(o) {
    count('createOrder');
    maybeFail('createOrder');
    const id = `order_mock_${h(`${o.receipt}|${o.amountPaise}|${o.currency}`)}`;
    state.orders.set(id, { id, amountPaise: o.amountPaise, currency: o.currency, receipt: o.receipt });
    return { id, amountPaise: o.amountPaise, currency: o.currency, receipt: o.receipt, status: 'created' };
  },

  verifyCheckoutSignature({ orderId, paymentId, signature }) {
    return safeEqualHex(hmacHex(MOCK_KEY_SECRET, `${orderId}|${paymentId}`), signature);
  },

  verifyWebhook(rawBody, signature) {
    return safeEqualHex(hmacHex(MOCK_WEBHOOK_SECRET, rawBody), signature);
  },

  parseEvent: parseRazorpayEvent,

  async fetchPayment(paymentId) {
    count('fetchPayment');
    maybeFail('fetchPayment');
    return normalizePayment(entityFor(paymentId));
  },

  async capturePayment(paymentId, amountPaise, currency) {
    count('capturePayment');
    const e = entityFor(paymentId);
    if (e.status !== 'authorized') throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'This payment has already been captured or cannot be captured');
    if (e.amount !== amountPaise || e.currency !== currency) throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'Capture amount must be equal to the amount authorized');
    state.overrides.set(paymentId, { ...(state.overrides.get(paymentId) ?? {}), status: 'captured', captured: true });
    return normalizePayment(entityFor(paymentId));
  },

  async listPayments({ from, to }) {
    count('listPayments');
    const out: GatewayPayment[] = [];
    for (const id of state.payments.keys()) {
      const p = normalizePayment(entityFor(id));
      if (p.createdAt >= from && p.createdAt <= to) out.push(p);
    }
    return out;
  },

  async createPaymentLink(l) {
    count('createPaymentLink');
    maybeFail('createPaymentLink');
    const id = `plink_mock_${h(`${l.referenceId}|${l.amountPaise}`)}`;
    state.links.set(id, { id, amountPaise: l.amountPaise, currency: l.currency, referenceId: l.referenceId, status: 'created', orderId: `order_mock_${h(`link|${id}`)}` });
    return { id, shortUrl: `https://mock-gateway.invalid/pay/${id}`, status: 'created', amountPaise: l.amountPaise };
  },

  async cancelPaymentLink(linkId) {
    count('cancelPaymentLink');
    const l = state.links.get(linkId);
    if (l) l.status = 'cancelled';
  },

  async refund(r) {
    count('refund');
    maybeFail('refund');
    const id = `rfnd_mock_${h(`${r.paymentId}|${r.idempotencyKey}`)}`;
    const existing = state.refunds.get(id);
    if (existing) return existing; // same idempotency key: the same refund
    const e = entityFor(r.paymentId);
    if (e.status !== 'captured' && e.status !== 'refunded') throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'The payment has not been captured');
    if ((e.amount_refunded ?? 0) + r.amountPaise > e.amount) throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'The refund amount provided is greater than amount captured');
    const refunded = (e.amount_refunded ?? 0) + r.amountPaise;
    state.overrides.set(r.paymentId, { ...(state.overrides.get(r.paymentId) ?? {}), amount_refunded: refunded, status: refunded === e.amount ? 'refunded' : 'captured', refund_status: refunded === e.amount ? 'full' : 'partial' });
    const refund: GatewayRefund = { id, paymentId: r.paymentId, amountPaise: r.amountPaise, status: 'processed', notes: r.notes };
    state.refunds.set(id, refund);
    return refund;
  },

  complete(orderId, outcome) {
    const o = state.orders.get(orderId);
    const m = /^order_mock_([0-9a-f]{14})$/.exec(orderId);
    if (!o || !m) throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'The id provided does not exist');
    const paymentId = `pay_mock_${outcome === 'success' ? 'C' : 'F'}${o.amountPaise}_${m[1]}`;
    state.payments.set(paymentId, { ...entityFor(paymentId), created_at: Math.floor(Date.now() / 1000) });
    return { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: hmacHex(MOCK_KEY_SECRET, `${orderId}|${paymentId}`) };
  },

  payLink(linkId) {
    const l = state.links.get(linkId);
    if (!l) throw new GatewayError(400, 'BAD_REQUEST_ERROR', 'The id provided does not exist');
    const hex = l.orderId.slice('order_mock_'.length);
    const paymentId = `pay_mock_C${l.amountPaise}_${hex}`;
    const payment = { ...entityFor(paymentId), created_at: Math.floor(Date.now() / 1000) };
    state.payments.set(paymentId, payment);
    l.status = 'paid';
    return {
      paymentId,
      body: {
        payment_link: { entity: { id: l.id, status: 'paid', reference_id: l.referenceId, amount: l.amountPaise, amount_paid: l.amountPaise } },
        order: { entity: { id: l.orderId, amount: l.amountPaise, amount_paid: l.amountPaise, status: 'paid' } },
        payment: { entity: payment },
      },
    };
  },

  webhook(event, payload) {
    const body = { entity: 'event', account_id: 'acc_mock', event, contains: Object.keys(payload), payload, created_at: Math.floor(Date.now() / 1000) };
    const raw = Buffer.from(JSON.stringify(body));
    return { raw, signature: hmacHex(MOCK_WEBHOOK_SECRET, raw), body };
  },

  state,
  reset() {
    for (const m of [state.orders, state.links, state.payments, state.refunds, state.overrides]) m.clear();
    state.failNext = {};
    state.calls = {};
  },
};
