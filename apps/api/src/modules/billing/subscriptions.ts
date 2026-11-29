/**
 * Subscriptions: a plan assigned to a company for a term, with its instalment schedule.
 *
 * Everything a screen shows about a subscription is derived here, in one place:
 *   - `refreshInstalments` moves instalments between SCHEDULED / DUE / PARTIALLY_PAID / PAID / OVERDUE from dates and
 *     settled amounts;
 *   - `syncStanding` is THE function that keeps the company's own row (organizations: subscription status and dates,
 *     billing amount due, past-due date, read-only) in step with its subscription — the restricted company login cannot
 *     change those columns (migration 032/051 triggers); this runs on the owner login;
 *   - `figures` gives commitment, amount paid, remaining balance, next payment, expiry and so on.
 *
 * Money changes run on the owner login inside a transaction holding the company's billing lock (`billingLock`), so the
 * hourly job, a platform action and a payment for the same company never interleave.
 */
import { one, q, type Queryable } from '../../db/pool.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { normalizeFeatures } from '../../lib/company.js';
import { addDays, daysBetween } from './money.js';
import { buildSchedule, type BillingType, type Frequency, type PlanTerms } from './schedule.js';
import { defaultGraceDays } from './settings.js';
import { outstandingOf } from './invoices.js';

export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';

/**
 * A renewal of a lapsed subscription (expired, suspended, or read-only for non-payment) starts SUSPENDED with this
 * reason: the company stays view only until the first renewal invoice is paid (verified payment or a recorded bank
 * transfer), then `syncStanding` makes it ACTIVE by itself. The platform may choose "reactivate now" instead (audited,
 * with a reason), or reactivate it later with the Reactivate action.
 */
export const RENEWAL_PAYMENT_PENDING = 'Renewal: view only until the first renewal invoice is paid';

/** Billing writes need the owner login: the company login may only read billing tables. */
export async function assertSystem(db: Queryable) {
  const r = await one(`SELECT current_user AS u`, [], db);
  if (r?.u === 'geoattend_tenant') throw new HttpError(500, 'BILLING_NEEDS_SYSTEM', 'Billing changes run on the owner login: call this inside asSystem(() => tx(...)).');
}

/** Serialises billing work for one company until the transaction ends. */
export const billingLock = (db: Queryable, orgId: string) => one(`SELECT pg_advisory_xact_lock(hashtextextended($1, 51))`, [`billing:${orgId}`], db);

// ── Plans ──

export function presentPlan(p: any) {
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    billingType: p.billing_type as BillingType,
    termMonths: p.term_months,
    trialDays: p.trial_days,
    pricePaise: Number(p.price_paise),
    instalments: p.instalments,
    editionCode: p.edition_code,
    features: p.features ? normalizeFeatures(p.features) : null,
    employeeLimit: p.employee_limit,
    supervisorLimit: p.supervisor_limit,
    gstRateBp: p.gst_rate_bp,
    sacCode: p.sac_code,
    graceDays: p.grace_days,
    autoRenew: p.auto_renew,
    renewalAdvanceDays: p.renewal_advance_days,
    isActive: p.is_active,
    sortOrder: p.sort_order,
    subscriptions: p.subscriptions ?? 0,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}
export type Plan = ReturnType<typeof presentPlan>;

export async function loadPlan(id: string, db: Queryable) {
  const p = await one('SELECT * FROM billing_plans WHERE id = $1', [id], db);
  if (!p) throw badRequest('UNKNOWN_PLAN', 'Choose one of the plans.');
  return presentPlan(p);
}

const terms = (p: { billingType: BillingType; termMonths: number; trialDays: number | null; pricePaise: number; instalments: number }): PlanTerms => ({
  billingType: p.billingType,
  termMonths: p.termMonths,
  trialDays: p.trialDays,
  pricePaise: p.pricePaise,
  instalments: p.instalments,
});

// ── Instalment statuses and the company standing ──

const OPEN = ['SCHEDULED', 'DUE', 'PARTIALLY_PAID', 'OVERDUE'];

