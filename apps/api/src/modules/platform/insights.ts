/**
 * The platform console's analytics (docs/platform-dash/BRIEF.md, API contract): revenue, growth, subscription health,
 * payments, the activity timeline and platform health. Every figure is read from stored rows. Anything the database
 * cannot reconstruct for a past date is null, and the answer's `notes` says why; nothing is estimated or invented.
 *
 * Dates are bucketed in India time (Asia/Kolkata), as billing dates are. Money is integer paise.
 */
import { DateTime } from 'luxon';
import { config } from '../../config.js';
import { one, q } from '../../db/pool.js';
import { badRequest } from '../../lib/errors.js';
import { backupHealth } from '../../lib/backups.js';
import { consoleStatus, type ConsoleStatus } from '../../lib/company.js';
import { emailProvider } from '../../lib/email/providers/index.js';
import { MRR_STATUSES_SQL, invoiceOpenSql, ledgerReceivedSql, monthlyValueSql, openInvoiceWhere } from '../billing/metrics.js';
import { JOBS } from '../jobs/sweeper.js';
import { COMPANY_SELECT, present } from './platform.routes.js';

export const ZONE = 'Asia/Kolkata';
export const RANGES = ['7d', '30d', '90d', '6m', '12m'] as const;
export type RangeName = (typeof RANGES)[number];
export type Bucket = 'day' | 'week' | 'month';
export interface Period { range: RangeName | 'custom'; from: string; to: string; bucket: Bucket }

const MAX_DAYS = 3 * 366;
export const todayIst = (now = new Date()) => DateTime.fromJSDate(now, { zone: ZONE }).toISODate()!;
const plusDays = (iso: string, n: number) => DateTime.fromISO(iso, { zone: 'utc' }).plus({ days: n }).toISODate()!;
const daysBetween = (a: string, b: string) => Math.round(DateTime.fromISO(b, { zone: 'utc' }).diff(DateTime.fromISO(a, { zone: 'utc' }), 'days').days);

/** `range` (default 30d) or a custom `from`+`to` (YYYY-MM-DD, at most 3 years, `to` clamped to today). */
export function resolvePeriod(input: { range?: RangeName; from?: string; to?: string }, now = new Date()): Period {
  const today = todayIst(now);
  if (input.from || input.to) {
    if (input.range) throw badRequest('BAD_RANGE', 'Give either range or from and to, not both.');
    if (!input.from || !input.to) throw badRequest('BAD_RANGE', 'A custom range needs both from and to.');
    if (!DateTime.fromISO(input.from).isValid || !DateTime.fromISO(input.to).isValid) throw badRequest('BAD_RANGE', 'Dates must be real dates (YYYY-MM-DD).');
    const to = input.to > today ? today : input.to;
    if (input.from > to) throw badRequest('BAD_RANGE', 'The start date must be on or before the end date (and not in the future).');
    const days = daysBetween(input.from, to) + 1;
    if (days > MAX_DAYS) throw badRequest('BAD_RANGE', 'A custom range can cover at most 3 years.');
    return { range: 'custom', from: input.from, to, bucket: days <= 62 ? 'day' : days <= 200 ? 'week' : 'month' };
  }
  const r = input.range ?? '30d';
  const monthStart = (back: number) => DateTime.fromISO(today, { zone: 'utc' }).startOf('month').minus({ months: back }).toISODate()!;
  switch (r) {
    case '7d': return { range: r, from: plusDays(today, -6), to: today, bucket: 'day' };
    case '30d': return { range: r, from: plusDays(today, -29), to: today, bucket: 'day' };
    case '90d': return { range: r, from: plusDays(today, -89), to: today, bucket: 'week' };
    case '6m': return { range: r, from: monthStart(5), to: today, bucket: 'month' };
    case '12m': return { range: r, from: monthStart(11), to: today, bucket: 'month' };
  }
}

/**
 * Buckets of the period as a CTE `bt(start, last, s_ts, e_ts)`: first and last IST day, and the instants they start
 * and end. Parameters $1 from, $2 to, $3 bucket.
 */
