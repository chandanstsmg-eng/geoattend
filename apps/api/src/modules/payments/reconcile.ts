/**
 * Reconciliation: our payments against the gateway's for a date range (GET /api/v1/platform/payments/reconciliation).
 * Lists every difference; changes nothing (POST /platform/payments/sync records a payment found only at the gateway).
 * `reconcile` can also be scheduled as a job (it needs no request).
 */
import { asSystem, q } from '../../db/pool.js';
import { HttpError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { currentGateway, GatewayError, requireGateway, type GatewayPayment } from './gateway.js';

export type MismatchKind = 'MISSING_LOCALLY' | 'NOT_APPLIED' | 'STATUS_DIFFERS' | 'AMOUNT_DIFFERS' | 'MISSING_AT_GATEWAY';
export interface Mismatch {
  kind: MismatchKind;
  gatewayPaymentId: string;
  paymentId?: string;
  orgId?: string;
  ours?: { status: string; amountPaise: number; applied: boolean };
  theirs?: { status: string; amountPaise: number; orderId: string | null };
  /** MISSING_LOCALLY: whether the payment is for an order iamin365 created (sync can then record it). */
  forOurOrder?: boolean;
}

/** The gateway's status in our words (a captured payment with refunds is partly or fully refunded). */
export function ourStatusOf(p: GatewayPayment) {
  if (p.status === 'refunded' || (p.amountRefundedPaise > 0 && p.amountRefundedPaise >= p.amountPaise)) return 'REFUNDED';
  if (p.status === 'captured' && p.amountRefundedPaise > 0) return 'PARTIALLY_REFUNDED';
  return { created: 'CREATED', authorized: 'AUTHORIZED', captured: 'CAPTURED', failed: 'FAILED' }[p.status] ?? 'CREATED';
}

export async function reconcile(from: string, to: string) {
  const g = requireGateway();
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000 - 1);
  if (!(end > start)) throw new HttpError(400, 'VALIDATION_FAILED', '`to` must not be before `from`.');
  if (end.getTime() - start.getTime() > 31 * 86_400_000) throw new HttpError(400, 'VALIDATION_FAILED', 'At most 31 days at a time.');
  let theirs: GatewayPayment[];
  try {
    theirs = await g.listPayments({ from: start, to: end });
  } catch (err) {
    throw new HttpError(502, 'GATEWAY_ERROR', err instanceof GatewayError ? `The payment gateway refused the request: ${err.message}` : 'The payment gateway could not be reached.');
  }
  return asSystem(async () => {
    const ours = await q(
      `SELECT p.id, p.org_id, p.gateway_payment_id, p.status, p.amount_paise, p.applied_at FROM payments p
       WHERE p.gateway = $1 AND COALESCE(p.gateway_created_at, p.created_at) BETWEEN $2 AND $3`,
      [g.name, start, end],
    );
    // Gateway payments of the range we know from outside it (e.g. created just before `from` at the gateway's clock).
    const ids = theirs.map((t) => t.id);
    const known = ids.length ? await q(`SELECT p.id, p.org_id, p.gateway_payment_id, p.status, p.amount_paise, p.applied_at FROM payments p WHERE p.gateway = $1 AND p.gateway_payment_id = ANY($2::text[])`, [g.name, ids]) : [];
    const byId = new Map<string, any>([...ours, ...known].map((r) => [r.gateway_payment_id, r]));
    const ourOrders = new Set(
      (theirs.length ? await q(`SELECT gateway_order_id FROM payment_orders WHERE gateway = $1 AND gateway_order_id = ANY($2::text[])`, [g.name, theirs.map((t) => t.orderId).filter(Boolean)]) : []).map((r) => r.gateway_order_id),
    );
    const mismatches: Mismatch[] = [];
    const seen = new Set<string>();
    for (const t of theirs) {
      seen.add(t.id);
      const mine = byId.get(t.id);
      const theirsView = { status: ourStatusOf(t), amountPaise: t.amountPaise, orderId: t.orderId };
      if (!mine) {
        // Only money that reached the account matters; failed or abandoned attempts we never heard of do not.
        if (t.status === 'captured' || t.status === 'refunded') mismatches.push({ kind: 'MISSING_LOCALLY', gatewayPaymentId: t.id, theirs: theirsView, forOurOrder: ourOrders.has(t.orderId) });
        continue;
      }
      const oursView = { status: mine.status, amountPaise: Number(mine.amount_paise), applied: Boolean(mine.applied_at) };
      const common = { gatewayPaymentId: t.id, paymentId: mine.id, orgId: mine.org_id, ours: oursView, theirs: theirsView };
      if (Number(mine.amount_paise) !== t.amountPaise) mismatches.push({ kind: 'AMOUNT_DIFFERS', ...common });
      else if ((t.status === 'captured' || t.status === 'refunded') && !mine.applied_at) mismatches.push({ kind: 'NOT_APPLIED', ...common });
      else if (mine.status !== theirsView.status) mismatches.push({ kind: 'STATUS_DIFFERS', ...common });
    }
    for (const mine of ours) {
      if (seen.has(mine.gateway_payment_id)) continue;
      if (['CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(mine.status)) {
        mismatches.push({ kind: 'MISSING_AT_GATEWAY', gatewayPaymentId: mine.gateway_payment_id, paymentId: mine.id, orgId: mine.org_id, ours: { status: mine.status, amountPaise: Number(mine.amount_paise), applied: Boolean(mine.applied_at) } });
      }
    }
    return { from, to, gateway: g.name, checked: { ours: ours.length, gateway: theirs.length }, mismatches };
  });
}

/**
 * The daily job (modules/jobs/sweeper.ts, `payments-reconcile`): reconciles yesterday (UTC days, as `reconcile`) with a
 * real gateway. Like the backup check it FAILS while differences exist, so they show on the job list and, after three
 * days in a row, as an operations alert. Payments at the gateway for orders iamin365 did not create (another product on
 * the same account) are not ours to reconcile. Off, or the mock gateway: nothing to do.
 */
export async function reconcileYesterday(now = new Date(), gateway: () => { name: string } | null = currentGateway) {
  const g = gateway();
  if (!g || g.name === 'MOCK') return { skipped: true as const };
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const r = await reconcile(day, day);
  const ours = r.mismatches.filter((m) => !(m.kind === 'MISSING_LOCALLY' && !m.forOurOrder));
  if (ours.length) {
    logger.warn({ day, mismatches: ours.map((m) => ({ kind: m.kind, gatewayPaymentId: m.gatewayPaymentId, paymentId: m.paymentId })) }, 'payment reconciliation found differences');
    throw new Error(`Payment reconciliation for ${day}: ${ours.length} difference(s) (${[...new Set(ours.map((m) => m.kind))].join(', ')}). Review in the platform console › Billing › Reconciliation.`);
  }
  return { day, checked: r.checked, mismatches: 0 };
}