/** Re-derives the status of every open instalment of the company. Returns those that have just become OVERDUE. */
export async function refreshInstalments(db: Queryable, orgId: string, today: string) {
  const rows = await q(`SELECT * FROM subscription_instalments WHERE org_id = $1 AND status = ANY($2) ORDER BY due_on FOR UPDATE`, [orgId, OPEN], db);
  const nowOverdue: any[] = [];
  for (const r of rows) {
    const settled = Number(r.paid_paise) + Number(r.credited_paise) >= Number(r.amount_paise);
    // Never overdue before it was invoiced: a company is not chased for a bill it has not been sent.
    const next = settled ? 'PAID' : !r.invoice_id ? 'SCHEDULED' : today > r.due_on ? 'OVERDUE' : Number(r.paid_paise) > 0 ? 'PARTIALLY_PAID' : 'DUE';
    if (next !== r.status) {
      await q(`UPDATE subscription_instalments SET status = $2, updated_at = now() WHERE id = $1`, [r.id, next], db);
      if (next === 'OVERDUE') nowOverdue.push(r);
    }
  }
  return nowOverdue;
}

export interface StandingChange {
  orgId: string;
  subscriptionId: string | null;
  statusBefore: SubscriptionStatus | null;
  statusAfter: SubscriptionStatus | null;
  readOnlyBefore: boolean;
  readOnlyAfter: boolean;
  pastDueSince: string | null;
  readOnlyFrom: string | null;
  amountDuePaise: number;
}

/**
 * THE function that keeps a company's standing in step with its billing. Idempotent: safe to call after any change.
 *   subscription status   SUSPENDED / CANCELLED stay as the platform set them; otherwise EXPIRED after the end date,
 *                         TRIAL for a trial plan, PAST_DUE while an invoiced instalment is unpaid after its due date,
 *                         else ACTIVE;
 *   organizations         subscription_status / starts_on / ends_on (so lib/company.ts expiry and grace keep working),
 *                         billing_due_paise (unpaid on issued invoices), billing_next_due_on, billing_past_due_since
 *                         (due date of the oldest overdue instalment) and billing_read_only (past due beyond the grace
 *                         days, or suspended). Read-only never deletes or hides anything (lib/company.ts).
 * A company with no billing subscription keeps its 032 values untouched.
 */