const BUCKETS = `bt AS (
  SELECT GREATEST(gs::date, $1::date) AS start, LEAST((gs + ('1 ' || $3)::interval)::date - 1, $2::date) AS last
  FROM generate_series(date_trunc($3, $1::date::timestamp), $2::date::timestamp, ('1 ' || $3)::interval) gs
), b AS (SELECT start, last, (start::timestamp AT TIME ZONE '${ZONE}') AS s_ts, ((last + 1)::timestamp AT TIME ZONE '${ZONE}') AS e_ts FROM bt)`;
const periodArgs = (p: Period) => [p.from, p.to, p.bucket];
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const head = (p: Period) => ({ range: p.range, from: p.from, to: p.to, bucket: p.bucket, generatedAt: new Date().toISOString() });

// ── Revenue ──
export async function revenue(p: Period) {
  const today = todayIst();
  const first = await one(
    `SELECT least((SELECT min(created_at) FROM subscriptions), (SELECT min(created_at) FROM invoices), (SELECT min(occurred_at) FROM billing_ledger_entries)) AS at`,
  );
  const historyStart: Date | null = first?.at ? new Date(first.at) : null;
  const rows = await q(
    `WITH ${BUCKETS}
     SELECT to_char(b.start, 'YYYY-MM-DD') AS period, to_char(b.last, 'YYYY-MM-DD') AS period_end, b.e_ts,
       (SELECT COALESCE(sum(${ledgerReceivedSql('l')}), 0)::bigint FROM billing_ledger_entries l WHERE l.occurred_at >= b.s_ts AND l.occurred_at < b.e_ts) AS collected,
       (SELECT COALESCE(sum(i.total_paise), 0)::bigint FROM invoices i WHERE i.kind = 'TAX_INVOICE' AND i.issue_date BETWEEN b.start AND b.last) AS invoiced,
       (SELECT COALESCE(sum(${monthlyValueSql('s')}), 0)::bigint FROM subscriptions s
         WHERE s.created_at < b.e_ts AND s.starts_on <= b.last AND s.ends_on >= b.last AND s.status <> 'TRIAL'
           AND (s.cancelled_at IS NULL OR s.cancelled_at >= b.e_ts)) AS mrr_then,
       (SELECT COALESCE(sum(CASE WHEN i.voided_at IS NOT NULL AND i.voided_at < b.e_ts THEN 0 ELSE GREATEST(0, i.total_paise -
            COALESCE((SELECT sum(l.amount_paise) FROM billing_ledger_entries l WHERE l.invoice_id = i.id AND l.kind IN ('PAYMENT', 'CREDIT_APPLIED') AND l.occurred_at < b.e_ts), 0)) END), 0)::bigint
         FROM invoices i WHERE i.kind = 'TAX_INVOICE' AND i.created_at < b.e_ts) AS outstanding
     FROM b ORDER BY b.start`,
    periodArgs(p),
  );
  const mrrNow = Number((await one(`SELECT COALESCE(sum(${monthlyValueSql('s')}), 0)::bigint AS m FROM subscriptions s WHERE s.current AND s.status IN ${MRR_STATUSES_SQL}`))!.m);
  const series = rows.map((r) => {
    const before = !historyStart || new Date(r.e_ts) <= historyStart; // nothing was recorded yet: unknown, not zero
    const current = r.period_end >= today;
    return {
      period: r.period as string,
      periodEnd: r.period_end as string,
      collectedPaise: before ? null : Number(r.collected),
      invoicedPaise: before ? null : Number(r.invoiced),
      mrrPaise: before ? null : current ? mrrNow : Number(r.mrr_then),
      outstandingPaise: before ? null : Number(r.outstanding),
    };
  });
  const sum = (k: 'collectedPaise' | 'invoicedPaise') => series.reduce((t, s) => t + (s[k] ?? 0), 0);
  const last = series[series.length - 1];
  const notes = [
    'Collected: verified payments (and over-payment credit) minus refunds, by the day the money moved (billing ledger).',
    'Invoiced: tax invoices issued in the period at their full value, including any later voided (excluding credit notes).',
    'MRR at a period end: monthly value of subscriptions whose term covered that day (commitment ÷ term months). The latest period uses today’s status (active or past due), as the billing dashboard does; earlier periods cannot see suspensions, which are not dated on the subscription.',
    'Outstanding at a period end: issued tax invoices less what was paid by then.',
  ];
  if (historyStart) notes.push(`Billing records start on ${DateTime.fromJSDate(historyStart, { zone: ZONE }).toISODate()}; periods before that are null (no record), not zero.`);
  else notes.push('There are no billing records yet: every value is null.');
  return {
    ...head(p),
    series,
    totals: { collectedPaise: historyStart ? sum('collectedPaise') : null, invoicedPaise: historyStart ? sum('invoicedPaise') : null, mrrPaise: mrrNow, arrPaise: mrrNow * 12, outstandingPaise: last?.outstandingPaise ?? null },
    hasHistory: !!historyStart && series.some((s) => s.collectedPaise !== null),
    historyStartsAt: historyStart?.toISOString() ?? null,
    notes,
  };
}

