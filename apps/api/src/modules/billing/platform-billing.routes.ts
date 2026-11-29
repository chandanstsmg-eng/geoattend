/**
 * Platform billing administration (/api/v1/platform/billing): plans, subscriptions and schedules, invoices, settings,
 * the dashboard and the outstanding report. Platform administrators only; every change is in the platform audit log
 * and the company's own audit log. Contract: docs/billing/API-CONTRACT-CORE.md.
 */
import { Router } from 'express';
import { z } from 'zod';
import { getPool, one, q, tx, type Queryable } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { idParams, isoDate, mount, route } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { platformAudit } from '../../lib/platform-auth.js';
import { FEATURES } from '../../lib/company.js';
import { sendReport } from '../../lib/export.js';
import { streamCsv } from '../../lib/csv.js';
import { addDays, billingToday, gstinProblem, prefixFits, rupees, stateName } from './money.js';
import { BILLING_TYPES, FREQUENCIES } from './schedule.js';
import { EMPTY_SELLER, getInvoicing, getReminderSettings, getSeller, missingSellerFields, saveSetting } from './settings.js';
import {
  assignSubscription,
  cancelSubscription,
  extendSubscription,
  presentPlan,
  presentSubscription,
  reactivateSubscription,
  renewSubscription,
  scheduleOf,
  suspendSubscription,
  syncStanding,
  billingLock,
  assertSystem,
} from './subscriptions.js';
import { issueCreditNote, loadInvoice, presentInvoice } from './invoices.js';
import { invoiceFile, receiptFile, receiptsOf, sendPdf } from './documents.js';
import { afterStandingChange, issueAndNotify } from './events.js';
import { processCompany, runBillingJob } from './job.js';
import { billingData, billingRecipients, sendBilling, supportContact } from './notify.js';
import { presentProfile, profileBody, saveProfile } from './profile.js';

function csvHeaders(res: any, name: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
}

const reason = z.string().trim().min(3).max(500);
const featuresBody = z.object(Object.fromEntries(FEATURES.map((f) => [f, z.boolean()])) as Record<(typeof FEATURES)[number], z.ZodBoolean>).strict();
const limit = z.number().int().min(0).max(1_000_000).nullable();
const planBody = z
  .object({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,40}$/, 'Capital letters, digits and _'),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(1000).nullable().optional(),
    billingType: z.enum(BILLING_TYPES),
    termMonths: z.number().int().min(0).max(120),
    trialDays: z.number().int().min(1).max(366).nullable().optional(),
    pricePaise: z.number().int().min(0).max(1e12),
    instalments: z.number().int().min(0).max(120).optional(),
    editionCode: z.string().max(40),
    features: featuresBody.nullable().optional(),
    employeeLimit: limit.optional(),
    supervisorLimit: limit.optional(),
    gstRateBp: z.number().int().min(0).max(10000),
    sacCode: z.string().trim().regex(/^[0-9]{4,8}$/).nullable().optional(),
    graceDays: z.number().int().min(0).max(90).nullable().optional(),
    autoRenew: z.boolean().optional(),
    renewalAdvanceDays: z.number().int().min(0).max(90).optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(-1000).max(1000).optional(),
  })
  .strict();

const PLAN_COLS: Record<string, string> = {
  name: 'name', description: 'description', billingType: 'billing_type', termMonths: 'term_months', trialDays: 'trial_days', pricePaise: 'price_paise',
  instalments: 'instalments', editionCode: 'edition_code', features: 'features', employeeLimit: 'employee_limit', supervisorLimit: 'supervisor_limit',
  gstRateBp: 'gst_rate_bp', sacCode: 'sac_code', graceDays: 'grace_days', autoRenew: 'auto_renew', renewalAdvanceDays: 'renewal_advance_days', isActive: 'is_active', sortOrder: 'sort_order',
};

/** Normalises a plan body: trials have no price or instalments; others default to one instalment per term. */
function planValues(b: Partial<z.infer<typeof planBody>>) {
  const v: Record<string, unknown> = { ...b };
  if (b.billingType === 'TRIAL') Object.assign(v, { pricePaise: 0, instalments: 0, termMonths: b.termMonths ?? 0 });
  else if (b.billingType && b.instalments === undefined) v.instalments = b.billingType === 'ANNUAL_MONTHLY_INSTALMENTS' || b.billingType === 'MONTHLY' ? b.termMonths : 1;
  return v;
}

const planError = (err: any) => {
  if (err?.code === '23505') return conflict('PLAN_CODE_TAKEN', 'Another plan already has this code.');
  if (err?.code === '23503') return badRequest('UNKNOWN_EDITION', 'Choose one of the editions.');
  if (err?.code === '23514') return badRequest('BAD_PLAN', 'These plan values do not fit together: a trial has no price and needs its days; other plans need a term of at least one month and no more instalments than months.');
  return err;
};

async function loadPlanRow(id: string, db?: Queryable) {
  const p = await one(`SELECT p.*, (SELECT count(*)::int FROM subscriptions s WHERE s.plan_id = p.id AND s.current) AS subscriptions FROM billing_plans p WHERE p.id = $1`, [id], db);
  if (!p) throw notFound('Plan');
  return presentPlan(p);
}

/** Platform log plus the company's own log (as platform.routes.ts record()). */
async function record(platform: { id: string }, req: any, e: { action: string; orgId?: string; targetType: string; targetId?: string; before?: unknown; after?: unknown; reason?: string | null }, db: Queryable) {
  await platformAudit({ adminId: platform.id, req, ...e }, db);
  if (e.orgId) await audit({ actor: null, orgId: e.orgId, action: e.action, resourceType: e.targetType, resourceId: e.targetId ?? e.orgId, before: e.before, after: e.after, reason: e.reason ?? 'Changed by TimeSync platform administration', req }, db);
}