export async function syncStanding(db: Queryable, orgId: string, today: string): Promise<StandingChange> {
  await refreshInstalments(db, orgId, today);
  const org = await one(
    `SELECT billing_read_only, billing_due_paise, billing_next_due_on::text AS next_due, billing_past_due_since::text AS past,
            subscription_status, subscription_starts_on::text AS starts_on, subscription_ends_on::text AS ends_on
     FROM organizations WHERE id = $1 FOR UPDATE`,
    [orgId],
    db,
  );
  if (!org) throw notFound('Company');
  let cur = await one(`SELECT * FROM subscriptions WHERE org_id = $1 AND current FOR UPDATE`, [orgId], db);
  const statusBefore: SubscriptionStatus | null = cur?.status ?? null;
  if (cur?.status === 'SUSPENDED' && cur.suspended_reason === RENEWAL_PAYMENT_PENDING) {
    // The renewal is paid once its first instalment is settled (or there is nothing to pay): access comes back.
    const first = await one(`SELECT status, amount_paise FROM subscription_instalments WHERE subscription_id = $1 AND status <> 'CANCELLED' ORDER BY seq LIMIT 1`, [cur.id], db);
    if (!first || first.status === 'PAID' || first.status === 'WAIVED' || Number(first.amount_paise) === 0) {
      await q(`UPDATE subscriptions SET status = 'ACTIVE', status_before_suspend = NULL, suspended_reason = NULL, updated_at = now() WHERE id = $1`, [cur.id], db);
      cur = { ...cur, status: 'ACTIVE', status_before_suspend: null, suspended_reason: null };
    }
  }
  const agg = await one(
    `SELECT (SELECT min(si.due_on)::text FROM subscription_instalments si WHERE si.org_id = $1 AND si.status = 'OVERDUE') AS past_due_since,
            (SELECT COALESCE(sum(GREATEST(0, i.total_paise - i.paid_paise - i.credited_paise)), 0)::bigint FROM invoices i
              WHERE i.org_id = $1 AND i.kind = 'TAX_INVOICE' AND i.status IN ('ISSUED', 'PARTIALLY_PAID')) AS due,
            (SELECT min(i.due_date)::text FROM invoices i WHERE i.org_id = $1 AND i.kind = 'TAX_INVOICE' AND i.status IN ('ISSUED', 'PARTIALLY_PAID')) AS next_invoice_due,
            (SELECT min(si.due_on)::text FROM subscription_instalments si WHERE si.org_id = $1 AND si.status = 'SCHEDULED') AS next_scheduled`,
    [orgId],
    db,
  );
  const pastDueSince: string | null = agg!.past_due_since;
  const grace = cur ? Number(cur.grace_days) : await defaultGraceDays(db);
  const readOnlyFrom = pastDueSince ? addDays(pastDueSince, grace + 1) : null;
  let statusAfter: SubscriptionStatus | null = cur?.status ?? null;
  if (cur && cur.status !== 'SUSPENDED' && cur.status !== 'CANCELLED') {
    statusAfter = today > cur.ends_on ? 'EXPIRED' : pastDueSince ? 'PAST_DUE' : cur.plan_snapshot?.billingType === 'TRIAL' ? 'TRIAL' : 'ACTIVE';
    if (statusAfter !== cur.status) await q(`UPDATE subscriptions SET status = $2, updated_at = now() WHERE id = $1`, [cur.id, statusAfter], db);
  }
  const readOnly = !!(readOnlyFrom && today >= readOnlyFrom) || cur?.status === 'SUSPENDED';
  const nextDue = [agg!.next_invoice_due, agg!.next_scheduled].filter(Boolean).sort()[0] ?? null;
  const want = {
    due: Number(agg!.due),
    nextDue,
    past: pastDueSince,
    readOnly,
    // The 032 status: a trial stays TRIAL after it ends (lib/company.ts then shows GRACE / EXPIRED from the end date).
    status: cur ? (cur.plan_snapshot?.billingType === 'TRIAL' ? 'TRIAL' : statusAfter === 'CANCELLED' ? 'CANCELLED' : 'ACTIVE') : org.subscription_status,
    startsOn: cur?.starts_on ?? org.starts_on,
    endsOn: cur?.ends_on ?? org.ends_on,
  };
  const have = { due: Number(org.billing_due_paise), nextDue: org.next_due, past: org.past, readOnly: org.billing_read_only, status: org.subscription_status, startsOn: org.starts_on, endsOn: org.ends_on };
  if (JSON.stringify(want) !== JSON.stringify(have)) {
    await q(
      `UPDATE organizations SET billing_due_paise = $2, billing_next_due_on = $3, billing_past_due_since = $4, billing_read_only = $5,
         subscription_status = $6, subscription_starts_on = $7, subscription_ends_on = $8, updated_at = now() WHERE id = $1`,
      [orgId, want.due, want.nextDue, want.past, want.readOnly, want.status, want.startsOn, want.endsOn],
      db,
    );
  }
  return {
    orgId,
    subscriptionId: cur?.id ?? null,
    statusBefore,
    statusAfter,
    readOnlyBefore: org.billing_read_only,
    readOnlyAfter: readOnly,
    pastDueSince,
    readOnlyFrom,
    amountDuePaise: Number(agg!.due),
  };
}

// ── Figures ──

export async function creditBalance(db: Queryable, orgId: string) {
  const r = await one(
    `SELECT COALESCE(sum(CASE kind WHEN 'CREDIT' THEN amount_paise WHEN 'CREDIT_APPLIED' THEN -amount_paise WHEN 'REFUND_CREDIT' THEN -amount_paise ELSE 0 END), 0)::bigint AS c
     FROM billing_ledger_entries WHERE org_id = $1`,
    [orgId],
    db,
  );
  return Number(r!.c);
}