// ── Growth ──
export async function growth(p: Period) {
  const today = todayIst();
  const horizon = new Date(Date.now() - (config.refreshTokenTtlDays + 7) * 86_400_000);
  const rows = await q(
    `WITH ${BUCKETS}
     SELECT to_char(b.start, 'YYYY-MM-DD') AS period, to_char(b.last, 'YYYY-MM-DD') AS period_end, b.s_ts, b.e_ts,
       (SELECT count(*)::int FROM organizations o WHERE o.created_at >= b.s_ts AND o.created_at < b.e_ts) AS new_companies,
       (SELECT count(*)::int FROM organizations o WHERE o.created_at < b.e_ts AND NOT COALESCE(
           (SELECT pl.action = 'platform.company.suspend' FROM platform_audit_logs pl WHERE pl.org_id = o.id AND pl.action IN ('platform.company.suspend', 'platform.company.activate') AND pl.created_at < b.e_ts ORDER BY pl.created_at DESC, pl.id DESC LIMIT 1),
           o.status = 'SUSPENDED' AND COALESCE(o.status_changed_at, o.created_at) < b.e_ts
             AND NOT EXISTS (SELECT 1 FROM platform_audit_logs pl WHERE pl.org_id = o.id AND pl.action IN ('platform.company.suspend', 'platform.company.activate')))) AS active_companies,
       (SELECT count(*)::int FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id
         WHERE u.role = 'EMPLOYEE' AND u.created_at < b.e_ts AND CASE WHEN ep.left_on IS NOT NULL THEN ep.left_on >= b.last ELSE u.is_active END) AS employees,
       (SELECT count(DISTINCT rt.user_id)::int FROM refresh_tokens rt WHERE rt.created_at >= b.s_ts AND rt.created_at < b.e_ts) AS active_users
     FROM b ORDER BY b.start`,
    periodArgs(p),
  );
  const supervisorsNow = (await one(
    `SELECT count(*)::int AS n FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.role = 'ADMIN' AND u.is_active AND ap.access IN ('SUPERVISOR', 'MANAGER')`,
  ))!.n as number;
  const series = rows.map((r) => ({
    period: r.period as string,
    periodEnd: r.period_end as string,
    newCompanies: r.new_companies as number,
    activeCompanies: r.active_companies as number,
    employees: r.employees as number,
    supervisors: r.period_end >= today ? supervisorsNow : null,
    activeUsers: new Date(r.s_ts) >= horizon ? (r.active_users as number) : null,
  }));
  return {
    ...head(p),
    series,
    totals: { newCompanies: series.reduce((t, s) => t + s.newCompanies, 0) },
    hasHistory: series.some((s) => s.newCompanies > 0) || (series[0]?.activeCompanies ?? 0) > 0,
    notes: [
      'New companies: companies created in the period.',
      'Active companies: companies that existed and were not suspended at the period end (suspensions and reactivations from the platform audit log).',
      'Employees: employee accounts created by the period end that had not left by then (leaving date recorded on deactivation). An employee reactivated after leaving counts from their creation.',
      'Supervisors (supervisors and managers): their deactivation dates are not recorded, so only the current period has a value; earlier periods are null.',
      `Active users: company accounts that signed in or refreshed a session in the period. Session records are kept about ${config.refreshTokenTtlDays + 7} days, so earlier periods are null.`,
    ],
  };
}