async function ledgerOf(db: Queryable, orgId: string) {
  return (
    await q(`SELECT l.*, i.number AS invoice_number FROM billing_ledger_entries l LEFT JOIN invoices i ON i.id = l.invoice_id WHERE l.org_id = $1 ORDER BY l.occurred_at DESC, l.created_at DESC LIMIT 500`, [orgId], db)
  ).map((l) => ({
    id: l.id, kind: l.kind, invoiceId: l.invoice_id, invoiceNumber: l.invoice_number, amountPaise: Number(l.amount_paise), paymentId: l.payment_id, refundId: l.refund_id,
    attemptId: l.attempt_id, method: l.method, provider: l.provider, reference: l.reference, reason: l.reason, occurredAt: l.occurred_at,
  }));
}

/** Everything the platform's company billing page shows. */
export async function companyBilling(db: Queryable, orgId: string) {
  const today = billingToday();
  const org = await one(`SELECT id, name, status, edition_code FROM organizations WHERE id = $1`, [orgId], db);
  if (!org) throw notFound('Company');
  const subs = await q(`SELECT * FROM subscriptions WHERE org_id = $1 ORDER BY current DESC, starts_on DESC`, [orgId], db);
  const cur = subs.find((s) => s.current) ?? null;
  const subscription = cur ? await presentSubscription(db, cur, today) : null;
  const history = await Promise.all(subs.filter((s) => !s.current).map((s) => presentSubscription(db, s, today)));
  const invoices = (await q(`SELECT i.*, (SELECT r.number FROM invoices r WHERE r.id = i.related_invoice_id) AS related_number FROM invoices i WHERE i.org_id = $1 ORDER BY i.issue_date DESC, i.number DESC`, [orgId], db)).map((i) => presentInvoice(i, today));
  const open = invoices.filter((i) => i.kind === 'TAX_INVOICE');
  return {
    company: { id: org.id, name: org.name, status: org.status, editionCode: org.edition_code },
    profile: await presentProfile(db, orgId),
    subscription,
    history,
    schedule: cur ? await scheduleOf(db, cur.id) : [],
    invoices,
    receipts: await receiptsOf(db, orgId),
    ledger: await ledgerOf(db, orgId),
    pending: {
      outstandingPaise: open.reduce((n, i) => n + i.outstandingPaise, 0),
      overduePaise: open.filter((i) => i.overdue).reduce((n, i) => n + i.outstandingPaise, 0),
      nextPayment: subscription?.figures.nextPayment ?? null,
    },
    reminders: (await q(`SELECT instalment_id, offset_days, sent_at FROM billing_reminders WHERE org_id = $1 ORDER BY sent_at DESC LIMIT 200`, [orgId], db)).map((r) => ({ instalmentId: r.instalment_id, offsetDays: r.offset_days, sentAt: r.sent_at })),
    audit: (
      await q(`SELECT l.action, l.reason, l.created_at, a.full_name FROM platform_audit_logs l LEFT JOIN platform_admins a ON a.id = l.admin_id WHERE l.org_id = $1 AND l.action LIKE 'platform.billing.%' ORDER BY l.created_at DESC LIMIT 100`, [orgId], db)
    ).map((r) => ({ action: r.action, reason: r.reason, createdAt: r.created_at, adminName: r.full_name })),
  };
}

/** A platform change to one company's billing: lock, change, sync the standing, record it with `log` (platform + company audit), answer with the new page. */
async function change(orgId: string, platform: { id: string }, req: any, log: typeof record, action: string, fn: (db: Queryable, today: string) => Promise<{ before?: unknown; after?: unknown; reason?: string | null; mail?: (db: Queryable) => Promise<unknown> }>) {
  await tx(async (db) => {
    await assertSystem(db);
    if (!(await one('SELECT 1 FROM organizations WHERE id = $1', [orgId], db))) throw notFound('Company');
    await billingLock(db, orgId);
    const today = billingToday();
    const r = await fn(db, today);
    // Issue whatever is now due, send what is owed, and bring the standing up to date in the same transaction.
    await processCompany(db, orgId, today);
    await log(platform, req, { action, orgId, targetType: 'subscription', before: r.before, after: r.after, reason: r.reason ?? null }, db);
    await r.mail?.(db);
  });
  return companyBilling(getPool(), orgId);
}

const subMail = (orgId: string, template: 'subscription_activated' | 'subscription_renewed' | 'subscription_suspended' | 'subscription_reactivated', key: string, subject: string, lines: string[]) => async (db: Queryable) =>
  sendBilling(db, {
    template,
    orgId,
    to: await billingRecipients(orgId, db),
    dedupeKey: `billing-${template}:${key}`,
    // `key` is the subscription's id for activated / renewed: the mail shows that subscription's plan and dates.
    data: billingData({ company: (await one('SELECT name FROM organizations WHERE id = $1', [orgId], db))?.name ?? '', support: await supportContact(db), subject, lines, extra: { subscriptionId: key } }),
  });

const companyParams = z.object({ id: z.guid(), instalmentId: z.guid() });
const invoiceParams = z.object({ id: z.guid(), invoiceId: z.guid() });
const exportFormat = z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json');

const sellerBody = z
  .object({
    legalName: z.string().trim().max(200).nullable(),
    tradeName: z.string().trim().max(200).nullable(),
    address: z.string().trim().max(500).nullable(),
    stateCode: z.string().regex(/^[0-9]{2}$/).nullable(),
    gstin: z.string().trim().toUpperCase().nullable(),
    pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/).nullable(),
    email: z.email().max(200).nullable(),
    phone: z.string().trim().max(40).nullable(),
    paymentInstructions: z.string().trim().max(2000).nullable(),
    bankDetails: z.string().trim().max(1000).nullable(),
    supportEmail: z.email().max(200).nullable(),
    supportPhone: z.string().trim().max(40).nullable(),
    signatory: z.string().trim().max(200).nullable(),
  })
  .strict();

