/**
 * Payment flows (docs/billing/API-CONTRACT-PAYMENTS.md). Rules that hold everywhere here:
 *
 *  - The amount is the invoice's outstanding balance, read under a row lock; never anything the client sends.
 *  - An invoice is marked paid only through the billing ledger (modules/billing/ledger.ts applyVerifiedPayment), and
 *    only for a payment the gateway itself confirmed as captured for our order, amount and currency: after a valid
 *    checkout signature AND a fetch of the payment, after a signed webhook, or after a platform sync. A browser
 *    redirect or handler alone never marks anything paid.
 *  - The ledger is called at most once per payment (payments.applied_at under the payment's row lock; the ledger is
 *    idempotent on paymentId as a second guard), and at most once per refund (refunds.applied_at).
 *  - Lock order, everywhere: the company's billing lock (billing-core's `billingLock`, which the ledger also takes), then
 *    the order, then the payment (or refund), then the invoice (inside the ledger). One order means no deadlocks between
 *    checkout verification, webhooks, refunds and billing-core's own jobs.
 *  - Gateway calls are made outside database transactions: an order row is written first (PENDING, with its receipt
 *    and idempotency key), the gateway is called, and the row is completed. A second request meanwhile sees the
 *    PENDING row (one open order per invoice, unique index) and is told to retry; it never creates a second order.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import type pg from 'pg';
import { config } from '../../config.js';
import { asSystem, one, q, tx, type Queryable } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { applyRefund, applyVerifiedPayment, recordFailedPayment } from '../billing/ledger.js';
import { billingLock } from '../billing/subscriptions.js';
import { GatewayError, requireGateway, type GatewayName, type GatewayPayment, type PaymentGateway } from './gateway.js';

type Client = pg.PoolClient;
export type Actor = { kind: 'owner'; userId: string; orgId: string; req?: Request } | { kind: 'platform'; adminId: string; req?: Request } | { kind: 'system' };

const PENDING_RETRY_MS = 60_000;

const gatewayFailure = (err: unknown) => {
  if (err instanceof GatewayError) return new HttpError(502, 'GATEWAY_ERROR', `The payment gateway refused the request: ${err.message}`, { gatewayCode: err.code });
  return new HttpError(502, 'GATEWAY_ERROR', 'The payment gateway could not be reached. Please try again.');
};

// ── Invoices (migration 051, billing-core) ──

export interface InvoiceRow {
  id: string;
  org_id: string;
  number: string;
  kind: string;
  status: string;
  total_paise: number;
  paid_paise: number;
  credited_paise: number;
}

/**
 * The invoice under a row lock. Runs on the owner login (the company login may only read invoices, migration 051):
 * callers acting for a company check `org_id` themselves.
 */
