/**
 * Payments, gateway level (no database): the Razorpay adapter against a stubbed fetch (no network, synthetic secrets,
 * signatures computed here), the mock gateway, and the payment settings checks (docs/billing/PAYMENT_GATEWAY_REPORT.md).
 */
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, paymentConfigErrors, productionConfigErrors } from '../src/config.js';
import { currentGateway, maskVpa, normalizePayment, parseRazorpayEvent } from '../src/modules/payments/gateway.js';
import { razorpayGateway, safeEqualHex } from '../src/modules/payments/razorpay.js';
import { mockGateway } from '../src/modules/payments/mock.js';
import { receiptFor } from '../src/modules/payments/service.js';

const KEY_ID = 'rzp_test_SyntheticKey01';
const KEY_SECRET = 'synthetic-key-secret-for-tests-only';
const HOOK_SECRET = 'synthetic-webhook-secret-for-tests';
const hmac = (secret: string, data: string | Buffer) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const rzp = () => razorpayGateway({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: HOOK_SECRET });

type Call = { url: string; init: RequestInit };
function stubFetch(answer: (c: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const c = { url: String(url), init };
    calls.push(c);
    const a = answer(c);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('Razorpay checkout signature', () => {
  it('accepts HMAC_SHA256(order_id|payment_id, key_secret) and nothing else', () => {
    const g = rzp();
    const sig = hmac(KEY_SECRET, 'order_ABC123|pay_XYZ789');
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: sig })).toBe(true);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: sig.toUpperCase() })).toBe(true);
    // Another order, another payment, another secret, a truncated or garbage signature: refused.
    expect(g.verifyCheckoutSignature({ orderId: 'order_OTHER', paymentId: 'pay_XYZ789', signature: sig })).toBe(false);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_OTHER', signature: sig })).toBe(false);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: hmac('wrong-secret', 'order_ABC123|pay_XYZ789') })).toBe(false);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: sig.slice(0, 62) })).toBe(false);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: 'not-hex' })).toBe(false);
    expect(g.verifyCheckoutSignature({ orderId: 'order_ABC123', paymentId: 'pay_XYZ789', signature: '' })).toBe(false);
  });

  it('compares in constant time and treats different lengths as unequal', () => {
    expect(safeEqualHex('abcd', 'abcd')).toBe(true);
    expect(safeEqualHex('abcd', 'abce')).toBe(false);
    expect(safeEqualHex('abcd', 'abcdab')).toBe(false);
    expect(safeEqualHex('abcd', undefined)).toBe(false);
  });
});

describe('Razorpay webhook signature', () => {
  it('is HMAC_SHA256 of the exact raw body with the webhook secret', () => {
    const g = rzp();
    const raw = Buffer.from('{"event":"payment.captured","payload":{}}');
    expect(g.verifyWebhook(raw, hmac(HOOK_SECRET, raw))).toBe(true);
    // Re-serialised JSON (a space added) no longer matches: the body must not be parsed first.
    expect(g.verifyWebhook(Buffer.from('{"event": "payment.captured","payload":{}}'), hmac(HOOK_SECRET, raw))).toBe(false);
    expect(g.verifyWebhook(raw, hmac(KEY_SECRET, raw))).toBe(false); // the key secret is not the webhook secret
    expect(g.verifyWebhook(raw, undefined)).toBe(false);
  });

  it('accepts nothing when no webhook secret is configured', () => {
    const g = razorpayGateway({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: '' });
    const raw = Buffer.from('{}');
    expect(g.verifyWebhook(raw, hmac('', raw))).toBe(false);
  });
});

