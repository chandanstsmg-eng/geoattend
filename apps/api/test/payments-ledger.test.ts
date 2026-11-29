/**
 * Payments with the REAL billing ledger (modules/billing/ledger.ts, billing-core): checkout → verify → invoice paid and
 * a receipt issued; a duplicate webhook changes nothing; a manual transfer; a refund gives a credit note.
 * Skipped (and says so) while the ledger is still the stub that throws "not implemented".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { applyVerifiedPayment } from '../src/modules/billing/ledger.js';
import { mockGateway } from '../src/modules/payments/mock.js';
import { createTestDatabase } from './helpers.js';
import { company, deliver, invoice, paymentEntity, platformAgent, send, type Agent } from './payments-fixture.js';

const ledgerIsStub = await applyVerifiedPayment(null as any, {} as any).then(
  () => false,
  (e: Error) => /not implemented/.test(String(e?.message)),
);

describe.skipIf(ledgerIsStub)('payments with the real billing ledger', () => {
  let app: Express;
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let A: Awaited<ReturnType<typeof company>>;
  let platform: Agent & { id: string };

  beforeAll(async () => {
    db = await createTestDatabase();
    config.payments.gateway = 'mock';
    app = createApp();
    A = await company(app, 'Ledger Co');
    platform = await platformAgent(app);
  });
  afterAll(async () => {
    await db.drop();
  });

  it('checkout → verify marks the invoice paid with one receipt; webhooks after it change nothing', async () => {
    const inv = await invoice(A.org, 236000);
    const o = (await send(A.owner, 'post', `/api/v1/billing/invoices/${inv.id}/pay`, {}).expect(200)).body;
    const h = mockGateway.complete(o.orderId, 'success');
    const v = await send(A.owner, 'post', '/api/v1/billing/payments/verify', h).expect(200);
    expect(v.body).toMatchObject({ status: 'PAID', applied: true });
    const payload = { payment: { entity: paymentEntity(h.razorpay_payment_id) } };
    await deliver(app, 'payment.captured', payload).expect(200);
    await deliver(app, 'order.paid', { ...payload, order: { entity: { id: o.orderId } } }).expect(200);
    expect(await one(`SELECT status, paid_paise FROM invoices WHERE id = $1`, [inv.id])).toEqual({ status: 'PAID', paid_paise: 236000 });
    expect(await q(`SELECT amount_paise FROM payment_receipts WHERE invoice_id = $1`, [inv.id])).toEqual([{ amount_paise: 236000 }]);
  });

  it('a manual bank transfer and a refund go through the ledger', async () => {
    const inv = await invoice(A.org, 50000);
    const m = await send(platform, 'post', '/api/v1/platform/payments/manual', { invoiceId: inv.id, amountPaise: 50000, reference: 'UTR-LEDGER-1', receivedOn: '2026-11-28', proofNote: 'Statement line' }).expect(201);
    expect(await one(`SELECT status, paid_paise FROM invoices WHERE id = $1`, [inv.id])).toEqual({ status: 'PAID', paid_paise: 50000 });
    const r = await send(platform, 'post', `/api/v1/platform/payments/${m.body.id}/refund`, { amountPaise: 10000, reason: 'Goodwill' }).expect(201);
    expect(r.body.refund.status).toBe('PROCESSED');
    const credit = await one(`SELECT kind, total_paise FROM invoices WHERE related_invoice_id = $1`, [inv.id]);
    expect(credit).toMatchObject({ kind: 'CREDIT_NOTE' });
  });
});

describe.runIf(ledgerIsStub)('payments with the real billing ledger', () => {
  it.skip('BLOCKED: modules/billing/ledger.ts is still the stub (billing-core implements it)', () => undefined);
});