export async function lockInvoice(db: Queryable, invoiceId: string): Promise<InvoiceRow | null> {
  return one<InvoiceRow>(`SELECT id, org_id, number, kind, status, total_paise, paid_paise, credited_paise FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId], db);
}

/** The company's billing lock, then the invoice under a row lock (null when there is no such invoice). */
async function lockInvoiceForBilling(db: Client, invoiceId: string): Promise<InvoiceRow | null> {
  const org = await one(`SELECT org_id FROM invoices WHERE id = $1`, [invoiceId], db);
  if (!org) return null;
  await billingLock(db, org.org_id);
  return lockInvoice(db, invoiceId);
}

/** What is left to pay: the total less payments and credit notes. */
export function outstandingOf(inv: InvoiceRow) {
  return Number(inv.total_paise) - Number(inv.paid_paise) - Number(inv.credited_paise ?? 0);
}

function assertPayable(inv: InvoiceRow) {
  if (inv.kind !== 'TAX_INVOICE' || !['ISSUED', 'PARTIALLY_PAID'].includes(inv.status) || outstandingOf(inv) <= 0) {
    throw conflict('INVOICE_NOT_PAYABLE', 'This invoice has nothing left to pay.', { status: inv.status });
  }
}

/** Receipt / payment-link reference: the invoice number, then "/2", "/3" … for later orders of the same invoice (≤ 40 chars). */
export function receiptFor(number: string, n: number) {
  const suffix = n === 0 ? '' : `/${n + 1}`;
  const base = number.length + suffix.length <= 40 ? number : number.slice(0, 40 - suffix.length);
  return base + suffix;
}

// ── Starting a payment ──

export interface StartResult {
  mode: 'checkout' | 'link';
  gateway: GatewayName;
  attemptId: string;
  invoiceId: string;
  invoiceNumber: string;
  amountPaise: number;
  currency: string;
  reused: boolean;
  keyId?: string;
  orderId?: string;
  name?: string;
  description?: string;
  prefill?: { name?: string; email?: string };
  paymentLinkId?: string;
  shortUrl?: string;
}

/**
 * Starts (or resumes) paying an invoice: returns the open order (or payment link) for its outstanding amount, creating
 * one at the gateway only when there is none. `db`: the company's own scope for an owner, the owner login for platform.
 */
export function startPayment(invoiceId: string, mode: 'checkout' | 'link', actor: Actor): Promise<StartResult> {
  // Owner login throughout: the company is checked on the locked invoice (another company's answers 404).
  return asSystem(() => startPaymentAsSystem(invoiceId, mode, actor));
}

async function startPaymentAsSystem(invoiceId: string, mode: 'checkout' | 'link', actor: Actor): Promise<StartResult> {
  const g = requireGateway();
  const kind = mode === 'link' ? 'LINK' : 'ORDER';
  const phase1 = await tx(async (c) => {
    if (actor.kind === 'owner' && !(await one(`SELECT 1 FROM invoices WHERE id = $1 AND org_id = $2`, [invoiceId, actor.orgId], c))) throw notFound('Invoice');
    const inv = await lockInvoiceForBilling(c, invoiceId);
    if (!inv || (actor.kind === 'owner' && inv.org_id !== actor.orgId)) throw notFound('Invoice');
    assertPayable(inv);
    const amount = outstandingOf(inv);
    const open = await one(`SELECT * FROM payment_orders WHERE invoice_id = $1 AND kind = $2 AND status IN ('PENDING', 'CREATED', 'ATTEMPTED') FOR UPDATE`, [inv.id, kind], c);
    let supersededLink: string | null = null;
    if (open) {
      if (open.status !== 'PENDING' && Number(open.amount_paise) === amount && open.gateway === g.name) return { inv, reuse: open, row: null, supersededLink };
      if (open.status === 'PENDING' && Date.now() - new Date(open.created_at).getTime() < PENDING_RETRY_MS) {
        throw conflict('PAYMENT_IN_PROGRESS', 'A payment for this invoice is being set up. Try again in a moment.');
      }
      // The amount changed (a part was paid another way) or the gateway changed: this order is replaced.
      await q(`UPDATE payment_orders SET status = $2, updated_at = now() WHERE id = $1`, [open.id, open.status === 'PENDING' ? 'FAILED' : 'SUPERSEDED'], c);
      if (open.kind === 'LINK' && open.gateway_link_id) supersededLink = open.gateway_link_id;
    }
    const n = Number((await one(`SELECT count(*)::int AS n FROM payment_orders WHERE invoice_id = $1 AND kind = $2`, [inv.id, kind], c))!.n);
    const receipt = receiptFor(inv.number, n);
    const row = await one(
      `INSERT INTO payment_orders (org_id, invoice_id, gateway, kind, status, receipt, amount_paise, currency, idempotency_key, created_by, created_by_platform)
       VALUES ($1,$2,$3,$4,'PENDING',$5,$6,'INR',$7,$8,$9) RETURNING *`,
      [inv.org_id, inv.id, g.name, kind, receipt, amount, `${g.name}:${kind}:${receipt}`, actor.kind === 'owner' ? actor.userId : null, actor.kind === 'platform' ? actor.adminId : null],
      c,
    );
    return { inv, reuse: null, row, supersededLink };
  });

  const { inv } = phase1;
  let row = phase1.reuse;
  if (!row) {
    const pending = phase1.row!;
    const notes = { invoice_id: inv.id, invoice_number: inv.number.slice(0, 200), org_id: inv.org_id, attempt_id: pending.id };
    try {
      if (kind === 'ORDER') {
        const o = await g.createOrder({ amountPaise: Number(pending.amount_paise), currency: pending.currency, receipt: pending.receipt, notes });
        if (o.amountPaise !== Number(pending.amount_paise) || o.currency !== pending.currency) throw new GatewayError(502, 'AMOUNT_MISMATCH', 'The gateway created an order for a different amount.');
        row = await one(`UPDATE payment_orders SET status = 'CREATED', gateway_order_id = $2, updated_at = now() WHERE id = $1 RETURNING *`, [pending.id, o.id]);
      } else {
        const contact = await contactFor(inv.org_id, actor);
        const l = await g.createPaymentLink({
          amountPaise: Number(pending.amount_paise),
          currency: pending.currency,
          referenceId: pending.receipt,
          description: `Invoice ${inv.number}`,
          customer: { ...(contact.name ? { name: contact.name } : {}), ...(contact.email ? { email: contact.email } : {}) },
          notes,
        });
        row = await one(`UPDATE payment_orders SET status = 'CREATED', gateway_link_id = $2, short_url = $3, updated_at = now() WHERE id = $1 RETURNING *`, [pending.id, l.id, l.shortUrl]);
      }
    } catch (err) {
      await q(`UPDATE payment_orders SET status = 'FAILED', last_error = $2, updated_at = now() WHERE id = $1`, [pending.id, String((err as Error)?.message ?? err).slice(0, 300)]).catch(() => undefined);
      throw gatewayFailure(err);
    }
    await auditFor(actor, inv.org_id, kind === 'ORDER' ? 'payment.order_created' : 'payment.link_created', 'payment_order', row.id, { invoiceId: inv.id, amountPaise: Number(row.amount_paise), gateway: g.name });
  }
  if (phase1.supersededLink) await g.cancelPaymentLink(phase1.supersededLink).catch(() => undefined); // best effort: its payments are still recorded if any arrive

  const base = { gateway: g.name, attemptId: row.id, invoiceId: inv.id, invoiceNumber: inv.number, amountPaise: Number(row.amount_paise), currency: row.currency, reused: Boolean(phase1.reuse) };
  if (kind === 'LINK') return { mode: 'link', ...base, paymentLinkId: row.gateway_link_id, shortUrl: row.short_url };
  const contact = await contactFor(inv.org_id, actor);
  return {
    mode: 'checkout',
    ...base,
    keyId: g.keyId,
    orderId: row.gateway_order_id,
    name: config.payments.checkoutName,
    description: `Invoice ${inv.number}`,
    prefill: { ...(contact.name ? { name: contact.name } : {}), ...(contact.email ? { email: contact.email } : {}) },
  };
}

/** Who the checkout window and payment link address: the owner paying, else the company's first owner. */
async function contactFor(orgId: string, actor: Actor): Promise<{ name?: string; email?: string }> {
  const u =
    actor.kind === 'owner'
      ? await one(`SELECT full_name, email FROM users WHERE id = $1`, [actor.userId])
      : await one(
          `SELECT u.full_name, u.email FROM users u LEFT JOIN administrator_profiles ap ON ap.user_id = u.id
           WHERE u.org_id = $1 AND u.role = 'ADMIN' AND u.is_active AND COALESCE(ap.access, 'OWNER') = 'OWNER' ORDER BY u.created_at LIMIT 1`,
          [orgId],
        );
  return { name: u?.full_name ?? undefined, email: u?.email ?? undefined };
}

async function auditFor(actor: Actor, orgId: string, action: string, type: string, id: string, after: unknown, db?: Queryable) {
  if (actor.kind === 'owner') await audit({ actor: { id: actor.userId, role: 'ADMIN', orgId }, orgId, action, resourceType: type, resourceId: id, after, req: actor.req }, db);
  else if (actor.kind === 'platform') {
    // The platform audit entry is written by the platform route itself (payments.routes.ts).
    await audit({ actor: null, orgId, action, resourceType: type, resourceId: id, after, reason: 'TimeSync platform administrator', req: actor.req }, db);
  } else await audit({ actor: null, orgId, action, resourceType: type, resourceId: id, after }, db);
}

// ── Recording what the gateway reports ──

export type RecordOutcome = { status: 'PAID' | 'PENDING' | 'FAILED' | 'MISMATCH'; paymentId: string; invoiceId: string; orgId: string; applied: boolean };

const STATUS_OF: Record<GatewayPayment['status'], string> = { created: 'CREATED', authorized: 'AUTHORIZED', captured: 'CAPTURED', refunded: 'CAPTURED', failed: 'FAILED' };
const RANK: Record<string, number> = { CREATED: 0, FAILED: 1, AUTHORIZED: 2, CAPTURED: 3, PARTIALLY_REFUNDED: 4, REFUNDED: 5 };

/**
 * Records a payment the gateway reported for one of our orders (checkout verify, webhook, sync) and, when it is a
 * capture of the right amount in the right currency, records it against the invoice through the ledger — once.
 * Runs on `c`, the caller's transaction; concurrent callers for the same payment are serialised by its row lock.
 */
export async function recordGatewayPayment(c: Client, found: any, gp: GatewayPayment, via: 'CHECKOUT' | 'WEBHOOK' | 'SYNC'): Promise<RecordOutcome> {
  await billingLock(c, found.org_id);
  const order = await one(`SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE`, [found.id], c);
  await q(
    `INSERT INTO payments (org_id, invoice_id, order_id, gateway, gateway_payment_id, status, amount_paise, currency, gateway_created_at)
     VALUES ($1,$2,$3,$4,$5,'CREATED',$6,$7,$8) ON CONFLICT (gateway, gateway_payment_id) DO NOTHING`,
    [order.org_id, order.invoice_id, order.id, order.gateway, gp.id, Math.max(1, gp.amountPaise), gp.currency, gp.createdAt],
    c,
  );
  const row = await one(`SELECT * FROM payments WHERE gateway = $1 AND gateway_payment_id = $2 FOR UPDATE`, [order.gateway, gp.id], c);
  if (!row) throw notFound('Payment'); // another company's payment id (company scope)
  if (row.order_id !== order.id) throw conflict('PAYMENT_MISMATCH', 'This payment belongs to a different order.');
  const base = { paymentId: row.id as string, invoiceId: row.invoice_id as string, orgId: row.org_id as string };

  // Ours, as the gateway sees it. A later report never moves a payment backwards (captured stays captured).
  const reported = STATUS_OF[gp.status];
  const status = RANK[reported]! > RANK[row.status]! ? reported : row.status;
  await q(
    `UPDATE payments SET status = $2, amount_paise = $3, currency = $4, method = COALESCE($5, method), card_network = COALESCE($6, card_network),
            card_last4 = COALESCE($7, card_last4), vpa_masked = COALESCE($8, vpa_masked), bank = COALESCE($9, bank), wallet = COALESCE($10, wallet),
            fee_paise = COALESCE($11, fee_paise), tax_paise = COALESCE($12, tax_paise), error_code = COALESCE($13, error_code),
            error_description = COALESCE($14, error_description), error_reason = COALESCE($15, error_reason), updated_at = now()
     WHERE id = $1`,
    [row.id, status, Math.max(1, gp.amountPaise), gp.currency, gp.method, gp.cardNetwork, gp.cardLast4, gp.vpaMasked, gp.bank, gp.wallet, gp.feePaise, gp.taxPaise, gp.errorCode, gp.errorDescription, gp.errorReason],
    c,
  );

  const mismatch = gp.amountPaise !== Number(order.amount_paise) || gp.currency !== order.currency || (order.kind === 'ORDER' && gp.orderId !== order.gateway_order_id);
  if (gp.status === 'captured' || gp.status === 'refunded') {
    if (mismatch) return { status: 'MISMATCH', ...base, applied: false };
    if (row.applied_at) return { status: 'PAID', ...base, applied: false };
    await q(`UPDATE payments SET verified_at = COALESCE(verified_at, now()), verified_via = COALESCE(verified_via, $2) WHERE id = $1`, [row.id, via], c);
    const r = await applyVerifiedPayment(c, {
      paymentId: row.id,
      orgId: row.org_id,
      invoiceId: row.invoice_id,
      amountPaise: gp.amountPaise,
      method: gp.method ?? 'unknown',
      provider: order.gateway,
      reference: gp.id,
      paidAt: gp.createdAt,
    });
    await q(`UPDATE payments SET applied_at = now() WHERE id = $1`, [row.id], c);
    await q(`UPDATE payment_orders SET status = 'PAID', updated_at = now() WHERE id = $1`, [order.id], c);
    await audit({ actor: null, orgId: row.org_id, action: 'payment.captured', resourceType: 'payment', resourceId: row.id, after: { invoiceId: row.invoice_id, amountPaise: gp.amountPaise, gateway: order.gateway, gatewayPaymentId: gp.id, via } }, c);
    return { status: 'PAID', ...base, applied: r.applied !== false };
  }
  if (gp.status === 'failed') {
    await q(`UPDATE payment_orders SET status = 'ATTEMPTED', updated_at = now() WHERE id = $1 AND status = 'CREATED'`, [order.id], c);
    // Only on the first report of this failure (not after a later capture); the order stays open for another try.
    if (row.status !== 'FAILED' && status === 'FAILED') {
      await recordFailedPayment(c, { orgId: row.org_id, invoiceId: row.invoice_id, reason: [gp.errorCode, gp.errorDescription].filter(Boolean).join(': ').slice(0, 300) || 'Payment failed', attemptId: row.id });
    }
    return { status: 'FAILED', ...base, applied: false };
  }
  await q(`UPDATE payment_orders SET status = 'ATTEMPTED', updated_at = now() WHERE id = $1 AND status = 'CREATED'`, [order.id], c);
  return { status: mismatch ? 'MISMATCH' : 'PENDING', ...base, applied: false };
}

// ── Checkout verification ──

/**
 * The checkout handler's answer. Checks the signature with our stored order id, then fetches the payment from the
 * gateway (capturing an authorized one first) and records it. `orgId`: the owner's company (company scope).
 */
export function verifyCheckout(input: { orderId: string; paymentId: string; signature: string }, actor: Actor & { kind: 'owner' }) {
  return asSystem(() => verifyCheckoutAsSystem(input, actor));
}

async function verifyCheckoutAsSystem(input: { orderId: string; paymentId: string; signature: string }, actor: Actor & { kind: 'owner' }) {
  const g = requireGateway();
  const order = await one(`SELECT * FROM payment_orders WHERE gateway = $1 AND gateway_order_id = $2 AND kind = 'ORDER'`, [g.name, input.orderId]);
  if (!order || order.org_id !== actor.orgId) throw notFound('Payment order');
  if (!g.verifyCheckoutSignature({ orderId: order.gateway_order_id, paymentId: input.paymentId, signature: input.signature })) {
    await audit({ actor: { id: actor.userId, role: 'ADMIN', orgId: actor.orgId }, action: 'payment.signature_invalid', resourceType: 'payment_order', resourceId: order.id, after: { gatewayPaymentId: input.paymentId.slice(0, 60) }, req: actor.req });
    throw new HttpError(400, 'INVALID_SIGNATURE', 'The payment could not be verified.');
  }
  let gp: GatewayPayment;
  try {
    gp = await g.fetchPayment(input.paymentId);
    if (gp.orderId !== order.gateway_order_id) throw conflict('PAYMENT_MISMATCH', 'This payment is not for this order.');
    if (gp.status === 'authorized' && gp.amountPaise === Number(order.amount_paise) && gp.currency === order.currency) {
      gp = await g.capturePayment(gp.id, gp.amountPaise, gp.currency);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw gatewayFailure(err);
  }
  const r = await tx((c) => recordGatewayPayment(c, order, gp, 'CHECKOUT'));
  if (r.status === 'MISMATCH') throw conflict('PAYMENT_MISMATCH', 'The payment does not match the invoice amount. It has not been applied; TimeSync support will check it.');
  return { status: r.status as 'PAID' | 'PENDING' | 'FAILED', paymentId: r.paymentId, invoiceId: r.invoiceId, applied: r.applied };
}

/** The owner closed the checkout window: nothing is paid; the order stays open for another try. */
export async function cancelCheckout(orderId: string, actor: Actor & { kind: 'owner' }) {
  const g = requireGateway();
  const order = await asSystem(() =>
    one(`UPDATE payment_orders SET cancelled_at = now(), updated_at = now() WHERE gateway = $1 AND gateway_order_id = $2 AND kind = 'ORDER' AND org_id = $3 RETURNING id, org_id, invoice_id`, [g.name, orderId, actor.orgId]),
  );
  if (!order) throw notFound('Payment order');
  await audit({ actor: { id: actor.userId, role: 'ADMIN', orgId: actor.orgId }, action: 'payment.checkout_closed', resourceType: 'payment_order', resourceId: order.id, after: { invoiceId: order.invoice_id }, req: actor.req });
}

/** Platform recovery: fetch a payment from the gateway and record it like a verified capture. */
export async function syncPayment(gatewayPaymentId: string, adminId: string, req?: Request) {
  return asSystem(() => syncPaymentAsSystem(gatewayPaymentId, adminId, req));
}
async function syncPaymentAsSystem(gatewayPaymentId: string, _adminId: string, _req?: Request) {
  const g = requireGateway();
  let gp: GatewayPayment;
  try {
    gp = await g.fetchPayment(gatewayPaymentId);
  } catch (err) {
    throw gatewayFailure(err);
  }
  const order = gp.orderId ? await one(`SELECT * FROM payment_orders WHERE gateway = $1 AND gateway_order_id = $2`, [g.name, gp.orderId]) : null;
  if (!order) throw new HttpError(404, 'UNKNOWN_ORDER', 'This payment is not for an order TimeSync created.');
  return tx((c) => recordGatewayPayment(c, order, gp, 'SYNC'));
}

// ── Refunds ──

/** Applies a refund the gateway confirmed (or a manual one): payment balances, then the ledger's credit note — once. */
export async function applyRefundOnce(c: Client, refundId: string) {
  const org = await one(`SELECT org_id FROM refunds WHERE id = $1`, [refundId], c);
  if (!org) return { applied: false };
  await billingLock(c, org.org_id);
  const r = await one(`SELECT * FROM refunds WHERE id = $1 FOR UPDATE`, [refundId], c);
  if (!r || r.applied_at) return { applied: false };
  const p = await one(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [r.payment_id], c);
  const refunded = Number(p.refunded_paise) + Number(r.amount_paise);
  await q(`UPDATE payments SET refunded_paise = $2, status = $3, updated_at = now() WHERE id = $1`, [p.id, refunded, refunded >= Number(p.amount_paise) ? 'REFUNDED' : 'PARTIALLY_REFUNDED'], c);
  const { creditNoteId } = await applyRefund(c, { refundId: r.id, paymentId: p.id, orgId: r.org_id, invoiceId: r.invoice_id, amountPaise: Number(r.amount_paise), reason: r.reason });
  await q(`UPDATE refunds SET status = 'PROCESSED', applied_at = now(), credit_note_id = $2, updated_at = now() WHERE id = $1`, [r.id, creditNoteId ?? null], c);
  await audit({ actor: null, orgId: r.org_id, action: 'payment.refunded', resourceType: 'refund', resourceId: r.id, after: { paymentId: p.id, amountPaise: Number(r.amount_paise), creditNoteId } }, c);
  return { applied: true };
}

/** A platform administrator refunds all or part of a captured payment: the gateway first, then the ledger. */
export async function refundPayment(paymentId: string, input: { amountPaise?: number; reason: string }, adminId: string) {
  const phase1 = await tx(async (c) => {
    const org = await one(`SELECT org_id FROM payments WHERE id = $1`, [paymentId], c);
    if (!org) throw notFound('Payment');
    await billingLock(c, org.org_id);
    const p = await one(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [paymentId], c);
    if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(p.status) || !p.applied_at) throw conflict('NOT_REFUNDABLE', 'Only a captured payment recorded against its invoice can be refunded.');
    const reserved = Number((await one(`SELECT COALESCE(sum(amount_paise), 0)::bigint AS s FROM refunds WHERE payment_id = $1 AND status IN ('PENDING', 'PROCESSED')`, [p.id], c))!.s);
    const refundable = Number(p.amount_paise) - reserved;
    const amount = input.amountPaise ?? refundable;
    if (refundable <= 0) throw conflict('NOT_REFUNDABLE', 'This payment has been refunded in full already.');
    if (amount > refundable) throw conflict('AMOUNT_EXCEEDS_REFUNDABLE', 'The refund is more than what is left to refund.', { refundablePaise: refundable });
    const r = await one(
      `INSERT INTO refunds (org_id, payment_id, invoice_id, gateway, amount_paise, status, reason, created_by) VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7) RETURNING *`,
      [p.org_id, p.id, p.invoice_id, p.gateway, amount, input.reason, adminId],
      c,
    );
    // Money returned outside the gateway (a manual payment): recorded as processed at once.
    if (p.gateway === 'MANUAL') await applyRefundOnce(c, r.id);
    return { p, r };
  });
  const { p } = phase1;
  let refund = await one(`SELECT * FROM refunds WHERE id = $1`, [phase1.r.id]);
  if (p.gateway !== 'MANUAL') {
    const g = requireGateway();
    if (g.name !== p.gateway) throw new HttpError(409, 'GATEWAY_CHANGED', 'This payment was made on another gateway than the one configured now.');
    let gr;
    try {
      gr = await g.refund({ paymentId: p.gateway_payment_id, amountPaise: Number(refund.amount_paise), idempotencyKey: `refund_${refund.id}`, notes: { refund_id: refund.id, invoice_id: p.invoice_id, org_id: p.org_id } });
    } catch (err) {
      await q(`UPDATE refunds SET status = 'FAILED', error = $2, updated_at = now() WHERE id = $1 AND status = 'PENDING'`, [refund.id, String((err as Error)?.message ?? err).slice(0, 300)]);
      throw gatewayFailure(err);
    }
    refund = await tx(async (c) => {
      await billingLock(c, p.org_id);
      // The webhook may have recorded it already (refund.processed carries our refund id in its notes).
      await q(`UPDATE refunds SET gateway_refund_id = $2, status = CASE WHEN status = 'PROCESSED' THEN status ELSE $3 END, updated_at = now() WHERE id = $1`, [refund.id, gr.id, gr.status === 'processed' ? 'PENDING' : gr.status === 'failed' ? 'FAILED' : 'PENDING'], c);
      if (gr.status === 'processed') await applyRefundOnce(c, refund.id);
      return one(`SELECT * FROM refunds WHERE id = $1`, [refund.id], c);
    });
  }
  return refund;
}

// ── Manual payments (bank transfer and the like) ──

/** A bank reference as compared for duplicates: no white space, upper case ("utr 1234" = "UTR1234"). */
export const normalizeReference = (r: string) => r.replace(/\s/g, '').toUpperCase();

export async function recordManualPayment(
  input: { invoiceId: string; amountPaise: number; reference: string; receivedOn: string; proofNote: string; method: 'bank_transfer' | 'cheque' | 'cash' | 'upi_direct' },
  adminId: string,
  req?: Request,
) {
  return tx(async (c) => {
    const inv = await lockInvoiceForBilling(c, input.invoiceId);
    if (!inv) throw notFound('Invoice');
    assertPayable(inv);
    if (input.amountPaise > outstandingOf(inv)) throw conflict('AMOUNT_EXCEEDS_OUTSTANDING', 'The amount is more than the invoice has outstanding.', { outstandingPaise: outstandingOf(inv) });
    const reference = input.reference.trim();
    // One bank reference (UTR, cheque number) is one payment on the whole platform: compared without spaces and case.
    // The advisory lock serialises two admins recording the same reference for different companies at once.
    const normalized = normalizeReference(reference);
    await one(`SELECT pg_advisory_xact_lock(hashtextextended($1, 52))`, [`manual-ref:${normalized}`], c);
    const dup = await one(
      `SELECT m.org_id FROM manual_payments m WHERE upper(regexp_replace(m.reference, '[[:space:]]', '', 'g')) = $1 LIMIT 1`,
      [normalized],
      c,
    );
    if (dup) {
      throw conflict(
        'DUPLICATE_REFERENCE',
        dup.org_id === inv.org_id ? 'A payment with this reference has been recorded for this company already.' : 'A payment with this reference has already been recorded for another company.',
      );
    }
    const p = await one(
      `INSERT INTO payments (org_id, invoice_id, gateway, gateway_payment_id, status, amount_paise, currency, method, verified_at, verified_via, gateway_created_at)
       VALUES ($1,$2,'MANUAL',$3,'CAPTURED',$4,'INR',$5,now(),'MANUAL',$6::date) RETURNING *`,
      [inv.org_id, inv.id, `manual_${crypto.randomUUID()}`, input.amountPaise, input.method, input.receivedOn],
      c,
    );
    await q(
      `INSERT INTO manual_payments (org_id, payment_id, invoice_id, method, amount_paise, reference, received_on, proof_note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [inv.org_id, p.id, inv.id, input.method, input.amountPaise, reference, input.receivedOn, input.proofNote, adminId],
      c,
    );
    await applyVerifiedPayment(c, { paymentId: p.id, orgId: inv.org_id, invoiceId: inv.id, amountPaise: input.amountPaise, method: input.method, provider: 'MANUAL', reference, paidAt: new Date(`${input.receivedOn}T00:00:00Z`) });
    await q(`UPDATE payments SET applied_at = now() WHERE id = $1`, [p.id], c);
    const after = { invoiceId: inv.id, invoiceNumber: inv.number, amountPaise: input.amountPaise, method: input.method, reference, receivedOn: input.receivedOn };
    await audit({ actor: null, orgId: inv.org_id, action: 'payment.manual_recorded', resourceType: 'payment', resourceId: p.id, after, reason: 'Recorded by a TimeSync platform administrator', req }, c);
    return { id: p.id as string, orgId: inv.org_id, after };
  });
}

