/**
 * Payments, end to end through the HTTP API with the mock gateway and the billing ledger MOCKED (vi.mock): the ledger's
 * own behaviour belongs to billing-core; here we check that payments call it exactly when they must, and only once.
 * test/payments-ledger.test.ts runs the same paths with the real ledger once billing-core implements it.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { mockGateway } from '../src/modules/payments/mock.js';
import { createEmployee, createTestDatabase, mobileLogin } from './helpers.js';
import { company, deliver, invoice, paymentEntity, platformAgent, roleAgent, send, type Agent } from './payments-fixture.js';

const ledger = vi.hoisted(() => ({ verified: [] as any[], refunds: [] as any[], failed: [] as any[] }));
vi.mock('../src/modules/billing/ledger.js', () => ({
  applyVerifiedPayment: async (db: any, p: any) => {
    ledger.verified.push(p);
    await db.query(
      `UPDATE invoices SET paid_paise = paid_paise + $2, status = CASE WHEN paid_paise + $2 >= total_paise THEN 'PAID' ELSE 'PARTIALLY_PAID' END WHERE id = $1`,
      [p.invoiceId, p.amountPaise],
    );
    return { applied: true };
  },
  applyRefund: async (_db: any, r: any) => {
    ledger.refunds.push(r);
    return { creditNoteId: crypto.randomUUID() };
  },
  recordFailedPayment: async (_db: any, f: any) => {
    ledger.failed.push(f);
  },
}));

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let A: Awaited<ReturnType<typeof company>>;
let B: Awaited<ReturnType<typeof company>>;
let platform: Agent & { id: string };

const verifiedFor = (invoiceId: string) => ledger.verified.filter((p) => p.invoiceId === invoiceId);
const invoiceRow = (id: string) => one(`SELECT status, paid_paise FROM invoices WHERE id = $1`, [id]);
async function checkout(owner: Agent, invoiceId: string) {
  const r = await send(owner, 'post', `/api/v1/billing/invoices/${invoiceId}/pay`, {}).expect(200);
  return r.body;
}

beforeAll(async () => {
  db = await createTestDatabase();
  config.payments.gateway = 'mock';
  app = createApp();
  A = await company(app, 'Alpha');
  B = await company(app, 'Bravo');
  platform = await platformAgent(app);
});
afterAll(async () => {
  await db.drop();
});
beforeEach(() => {
  ledger.verified.length = 0;
  ledger.refunds.length = 0;
  ledger.failed.length = 0;
});

describe('starting a payment', () => {
  it('gives an order for the outstanding amount; retries and double clicks reuse it', async () => {
    const inv = await invoice(A.org, 236000);
    const calls = mockGateway.state.calls.createOrder ?? 0;
    const first = await checkout(A.owner, inv.id);
    expect(first).toMatchObject({ mode: 'checkout', gateway: 'MOCK', amountPaise: 236000, currency: 'INR', invoiceId: inv.id, invoiceNumber: inv.number, reused: false, keyId: 'rzp_test_mockgateway' });
    expect(first.orderId).toMatch(/^order_mock_/);
    const again = await checkout(A.owner, inv.id);
    expect(again).toMatchObject({ orderId: first.orderId, attemptId: first.attemptId, reused: true });
    expect(mockGateway.state.calls.createOrder).toBe(calls + 1);
    const rows = await q(`SELECT receipt, status FROM payment_orders WHERE invoice_id = $1`, [inv.id]);
    expect(rows).toEqual([{ receipt: inv.number, status: 'CREATED' }]);
  });

  it('concurrent requests create one order', async () => {
    const inv = await invoice(A.org, 5000);
    const answers = await Promise.all(Array.from({ length: 6 }, () => send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {})));
    for (const a of answers) expect([200, 409]).toContain(a.status);
    expect(answers.filter((a) => a.status === 409).every((a) => a.body.error.code === 'PAYMENT_IN_PROGRESS')).toBe(true);
    const orderIds = new Set(answers.filter((a) => a.status === 200).map((a) => a.body.orderId));
    expect(orderIds.size).toBe(1);
    expect((await q(`SELECT 1 FROM payment_orders WHERE invoice_id = $1`, [inv.id])).length).toBe(1);
  });

  it('the owner cannot choose the amount', async () => {
    const inv = await invoice(A.org, 9900);
    const r = await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, { amountPaise: 100 }).expect(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
    expect(await q(`SELECT 1 FROM payment_orders WHERE invoice_id = $1`, [inv.id])).toEqual([]);
  });

  it('a gateway failure leaves no open order and the next try gets a new receipt', async () => {
    const inv = await invoice(A.org, 7000);
    mockGateway.state.failNext.createOrder = new (await import('../src/modules/payments/gateway.js')).GatewayError(502, 'SERVER_ERROR', 'down');
    const r = await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {}).expect(502);
    expect(r.body.error.code).toBe('GATEWAY_ERROR');
    const ok = await checkout(A.owner, inv.id);
    expect(ok.reused).toBe(false);
    const rows = await q(`SELECT receipt, status FROM payment_orders WHERE invoice_id = $1 ORDER BY created_at`, [inv.id]);
    expect(rows).toEqual([{ receipt: inv.number, status: 'FAILED' }, { receipt: `${inv.number}/2`, status: 'CREATED' }]);
  });

  it('a paid or void invoice is not payable', async () => {
    const inv = await invoice(A.org, 1000);
    await q(`UPDATE invoices SET status = 'VOID' WHERE id = $1`, [inv.id]);
    expect((await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {}).expect(409)).body.error.code).toBe('INVOICE_NOT_PAYABLE');
  });
});

describe('verifying the checkout', () => {
  it('a valid signature and a captured payment at the gateway: recorded against the invoice once', async () => {
    const inv = await invoice(A.org, 236000);
    const o = await checkout(A.owner, inv.id);
    const handler = mockGateway.complete(o.orderId, 'success');
    const r = await send(A.owner, 'post', '/api/v1/billing/payments/verify', handler).expect(200);
    expect(r.body).toMatchObject({ status: 'PAID', invoiceId: inv.id, applied: true });
    expect(verifiedFor(inv.id)).toEqual([expect.objectContaining({ paymentId: r.body.paymentId, orgId: A.org, amountPaise: 236000, provider: 'MOCK', reference: handler.razorpay_payment_id })]);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'PAID', paid_paise: 236000 });
    // Verified again (the browser retried): nothing more.
    const again = await send(A.owner, 'post', '/api/v1/billing/payments/verify', handler).expect(200);
    expect(again.body).toMatchObject({ status: 'PAID', applied: false });
    expect(verifiedFor(inv.id)).toHaveLength(1);
    const p = await one(`SELECT status, verified_via, applied_at IS NOT NULL AS applied, vpa_masked FROM payments WHERE id = $1`, [r.body.paymentId]);
    expect(p).toEqual({ status: 'CAPTURED', verified_via: 'CHECKOUT', applied: true, vpa_masked: 'su•••@razorpay' });
  });

  it('an invalid signature is refused and nothing is recorded', async () => {
    const inv = await invoice(A.org, 1500);
    const o = await checkout(A.owner, inv.id);
    const handler = mockGateway.complete(o.orderId, 'success');
    const forged = { ...handler, razorpay_signature: crypto.createHmac('sha256', 'guess').update(`${o.orderId}|${handler.razorpay_payment_id}`).digest('hex') };
    expect((await send(A.owner, 'post', '/api/v1/billing/payments/verify', forged).expect(400)).body.error.code).toBe('INVALID_SIGNATURE');
    expect(verifiedFor(inv.id)).toEqual([]);
    expect(await q(`SELECT 1 FROM payments WHERE invoice_id = $1`, [inv.id])).toEqual([]);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
  });

  it('a valid signature is not enough: a payment the gateway has not captured is not applied', async () => {
    const inv = await invoice(A.org, 2500);
    const o = await checkout(A.owner, inv.id);
    const handler = mockGateway.complete(o.orderId, 'success');
    mockGateway.state.overrides.set(handler.razorpay_payment_id, { status: 'created', captured: false });
    const r = await send(A.owner, 'post', '/api/v1/billing/payments/verify', handler).expect(200);
    expect(r.body).toMatchObject({ status: 'PENDING', applied: false });
    expect(verifiedFor(inv.id)).toEqual([]);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
  });

  it('an authorized payment is captured at the gateway first, then applied', async () => {
    const inv = await invoice(A.org, 2600);
    const o = await checkout(A.owner, inv.id);
    const handler = mockGateway.complete(o.orderId, 'success');
    mockGateway.state.overrides.set(handler.razorpay_payment_id, { status: 'authorized', captured: false });
    const r = await send(A.owner, 'post', '/api/v1/billing/payments/verify', handler).expect(200);
    expect(r.body).toMatchObject({ status: 'PAID', applied: true });
    expect(verifiedFor(inv.id)).toHaveLength(1);
  });

  it('a payment of a different amount is refused and not applied', async () => {
    const inv = await invoice(A.org, 3000);
    const o = await checkout(A.owner, inv.id);
    const handler = mockGateway.complete(o.orderId, 'success');
    mockGateway.state.overrides.set(handler.razorpay_payment_id, { amount: 100 });
    expect((await send(A.owner, 'post', '/api/v1/billing/payments/verify', handler).expect(409)).body.error.code).toBe('PAYMENT_MISMATCH');
    expect(verifiedFor(inv.id)).toEqual([]);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
  });

  it('a failed payment is recorded as failed once; the invoice stays unpaid and the same order can be paid again', async () => {
    const inv = await invoice(A.org, 4000);
    const o = await checkout(A.owner, inv.id);
    const failed = mockGateway.complete(o.orderId, 'failure');
    expect((await send(A.owner, 'post', '/api/v1/billing/payments/verify', failed).expect(200)).body.status).toBe('FAILED');
    await send(A.owner, 'post', '/api/v1/billing/payments/verify', failed).expect(200);
    expect(ledger.failed.filter((f) => f.invoiceId === inv.id)).toHaveLength(1);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
    const retry = await checkout(A.owner, inv.id);
    expect(retry).toMatchObject({ orderId: o.orderId, reused: true });
    const ok = await send(A.owner, 'post', '/api/v1/billing/payments/verify', mockGateway.complete(o.orderId, 'success')).expect(200);
    expect(ok.body.status).toBe('PAID');
  });

  it('closing the checkout window leaves the invoice unpaid', async () => {
    const inv = await invoice(A.org, 4100);
    const o = await checkout(A.owner, inv.id);
    await send(A.owner, 'post', '/api/v1/billing/payments/cancel', { orderId: o.orderId }).expect(204);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
    expect(verifiedFor(inv.id)).toEqual([]);
  });
});

describe('webhooks', () => {
  it('payment.captured applies the payment; the same event delivered again is acknowledged and not reprocessed', async () => {
    const inv = await invoice(A.org, 5100);
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    const payload = { payment: { entity: paymentEntity(h.razorpay_payment_id) } };
    const first = await deliver(app, 'payment.captured', payload, { eventId: 'evt_dup_1' }).expect(200);
    expect(first.body).toMatchObject({ ok: true, duplicate: false, result: 'APPLIED' });
    const dup = await deliver(app, 'payment.captured', payload, { eventId: 'evt_dup_1' }).expect(200);
    expect(dup.body).toMatchObject({ ok: true, duplicate: true });
    // Another event about the same payment (order.paid) finds it applied.
    const other = await deliver(app, 'order.paid', { ...payload, order: { entity: { id: o.orderId } } }).expect(200);
    expect(other.body.result).toBe('ALREADY_APPLIED');
    expect(verifiedFor(inv.id)).toHaveLength(1);
    expect(await one(`SELECT attempts, result, org_id FROM webhook_events WHERE event_id = 'evt_dup_1'`)).toEqual({ attempts: 1, result: 'APPLIED', org_id: A.org });
  });

  it('a bad signature is refused, kept as invalid without its body, and applies nothing; the real event still works', async () => {
    const inv = await invoice(A.org, 5200);
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    const payload = { payment: { entity: paymentEntity(h.razorpay_payment_id) } };
    const bad = await deliver(app, 'payment.captured', payload, { eventId: 'evt_forged_1', badSignature: true }).expect(400);
    expect(bad.body.error.code).toBe('INVALID_SIGNATURE');
    expect(await q(`SELECT signature_valid, payload, result FROM webhook_events WHERE event_id = 'evt_forged_1'`)).toEqual([{ signature_valid: false, payload: null, result: 'INVALID_SIGNATURE' }]);
    expect(verifiedFor(inv.id)).toEqual([]);
    expect(await q(`SELECT 1 FROM payments WHERE invoice_id = $1`, [inv.id])).toEqual([]);
    // A forged delivery cannot squat the event id of the genuine one.
    expect((await deliver(app, 'payment.captured', payload, { eventId: 'evt_forged_1' }).expect(200)).body.result).toBe('APPLIED');
    expect(verifiedFor(inv.id)).toHaveLength(1);
  });

  it('payment.failed records the failure once and leaves the invoice unpaid', async () => {
    const inv = await invoice(A.org, 5300);
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'failure');
    const payload = { payment: { entity: paymentEntity(h.razorpay_payment_id) } };
    expect((await deliver(app, 'payment.failed', payload).expect(200)).body.result).toBe('FAILED');
    await deliver(app, 'payment.failed', payload).expect(200); // a second event id about the same failure
    expect(ledger.failed.filter((f) => f.invoiceId === inv.id)).toHaveLength(1);
    expect(await invoiceRow(inv.id)).toEqual({ status: 'ISSUED', paid_paise: 0 });
  });

  it('verify and webhook at the same moment apply the payment once', async () => {
    for (let i = 0; i < 3; i++) {
      const inv = await invoice(A.org, 6000 + i);
      const o = await checkout(A.owner, inv.id);
      const h = mockGateway.complete(o.orderId, 'success');
      const payload = { payment: { entity: paymentEntity(h.razorpay_payment_id) } };
      const [v, w1, w2] = await Promise.all([
        send(A.owner, 'post', '/api/v1/billing/payments/verify', h),
        deliver(app, 'payment.captured', payload),
        deliver(app, 'order.paid', { ...payload, order: { entity: { id: o.orderId } } }),
      ]);
      expect([v.status, w1.status, w2.status]).toEqual([200, 200, 200]);
      expect(verifiedFor(inv.id)).toHaveLength(1);
      expect(await invoiceRow(inv.id)).toEqual({ status: 'PAID', paid_paise: 6000 + i });
    }
  });

  it('events for orders that are not ours are acknowledged and ignored', async () => {
    const r = await deliver(app, 'payment.captured', { payment: { entity: { id: 'pay_someoneelse', amount: 100, currency: 'INR', status: 'captured', order_id: 'order_notours' } } }).expect(200);
    expect(r.body.result).toBe('IGNORED_UNKNOWN_ORDER');
  });

  it('a malformed body with a valid signature changes nothing', async () => {
    const raw = Buffer.from('not json');
    const sig = crypto.createHmac('sha256', 'mock-gateway-webhook-secret-not-a-secret').update(raw).digest('hex');
    const r = await request(app).post('/api/v1/payments/webhooks/mock').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).send(raw.toString()).expect(200);
    expect(r.body.result).toBe('BAD_JSON');
  });

  it('only the configured gateway has a webhook endpoint', async () => {
    await request(app).post('/api/v1/payments/webhooks/razorpay').set('Content-Type', 'application/json').send('{}').expect(404);
  });
});

describe('payment links', () => {
  it('one link per invoice and amount; payment_link.paid applies it once', async () => {
    const inv = await invoice(A.org, 7700);
    const l = (await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/payment-link`, {}).expect(200)).body;
    expect(l).toMatchObject({ mode: 'link', amountPaise: 7700, reused: false });
    expect(l.shortUrl).toMatch(/^https:\/\//);
    expect((await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/payment-link`, {}).expect(200)).body).toMatchObject({ paymentLinkId: l.paymentLinkId, reused: true });
    const paid = mockGateway.payLink(l.paymentLinkId);
    expect((await deliver(app, 'payment_link.paid', paid.body).expect(200)).body.result).toBe('APPLIED');
    expect((await deliver(app, 'payment.captured', { payment: paid.body.payment }).expect(200)).body.result).toBe('ALREADY_APPLIED');
    expect(verifiedFor(inv.id)).toHaveLength(1);
  });
});

describe('who may do what', () => {
  it("company B cannot start, verify or see company A's payments", async () => {
    const inv = await invoice(A.org, 8800);
    expect((await send(B.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {}).expect(404)).body.error.code).toBe('NOT_FOUND');
    expect((await send(B.owner, 'post', `/api/v1/billing/invoices/${inv.id}/payment-link`, {}).expect(404)).body.error.code).toBe('NOT_FOUND');
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    await send(B.owner, 'post', '/api/v1/billing/payments/verify', h).expect(404);
    await send(B.owner, 'post', '/api/v1/billing/payments/cancel', { orderId: o.orderId }).expect(404);
    await send(B.owner, 'post', '/api/v1/billing/payments/mock/complete', { orderId: o.orderId, outcome: 'success' }).expect(404);
    expect(verifiedFor(inv.id)).toEqual([]);
    const mine = await send(A.owner, 'post', '/api/v1/billing/payments/verify', h).expect(200);
    // The company's history is billing-core's GET /billing/payments, which includes our payments table (company scope).
    const theirs = await send(B.owner, 'get', '/api/v1/billing/payments').expect(200);
    expect(theirs.body.gatewayPayments.map((p: any) => p.id)).not.toContain(mine.body.paymentId);
    const own = await send(A.owner, 'get', '/api/v1/billing/payments').expect(200);
    expect(own.body.gatewayPayments.find((p: any) => p.id === mine.body.paymentId)).toMatchObject({ status: 'CAPTURED', amount_paise: 8800, vpa_masked: 'su•••@razorpay' });
  });

  it('employees, supervisors, managers and accountants are refused', async () => {
    const inv = await invoice(A.org, 9100);
    const emp = await createEmployee({ workplaceId: A.workplaceId, orgId: A.org });
    const token = await mobileLogin(app, emp.email);
    await request(app).post(`/api/v1/billing/invoices/${inv.id}/pay`).set('Authorization', `Bearer ${token}`).send({}).expect(403);
    for (const role of ['SUPERVISOR', 'MANAGER', 'ACCOUNTANT'] as const) {
      const a = await roleAgent(app, A.org, role, A.workplaceId);
      expect((await send(a, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {})).status, role).toBe(403);
      expect((await send(a, 'post', '/api/v1/billing/payments/verify', { razorpay_order_id: 'order_x', razorpay_payment_id: 'pay_x', razorpay_signature: 'a'.repeat(64) })).status, role).toBe(403);
    }
    await request(app).post(`/api/v1/billing/invoices/${inv.id}/pay`).send({}).expect(401);
    expect(await q(`SELECT 1 FROM payment_orders WHERE invoice_id = $1`, [inv.id])).toEqual([]);
  });

  it('company accounts cannot reach the platform payment routes', async () => {
    const inv = await invoice(A.org, 9200);
    const body = { invoiceId: inv.id, amountPaise: 9200, reference: 'UTR123456', receivedOn: '2026-11-28', proofNote: 'Bank statement line' };
    expect((await send(A.owner, 'post', '/api/v1/platform/payments/manual', body)).status).toBe(401);
    expect((await send(A.owner, 'get', '/api/v1/platform/payments')).status).toBe(401);
    expect(verifiedFor(inv.id)).toEqual([]);
  });

  it('the company login cannot write payment rows even by careless SQL', async () => {
    const { withOrg } = await import('../src/db/pool.js');
    await expect(withOrg(A.org, () => q(`UPDATE payments SET applied_at = now()`))).rejects.toMatchObject({ code: '42501' });
    await expect(withOrg(A.org, () => q(`INSERT INTO webhook_events (gateway, event_id, signature_valid, payload_sha256) VALUES ('MOCK','x',true,$1)`, ['0'.repeat(64)]))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('platform: manual payments, refunds, reconciliation', () => {
  it('records a bank transfer once, audited, through the ledger as MANUAL', async () => {
    const inv = await invoice(B.org, 120000);
    const body = { invoiceId: inv.id, amountPaise: 50000, reference: 'UTR-2026-0001', receivedOn: '2026-11-28', proofNote: 'HDFC statement, credit of 28 Nov' };
    const r = await send(platform, 'post', '/api/v1/platform/payments/manual', body).expect(201);
    expect(r.body).toMatchObject({ gateway: 'MANUAL', status: 'CAPTURED', amountPaise: 50000, orgId: B.org, manual: { reference: 'UTR-2026-0001', receivedOn: '2026-11-28' } });
    expect(verifiedFor(inv.id)).toEqual([expect.objectContaining({ provider: 'MANUAL', amountPaise: 50000, reference: 'UTR-2026-0001', orgId: B.org })]);
    expect((await send(platform, 'post', '/api/v1/platform/payments/manual', { ...body, reference: 'utr-2026-0001' }).expect(409)).body.error.code).toBe('DUPLICATE_REFERENCE');
    // One reference is one payment on the whole platform: another company, spaces and case do not make it new.
    const other = await invoice(A.org, 30000);
    const dup = await send(platform, 'post', '/api/v1/platform/payments/manual', { ...body, invoiceId: other.id, amountPaise: 1000, reference: ' utr-2026 -0001 ' }).expect(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE_REFERENCE', message: expect.stringContaining('another company') });
    expect(await one(`SELECT count(*)::int AS n FROM manual_payments WHERE invoice_id = $1`, [other.id])).toEqual({ n: 0 });
    // The database holds the same rule (migration 054), even for a writer that skips the code's check.
    const second = await send(platform, 'post', '/api/v1/platform/payments/manual', { ...body, invoiceId: other.id, amountPaise: 1000, reference: 'UTR-2026-0002' }).expect(201);
    await expect(q(`UPDATE manual_payments SET reference = ' utr-2026 -0001 ' WHERE payment_id = $1`, [second.body.id])).rejects.toMatchObject({ code: '23505' });
    expect((await send(platform, 'post', '/api/v1/platform/payments/manual', { ...body, reference: 'UTR-2', amountPaise: 80000 }).expect(409)).body.error.code).toBe('AMOUNT_EXCEEDS_OUTSTANDING');
    expect(await one(`SELECT count(*)::int AS n FROM platform_audit_logs WHERE action = 'payment.manual_recorded' AND target_id = $1`, [r.body.id])).toEqual({ n: 1 });
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'payment.manual_recorded' AND resource_id = $1 AND org_id = $2`, [r.body.id, B.org])).toEqual({ n: 1 });
    // The rest is now outstanding: the owner's checkout is for 70,000 paise.
    expect((await checkout(B.owner, inv.id)).amountPaise).toBe(70000);
  });

  it('refunds through the gateway and calls the ledger once, even when the webhook confirms it as well', async () => {
    const inv = await invoice(A.org, 10000);
    const o = await checkout(A.owner, inv.id);
    const v = await send(A.owner, 'post', '/api/v1/billing/payments/verify', mockGateway.complete(o.orderId, 'success')).expect(200);
    const part = await send(platform, 'post', `/api/v1/platform/payments/${v.body.paymentId}/refund`, { amountPaise: 4000, reason: 'Duplicate seat count' }).expect(201);
    expect(part.body.refund).toMatchObject({ amountPaise: 4000, status: 'PROCESSED' });
    expect(part.body.payment).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedPaise: 4000 });
    expect(ledger.refunds).toEqual([expect.objectContaining({ paymentId: v.body.paymentId, amountPaise: 4000, invoiceId: inv.id, orgId: A.org })]);
    // Razorpay's refund.processed for the same refund: acknowledged, not applied again.
    const gr = mockGateway.state.refunds.get(part.body.refund.gatewayRefundId)!;
    const hook = await deliver(app, 'refund.processed', { refund: { entity: { id: gr.id, payment_id: gr.paymentId, amount: gr.amountPaise, status: 'processed', notes: gr.notes } } }).expect(200);
    expect(hook.body.result).toBe('REFUND_ALREADY_APPLIED');
    expect(ledger.refunds).toHaveLength(1);
    expect((await send(platform, 'post', `/api/v1/platform/payments/${v.body.paymentId}/refund`, { amountPaise: 7000, reason: 'Too much' }).expect(409)).body.error.code).toBe('AMOUNT_EXCEEDS_REFUNDABLE');
    const rest = await send(platform, 'post', `/api/v1/platform/payments/${v.body.paymentId}/refund`, { reason: 'Cancelled' }).expect(201);
    expect(rest.body.refund.amountPaise).toBe(6000);
    expect(rest.body.payment.status).toBe('REFUNDED');
    expect((await send(platform, 'post', `/api/v1/platform/payments/${v.body.paymentId}/refund`, { reason: 'Again' }).expect(409)).body.error.code).toBe('NOT_REFUNDABLE');
    expect(ledger.refunds).toHaveLength(2);
  });

  it('a refund made on the gateway dashboard is learnt from its webhook and applied once', async () => {
    const inv = await invoice(A.org, 10500);
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    await send(A.owner, 'post', '/api/v1/billing/payments/verify', h).expect(200);
    const refund = { id: 'rfnd_dashboard1', payment_id: h.razorpay_payment_id, amount: 500, status: 'processed', notes: {} };
    expect((await deliver(app, 'refund.processed', { refund: { entity: refund } }, { eventId: 'evt_rf_dash' }).expect(200)).body.result).toBe('REFUND_APPLIED');
    expect((await deliver(app, 'refund.processed', { refund: { entity: refund } }).expect(200)).body.result).toBe('REFUND_ALREADY_APPLIED');
    expect(ledger.refunds).toEqual([expect.objectContaining({ amountPaise: 500 })]);
  });

  it('reconciliation lists what differs between us and the gateway', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const inv = await invoice(A.org, 11000);
    const o = await checkout(A.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    await send(A.owner, 'post', '/api/v1/billing/payments/verify', h).expect(200);
    // A capture we never heard of (lost webhook, browser closed before verify).
    const inv2 = await invoice(A.org, 12000);
    const o2 = await checkout(A.owner, inv2.id);
    const lost = mockGateway.complete(o2.orderId, 'success');
    const r = await send(platform, 'get', `/api/v1/platform/payments/reconciliation?from=${today}&to=${today}`).expect(200);
    const kinds = (id: string) => r.body.mismatches.filter((m: any) => m.gatewayPaymentId === id).map((m: any) => m.kind);
    expect(kinds(h.razorpay_payment_id)).toEqual([]);
    expect(kinds(lost.razorpay_payment_id)).toEqual(['MISSING_LOCALLY']);
    expect(r.body.mismatches.find((m: any) => m.gatewayPaymentId === lost.razorpay_payment_id).forOurOrder).toBe(true);
    // The platform records it from the gateway.
    const s = await send(platform, 'post', '/api/v1/platform/payments/sync', { gatewayPaymentId: lost.razorpay_payment_id }).expect(200);
    expect(s.body).toMatchObject({ status: 'PAID', applied: true });
    expect(verifiedFor(inv2.id)).toHaveLength(1);
    const after = await send(platform, 'get', `/api/v1/platform/payments/reconciliation?from=${today}&to=${today}`).expect(200);
    expect(after.body.mismatches.filter((m: any) => m.gatewayPaymentId === lost.razorpay_payment_id)).toEqual([]);
    expect((await send(platform, 'get', `/api/v1/platform/payments/reconciliation?from=2026-01-01&to=2026-03-31`).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
  });

  it('the daily reconciliation job fails while a capture is missing here, and is skipped without a real gateway', async () => {
    const { reconcileYesterday } = await import('../src/modules/payments/reconcile.js');
    const { JOBS } = await import('../src/modules/jobs/sweeper.js');
    expect(JOBS.find((j) => j.name === 'payments-reconcile')).toMatchObject({ everyMs: 86_400_000 });
    const tomorrow = new Date(Date.now() + 86_400_000); // so "yesterday" is today
    expect(await reconcileYesterday(tomorrow, () => null)).toEqual({ skipped: true });
    expect(await reconcileYesterday(tomorrow, () => ({ name: 'MOCK' }))).toEqual({ skipped: true });
    // A capture of our order we never heard of (the mock gateway stands in for Razorpay's answer).
    const inv = await invoice(A.org, 13000);
    const lost = mockGateway.complete((await checkout(A.owner, inv.id)).orderId, 'success');
    await expect(reconcileYesterday(tomorrow, () => ({ name: 'RAZORPAY' }))).rejects.toThrow(/difference\(s\).*MISSING_LOCALLY/);
    await send(platform, 'post', '/api/v1/platform/payments/sync', { gatewayPaymentId: lost.razorpay_payment_id }).expect(200);
  });

  it('lists every company’s payments and the webhook log', async () => {
    const all = await send(platform, 'get', `/api/v1/platform/payments?orgId=${A.org}&limit=500`).expect(200);
    expect(all.body.total).toBeGreaterThan(0);
    expect(all.body.items.every((p: any) => p.orgId === A.org && p.orgName === 'Alpha')).toBe(true);
    const ev = await send(platform, 'get', '/api/v1/platform/payments/webhook-events?signatureValid=false').expect(200);
    expect(ev.body.items.length).toBeGreaterThan(0);
    expect(ev.body.items.every((e: any) => e.signatureValid === false)).toBe(true);
  });
});

describe('a company that is read-only for non-payment', () => {
  it('can still pay: start a checkout, verify it, ask for a link — while other changes stay refused', async () => {
    const R = await company(app, 'Read-only payer');
    const inv = await invoice(R.org, 50000);
    await q(`UPDATE organizations SET billing_read_only = true, billing_due_paise = 50000 WHERE id = $1`, [R.org]);
    expect((await R.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription.readOnly).toBe(true);
    expect((await send(R.owner, 'post', '/api/v1/holidays', { date: '2031-01-01', name: 'X' })).body.error.code).toBe('SUBSCRIPTION_EXPIRED');
    const o = await checkout(R.owner, inv.id);
    const h = mockGateway.complete(o.orderId, 'success');
    expect((await send(R.owner, 'post', '/api/v1/billing/payments/verify', h).expect(200)).body.status).toBe('PAID');
    const inv2 = await invoice(R.org, 20000);
    await send(R.owner, 'post', `/api/v1/billing/invoices/${inv2.id}/payment-link`, {}).expect(200);
  });
});