// ── Subscription health ──
export async function allCompanies() {
  return Promise.all((await q(`${COMPANY_SELECT} ORDER BY o.name, o.id`)).map(present));
}

export async function subscriptions() {
  const companies = await allCompanies();
  const counts: Record<ConsoleStatus, number> = { ACTIVE: 0, TRIAL: 0, EXPIRING: 0, GRACE: 0, EXPIRED: 0, SUSPENDED: 0 };
  for (const c of companies) counts[consoleStatus(c)]++;
  const editions = await q(`SELECT e.code, e.name, e.is_active, (SELECT count(*)::int FROM organizations o WHERE o.edition_code = e.code) AS count FROM editions e ORDER BY e.sort_order, e.code`);
  return {
    active: counts.ACTIVE,
    trial: counts.TRIAL,
    endingSoon: counts.EXPIRING,
    grace: counts.GRACE,
    expired: counts.EXPIRED,
    suspended: counts.SUSPENDED,
    total: companies.length,
    byEdition: editions.map((e) => ({ code: e.code, name: e.name, count: e.count, isActive: e.is_active })),
    generatedAt: new Date().toISOString(),
    notes: ['One status per company, most serious first (suspended, expired, grace, ending soon, trial, active): the same rule as the Companies page.'],
  };
}

// ── Payments ──
export async function payments(p: Period) {
  const today = todayIst();
  const dist = await one(
    `SELECT count(*) FILTER (WHERE status IN ('CAPTURED', 'PARTIALLY_REFUNDED'))::int AS ok_n,
            COALESCE(sum(amount_paise - refunded_paise) FILTER (WHERE status IN ('CAPTURED', 'PARTIALLY_REFUNDED')), 0)::bigint AS ok_p,
            count(*) FILTER (WHERE status IN ('CREATED', 'AUTHORIZED'))::int AS pend_n,
            COALESCE(sum(amount_paise) FILTER (WHERE status IN ('CREATED', 'AUTHORIZED')), 0)::bigint AS pend_p,
            count(*) FILTER (WHERE status = 'FAILED')::int AS fail_n,
            COALESCE(sum(amount_paise) FILTER (WHERE status = 'FAILED'), 0)::bigint AS fail_p,
            count(*) FILTER (WHERE refunded_paise > 0)::int AS ref_n,
            COALESCE(sum(refunded_paise), 0)::bigint AS ref_p
     FROM payments WHERE created_at >= ($1::date::timestamp AT TIME ZONE '${ZONE}') AND created_at < (($2::date + 1)::timestamp AT TIME ZONE '${ZONE}')`,
    [p.from, p.to],
  );
  const recent = await q(
    `SELECT p.id, p.org_id, o.name AS org_name, p.amount_paise, p.refunded_paise, p.status, p.method, p.gateway, i.number AS invoice_number, COALESCE(p.verified_at, p.created_at) AS at
     FROM payments p JOIN organizations o ON o.id = p.org_id LEFT JOIN invoices i ON i.id = p.invoice_id ORDER BY p.created_at DESC, p.id DESC LIMIT 10`,
  );
  const inv = await one(
    `SELECT (SELECT count(*)::int FROM invoices i WHERE i.kind = 'TAX_INVOICE' AND i.issue_date BETWEEN $1::date AND $2::date) AS issued,
            (SELECT count(*)::int FROM invoices i WHERE i.kind = 'TAX_INVOICE' AND i.issue_date BETWEEN $1::date AND $2::date AND i.status = 'PAID') AS paid,
            (SELECT count(*)::int FROM invoices i WHERE ${openInvoiceWhere('i')} AND i.due_date < $3::date) AS overdue,
            (SELECT COALESCE(sum(${invoiceOpenSql('i')}) FILTER (WHERE i.due_date < $3::date), 0)::bigint FROM invoices i WHERE ${openInvoiceWhere('i')}) AS overdue_paise,
            (SELECT COALESCE(sum(${invoiceOpenSql('i')}), 0)::bigint FROM invoices i WHERE ${openInvoiceWhere('i')}) AS outstanding`,
    [p.from, p.to, today],
  );
  // Renewals: companies whose term ends in the next 60 days, and those already in grace or expired.
  const subs = new Map((await q(`SELECT org_id, auto_renew, status FROM subscriptions WHERE current`)).map((s) => [s.org_id as string, s]));
  const renewals = (await allCompanies())
    .map((c) => ({ c, status: consoleStatus(c) }))
    .filter(({ c, status }) => c.subscription.endsOn && c.subscription.daysLeft !== null && (status === 'GRACE' || status === 'EXPIRED' || (c.subscription.daysLeft >= 0 && c.subscription.daysLeft <= 60)))
    .sort((a, b) => (a.c.subscription.daysLeft ?? 0) - (b.c.subscription.daysLeft ?? 0) || a.c.name.localeCompare(b.c.name))
    .slice(0, 100)
    .map(({ c, status }) => {
      const bill = c.subscription.billing;
      const sub = subs.get(c.id);
      return {
        orgId: c.id,
        name: c.name,
        edition: c.edition,
        status,
        endsOn: c.subscription.endsOn,
        daysLeft: c.subscription.daysLeft,
        paymentStatus: bill.pastDueSince ? 'OVERDUE' : bill.amountDuePaise > 0 ? 'DUE' : sub ? 'CLEAR' : 'NO_PLAN',
        amountDuePaise: bill.amountDuePaise,
        autoRenew: sub ? !!sub.auto_renew : null,
        href: `/platform/companies/${c.id}?tab=billing`,
      };
    });
  const months = [0, 1, 2].map((k) => DateTime.fromISO(today, { zone: 'utc' }).startOf('month').plus({ months: k }).toISODate()!.slice(0, 7));
  const fc = await q(
    `SELECT to_char(si.due_on, 'YYYY-MM') AS month, count(*)::int AS n, COALESCE(sum(si.amount_paise - si.paid_paise - si.credited_paise), 0)::bigint AS paise
     FROM subscription_instalments si JOIN subscriptions s ON s.id = si.subscription_id
     WHERE si.status IN ('SCHEDULED', 'DUE', 'PARTIALLY_PAID', 'OVERDUE') AND si.due_on >= $1::date AND si.due_on < ($1::date + interval '3 months')
       AND s.status NOT IN ('CANCELLED', 'EXPIRED') GROUP BY 1`,
    [`${months[0]}-01`],
  );
  const byMonth = new Map(fc.map((r) => [r.month as string, r]));
  return {
    ...head(p),
    status: {
      successful: { count: dist!.ok_n, paise: Number(dist!.ok_p) },
      pending: { count: dist!.pend_n, paise: Number(dist!.pend_p) },
      failed: { count: dist!.fail_n, paise: Number(dist!.fail_p) },
      refunded: { count: dist!.ref_n, paise: Number(dist!.ref_p) },
    },
    recent: recent.map((r) => ({
      id: r.id, companyId: r.org_id, company: r.org_name, invoiceNumber: r.invoice_number, amountPaise: Number(r.amount_paise), refundedPaise: Number(r.refunded_paise),
      status: r.status, method: r.method, gateway: r.gateway, at: r.at, href: `/platform/companies/${r.org_id}?tab=billing`,
    })),
    invoices: { issued: inv!.issued, paid: inv!.paid, overdue: inv!.overdue, overduePaise: Number(inv!.overdue_paise), outstandingPaise: Number(inv!.outstanding) },
    renewals,
    forecast: months.map((m) => ({ month: m, instalments: byMonth.get(m)?.n ?? 0, scheduledPaise: Number(byMonth.get(m)?.paise ?? 0) })),
    notes: [
      'Status distribution: payments created in the period. Successful = captured (less any refund); refunded counts every payment with a refund (a partly refunded one is in both).',
      'Invoices issued and paid: tax invoices issued in the period. Overdue and outstanding: as of today, all periods.',
      'Forecast: instalments actually scheduled in each month (excluding GST, less anything already paid). Renewals not yet scheduled are not included.',
    ],
  };
}