// ── Reading ──

const ITEM_COLUMNS = `p.*, i.number AS invoice_number,
  COALESCE((SELECT json_agg(json_build_object('id', r.id, 'amountPaise', r.amount_paise, 'status', r.status, 'reason', r.reason, 'createdAt', r.created_at) ORDER BY r.created_at)
            FROM refunds r WHERE r.payment_id = p.id), '[]'::json) AS refunds`;

export function instrumentOf(p: any): string | null {
  if (p.card_last4) return `${p.card_network ?? 'Card'} •••• ${p.card_last4}`;
  if (p.vpa_masked) return `UPI ${p.vpa_masked}`;
  if (p.bank) return p.bank;
  if (p.wallet) return p.wallet;
  return null;
}

export function paymentItem(p: any) {
  return {
    id: p.id,
    invoiceId: p.invoice_id,
    invoiceNumber: p.invoice_number ?? null,
    gateway: p.gateway,
    gatewayPaymentId: p.gateway === 'MANUAL' ? null : p.gateway_payment_id,
    status: p.status,
    amountPaise: Number(p.amount_paise),
    refundedPaise: Number(p.refunded_paise),
    currency: p.currency,
    method: p.method,
    instrument: instrumentOf(p),
    errorCode: p.error_code,
    errorDescription: p.error_description,
    verifiedAt: p.verified_at,
    createdAt: p.created_at,
    refunds: (p.refunds ?? []).map((r: any) => ({ ...r, amountPaise: Number(r.amountPaise) })),
  };
}

