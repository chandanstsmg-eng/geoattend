/**
 * Billing ledger (docs/billing/DESIGN.md › Shared interfaces). STUB on the `billing` integration branch so the
 * payments area can call it before billing-core lands; billing-core replaces the bodies and keeps these exact
 * names and signatures.
 */
import type { Queryable } from '../../db/pool.js';

export interface VerifiedPayment {
  paymentId: string;
  orgId: string;
  invoiceId: string;
  amountPaise: number;
  method: string;
  provider: 'RAZORPAY' | 'STRIPE' | 'MANUAL' | 'MOCK';
  reference: string;
  paidAt: Date;
}

export interface ConfirmedRefund {
  refundId: string;
  paymentId: string;
  orgId: string;
  invoiceId: string;
  amountPaise: number;
  reason: string;
}

/** Records a VERIFIED payment against an invoice. Idempotent on paymentId. Call inside the caller's transaction. */
export async function applyVerifiedPayment(_db: Queryable, _p: VerifiedPayment): Promise<{ applied: boolean }> {
  throw new Error('billing ledger not implemented yet (billing-core)');
}

/** A refund confirmed by the gateway (or recorded by a platform admin): credit note + balances + email. */
export async function applyRefund(_db: Queryable, _r: ConfirmedRefund): Promise<{ creditNoteId: string }> {
  throw new Error('billing ledger not implemented yet (billing-core)');
}

/** Marks a payment attempt failed for reminders and dashboards and queues 'payment_failed' (deduplicated). */
export async function recordFailedPayment(_db: Queryable, _f: { orgId: string; invoiceId: string; reason: string; attemptId: string }): Promise<void> {
  throw new Error('billing ledger not implemented yet (billing-core)');
}