// ── Activity timeline ──
export interface Cursor { at: string; id: string }
export const encodeCursor = (c: Cursor) => Buffer.from(`${c.at}|${c.id}`).toString('base64url');
export function decodeCursor(s: string): Cursor {
  const [at, id] = Buffer.from(s, 'base64url').toString('utf8').split('|');
  if (!at || !id || Number.isNaN(Date.parse(at))) throw badRequest('BAD_CURSOR', 'This cursor is not valid.');
  return { at, id };
}

const PLATFORM_KIND: Record<string, string> = {
  'platform.company.create': 'company_created',
  'platform.company.suspend': 'suspended',
  'platform.company.activate': 'reactivated',
  'platform.company.renew': 'renewed',
  'platform.billing.subscription.renew': 'renewed',
  'platform.billing.subscription.renew_reactivate_now': 'renewed',
  'platform.billing.subscription.assign': 'subscription_activated',
  'platform.billing.subscription.suspend': 'suspended',
  'platform.billing.subscription.reactivate': 'reactivated',
  'platform.billing.subscription.cancel': 'cancelled',
};
const COMPANY_KIND: Record<string, string> = { 'organization.signup': 'company_signup', 'billing.subscription.expired': 'expired', 'billing.subscription.auto_renew': 'renewed' };
const words = (action: string) => action.replace(/^platform\./, '').replace(/[._]/g, ' ');