export async function listPayments(f: { orgId?: string; invoiceId?: string; status?: string; gateway?: string; from?: string; to?: string; limit: number; offset: number }, platform: boolean) {
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `$${args.length}`));
  };
  if (f.orgId) add('p.org_id = ?', f.orgId);
  if (f.invoiceId) add('p.invoice_id = ?', f.invoiceId);
  if (f.status) add('p.status = ?', f.status);
  if (f.gateway) add('p.gateway = ?', f.gateway);
  if (f.from) add('p.created_at >= ?::date', f.from);
  if (f.to) add(`p.created_at < (?::date + 1)`, f.to);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number((await one(`SELECT count(*)::int AS n FROM payments p ${w}`, args))!.n);
  const rows = await q(
    `SELECT ${ITEM_COLUMNS}${platform ? ', o.name AS org_name' : ''} FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
     ${platform ? 'JOIN organizations o ON o.id = p.org_id' : ''} ${w} ORDER BY p.created_at DESC, p.id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, f.limit, f.offset],
  );
  return { items: rows.map((r) => (platform ? { ...paymentItem(r), orgId: r.org_id, orgName: r.org_name } : paymentItem(r))), total };
}

export async function getPayment(id: string, platform: boolean) {
  const r = await one(
    `SELECT ${ITEM_COLUMNS}${platform ? ', o.name AS org_name, mp.reference AS manual_reference, mp.proof_note AS manual_proof_note, mp.received_on AS manual_received_on' : ''}
     FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
     ${platform ? 'JOIN organizations o ON o.id = p.org_id LEFT JOIN manual_payments mp ON mp.payment_id = p.id' : ''} WHERE p.id = $1`,
    [id],
  );
  if (!r) throw notFound('Payment');
  const item = paymentItem(r);
  if (!platform) return item;
  return { ...item, orgId: r.org_id, orgName: r.org_name, manual: r.manual_reference ? { reference: r.manual_reference, proofNote: r.manual_proof_note, receivedOn: r.manual_received_on } : null };
}

export type { PaymentGateway };
