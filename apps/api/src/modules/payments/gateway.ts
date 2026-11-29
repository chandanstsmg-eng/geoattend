/**
 * Payment gateway interface (docs/billing/DESIGN.md › Payments). Card data never reaches TimeSync: the browser pays
 * on the gateway's own checkout window or payment link, and we only see what the gateway reports about a payment.
 *
 * Adapters: `razorpay` (razorpay.ts, India) and `mock` (mock.ts: deterministic, for tests and local demos, refused in
 * production). Selected by PAYMENT_GATEWAY (config.payments.gateway).
 */
import { config } from '../../config.js';
import { HttpError } from '../../lib/errors.js';
import { razorpayGateway } from './razorpay.js';
import { mockGateway } from './mock.js';

export type GatewayName = 'RAZORPAY' | 'MOCK';

/** The gateway's own payment statuses (Razorpay: created → authorized → captured, or failed; refunded after a full refund). */
export type GatewayPaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';

export interface GatewayOrder {
  id: string;
  amountPaise: number;
  currency: string;
  receipt: string | null;
  status: string;
}

/** A payment as the gateway reports it. The instrument is only what the gateway returns (never a card number). */
export interface GatewayPayment {
  id: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  status: GatewayPaymentStatus;
  method: string | null;
  cardNetwork: string | null;
  cardLast4: string | null;
  vpaMasked: string | null;
  bank: string | null;
  wallet: string | null;
  feePaise: number | null;
  taxPaise: number | null;
  amountRefundedPaise: number;
  errorCode: string | null;
  errorDescription: string | null;
  errorReason: string | null;
  createdAt: Date;
  notes: Record<string, string>;
}

export interface GatewayRefund {
  id: string;
  paymentId: string;
  amountPaise: number;
  status: 'pending' | 'processed' | 'failed';
  notes: Record<string, string>;
}

export interface GatewayLink {
  id: string;
  shortUrl: string;
  status: string;
  amountPaise: number;
}

/** A webhook delivery, after its signature was checked, reduced to what payments need. */
export interface GatewayEvent {
  type: string;
  payment: GatewayPayment | null;
  orderId: string | null;
  linkId: string | null;
  refund: GatewayRefund | null;
}

export interface PaymentGateway {
  name: GatewayName;
  /** Public key id for the checkout window (never the secret). */
  keyId: string;
  createOrder(o: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> }): Promise<GatewayOrder>;
  /** Standard Checkout: HMAC-SHA256(order_id + "|" + payment_id, key secret), compared in constant time. */
  verifyCheckoutSignature(s: { orderId: string; paymentId: string; signature: string }): boolean;
  /** HMAC-SHA256(raw body, webhook secret) against the signature header, compared in constant time. */
  verifyWebhook(rawBody: Buffer, signature: string | undefined): boolean;
  /** Reads a verified webhook body. Only called after verifyWebhook. */
  parseEvent(body: unknown): GatewayEvent;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  capturePayment(paymentId: string, amountPaise: number, currency: string): Promise<GatewayPayment>;
  /** Payments created between `from` and `to` (all of them, following the gateway's pages). */
  listPayments(r: { from: Date; to: Date }): Promise<GatewayPayment[]>;
  createPaymentLink(l: {
    amountPaise: number;
    currency: string;
    referenceId: string;
    description: string;
    customer: { name?: string; email?: string; contact?: string };
    expireBy?: Date;
    notes: Record<string, string>;
  }): Promise<GatewayLink>;
  cancelPaymentLink(linkId: string): Promise<void>;
  /** A refund; `idempotencyKey` makes a retried request return the same refund instead of a second one. */
  refund(r: { paymentId: string; amountPaise: number; idempotencyKey: string; notes: Record<string, string> }): Promise<GatewayRefund>;
}

/** The gateway refused or could not be reached. Never carries a key or secret. */
export class GatewayError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

let override: PaymentGateway | null = null;
/** Tests only: use this gateway instead of the configured one (null restores it). */
export function setGatewayForTests(g: PaymentGateway | null) {
  if (!config.isTest) throw new Error('setGatewayForTests is for tests only');
  override = g;
}