/** Newest first; keyset on (at, id). Sources: platform audit log, company sign-ups / expiry / auto-renewal, payments, refunds, invoices. */
export async function activity(cursor: Cursor | null, limit: number) {
  const ts = `to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const where = cursor ? `WHERE (at < $2::timestamptz OR (at = $2::timestamptz AND id < $3))` : '';
  const sub = (sql: string) => `(SELECT * FROM (${sql}) s ${where} ORDER BY at DESC, id DESC LIMIT $1)`;
  const rows = await q(
    `SELECT x.*, ${ts} AS at_text, o.name AS company_name FROM (
       ${sub(`SELECT 'audit:' || lpad(l.id::text, 19, '0') AS id, l.created_at AS at, 'platform' AS src, l.action, l.org_id, a.full_name AS actor, NULL::text AS status, NULL::bigint AS amount, NULL::text AS ref
              FROM platform_audit_logs l LEFT JOIN platform_admins a ON a.id = l.admin_id WHERE l.action NOT LIKE 'platform.auth.%' OR l.action IN ('platform.auth.locked', 'platform.auth.locked_guessing')`)}
       UNION ALL ${sub(`SELECT 'company:' || lpad(c.id::text, 19, '0') AS id, c.created_at AS at, 'company' AS src, c.action, c.org_id, u.full_name AS actor, NULL::text AS status, NULL::bigint AS amount, NULL::text AS ref
              FROM audit_logs c LEFT JOIN users u ON u.id = c.actor_id WHERE c.action IN ('organization.signup', 'billing.subscription.expired', 'billing.subscription.auto_renew')`)}
       UNION ALL ${sub(`SELECT 'payment:' || p.id AS id, COALESCE(p.verified_at, p.created_at) AS at, 'payment' AS src, p.status AS action, p.org_id, NULL::text AS actor, p.status, p.amount_paise AS amount, i.number AS ref
              FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.status IN ('CAPTURED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED')`)}
       UNION ALL ${sub(`SELECT 'refund:' || r.id AS id, r.updated_at AS at, 'refund' AS src, r.status AS action, r.org_id, a.full_name AS actor, r.status, r.amount_paise AS amount, NULL::text AS ref FROM refunds r LEFT JOIN platform_admins a ON a.id = r.created_by`)}
       UNION ALL ${sub(`SELECT 'invoice:' || i.id AS id, i.created_at AS at, 'invoice' AS src, i.kind AS action, i.org_id, NULL::text AS actor, i.status, i.total_paise AS amount, i.number AS ref FROM invoices i`)}
     ) x LEFT JOIN organizations o ON o.id = x.org_id ORDER BY x.at DESC, x.id DESC LIMIT $1`,
    cursor ? [limit + 1, cursor.at, cursor.id] : [limit + 1],
  );
  const rupee = (p: number | null) => (p === null ? '' : ` ₹${(Number(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const items = rows.slice(0, limit).map((r) => {
    let kind = 'admin_action';
    let title = words(r.action);
    let status: string = 'info';
    if (r.src === 'platform') {
      kind = PLATFORM_KIND[r.action] ?? (r.action.startsWith('platform.auth.') ? 'security' : 'admin_action');
      status = kind === 'suspended' || kind === 'security' ? 'warning' : kind === 'cancelled' ? 'warning' : 'info';
      title = { company_created: 'Company created', suspended: 'Suspended', reactivated: 'Reactivated', renewed: 'Subscription renewed', subscription_activated: 'Plan assigned', cancelled: 'Subscription cancelled', security: 'Sign-in locked' }[kind] ?? title.charAt(0).toUpperCase() + title.slice(1);
    } else if (r.src === 'company') {
      kind = COMPANY_KIND[r.action] ?? 'company_event';
      title = { company_signup: 'Company signed up', expired: 'Subscription expired', renewed: 'Subscription renewed automatically' }[kind] ?? title;
      status = kind === 'expired' ? 'danger' : 'info';
    } else if (r.src === 'payment') {
      kind = r.status === 'FAILED' ? 'payment_failed' : 'payment_received';
      title = `${r.status === 'FAILED' ? 'Payment failed' : r.status === 'CAPTURED' ? 'Payment received' : 'Payment received (refunded since)'}${rupee(r.amount)}${r.ref ? ` · ${r.ref}` : ''}`;
      status = r.status === 'FAILED' ? 'danger' : 'success';
    } else if (r.src === 'refund') {
      kind = 'refund';
      title = `Refund ${r.status.toLowerCase()}${rupee(r.amount)}`;
      status = r.status === 'FAILED' ? 'danger' : r.status === 'PENDING' ? 'pending' : 'info';
    } else if (r.src === 'invoice') {
      kind = r.action === 'CREDIT_NOTE' ? 'credit_note' : 'invoice_issued';
      title = `${r.action === 'CREDIT_NOTE' ? 'Credit note' : 'Invoice'} ${r.ref}${rupee(r.amount)}`;
      status = r.status === 'PAID' ? 'success' : r.status === 'VOID' ? 'muted' : 'info';
    }
    return { id: r.id as string, at: r.at_text as string, kind, title, companyId: r.org_id ?? null, companyName: r.company_name ?? null, actor: r.actor ?? null, status, action: r.action };
  });
  const lastItem = items[items.length - 1];
  return { items, nextCursor: rows.length > limit && lastItem ? encodeCursor({ at: lastItem.at, id: lastItem.id }) : null, generatedAt: new Date().toISOString() };
}

// ── Health ──
export async function health() {
  const now = new Date();
  const notes: string[] = [];
  let database: { ok: boolean; latencyMs: number | null; error?: string };
  try {
    const t = process.hrtime.bigint();
    await one('SELECT 1 AS ok');
    database = { ok: true, latencyMs: Math.round(Number(process.hrtime.bigint() - t) / 1e5) / 10 };
  } catch (err) {
    database = { ok: false, latencyMs: null, error: 'The database did not answer.' };
  }
  const graceMs = Math.max(120_000, config.sweeperIntervalMs * 4);
  let jobs: Array<{ name: string; lastRunAt: string | null; lastOkAt: string | null; lastStatus: string | null; consecutiveFailures: number | null; overdue: boolean | null; lastError: string | null }> = [];
  let email: { provider: string; configured: boolean; sendsMail: boolean; lastSentAt: string | null; failures24h: number | null; queued: number | null } = { provider: emailProvider().name, configured: false, sendsMail: false, lastSentAt: null, failures24h: null, queued: null };
  const provider = emailProvider().name;
  email.configured = provider !== 'none' && !(provider === 'outbox' && config.isProduction);
  email.sendsMail = provider !== 'none' && provider !== 'outbox';
  if (database.ok) {
    const state = new Map((await q(`SELECT js.*, (SELECT r.status FROM job_runs r WHERE r.job = js.job ORDER BY r.started_at DESC LIMIT 1) AS last_run_status FROM job_state js`)).map((r) => [r.job as string, r]));
    jobs = JOBS.map((j) => {
      const s = state.get(j.name);
      if (!s) return { name: j.name, lastRunAt: null, lastOkAt: null, lastStatus: null, consecutiveFailures: null, overdue: null, lastError: null };
      return {
        name: j.name,
        lastRunAt: s.last_started_at,
        lastOkAt: s.last_ok_at,
        lastStatus: s.running_since ? 'RUNNING' : (s.last_run_status ?? (s.consecutive_failures > 0 ? 'FAILED' : s.last_ok_at ? 'OK' : null)),
        consecutiveFailures: s.consecutive_failures,
        overdue: now.getTime() - new Date(s.next_run_at).getTime() > graceMs,
        lastError: s.consecutive_failures > 0 ? String(s.last_error ?? '').slice(0, 200) || null : null,
      };
    });
    const e = await one(
      `SELECT (SELECT max(sent_at) FROM email_messages) AS last_sent,
              (SELECT count(*)::int FROM email_messages WHERE status IN ('FAILED', 'BOUNCED', 'COMPLAINED') AND updated_at > now() - interval '24 hours') AS failures,
              (SELECT count(*)::int FROM email_messages WHERE status IN ('QUEUED', 'SENDING')) AS queued`,
    );
    email = { ...email, lastSentAt: e!.last_sent, failures24h: e!.failures, queued: e!.queued };
    if (!jobs.some((j) => j.lastRunAt)) notes.push('No background job has run yet.');
  } else notes.push('The database did not answer, so jobs and e-mail could not be checked.');
  if (provider === 'outbox') notes.push('E-mail uses the development outbox: nothing is actually sent.');
  const g = config.payments.gateway;
  const payments = {
    gateway: g === 'mock' ? 'MOCK' : g === 'razorpay' ? 'RAZORPAY' : null,
    mode: g === 'mock' ? 'mock' : g === 'razorpay' ? (config.payments.razorpayKeyId.startsWith('rzp_live_') ? 'live' : config.payments.razorpayKeyId ? 'test' : 'unconfigured') : 'off',
  };
  let backup: { lastAt: string; ageHours: number; name: string; result: string | null; monitored: boolean; maxAgeHours: number | null } | null = null;
  try {
    const monitored = config.backups.maxAgeHours > 0;
    const b = await backupHealth(config.backups.dir, monitored ? config.backups.maxAgeHours : 1e9, now);
    if (b.lastGood) backup = { lastAt: b.lastGood.at, ageHours: b.lastGood.ageHours, name: b.lastGood.name, result: b.lastGood.result, monitored, maxAgeHours: monitored ? config.backups.maxAgeHours : null };
    else notes.push(b.total ? `None of the ${b.total} backups in the backup folder is proven.` : 'No backup has been found in the backup folder.');
    if (!monitored) notes.push('Backup age is not monitored on this server (BACKUP_MAX_AGE_HOURS is 0).');
  } catch {
    notes.push('The backup folder could not be read.');
  }
  const jobProblem = jobs.some((j) => j.overdue || (j.consecutiveFailures ?? 0) > 0);
  const jobsUnknown = !jobs.length || jobs.some((j) => j.overdue === null);
  // Green only when every check ran and passed: mail that is held or only written to the development outbox is not "ok".
  const backupProblem = config.backups.maxAgeHours > 0 && (!backup || backup.ageHours > config.backups.maxAgeHours);
  const status = !database.ok ? 'fail' : jobProblem || backupProblem || (email.failures24h ?? 0) > 0 || !email.sendsMail ? 'warn' : jobsUnknown || !email.configured ? 'unknown' : 'ok';
  return { status, api: { ok: true, uptimeSeconds: Math.round(process.uptime()) }, database, jobs, email, payments, backup, checkedAt: now.toISOString(), generatedAt: now.toISOString(), notes };
}