async function settingsView() {
  const seller = await getSeller();
  return { seller, reminders: await getReminderSettings(), invoicing: await getInvoicing(), missingSellerFields: missingSellerFields(seller) };
}

export const platformBillingRouter = Router();
mount(platformBillingRouter, '/api/v1/platform/billing', 'platform-billing', [
  route({
    method: 'get',
    path: '/dashboard',
    summary: 'Billing dashboard: companies, subscriptions, users, MRR/ARR, payments, outstanding and overdue, renewals, failed payments',
    access: 'platform',
    handler: async () => {
      const today = billingToday();
      const monthStart = `${today.slice(0, 7)}-01`;
      const c = await one(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'ACTIVE')::int AS active, count(*) FILTER (WHERE status = 'SUSPENDED')::int AS suspended,
                count(*) FILTER (WHERE subscription_status = 'TRIAL')::int AS trial, count(*) FILTER (WHERE billing_read_only)::int AS read_only,
                (SELECT count(DISTINCT org_id)::int FROM subscriptions WHERE current) AS with_plan FROM organizations`,
      );
      const s = await one(
        `SELECT count(*) FILTER (WHERE status = 'ACTIVE')::int AS active, count(*) FILTER (WHERE status = 'TRIAL')::int AS trial, count(*) FILTER (WHERE status = 'PAST_DUE')::int AS past_due,
                count(*) FILTER (WHERE status = 'SUSPENDED')::int AS suspended, count(*) FILTER (WHERE status = 'EXPIRED')::int AS expired, count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
                COALESCE(sum(CASE WHEN status IN ('ACTIVE', 'PAST_DUE') AND (plan_snapshot->>'termMonths')::int > 0 THEN round(commitment_paise::numeric / (plan_snapshot->>'termMonths')::int) END), 0)::bigint AS mrr
         FROM subscriptions WHERE current`,
      );
      // Companies on the 032 subscription fields without a billing plan count by their own expiry.
      const expiredLegacy = await one(`SELECT count(*)::int AS n FROM organizations o WHERE o.subscription_ends_on < $1::date AND NOT EXISTS (SELECT 1 FROM subscriptions x WHERE x.org_id = o.id AND x.current)`, [today]);
      const u = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE last_login_at > now() - interval '30 days')::int AS active FROM users WHERE is_active`);
      const pay = await one(
        `SELECT COALESCE(sum(CASE WHEN kind IN ('PAYMENT', 'CREDIT') THEN amount_paise WHEN kind IN ('REFUND', 'REFUND_CREDIT') THEN -amount_paise ELSE 0 END), 0)::bigint AS all_time,
                COALESCE(sum(CASE WHEN occurred_at >= $1::date THEN CASE WHEN kind IN ('PAYMENT', 'CREDIT') THEN amount_paise WHEN kind IN ('REFUND', 'REFUND_CREDIT') THEN -amount_paise ELSE 0 END ELSE 0 END), 0)::bigint AS month,
                count(*) FILTER (WHERE kind = 'PAYMENT_FAILED' AND occurred_at > now() - interval '30 days')::int AS failed
         FROM billing_ledger_entries`,
        [monthStart],
      );
      const inv = await one(
        `SELECT count(*)::int AS n, COALESCE(sum(total_paise - paid_paise - credited_paise), 0)::bigint AS amount,
                count(*) FILTER (WHERE due_date < $1::date)::int AS overdue_n, COALESCE(sum(total_paise - paid_paise - credited_paise) FILTER (WHERE due_date < $1::date), 0)::bigint AS overdue_amount,
                count(DISTINCT org_id) FILTER (WHERE due_date < $1::date)::int AS overdue_companies
         FROM invoices WHERE kind = 'TAX_INVOICE' AND status IN ('ISSUED', 'PARTIALLY_PAID')`,
        [today],
      );
      const renewals = await q(
        `SELECT s.org_id, o.name, s.ends_on, s.plan_snapshot->>'name' AS plan_name, s.auto_renew FROM subscriptions s JOIN organizations o ON o.id = s.org_id
         WHERE s.current AND s.status NOT IN ('CANCELLED') AND s.ends_on BETWEEN $1::date AND $2::date ORDER BY s.ends_on LIMIT 100`,
        [today, addDays(today, 30)],
      );
      const mrr = Number(s!.mrr);
      return {
        companies: { total: c!.total, active: c!.active, trial: c!.trial, suspended: c!.suspended, readOnly: c!.read_only, withPlan: c!.with_plan },
        subscriptions: { active: s!.active, trial: s!.trial, pastDue: s!.past_due, suspended: s!.suspended, expired: s!.expired + expiredLegacy!.n, cancelled: s!.cancelled },
        users: { total: u!.total, active30d: u!.active },
        mrrPaise: mrr,
        arrPaise: mrr * 12,
        paymentsReceived: { thisMonthPaise: Number(pay!.month), allTimePaise: Number(pay!.all_time) },
        outstanding: { invoices: inv!.n, amountPaise: Number(inv!.amount) },
        overdue: { invoices: inv!.overdue_n, amountPaise: Number(inv!.overdue_amount), companies: inv!.overdue_companies },
        upcomingRenewals: renewals.map((r) => ({ orgId: r.org_id, name: r.name, endsOn: r.ends_on, planName: r.plan_name, autoRenew: r.auto_renew })),
        failedPayments30d: pay!.failed,
        generatedAt: new Date().toISOString(),
      };
    },
  }),

  // ── Plans ──
  route({
    method: 'get',
    path: '/plans',
    summary: 'Billing plans (prices are configured here; none are built in)',
    access: 'platform',
    query: z.object({ active: z.enum(['true', 'false']).optional() }),
    handler: async ({ query }) =>
      (await q(`SELECT p.*, (SELECT count(*)::int FROM subscriptions s WHERE s.plan_id = p.id AND s.current) AS subscriptions FROM billing_plans p WHERE ($1::boolean IS NULL OR p.is_active = $1) ORDER BY p.sort_order, p.name`, [query.active === undefined ? null : query.active === 'true'])).map(presentPlan),
  }),
  route({
    method: 'post',
    path: '/plans',
    summary: 'Create a plan',
    access: 'platform',
    body: planBody,
    handler: async ({ body, platform, req, res }) => {
      const v = planValues(body);
      const p = await tx(async (db) => {
        const cols = Object.keys(PLAN_COLS).filter((k) => v[k] !== undefined);
        const row = await one(
          `INSERT INTO billing_plans (code, ${cols.map((k) => PLAN_COLS[k]).join(', ')}, created_by, updated_by) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2}, $${cols.length + 2}) RETURNING id`,
          [body.code, ...cols.map((k) => (k === 'features' && v[k] ? JSON.stringify(v[k]) : v[k])), platform.id],
          db,
        ).catch((e) => Promise.reject(planError(e)));
        const plan = await loadPlanRow(row!.id, db);
        await platformAudit({ adminId: platform.id, action: 'platform.billing.plan.create', targetType: 'billing_plan', targetId: plan.id, after: plan, req }, db);
        return plan;
      });
      res.status(201);
      return p;
    },
  }),
  route({
    method: 'get',
    path: '/plans/:id',
    summary: 'One plan',
    access: 'platform',
    params: idParams,
    handler: ({ params }) => loadPlanRow(params.id),
  }),
  route({
    method: 'patch',
    path: '/plans/:id',
    summary: 'Change a plan (companies already on it keep the terms they agreed; SAC and GST rate apply to invoices issued from now on)',
    access: 'platform',
    params: idParams,
    body: planBody.omit({ code: true }).partial(),
    handler: async ({ params, body, platform, req }) =>
      tx(async (db) => {
        const before = await loadPlanRow(params.id, db);
        const v = planValues({ ...body, billingType: body.billingType, termMonths: body.termMonths ?? before.termMonths });
        if (!body.billingType) delete v.billingType;
        if (body.termMonths === undefined) delete v.termMonths;
        const cols = Object.keys(PLAN_COLS).filter((k) => v[k] !== undefined);
        if (cols.length) {
          await q(
            `UPDATE billing_plans SET ${cols.map((k, i) => `${PLAN_COLS[k]} = $${i + 2}`).join(', ')}, updated_by = $${cols.length + 2}, updated_at = now() WHERE id = $1`,
            [params.id, ...cols.map((k) => (k === 'features' && v[k] ? JSON.stringify(v[k]) : v[k])), platform.id],
            db,
          ).catch((e) => Promise.reject(planError(e)));
        }
        const after = await loadPlanRow(params.id, db);
        await platformAudit({ adminId: platform.id, action: 'platform.billing.plan.update', targetType: 'billing_plan', targetId: params.id, before, after, req }, db);
        return after;
      }),
  }),

  // ── Companies ──
  route({
    method: 'get',
    path: '/companies',
    summary: 'Companies with their billing: plan, status, commitment, paid, remaining, outstanding, overdue, next due',
    access: 'platform',
    query: z.object({
      search: z.string().trim().max(100).optional(),
      state: z.enum(['ok', 'due', 'overdue', 'read_only', 'no_plan']).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: async ({ query }) => {
      const rows = await q(
        `SELECT o.id, o.name, o.status, o.billing_due_paise, o.billing_next_due_on, o.billing_past_due_since, o.billing_read_only, p.billing_email,
                s.id AS sub_id, s.plan_id, s.plan_snapshot, s.status AS sub_status, s.starts_on, s.ends_on, s.commitment_paise,
                (SELECT COALESCE(sum(si.paid_paise), 0)::bigint FROM subscription_instalments si WHERE si.subscription_id = s.id) AS paid,
                (SELECT COALESCE(sum(si.credited_paise + CASE WHEN si.status IN ('WAIVED', 'CANCELLED') THEN si.amount_paise - si.paid_paise - si.credited_paise ELSE 0 END), 0)::bigint FROM subscription_instalments si WHERE si.subscription_id = s.id) AS settled_other,
                (SELECT COALESCE(sum(i.total_paise - i.paid_paise - i.credited_paise), 0)::bigint FROM invoices i WHERE i.org_id = o.id AND i.kind = 'TAX_INVOICE' AND i.status IN ('ISSUED', 'PARTIALLY_PAID') AND i.due_date < $2::date) AS overdue
         FROM organizations o LEFT JOIN subscriptions s ON s.org_id = o.id AND s.current LEFT JOIN company_billing_profiles p ON p.org_id = o.id
         WHERE ($1::text IS NULL OR o.name ILIKE '%' || $1 || '%' OR p.billing_email ILIKE '%' || $1 || '%')
         ORDER BY o.billing_read_only DESC, o.billing_past_due_since NULLS LAST, o.name, o.id`,
        [query.search || null, billingToday()],
      );
      const all = rows
        .map((r) => ({
          id: r.id,
          name: r.name,
          status: r.status,
          plan: r.sub_id ? { id: r.plan_id, name: r.plan_snapshot?.name, code: r.plan_snapshot?.code } : null,
          subscriptionStatus: r.sub_status ?? null,
          startsOn: r.starts_on ?? null,
          endsOn: r.ends_on ?? null,
          commitmentPaise: Number(r.commitment_paise ?? 0),
          amountPaidPaise: Number(r.paid),
          remainingPaise: Math.max(0, Number(r.commitment_paise ?? 0) - Number(r.paid) - Number(r.settled_other)),
          outstandingPaise: Number(r.billing_due_paise),
          overduePaise: Number(r.overdue),
          nextDueOn: r.billing_next_due_on,
          pastDueSince: r.billing_past_due_since,
          readOnly: r.billing_read_only,
          billingEmail: r.billing_email ?? null,
        }))
        .filter((c) => {
          switch (query.state) {
            case 'no_plan': return !c.plan;
            case 'read_only': return c.readOnly;
            case 'overdue': return c.overduePaise > 0;
            case 'due': return c.outstandingPaise > 0;
            case 'ok': return !!c.plan && c.outstandingPaise === 0;
            default: return true;
          }
        });
      return { total: all.length, companies: all.slice(query.offset, query.offset + query.limit) };
    },
  }),
  route({
    method: 'get',
    path: '/companies/:id',
    summary: 'One company’s billing: profile, subscription and figures, schedule, invoices, receipts, payments, pending, reminders',
    access: 'platform',
    params: idParams,
    handler: ({ params }) => tx((db) => companyBilling(db, params.id)),
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscriptions',
    summary: 'Assign a plan to a company: start date, frequency, discount (with reason), grace days, custom schedule',
    access: 'platform',
    params: idParams,
    body: z
      .object({
        planId: z.guid(),
        startsOn: isoDate,
        billingFrequency: z.enum(FREQUENCIES).optional(),
        discountPaise: z.number().int().min(0).max(1e12).optional(),
        discountReason: z.string().trim().max(500).optional(),
        graceDays: z.number().int().min(0).max(90).nullable().optional(),
        customSchedule: z.array(z.object({ dueOn: isoDate, amountPaise: z.number().int().min(1).max(1e12) }).strict()).max(120).optional(),
        applyPlanEntitlements: z.boolean().optional(),
        replaceCurrent: z.boolean().optional(),
        reason: z.string().trim().max(500).optional(),
      })
      .strict(),
    handler: async ({ params, body, platform, req, res }) => {
      const out = await change(params.id, platform, req, record, 'platform.billing.subscription.assign', async (db) => {
        const r = await assignSubscription(db, params.id, body, platform.id);
        return {
          before: r.replaced ? { subscriptionId: r.replaced.id, plan: r.replaced.plan_snapshot?.code } : null,
          after: { subscriptionId: r.subscription.id, plan: r.plan.code, startsOn: r.subscription.starts_on, endsOn: r.subscription.ends_on, frequency: r.subscription.billing_frequency, commitmentPaise: Number(r.subscription.commitment_paise), discountPaise: Number(r.subscription.discount_paise), discountReason: r.subscription.discount_reason, graceDays: r.subscription.grace_days },
          reason: body.reason ?? (Number(r.subscription.discount_paise) > 0 ? `Discount: ${body.discountReason}` : null),
          mail: subMail(params.id, 'subscription_activated', r.subscription.id, `Your TimeSync ${r.plan.name} subscription`, [`Your ${r.plan.name} subscription runs from ${r.subscription.starts_on} to ${r.subscription.ends_on}.`, Number(r.subscription.commitment_paise) > 0 ? `Total value ${rupees(Number(r.subscription.commitment_paise))} (excluding GST where it applies).` : 'There is no charge.']),
        };
      });
      res.status(201);
      return out;
    },
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscription/extend',
    summary: 'Extend the current term without charge (days or a new end date)',
    access: 'platform',
    params: idParams,
    body: z.object({ days: z.number().int().min(1).max(3660).optional(), endsOn: isoDate.optional(), reason }).strict().refine((b) => !!b.days !== !!b.endsOn, { message: 'Give either days or endsOn.' }),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.subscription.extend', async (db) => {
        const r = await extendSubscription(db, params.id, body);
        return { before: { endsOn: r.before.ends_on }, after: { endsOn: r.endsOn }, reason: body.reason };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscription/renew',
    summary:
      'Renew: the next term starts the day after the current one ends (or today); optionally on another plan. A lapsed subscription (ended, suspended, read-only for non-payment) stays view only until the first renewal invoice is paid, unless `reactivateNow` (reason required)',
    access: 'platform',
    params: idParams,
    body: z
      .object({
        planId: z.guid().optional(),
        startsOn: isoDate.optional(),
        discountPaise: z.number().int().min(0).max(1e12).optional(),
        discountReason: z.string().trim().max(500).optional(),
        reason: z.string().trim().max(500).optional(),
        reactivateNow: z.boolean().optional(),
      })
      .strict()
      .refine((b) => !b.reactivateNow || (b.reason?.length ?? 0) >= 3, { message: 'Give the reason for reactivating before payment.', path: ['reason'] }),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, body.reactivateNow ? 'platform.billing.subscription.renew_reactivate_now' : 'platform.billing.subscription.renew', async (db, today) => {
        const r = await renewSubscription(db, params.id, body, platform.id, today);
        return {
          before: { subscriptionId: r.previous.id, endsOn: r.previous.ends_on, status: r.previous.status },
          after: {
            subscriptionId: r.subscription.id,
            plan: r.plan.code,
            startsOn: r.subscription.starts_on,
            endsOn: r.subscription.ends_on,
            commitmentPaise: Number(r.subscription.commitment_paise),
            discountPaise: Number(r.subscription.discount_paise),
            lapsed: r.lapsed,
            awaitingPayment: r.awaitingPayment,
            reactivatedBeforePayment: r.lapsed && !r.awaitingPayment,
          },
          reason: body.reason ?? null,
          mail: subMail(params.id, 'subscription_renewed', r.subscription.id, `Your TimeSync subscription is renewed`, [`Renewed: ${r.plan.name}, ${r.subscription.starts_on} to ${r.subscription.ends_on}.`]),
        };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscription/suspend',
    summary: 'Suspend the subscription: the company becomes read-only (sign-in, reading and export continue; nothing is deleted)',
    access: 'platform',
    params: idParams,
    body: z.object({ reason }).strict(),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.subscription.suspend', async (db) => {
        const before = await suspendSubscription(db, params.id, body.reason);
        return { before: { status: before.status }, after: { status: 'SUSPENDED' }, reason: body.reason };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscription/reactivate',
    summary: 'Reactivate a suspended subscription',
    access: 'platform',
    params: idParams,
    body: z.object({ reason }).strict(),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.subscription.reactivate', async (db) => {
        await reactivateSubscription(db, params.id);
        return { before: { status: 'SUSPENDED' }, reason: body.reason };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/subscription/cancel',
    summary: 'Cancel the subscription from a last day (default: the end of the term); later un-invoiced instalments are cancelled',
    access: 'platform',
    params: idParams,
    body: z.object({ reason, endsOn: isoDate.optional() }).strict(),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.subscription.cancel', async (db) => {
        const r = await cancelSubscription(db, params.id, body);
        return { before: { status: r.before.status, endsOn: r.before.ends_on }, after: { status: 'CANCELLED', endsOn: r.endsOn, cancelledInstalments: r.cancelledInstalments }, reason: body.reason };
      }),
  }),
  route({
    method: 'put',
    path: '/companies/:id/billing-profile',
    summary: 'Set a company’s billing contact (buyer details on future invoices)',
    access: 'platform',
    params: idParams,
    body: profileBody,
    handler: async ({ params, body, platform, req }) =>
      tx(async (db) => {
        if (!(await one('SELECT 1 FROM organizations WHERE id = $1', [params.id], db))) throw notFound('Company');
        const { before, after } = await saveProfile(db, params.id, body, { platformId: platform.id });
        await record(platform, req, { action: 'platform.billing.profile.update', orgId: params.id, targetType: 'company_billing_profile', before, after }, db);
        return after;
      }),
  }),
  route({
    method: 'patch',
    path: '/companies/:id/instalments/:instalmentId',
    summary: 'Move an instalment’s due date (only before it is invoiced)',
    access: 'platform',
    params: companyParams,
    body: z.object({ dueOn: isoDate, reason }).strict(),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.instalment.reschedule', async (db) => {
        const i = await one(`SELECT si.*, s.starts_on, s.ends_on FROM subscription_instalments si JOIN subscriptions s ON s.id = si.subscription_id WHERE si.id = $1 AND si.org_id = $2 FOR UPDATE OF si`, [params.instalmentId, params.id], db);
        if (!i) throw notFound('Instalment');
        if (i.invoice_id) throw conflict('ALREADY_INVOICED', 'This instalment is invoiced. Void the invoice first.');
        if (i.status !== 'SCHEDULED') throw conflict('NOT_SCHEDULED', 'Only a scheduled instalment can be moved.');
        if (body.dueOn < i.starts_on || body.dueOn > i.ends_on) throw badRequest('BAD_DATES', 'The due date must fall within the subscription term.');
        await q(`UPDATE subscription_instalments SET due_on = $2, updated_at = now() WHERE id = $1`, [i.id, body.dueOn], db);
        return { before: { instalmentId: i.id, dueOn: i.due_on }, after: { dueOn: body.dueOn }, reason: body.reason };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/instalments/:instalmentId/waive',
    summary: 'Waive an instalment not yet invoiced (audited)',
    access: 'platform',
    params: companyParams,
    body: z.object({ reason }).strict(),
    handler: ({ params, body, platform, req }) =>
      change(params.id, platform, req, record, 'platform.billing.instalment.waive', async (db) => {
        const i = await one(`SELECT * FROM subscription_instalments WHERE id = $1 AND org_id = $2 FOR UPDATE`, [params.instalmentId, params.id], db);
        if (!i) throw notFound('Instalment');
        if (i.invoice_id) throw conflict('ALREADY_INVOICED', 'This instalment is invoiced. Void the invoice (credit note) instead.');
        if (i.status !== 'SCHEDULED') throw conflict('NOT_SCHEDULED', 'Only a scheduled instalment can be waived.');
        await q(`UPDATE subscription_instalments SET status = 'WAIVED', waived_reason = $2, updated_at = now() WHERE id = $1`, [i.id, body.reason], db);
        await q(`INSERT INTO billing_ledger_entries (org_id, kind, amount_paise, reason, created_by_platform) VALUES ($1,'ADJUSTMENT',0,$2,$3)`, [params.id, `Instalment ${i.seq} waived (${rupees(Number(i.amount_paise))}): ${body.reason}`, platform.id], db);
        return { before: { instalmentId: i.id, status: i.status, amountPaise: Number(i.amount_paise) }, after: { status: 'WAIVED' }, reason: body.reason };
      }),
  }),
  route({
    method: 'post',
    path: '/companies/:id/instalments/:instalmentId/invoice',
    summary: 'Issue an instalment’s invoice now',
    access: 'platform',
    params: companyParams,
    handler: async ({ params, platform, req }) => {
      const id = await tx(async (db) => {
        await assertSystem(db);
        await billingLock(db, params.id);
        const i = await one(`SELECT id FROM subscription_instalments WHERE id = $1 AND org_id = $2`, [params.instalmentId, params.id], db);
        if (!i) throw notFound('Instalment');
        const today = billingToday();
        const { invoice, created } = await issueAndNotify(db, i.id, today, platform.id);
        if (created) await record(platform, req, { action: 'platform.billing.invoice.issue', orgId: params.id, targetType: 'invoice', targetId: invoice.id, after: { number: invoice.number, totalPaise: Number(invoice.total_paise) } }, db);
        await afterStandingChange(db, await syncStanding(db, params.id, today));
        return invoice.id as string;
      });
      return presentInvoice(await loadInvoice(id, getPool()), billingToday());
    },
  }),
  route({
    method: 'post',
    path: '/companies/:id/invoices/:invoiceId/void',
    summary: 'Void an unpaid invoice with a credit note for its full value; optionally re-issue the instalment later',
    access: 'platform',
    params: invoiceParams,
    body: z.object({ reason, reissue: z.boolean().default(false) }).strict(),
    handler: async ({ params, body, platform, req }) => {
      const ids = await tx(async (db) => {
        await assertSystem(db);
        await billingLock(db, params.id);
        const inv = await one(`SELECT * FROM invoices WHERE id = $1 AND org_id = $2 FOR UPDATE`, [params.invoiceId, params.id], db);
        if (!inv) throw notFound('Invoice');
        if (inv.kind !== 'TAX_INVOICE') throw conflict('NOT_A_TAX_INVOICE', 'Only an invoice can be voided.');
        if (inv.status === 'VOID') throw conflict('NO_CHANGE', 'This invoice is already void.');
        if (Number(inv.paid_paise) > 0 || Number(inv.credited_paise) > 0) throw conflict('INVOICE_PAID', 'A paid or credited invoice is not voided: refund the payment (credit note) instead.');
        const today = billingToday();
        const cn = await issueCreditNote(db, inv, Number(inv.total_paise), `Invoice cancelled: ${body.reason}`, today, platform.id);
        await q(`UPDATE invoices SET status = 'VOID', void_reason = $2, voided_at = now(), voided_by = $3, updated_at = now() WHERE id = $1`, [inv.id, body.reason, platform.id], db);
        if (inv.instalment_id) {
          await q(
            body.reissue
              ? `UPDATE subscription_instalments SET invoice_id = NULL, status = 'SCHEDULED', paid_paise = 0, credited_paise = 0, updated_at = now() WHERE id = $1`
              : `UPDATE subscription_instalments SET status = 'CANCELLED', waived_reason = $2, updated_at = now() WHERE id = $1`,
            body.reissue ? [inv.instalment_id] : [inv.instalment_id, `Invoice ${inv.number} voided: ${body.reason}`],
            db,
          );
          await q(`DELETE FROM billing_reminders WHERE instalment_id = $1`, [inv.instalment_id], db).catch(() => undefined);
        }
        await record(platform, req, { action: 'platform.billing.invoice.void', orgId: params.id, targetType: 'invoice', targetId: inv.id, before: { number: inv.number, status: inv.status, totalPaise: Number(inv.total_paise) }, after: { status: 'VOID', creditNote: cn.number, reissue: body.reissue }, reason: body.reason }, db);
        await processCompany(db, params.id, today);
        return { invoiceId: inv.id as string, creditNoteId: cn.id as string };
      });
      const pool = getPool();
      const today = billingToday();
      return { invoice: presentInvoice(await loadInvoice(ids.invoiceId, pool), today), creditNote: presentInvoice(await loadInvoice(ids.creditNoteId, pool), today) };
    },
  }),
  route({
    method: 'post',
    path: '/companies/:id/sync',
    summary: 'Recompute a company’s billing standing now (normally automatic)',
    access: 'platform',
    params: idParams,
    handler: async ({ params, platform, req }) => {
      await tx(async (db) => {
        await assertSystem(db);
        if (!(await one('SELECT 1 FROM organizations WHERE id = $1', [params.id], db))) throw notFound('Company');
        await processCompany(db, params.id, billingToday());
        await platformAudit({ adminId: platform.id, action: 'platform.billing.sync', orgId: params.id, targetType: 'organization', targetId: params.id, req }, db);
      });
      return tx((db) => companyBilling(db, params.id));
    },
  }),

  // ── Invoices and documents ──
  route({
    method: 'get',
    path: '/invoices',
    summary: 'Outstanding or overdue invoices across companies (JSON, CSV, Excel or PDF)',
    access: 'platform',
    raw: true,
    query: z.object({ status: z.enum(['outstanding', 'overdue', 'all']).default('outstanding'), format: exportFormat }),
    handler: async ({ query, res, platform, req }) => {
      const today = billingToday();
      const rows = await q(
        `SELECT i.*, o.name AS company FROM invoices i JOIN organizations o ON o.id = i.org_id
         WHERE i.kind = 'TAX_INVOICE' AND ($1 = 'all' OR (i.status IN ('ISSUED', 'PARTIALLY_PAID') AND ($1 = 'outstanding' OR i.due_date < $2::date)))
         ORDER BY i.due_date NULLS LAST, i.number LIMIT 10000`,
        [query.status, today],
      );
      const items = rows.map((r) => ({ ...presentInvoice(r, today), company: r.company, orgId: r.org_id, daysOverdue: r.due_date && r.due_date < today ? Math.round((Date.parse(today) - Date.parse(r.due_date)) / 864e5) : 0 }));
      if (query.format === 'json') return void res.json({ items });
      const columns = [
        { key: 'company', header: 'Company' }, { key: 'number', header: 'Invoice' }, { key: 'issueDate', header: 'Issue date' }, { key: 'dueDate', header: 'Due date' },
        { key: 'total', header: 'Total (₹)', type: 'currency' as const }, { key: 'paid', header: 'Paid (₹)', type: 'currency' as const }, { key: 'outstanding', header: 'Outstanding (₹)', type: 'currency' as const },
        { key: 'daysOverdue', header: 'Days overdue', type: 'number' as const }, { key: 'status', header: 'Status' },
      ];
      const data = items.map((i) => ({ ...i, total: i.totalPaise / 100, paid: i.paidPaise / 100, outstanding: i.outstandingPaise / 100 }));
      const title = query.status === 'overdue' ? 'Overdue invoices' : query.status === 'all' ? 'All invoices' : 'Outstanding invoices';
      const recordIt = (n: number) => platformAudit({ adminId: platform.id, action: 'platform.billing.report.export', targetType: 'invoices', after: { status: query.status, format: query.format, rows: n }, req });
      if (query.format === 'csv') {
        csvHeaders(res, `invoices-${query.status}-${today}.csv`);
        return void (await streamCsv(res, columns.map((c) => c.header), [async () => data.map((d: any) => columns.map((c) => d[c.key]))], recordIt));
      }
      await sendReport(res, { format: query.format, filename: `invoices-${query.status}-${today}`, title, company: 'TimeSync platform', lines: [`As of ${today}`], sections: [{ title, columns, rows: data, totals: { company: 'Total', total: data.reduce((n, d) => n + d.total, 0), paid: data.reduce((n, d) => n + d.paid, 0), outstanding: data.reduce((n, d) => n + d.outstanding, 0) } }], record: recordIt });
    },
  }),
  route({
    method: 'get',
    path: '/invoices/:id/pdf',
    summary: 'An invoice or credit note as PDF',
    access: 'platform',
    raw: true,
    params: idParams,
    handler: async ({ params, res }) => sendPdf(res, await invoiceFile(getPool(), params.id, billingToday())),
  }),
  route({
    method: 'get',
    path: '/receipts/:id/pdf',
    summary: 'A payment receipt as PDF',
    access: 'platform',
    raw: true,
    params: idParams,
    handler: async ({ params, res }) => sendPdf(res, await receiptFile(getPool(), params.id, billingToday())),
  }),

  // ── Settings ──
  route({ method: 'get', path: '/settings', summary: 'Seller profile, reminder offsets and invoice numbering', access: 'platform', handler: settingsView }),
  route({
    method: 'put',
    path: '/settings/seller',
    summary: 'The seller profile printed on invoices (our legal name, address, GSTIN, state, PAN, payment instructions, support)',
    access: 'platform',
    body: sellerBody,
    handler: async ({ body, platform, req }) => {
      if (body.gstin) {
        const p = gstinProblem(body.gstin, body.stateCode);
        if (p) throw badRequest('INVALID_GSTIN', p);
        if (body.pan && body.gstin.slice(2, 12) !== body.pan) throw badRequest('INVALID_GSTIN', 'The PAN inside the GSTIN does not match the PAN given.');
      }
      if (body.stateCode && !stateName(body.stateCode)) throw badRequest('UNKNOWN_STATE', 'Unknown GST state code.');
      if (body.gstin && !body.stateCode) throw badRequest('STATE_REQUIRED', 'Give the state code with the GSTIN.');
      const before = await getSeller();
      await tx(async (db) => {
        await saveSetting('billing', { ...EMPTY_SELLER, ...body }, platform.id, db);
        await platformAudit({ adminId: platform.id, action: 'platform.billing.settings.seller', targetType: 'platform_settings', targetId: 'billing', before, after: body, req }, db);
      });
      return settingsView();
    },
  }),
  route({
    method: 'put',
    path: '/settings/reminders',
    summary: 'Reminder offsets in days from the due date (negative: before)',
    access: 'platform',
    body: z.object({ enabled: z.boolean(), offsets: z.array(z.number().int().min(-60).max(60)).max(20), notifyPlatformAdmins: z.boolean() }).strict(),
    handler: async ({ body, platform, req }) => {
      const before = await getReminderSettings();
      const value = { ...body, offsets: [...new Set(body.offsets)].sort((a, b) => a - b) };
      await tx(async (db) => {
        await saveSetting('billing_reminders', value, platform.id, db);
        await platformAudit({ adminId: platform.id, action: 'platform.billing.settings.reminders', targetType: 'platform_settings', targetId: 'billing_reminders', before, after: value, req }, db);
      });
      return settingsView();
    },
  }),
  route({
    method: 'put',
    path: '/settings/invoicing',
    summary: 'Number prefixes (TS/2627/000001; at most 4 characters) and how many days before the due date invoices are issued',
    access: 'platform',
    body: z.object({ invoicePrefix: z.string().trim().toUpperCase(), creditNotePrefix: z.string().trim().toUpperCase(), receiptPrefix: z.string().trim().toUpperCase(), issueAdvanceDays: z.number().int().min(0).max(30) }).strict(),
    handler: async ({ body, platform, req }) => {
      for (const p of [body.invoicePrefix, body.creditNotePrefix, body.receiptPrefix]) {
        if (!prefixFits(p)) throw badRequest('BAD_PREFIX', `“${p}” does not fit: up to 4 letters, digits or -, so the number stays within 16 characters (rule 46).`);
      }
      if (new Set([body.invoicePrefix, body.creditNotePrefix, body.receiptPrefix]).size !== 3) throw badRequest('BAD_PREFIX', 'Invoices, credit notes and receipts need different prefixes.');
      const before = await getInvoicing();
      await tx(async (db) => {
        await saveSetting('billing_invoicing', body, platform.id, db);
        await platformAudit({ adminId: platform.id, action: 'platform.billing.settings.invoicing', targetType: 'platform_settings', targetId: 'billing_invoicing', before, after: body, req }, db);
      });
      return settingsView();
    },
  }),
  route({
    method: 'post',
    path: '/run',
    summary: 'Run the billing job now (it also runs every hour)',
    access: 'platform',
    handler: async ({ platform, req }) => {
      const result = await runBillingJob();
      await platformAudit({ adminId: platform.id, action: 'platform.billing.run', targetType: 'job', targetId: 'billing', after: result, req });
      return { ok: true, result };
    },
  }),
]);