/** Commitment, amount paid, remaining balance, next payment and the rest, for one subscription. */
export async function figures(db: Queryable, sub: any, today: string) {
  const inst = await q(
    `SELECT si.*, i.number AS invoice_number, i.total_paise, i.paid_paise AS inv_paid, i.credited_paise AS inv_credited, i.status AS inv_status, i.kind
     FROM subscription_instalments si LEFT JOIN invoices i ON i.id = si.invoice_id WHERE si.subscription_id = $1 ORDER BY si.seq`,
    [sub.id],
    db,
  );
  const invs = await q(`SELECT * FROM invoices WHERE subscription_id = $1 AND kind = 'TAX_INVOICE' AND status <> 'VOID'`, [sub.id], db);
  const org = await one(`SELECT billing_past_due_since::text AS past, billing_read_only FROM organizations WHERE id = $1`, [sub.org_id], db);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const paid = sum(inst.map((r) => Number(r.paid_paise)));
  const credited = sum(inst.map((r) => Number(r.credited_paise)));
  const waived = sum(inst.filter((r) => r.status === 'WAIVED' || r.status === 'CANCELLED').map((r) => Number(r.amount_paise) - Number(r.paid_paise) - Number(r.credited_paise)));
  const commitment = Number(sub.commitment_paise);
  const next = inst.find((r) => OPEN.includes(r.status));
  const nextInv = next?.invoice_id ? invs.find((i) => i.id === next.invoice_id) : null;
  const pastDueSince = org?.past ?? null;
  return {
    listPricePaise: Number(sub.list_price_paise),
    discountPaise: Number(sub.discount_paise),
    commitmentPaise: commitment,
    amountPaidPaise: paid,
    creditedPaise: credited,
    waivedPaise: waived,
    remainingPaise: Math.max(0, commitment - paid - credited - waived),
    invoicedPaise: sum(invs.map((i) => Number(i.total_paise))),
    receivedPaise: sum(invs.map((i) => Number(i.paid_paise))),
    outstandingPaise: sum(invs.map((i) => outstandingOf(i))),
    overduePaise: sum(invs.filter((i) => i.due_date && i.due_date < today).map((i) => outstandingOf(i))),
    creditBalancePaise: await creditBalance(db, sub.org_id),
    instalmentsTotal: inst.length,
    instalmentsPaid: inst.filter((r) => r.status === 'PAID').length,
    instalmentsRemaining: inst.filter((r) => OPEN.includes(r.status)).length,
    nextPayment: next
      ? {
          instalmentId: next.id as string,
          seq: next.seq as number,
          dueOn: next.due_on as string,
          amountPaise: Number(next.amount_paise),
          invoiceId: (next.invoice_id as string | null) ?? null,
          invoiceNumber: (next.invoice_number as string | null) ?? null,
          outstandingPaise: nextInv ? outstandingOf(nextInv) : Number(next.amount_paise) - Number(next.paid_paise) - Number(next.credited_paise),
        }
      : null,
    pastDueSince,
    readOnlyFrom: pastDueSince ? addDays(pastDueSince, Number(sub.grace_days) + 1) : null,
    readOnly: !!org?.billing_read_only,
    daysToExpiry: daysBetween(today, sub.ends_on),
  };
}

export function presentInstalment(r: any) {
  return {
    id: r.id,
    seq: r.seq,
    dueOn: r.due_on,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    amountPaise: Number(r.amount_paise),
    paidPaise: Number(r.paid_paise),
    creditedPaise: Number(r.credited_paise),
    status: r.status,
    invoiceId: r.invoice_id,
    invoiceNumber: r.invoice_number ?? null,
    invoiceTotalPaise: r.total_paise == null ? null : Number(r.total_paise),
    invoiceOutstandingPaise: r.total_paise == null ? null : outstandingOf({ kind: 'TAX_INVOICE', status: r.inv_status, total_paise: r.total_paise, paid_paise: r.inv_paid, credited_paise: r.inv_credited }),
    waivedReason: r.waived_reason,
  };
}

export async function scheduleOf(db: Queryable, subscriptionId: string) {
  const rows = await q(
    `SELECT si.*, i.number AS invoice_number, i.total_paise, i.paid_paise AS inv_paid, i.credited_paise AS inv_credited, i.status AS inv_status
     FROM subscription_instalments si LEFT JOIN invoices i ON i.id = si.invoice_id WHERE si.subscription_id = $1 ORDER BY si.seq`,
    [subscriptionId],
    db,
  );
  return rows.map(presentInstalment);
}