describe('Razorpay API calls (fetch stubbed, no network)', () => {
  it('creates an order in paise with the receipt, basic auth and no partial payments', async () => {
    const calls = stubFetch(() => ({ body: { id: 'order_N1', entity: 'order', amount: 236000, currency: 'INR', receipt: 'TS/2627/000001', status: 'created' } }));
    const o = await rzp().createOrder({ amountPaise: 236000, currency: 'INR', receipt: 'TS/2627/000001', notes: { invoice_id: 'x' } });
    expect(o).toEqual({ id: 'order_N1', amountPaise: 236000, currency: 'INR', receipt: 'TS/2627/000001', status: 'created' });
    expect(calls[0]!.url).toBe('https://api.razorpay.com/v1/orders');
    expect(calls[0]!.init.method).toBe('POST');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64'));
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ amount: 236000, currency: 'INR', receipt: 'TS/2627/000001', notes: { invoice_id: 'x' }, partial_payment: false });
  });

  it('fetches a payment and keeps only what the gateway says about the instrument', async () => {
    stubFetch(() => ({
      body: {
        id: 'pay_P1', entity: 'payment', amount: 236000, currency: 'INR', status: 'captured', order_id: 'order_N1', method: 'card', captured: true,
        card: { id: 'card_1', last4: '1007', network: 'Visa', type: 'debit', name: 'Someone' }, fee: 4720, tax: 720, amount_refunded: 0,
        error_code: null, error_description: null, created_at: 1764400000, email: 'x@y.in', contact: '+919999999999',
      },
    }));
    const p = await rzp().fetchPayment('pay_P1');
    expect(p).toMatchObject({ id: 'pay_P1', orderId: 'order_N1', amountPaise: 236000, status: 'captured', method: 'card', cardNetwork: 'Visa', cardLast4: '1007', feePaise: 4720, taxPaise: 720 });
    expect(JSON.stringify(p)).not.toContain('+919999999999'); // contact details are not kept
    expect(p.createdAt.toISOString()).toBe(new Date(1764400000 * 1000).toISOString());
  });

  it('refuses ids that are not gateway payment ids before calling anything', async () => {
    const calls = stubFetch(() => ({ body: {} }));
    await expect(rzp().fetchPayment('../orders')).rejects.toMatchObject({ code: 'BAD_PAYMENT_ID' });
    expect(calls).toHaveLength(0);
  });

  it('sends refunds with X-Refund-Idempotency', async () => {
    const calls = stubFetch(() => ({ body: { id: 'rfnd_R1', entity: 'refund', amount: 1000, payment_id: 'pay_P1', status: 'processed', notes: { refund_id: 'r' } } }));
    const r = await rzp().refund({ paymentId: 'pay_P1', amountPaise: 1000, idempotencyKey: 'refund_0123456789', notes: { refund_id: 'r' } });
    expect(r).toEqual({ id: 'rfnd_R1', paymentId: 'pay_P1', amountPaise: 1000, status: 'processed', notes: { refund_id: 'r' } });
    expect(calls[0]!.url).toBe('https://api.razorpay.com/v1/payments/pay_P1/refund');
    expect((calls[0]!.init.headers as Record<string, string>)['X-Refund-Idempotency']).toBe('refund_0123456789');
  });

  it('creates payment links without the gateway sending its own reminders', async () => {
    const calls = stubFetch(() => ({ body: { id: 'plink_L1', short_url: 'https://rzp.io/i/abc', status: 'created', amount: 500 } }));
    const l = await rzp().createPaymentLink({ amountPaise: 500, currency: 'INR', referenceId: 'TS/2627/000002', description: 'Invoice', customer: { email: 'o@c.in' }, notes: {} });
    expect(l.shortUrl).toBe('https://rzp.io/i/abc');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amount: 500, reference_id: 'TS/2627/000002', accept_partial: false, notify: { sms: false, email: false }, reminder_enable: false });
  });

  it('lists payments page by page (count 100, skip) for reconciliation', async () => {
    const calls = stubFetch((c) => {
      const skip = Number(new URL(c.url).searchParams.get('skip'));
      const n = skip === 0 ? 100 : 3;
      return { body: { entity: 'collection', count: n, items: Array.from({ length: n }, (_, i) => ({ id: `pay_${skip + i}`, amount: 100, currency: 'INR', status: 'captured', created_at: 1764400000 })) } };
    });
    const all = await rzp().listPayments({ from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-11-30T00:00:00Z') });
    expect(all).toHaveLength(103);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain(`from=${Date.parse('2026-11-01T00:00:00Z') / 1000}`);
    expect(calls[0]!.url).toContain('count=100&skip=0');
  });

  it('maps gateway errors without leaking anything else', async () => {
    stubFetch(() => ({ status: 400, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Order receipt should be unique.', source: 'business', step: 'NA', reason: 'input_validation_failed', metadata: {} } } }));
    await expect(rzp().createOrder({ amountPaise: 100, currency: 'INR', receipt: 'x', notes: {} })).rejects.toMatchObject({ code: 'BAD_REQUEST_ERROR', status: 400, message: 'Order receipt should be unique.' });
    stubFetch(() => ({ status: 401, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } } }));
    await expect(rzp().fetchPayment('pay_P1')).rejects.toMatchObject({ status: 502 });
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNRESET');
    });
    await expect(rzp().fetchPayment('pay_P1')).rejects.toMatchObject({ code: 'GATEWAY_UNREACHABLE' });
  });
});

