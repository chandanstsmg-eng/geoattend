import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayments, profileToForm } from './billing-api.ts';

test('payment history: payments-contract items (gateway payments)', () => {
  const rows = normalizePayments({
    items: [
      { id: 'p1', invoiceNumber: 'TS/2026-27/0001', gateway: 'RAZORPAY', gatewayPaymentId: 'pay_1', status: 'CAPTURED', amountPaise: 236000, refundedPaise: 0, method: 'upi', instrument: 'UPI success@razorpay', verifiedAt: '2026-11-29T10:00:00Z', createdAt: '2026-11-29T09:59:00Z' },
      { id: 'p2', invoiceNumber: 'TS/2026-27/0001', gateway: 'RAZORPAY', status: 'FAILED', amountPaise: 236000, method: 'card', errorDescription: 'Card declined', createdAt: '2026-11-29T09:00:00Z' },
    ],
    total: 2,
  } as never);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { id: 'p1', when: '2026-11-29T10:00:00Z', invoiceNumber: 'TS/2026-27/0001', amountPaise: 236000, refundedPaise: 0, status: 'CAPTURED', method: 'upi', instrument: 'UPI success@razorpay', reference: 'pay_1', note: null });
  assert.equal(rows[1]!.when, '2026-11-29T09:00:00Z');
  assert.equal(rows[1]!.note, 'Card declined');
});

test('payment history: core-contract ledger entries', () => {
  const rows = normalizePayments({
    items: [
      { id: 'l1', kind: 'PAYMENT', invoiceNumber: 'TS/1', amountPaise: 200000, method: 'bank_transfer', provider: 'MANUAL', reference: 'UTR123', reason: null, occurredAt: '2026-11-01T00:00:00Z' },
      { id: 'l2', kind: 'PAYMENT_FAILED', invoiceNumber: 'TS/2', amountPaise: 200000, method: null, reference: null, reason: 'Declined', occurredAt: '2026-11-02T00:00:00Z' },
    ],
    gatewayPayments: [],
  });
  assert.equal(rows[0]!.status, 'CAPTURED');
  assert.equal(rows[0]!.reference, 'UTR123');
  assert.equal(rows[1]!.status, 'FAILED');
  assert.equal(rows[1]!.note, 'Declined');
});

test('payment history: empty or missing answers', () => {
  assert.deepEqual(normalizePayments(null), []);
  assert.deepEqual(normalizePayments({ items: [], gatewayPayments: [] }), []);
  // Core shape with only gateway payments: those are listed (once each).
  const g = { id: 'g1', status: 'CAPTURED', amountPaise: 1, createdAt: 'x' };
  assert.equal(normalizePayments({ items: [], gatewayPayments: [g, g] }).length, 1);
});

test('billing contact: saved profile to form fields', () => {
  assert.deepEqual(profileToForm(null), { billingName: '', billingEmail: '', phone: '', address: '', postalCode: '', stateCode: '', gstin: '' });
  const f = profileToForm({ billingName: 'A', billingEmail: 'a@b.in', phone: null, address: 'X\nY', stateCode: '27', stateName: 'Maharashtra', postalCode: '411001', gstin: null, updatedAt: null });
  assert.equal(f.address, 'X\nY');
  assert.equal(f.gstin, '');
});