export async function presentSubscription(db: Queryable, s: any, today: string) {
  const p = s.plan_snapshot ?? {};
  return {
    id: s.id,
    status: s.status as SubscriptionStatus,
    current: s.current,
    plan: { id: s.plan_id, code: p.code, name: p.name, billingType: p.billingType, termMonths: p.termMonths, editionCode: p.editionCode, gstRateBp: p.gstRateBp, sacCode: p.sacCode ?? null },
    startsOn: s.starts_on,
    endsOn: s.ends_on,
    expiresOn: s.ends_on,
    billingFrequency: s.billing_frequency as Frequency,
    graceDays: s.grace_days,
    autoRenew: s.auto_renew,
    discountPaise: Number(s.discount_paise),
    discountReason: s.discount_reason,
    suspendedReason: s.suspended_reason,
    /** A lapsed subscription renewed by the platform: view only until the first renewal invoice is paid (not overdue). */
    awaitingRenewalPayment: s.status === 'SUSPENDED' && s.suspended_reason === RENEWAL_PAYMENT_PENDING,
    cancelledAt: s.cancelled_at,
    cancelReason: s.cancel_reason,
    previousSubscriptionId: s.previous_subscription_id,
    figures: await figures(db, s, today),
    createdAt: s.created_at,
  };
}

export const currentSubscription = (db: Queryable, orgId: string, forUpdate = false) => one(`SELECT * FROM subscriptions WHERE org_id = $1 AND current ${forUpdate ? 'FOR UPDATE' : ''}`, [orgId], db);

// ── Changes (platform and job) ──

/** Copies the plan's edition, modules and limits onto the company (as assigning an edition does in 032). */
export async function applyEntitlements(db: Queryable, orgId: string, plan: Plan) {
  const e = await one('SELECT * FROM editions WHERE code = $1', [plan.editionCode], db);
  if (!e) throw badRequest('UNKNOWN_EDITION', 'The plan names an edition that does not exist.');
  const features = plan.features ?? normalizeFeatures(e.features);
  await q(`UPDATE organizations SET edition_code = $2, employee_limit = $3, supervisor_limit = $4, features = $5, updated_at = now() WHERE id = $1`, [orgId, plan.editionCode, plan.employeeLimit, plan.supervisorLimit, JSON.stringify(features)], db);
}

export interface AssignInput {
  planId: string;
  startsOn: string;
  billingFrequency?: Frequency;
  discountPaise?: number;
  discountReason?: string;
  graceDays?: number | null;
  customSchedule?: Array<{ dueOn: string; amountPaise: number }>;
  applyPlanEntitlements?: boolean;
  replaceCurrent?: boolean;
  previousSubscriptionId?: string | null;
}

async function insertSubscription(db: Queryable, orgId: string, plan: Plan, input: AssignInput, adminId: string | null) {
  if (input.discountPaise && input.discountPaise > 0) {
    if (!adminId) throw badRequest('DISCOUNT_NOT_AUTHORISED', 'Only a platform administrator can give a discount.');
    if (!input.discountReason?.trim()) throw badRequest('DISCOUNT_REASON_REQUIRED', 'Give the reason for the discount.');
  }
  const sched = buildSchedule({ plan: terms(plan), startsOn: input.startsOn, frequency: input.billingFrequency, discountPaise: input.discountPaise, customSchedule: input.customSchedule });
  const grace = input.graceDays ?? plan.graceDays ?? (await defaultGraceDays(db));
  const sub = await one(
    `INSERT INTO subscriptions (org_id, plan_id, plan_snapshot, status, starts_on, ends_on, billing_frequency, list_price_paise, discount_paise, discount_reason, discount_by,
                                commitment_paise, grace_days, auto_renew, current, previous_subscription_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,$15,$16) RETURNING *`,
    [
      orgId, plan.id, JSON.stringify(plan), plan.billingType === 'TRIAL' ? 'TRIAL' : 'ACTIVE', sched.startsOn, sched.endsOn, sched.frequency,
      sched.listPricePaise, sched.discountPaise, sched.discountPaise > 0 ? input.discountReason!.trim() : null, sched.discountPaise > 0 ? adminId : null,
      sched.commitmentPaise, grace, plan.autoRenew, input.previousSubscriptionId ?? null, adminId,
    ],
    db,
  );
  for (const i of sched.instalments) {
    await q(
      `INSERT INTO subscription_instalments (org_id, subscription_id, seq, due_on, period_from, period_to, amount_paise, status) VALUES ($1,$2,$3,$4,$5,$6,$7,'SCHEDULED')`,
      [orgId, sub!.id, i.seq, i.dueOn, i.periodFrom, i.periodTo, i.amountPaise],
      db,
    );
  }
  return sub!;
}