describe('webhook bodies and helpers', () => {
  it('reads payment, order, link and refund entities from a Razorpay event', () => {
    const e = parseRazorpayEvent({
      entity: 'event', event: 'payment_link.paid', contains: ['payment_link', 'order', 'payment'],
      payload: { payment_link: { entity: { id: 'plink_1' } }, order: { entity: { id: 'order_1' } }, payment: { entity: { id: 'pay_1', amount: 500, currency: 'INR', status: 'captured', order_id: 'order_1', vpa: 'someone@okaxis' } } },
    });
    expect(e).toMatchObject({ type: 'payment_link.paid', linkId: 'plink_1', orderId: 'order_1', payment: { id: 'pay_1', amountPaise: 500, vpaMasked: 'so•••@okaxis' } });
  });

  it('masks UPI ids and never keeps a malformed card fragment', () => {
    expect(maskVpa('success@razorpay')).toBe('su•••@razorpay');
    expect(maskVpa('a@b')).toBe('•••@b');
    expect(maskVpa('nope')).toBeNull();
    expect(normalizePayment({ id: 'pay_1', status: 'captured', card: { last4: '4111111111111111' } }).cardLast4).toBeNull();
    expect(normalizePayment({ id: 'pay_1', status: 'weird' }).status).toBe('created');
  });

  it('receipts are the invoice number, then /2, /3 … within 40 characters', () => {
    expect(receiptFor('TS/2627/000001', 0)).toBe('TS/2627/000001');
    expect(receiptFor('TS/2627/000001', 1)).toBe('TS/2627/000001/2');
    expect(receiptFor('X'.repeat(40), 2)).toHaveLength(40);
  });

  it('the mock gateway signs like Razorpay and is deterministic', async () => {
    mockGateway.reset();
    const a = await mockGateway.createOrder({ amountPaise: 100, currency: 'INR', receipt: 'R1', notes: {} });
    const b = await mockGateway.createOrder({ amountPaise: 100, currency: 'INR', receipt: 'R1', notes: {} });
    expect(a.id).toBe(b.id);
    const done = mockGateway.complete(a.id, 'success');
    expect(mockGateway.verifyCheckoutSignature({ orderId: a.id, paymentId: done.razorpay_payment_id, signature: done.razorpay_signature })).toBe(true);
    expect((await mockGateway.fetchPayment(done.razorpay_payment_id)).status).toBe('captured');
    const failed = mockGateway.complete(a.id, 'failure');
    expect((await mockGateway.fetchPayment(failed.razorpay_payment_id)).status).toBe('failed');
  });
});

describe('payment settings', () => {
  const rz = { PAYMENT_GATEWAY: 'razorpay', RAZORPAY_KEY_ID: 'rzp_live_SyntheticKey01', RAZORPAY_KEY_SECRET: 'synthetic-key-secret-long-1', RAZORPAY_WEBHOOK_SECRET: 'synthetic-webhook-secret-01' };

  it('refuses the mock gateway in production, and accepts it elsewhere', () => {
    expect(paymentConfigErrors({ PAYMENT_GATEWAY: 'mock' }, true).join()).toContain('PAYMENT_GATEWAY=mock');
    expect(paymentConfigErrors({ PAYMENT_GATEWAY: 'mock' }, false)).toEqual([]);
    expect(productionConfigErrors({ PAYMENT_GATEWAY: 'mock' }).join()).toContain('PAYMENT_GATEWAY=mock');
    expect(paymentConfigErrors({ PAYMENT_GATEWAY: 'paypal' }, false).join()).toContain('must be razorpay or mock');
    expect(paymentConfigErrors({}, true)).toEqual([]); // no online payments at all is allowed
  });

  it('production: live keys and all three secrets; test keys only with the explicit staging flag', () => {
    expect(paymentConfigErrors(rz, true)).toEqual([]);
    const test = { ...rz, RAZORPAY_KEY_ID: 'rzp_test_SyntheticKey01' };
    expect(paymentConfigErrors(test, true).join()).toContain('test key');
    expect(paymentConfigErrors({ ...test, RAZORPAY_ALLOW_TEST_KEYS: 'true' }, true)).toEqual([]);
    expect(paymentConfigErrors({ ...rz, RAZORPAY_KEY_SECRET: '' }, true).join()).toContain('RAZORPAY_KEY_SECRET is required');
    expect(paymentConfigErrors({ ...rz, RAZORPAY_WEBHOOK_SECRET: '' }, true).join()).toContain('RAZORPAY_WEBHOOK_SECRET is required');
    expect(paymentConfigErrors({ ...rz, RAZORPAY_WEBHOOK_SECRET: 'short' }, true).join()).toContain('at least 16');
    expect(paymentConfigErrors({ ...rz, RAZORPAY_WEBHOOK_SECRET: rz.RAZORPAY_KEY_SECRET }, true).join()).toContain('different');
    expect(paymentConfigErrors({ ...rz, RAZORPAY_KEY_ID: 'sk_live_x' }, true).join()).toContain('must look like');
  });

  it('outside production live keys are refused, so development and tests can never move real money', () => {
    expect(paymentConfigErrors(rz, false).join()).toContain('live key');
    expect(paymentConfigErrors({ ...rz, RAZORPAY_KEY_ID: 'rzp_test_SyntheticKey01' }, false)).toEqual([]);
  });

  it('the running server never hands out the mock gateway in production, nor live keys outside it', () => {
    const saved = { ...config.payments, isProduction: config.isProduction };
    try {
      config.payments.gateway = 'mock';
      (config as any).isProduction = true;
      expect(() => currentGateway()).toThrow(/not available/);
      (config as any).isProduction = false;
      expect(currentGateway()?.name).toBe('MOCK');
      Object.assign(config.payments, { gateway: 'razorpay', razorpayKeyId: 'rzp_live_SyntheticKey01', razorpayKeySecret: 'x', razorpayWebhookSecret: 'y' });
      expect(() => currentGateway()).toThrow(/Live payment keys/);
    } finally {
      const { isProduction, ...payments } = saved;
      Object.assign(config.payments, payments);
      (config as any).isProduction = isProduction;
    }
  });
});