/** The configured gateway, or null when online payments are off. The mock gateway is never returned in production. */
export function currentGateway(): PaymentGateway | null {
  if (override) return override;
  const p = config.payments;
  if (p.gateway === 'mock') {
    if (config.isProduction) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payments are not available.');
    return mockGateway;
  }
  if (p.gateway === 'razorpay') {
    // assertRuntimeConfig refuses these at start; checked again so a changed object (tests) can never use live keys outside production.
    if (!config.isProduction && p.razorpayKeyId.startsWith('rzp_live_')) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'Live payment keys are accepted only in production.');
    if (!p.razorpayKeyId || !p.razorpayKeySecret) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payments are not configured.');
    return razorpayGateway({ keyId: p.razorpayKeyId, keySecret: p.razorpayKeySecret, webhookSecret: p.razorpayWebhookSecret });
  }
  return null;
}

export function requireGateway(): PaymentGateway {
  const g = currentGateway();
  if (!g) throw new HttpError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payments are not available on this server. Pay by bank transfer and tell us the reference.');
  return g;
}

/** "su•••@okaxis": enough to recognise one's own UPI id, not enough to reuse it. */
export function maskVpa(vpa: unknown): string | null {
  if (typeof vpa !== 'string' || !vpa.includes('@')) return null;
  const [user, handle] = [vpa.slice(0, vpa.lastIndexOf('@')), vpa.slice(vpa.lastIndexOf('@') + 1)];
  return `${user.slice(0, Math.min(2, Math.max(0, user.length - 1)))}•••@${handle}`.slice(0, 100);
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.length ? v.slice(0, max) : null);
const paise = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const notesOf = (v: unknown): Record<string, string> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string').map(([k, x]) => [k, x as string]));
};
const STATUSES = new Set<GatewayPaymentStatus>(['created', 'authorized', 'captured', 'refunded', 'failed']);

/** A Razorpay payment entity (API response or webhook `payload.payment.entity`), reduced to what we keep. */
export function normalizePayment(e: any): GatewayPayment {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string') throw new GatewayError(502, 'BAD_GATEWAY_RESPONSE', 'The gateway returned an unexpected payment.');
  const status = STATUSES.has(e.status) ? (e.status as GatewayPaymentStatus) : 'created';
  const last4 = e.card && e.card.last4 != null ? String(e.card.last4).padStart(4, '0') : null;
  return {
    id: e.id,
    orderId: typeof e.order_id === 'string' ? e.order_id : null,
    amountPaise: paise(e.amount) ?? 0,
    currency: typeof e.currency === 'string' ? e.currency : 'INR',
    status,
    method: text(e.method, 40),
    cardNetwork: text(e.card?.network, 40),
    cardLast4: last4 && /^[0-9]{4}$/.test(last4) ? last4 : null,
    vpaMasked: maskVpa(e.vpa ?? e.upi?.vpa),
    bank: text(e.bank, 60),
    wallet: text(e.wallet, 60),
    feePaise: paise(e.fee),
    taxPaise: paise(e.tax),
    amountRefundedPaise: paise(e.amount_refunded) ?? 0,
    errorCode: text(e.error_code, 100),
    errorDescription: text(e.error_description, 500),
    errorReason: text(e.error_reason, 200),
    createdAt: typeof e.created_at === 'number' ? new Date(e.created_at * 1000) : new Date(),
    notes: notesOf(e.notes),
  };
}

export function normalizeRefund(e: any): GatewayRefund {
  if (!e || typeof e !== 'object' || typeof e.id !== 'string') throw new GatewayError(502, 'BAD_GATEWAY_RESPONSE', 'The gateway returned an unexpected refund.');
  const status = e.status === 'processed' || e.status === 'failed' ? e.status : 'pending';
  return { id: e.id, paymentId: String(e.payment_id ?? ''), amountPaise: paise(e.amount) ?? 0, status, notes: notesOf(e.notes) };
}

/** A Razorpay webhook body (also what the mock gateway sends): `{ event, payload: { payment, order, refund, payment_link } }`. */
export function parseRazorpayEvent(body: any): GatewayEvent {
  const p = body?.payload ?? {};
  return {
    type: typeof body?.event === 'string' ? body.event.slice(0, 100) : 'unknown',
    payment: p.payment?.entity ? normalizePayment(p.payment.entity) : null,
    orderId: typeof p.order?.entity?.id === 'string' ? p.order.entity.id : null,
    linkId: typeof p.payment_link?.entity?.id === 'string' ? p.payment_link.entity.id : null,
    refund: p.refund?.entity ? normalizeRefund(p.refund.entity) : null,
  };
}