/** Future instalments not invoiced yet stop being billed (cancellation, replacement). */
const cancelUninvoiced = (db: Queryable, subscriptionId: string, after: string | null, reason: string) =>
  q(
    `UPDATE subscription_instalments SET status = 'CANCELLED', waived_reason = $3, updated_at = now()
     WHERE subscription_id = $1 AND invoice_id IS NULL AND status = 'SCHEDULED' AND ($2::date IS NULL OR due_on > $2::date) RETURNING id`,
    [subscriptionId, after, reason],
    db,
  );

export async function assignSubscription(db: Queryable, orgId: string, input: AssignInput, adminId: string | null) {
  await assertSystem(db);
  await billingLock(db, orgId);
  const plan = await loadPlan(input.planId, db);
  if (!plan.isActive) throw badRequest('PLAN_INACTIVE', 'This plan is no longer offered.');
  const cur = await currentSubscription(db, orgId, true);
  if (cur && !input.replaceCurrent) throw conflict('HAS_CURRENT_SUBSCRIPTION', 'This company already has a subscription. Renew it, or confirm that the new plan replaces it.');
  if (cur) {
    await q(`UPDATE subscriptions SET current = false, status = 'CANCELLED', cancelled_at = now(), cancel_reason = $2, updated_at = now() WHERE id = $1`, [cur.id, `Replaced by plan ${plan.name}`], db);
    await cancelUninvoiced(db, cur.id, null, `Replaced by plan ${plan.name}`);
  }
  const sub = await insertSubscription(db, orgId, plan, { ...input, previousSubscriptionId: cur?.id ?? null }, adminId);
  if (input.applyPlanEntitlements !== false) await applyEntitlements(db, orgId, plan);
  return { subscription: sub, replaced: cur ?? null, plan };
}

/** Starts the next term: from the day after the current end (or today if it has already ended). */
export async function renewSubscription(
  db: Queryable,
  orgId: string,
  input: { planId?: string; startsOn?: string; discountPaise?: number; discountReason?: string; reactivateNow?: boolean },
  adminId: string | null,
  today: string,
) {
  await assertSystem(db);
  await billingLock(db, orgId);
  const cur = await currentSubscription(db, orgId, true);
  if (!cur) throw new HttpError(404, 'NO_SUBSCRIPTION', 'This company has no subscription to renew. Assign a plan instead.');
  if (cur.status === 'CANCELLED') throw conflict('CANCELLED', 'A cancelled subscription is not renewed. Assign a plan instead.');
  let plan: Plan;
  const live = await one('SELECT * FROM billing_plans WHERE id = $1', [input.planId ?? cur.plan_id], db);
  if (!live) throw badRequest('UNKNOWN_PLAN', 'Choose one of the plans.');
  if (input.planId) {
    if (!live.is_active) throw badRequest('PLAN_INACTIVE', 'This plan is no longer offered.');
    plan = presentPlan(live);
  } else {
    // Same plan: today's configuration if it is still offered, else the terms the company already had.
    plan = live.is_active ? presentPlan(live) : (cur.plan_snapshot as Plan);
  }
  const startsOn = input.startsOn ?? (cur.ends_on >= today ? addDays(cur.ends_on, 1) : today);
  if (startsOn <= cur.starts_on) throw badRequest('BAD_DATES', 'The renewal must start after the current term starts.');
  await q(`UPDATE subscriptions SET current = false, updated_at = now() WHERE id = $1`, [cur.id], db);
  // A term cut short by an early renewal stops billing for the part after the new start.
  if (startsOn <= cur.ends_on) await cancelUninvoiced(db, cur.id, addDays(startsOn, -1), 'Superseded by the renewal');
  const sub = await insertSubscription(db, orgId, plan, { planId: plan.id, startsOn, discountPaise: input.discountPaise, discountReason: input.discountReason, previousSubscriptionId: cur.id }, adminId);
  if (input.planId && input.planId !== cur.plan_id) await applyEntitlements(db, orgId, plan);
  // Lapsed (ended, suspended, or read-only for non-payment): view only until the renewal is paid, unless the platform
  // reactivates at once.
  const org = await one(`SELECT billing_read_only FROM organizations WHERE id = $1`, [orgId], db);
  const lapsed = cur.status === 'EXPIRED' || cur.status === 'SUSPENDED' || today > cur.ends_on || org?.billing_read_only === true;
  const awaitingPayment = lapsed && !input.reactivateNow && Number(sub.commitment_paise) > 0;
  if (awaitingPayment) {
    await q(`UPDATE subscriptions SET status = 'SUSPENDED', status_before_suspend = 'ACTIVE', suspended_reason = $2, updated_at = now() WHERE id = $1`, [sub.id, RENEWAL_PAYMENT_PENDING], db);
  }
  return { subscription: sub, previous: cur, plan, lapsed, awaitingPayment };
}

export async function requireCurrent(db: Queryable, orgId: string) {
  await assertSystem(db);
  await billingLock(db, orgId);
  const cur = await currentSubscription(db, orgId, true);
  if (!cur) throw new HttpError(404, 'NO_SUBSCRIPTION', 'This company has no billing subscription.');
  return cur;
}

export async function extendSubscription(db: Queryable, orgId: string, input: { days?: number; endsOn?: string }) {
  const cur = await requireCurrent(db, orgId);
  const endsOn = input.endsOn ?? addDays(cur.ends_on, input.days ?? 0);
  if (endsOn <= cur.ends_on) throw badRequest('BAD_DATES', 'An extension must move the end date later.');
  await q(`UPDATE subscriptions SET ends_on = $2, updated_at = now() WHERE id = $1`, [cur.id, endsOn], db);
  return { before: cur, endsOn };
}

export async function suspendSubscription(db: Queryable, orgId: string, reason: string) {
  const cur = await requireCurrent(db, orgId);
  if (cur.status === 'SUSPENDED') throw conflict('NO_CHANGE', 'This subscription is already suspended.');
  if (cur.status === 'CANCELLED') throw conflict('CANCELLED', 'A cancelled subscription cannot be suspended.');
  await q(`UPDATE subscriptions SET status = 'SUSPENDED', status_before_suspend = status, suspended_reason = $2, updated_at = now() WHERE id = $1`, [cur.id, reason], db);
  return cur;
}

export async function reactivateSubscription(db: Queryable, orgId: string) {
  const cur = await requireCurrent(db, orgId);
  if (cur.status !== 'SUSPENDED') throw conflict('NO_CHANGE', 'This subscription is not suspended.');
  // syncStanding works out ACTIVE / PAST_DUE / TRIAL / EXPIRED from here.
  await q(`UPDATE subscriptions SET status = COALESCE(status_before_suspend, 'ACTIVE'), status_before_suspend = NULL, suspended_reason = NULL, updated_at = now() WHERE id = $1`, [cur.id], db);
  return cur;
}

export async function cancelSubscription(db: Queryable, orgId: string, input: { reason: string; endsOn?: string }) {
  const cur = await requireCurrent(db, orgId);
  if (cur.status === 'CANCELLED') throw conflict('NO_CHANGE', 'This subscription is already cancelled.');
  const endsOn = input.endsOn ?? cur.ends_on;
  if (endsOn < cur.starts_on || endsOn > cur.ends_on) throw badRequest('BAD_DATES', 'The last day must fall within the current term.');
  await q(`UPDATE subscriptions SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $2, ends_on = $3, auto_renew = false, updated_at = now() WHERE id = $1`, [cur.id, input.reason, endsOn], db);
  const cancelled = await cancelUninvoiced(db, cur.id, endsOn, `Cancelled: ${input.reason}`);
  return { before: cur, endsOn, cancelledInstalments: cancelled.length };
}
