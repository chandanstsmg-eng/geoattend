/**
 * The platform console's search, notification centre, dashboard preferences and CSV exports
 * (docs/platform-dash/BRIEF.md). Everything is read from the database as it is now: notifications are derived each
 * time from payments, subscriptions, invoices, jobs and e-mail rows; only their read marks are stored
 * (platform_admin_prefs, migration 055). Company status uses the same rules as the companies list
 * (lib/company.ts standingFromRow + consoleStatus); money uses modules/billing/metrics.ts.
 */
import { z } from 'zod';
import { DateTime } from 'luxon';
import { one, q, type Queryable } from '../../db/pool.js';
import { STANDING_COLUMNS, consoleStatus, standingFromRow } from '../../lib/company.js';
import { BILLING_ZONE, billingToday } from '../billing/money.js';
import { invoiceOpenSql, monthlyValueSql, openInvoiceWhere } from '../billing/metrics.js';
import { isoDate } from '../../lib/http.js';

// ── Date ranges (IST) ──
export const RANGE_PRESETS = ['7d', '30d', '90d', '6m', '12m'] as const;
export const rangeQuery = z
  .object({ range: z.enum(RANGE_PRESETS).optional(), from: isoDate.optional(), to: isoDate.optional() })
  .refine((r) => !r.from === !r.to, { message: 'Give both from and to, or neither.', path: ['from'] })
  .refine((r) => !r.from || !r.to || (r.from <= r.to && DateTime.fromISO(r.to).diff(DateTime.fromISO(r.from), 'years').years <= 3), { message: 'from must be on or before to, at most 3 years apart.', path: ['to'] });
export type RangeQuery = z.infer<typeof rangeQuery>;

/** The IST calendar days a range covers, or null when none was asked for. `to` is inclusive. */
export function resolveRange(r: RangeQuery, today = billingToday()): { from: string; to: string; label: string } | null {
  if (r.from && r.to) return { from: r.from, to: r.to, label: `${r.from}..${r.to}` };
  if (!r.range) return null;
  const t = DateTime.fromISO(today, { zone: 'utc' });
  const n = Number(r.range.slice(0, -1));
  const start = r.range.endsWith('d') ? t.minus({ days: n - 1 }) : t.minus({ months: n }).plus({ days: 1 });
  return { from: start.toISODate()!, to: today, label: r.range };
}
/** [start, end) instants of an IST day range, for timestamp columns. */
export const rangeInstants = (r: { from: string; to: string }) => ({
  start: DateTime.fromISO(r.from, { zone: BILLING_ZONE }).startOf('day').toJSDate(),
  end: DateTime.fromISO(r.to, { zone: BILLING_ZONE }).plus({ days: 1 }).startOf('day').toJSDate(),
});

/** A timestamp as IST "YYYY-MM-DD HH:mm"; empty when there is none. */
export const istDateTime = (v: Date | string | null | undefined) =>
  v ? DateTime.fromJSDate(v instanceof Date ? v : new Date(v)).setZone(BILLING_ZONE).toFormat('yyyy-MM-dd HH:mm') : '';
/** A DATE column (already a calendar day) as YYYY-MM-DD. */
const day = (v: unknown) => (v == null ? '' : v instanceof Date ? DateTime.fromJSDate(v).setZone(BILLING_ZONE).toISODate()! : String(v).slice(0, 10));
/** Paise as rupees with exactly two decimals (no symbol, no grouping: a number spreadsheets can sum). */
export const inr = (paise: unknown) => (paise == null ? '' : (Number(paise) / 100).toFixed(2));

// ── Search ──
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const PER_KIND = 5; // four kinds, 20 results at most

export async function search(text: string, db?: Queryable) {
  const pattern = like(text);
  const isId = z.guid().safeParse(text).success;
  const [companies, admins, invoices, subscriptions] = await Promise.all([
    q(
      `SELECT o.id, o.name, e.name AS edition_name, ${STANDING_COLUMNS} FROM organizations o JOIN editions e ON e.code = o.edition_code
       WHERE o.name ILIKE $1 OR o.phone ILIKE $1 OR ($2::uuid IS NOT NULL AND o.id = $2::uuid)
       ORDER BY (o.name ILIKE $3) DESC, o.name LIMIT ${PER_KIND}`,
      [pattern, isId ? text : null, `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
      db,
    ),
    q(
      `SELECT u.id, u.full_name, u.email, u.is_active, ap.access, o.id AS org_id, o.name AS org_name
       FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id JOIN organizations o ON o.id = u.org_id
       WHERE u.role = 'ADMIN' AND (u.full_name ILIKE $1 OR u.email ILIKE $1)
       ORDER BY (ap.access = 'OWNER') DESC, u.full_name LIMIT ${PER_KIND}`,
      [pattern],
      db,
    ),
    q(
      `SELECT i.id, i.number, i.kind, i.status, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.total_paise,
              ${invoiceOpenSql('i')} AS open_paise, o.id AS org_id, o.name AS org_name
       FROM invoices i JOIN organizations o ON o.id = i.org_id WHERE i.number ILIKE $1 ORDER BY i.issue_date DESC, i.number LIMIT ${PER_KIND}`,
      [pattern],
      db,
    ),
    q(
      `SELECT s.id, s.status, s.starts_on::text AS starts_on, s.ends_on::text AS ends_on, s.auto_renew, s.plan_snapshot->>'name' AS plan_name,
              s.plan_snapshot->>'code' AS plan_code, o.id AS org_id, o.name AS org_name
       FROM subscriptions s JOIN organizations o ON o.id = s.org_id
       WHERE s.current AND (s.plan_snapshot->>'name' ILIKE $1 OR s.plan_snapshot->>'code' ILIKE $1 OR o.name ILIKE $1)
       ORDER BY s.ends_on LIMIT ${PER_KIND}`,
      [pattern],
      db,
    ),
  ]);
  return {
    companies: await Promise.all(
      companies.map(async (r) => {
        const s = await standingFromRow(r);
        return { id: r.id, name: r.name, edition: { code: s.editionCode, name: r.edition_name }, status: consoleStatus(s), href: `/platform/companies/${r.id}` };
      }),
    ),
    admins: admins.map((r) => ({
      id: r.id, name: r.full_name, email: r.email, access: r.access, active: r.is_active, companyId: r.org_id, companyName: r.org_name, href: `/platform/companies/${r.org_id}`,
    })),
    invoices: invoices.map((r) => ({
      id: r.id, number: r.number, kind: r.kind, status: r.status, issueDate: r.issue_date, dueDate: r.due_date, totalPaise: Number(r.total_paise),
      outstandingPaise: r.kind === 'TAX_INVOICE' && ['ISSUED', 'PARTIALLY_PAID'].includes(r.status) ? Number(r.open_paise) : 0,
      companyId: r.org_id, companyName: r.org_name, href: `/platform/companies/${r.org_id}?tab=billing`,
    })),
    subscriptions: subscriptions.map((r) => ({
      id: r.id, plan: { code: r.plan_code, name: r.plan_name }, status: r.status, startsOn: r.starts_on, endsOn: r.ends_on, autoRenew: r.auto_renew,
      companyId: r.org_id, companyName: r.org_name, href: `/platform/companies/${r.org_id}?tab=billing`,
    })),
  };
}

// ── Notifications ──
export type NotificationKind = 'failed_payment' | 'renewal' | 'expired' | 'suspended' | 'overdue_invoice' | 'job_failing' | 'email_failures';
export interface ConsoleNotification {
  id: string;
  kind: NotificationKind;
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
  at: string;
  companyId: string | null;
  companyName: string | null;
  href: string;
}
const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
const rupeesText = (paise: unknown) => `₹${(Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What needs a platform administrator's attention now, newest first. Ids are stable while the problem lasts. */
export async function deriveNotifications(db?: Queryable): Promise<ConsoleNotification[]> {
  const today = billingToday();
  const [payments, companies, invoices, jobs, email] = await Promise.all([
    q(
      `SELECT p.id, p.org_id, o.name AS org_name, p.amount_paise, p.method, p.error_description, p.created_at
       FROM payments p JOIN organizations o ON o.id = p.org_id WHERE p.status = 'FAILED' AND p.created_at >= now() - interval '7 days'
       ORDER BY p.created_at DESC LIMIT 100`,
      [],
      db,
    ),
    q(`SELECT o.id, o.name, o.status_changed_at, o.updated_at, ${STANDING_COLUMNS} FROM organizations o`, [], db),
    q(
      `SELECT i.id, i.number, i.org_id, o.name AS org_name, i.due_date::text AS due_date, ${invoiceOpenSql('i')} AS open_paise
       FROM invoices i JOIN organizations o ON o.id = i.org_id WHERE ${openInvoiceWhere('i')} AND i.due_date < $1::date
       ORDER BY i.due_date LIMIT 100`,
      [today],
      db,
    ),
    q(`SELECT job, last_failed_at, last_ok_at, last_error, consecutive_failures FROM job_state WHERE consecutive_failures > 0`, [], db),
    one(
      `SELECT count(*)::int AS n, max(updated_at) AS last FROM email_messages WHERE status IN ('FAILED', 'BOUNCED') AND updated_at >= now() - interval '24 hours'`,
      [],
      db,
    ),
  ]);
  const out: ConsoleNotification[] = [];
  for (const p of payments) {
    out.push({
      id: `failed_payment:${p.id}`, kind: 'failed_payment', severity: 'critical', title: `Payment failed: ${p.org_name}`,
      detail: `${rupeesText(p.amount_paise)}${p.method ? ` by ${p.method}` : ''}${p.error_description ? ` – ${p.error_description}` : ''}`,
      at: iso(p.created_at), companyId: p.org_id, companyName: p.org_name, href: `/platform/companies/${p.org_id}?tab=billing`,
    });
  }
  for (const c of companies) {
    const s = await standingFromRow(c);
    const status = consoleStatus(s);
    const sub = s.subscription;
    const base = { companyId: c.id as string, companyName: c.name as string, href: `/platform/companies/${c.id}` };
    if (status === 'SUSPENDED') {
      const at = c.status_changed_at ?? c.updated_at;
      out.push({ ...base, id: `suspended:${c.id}:${iso(at)}`, kind: 'suspended', severity: 'warning', title: `Suspended: ${c.name}`, detail: 'The company is suspended.', at: iso(at) });
    } else if (status === 'EXPIRED') {
      // Read-only either because the term ended past its grace, or because billing is past due (term still running).
      const termEnded = !!sub.endsOn && sub.daysLeft !== null && sub.daysLeft < 0;
      const since = sub.billing.pastDueSince;
      out.push({
        ...base,
        id: termEnded ? `expired:${c.id}:${sub.endsOn}` : `expired:${c.id}:billing:${since ?? 'unknown'}`,
        kind: 'expired', severity: 'critical',
        title: termEnded ? `Subscription expired: ${c.name}` : `Read-only for non-payment: ${c.name}`,
        detail: termEnded ? `Ended on ${sub.endsOn}; the company is read-only.` : `Payment past due${since ? ` since ${since}` : ''}; the company is read-only.`,
        at: iso(termEnded ? DateTime.fromISO(sub.endsOn!, { zone: BILLING_ZONE }).plus({ days: 1 }).toJSDate() : since ? DateTime.fromISO(since, { zone: BILLING_ZONE }).toJSDate() : c.updated_at),
      });
    } else if (sub.endsOn && sub.daysLeft !== null && sub.daysLeft >= 0 && sub.daysLeft <= 7) {
      out.push({
        ...base, id: `renewal:${c.id}:${sub.endsOn}`, kind: 'renewal', severity: 'warning', title: `Renewal due: ${c.name}`,
        detail: sub.daysLeft === 0 ? `Ends today (${sub.endsOn}).` : `Ends on ${sub.endsOn}, in ${sub.daysLeft} day${sub.daysLeft === 1 ? '' : 's'}.`,
        at: iso(DateTime.fromISO(today, { zone: BILLING_ZONE }).toJSDate()),
      });
    }
  }
  for (const i of invoices) {
    const days = Math.round((Date.parse(today) - Date.parse(i.due_date)) / 864e5);
    out.push({
      id: `overdue_invoice:${i.id}`, kind: 'overdue_invoice', severity: 'warning', title: `Invoice overdue: ${i.number}`,
      detail: `${i.org_name}: ${rupeesText(i.open_paise)} open, due ${i.due_date} (${days} day${days === 1 ? '' : 's'} ago).`,
      at: iso(DateTime.fromISO(i.due_date, { zone: BILLING_ZONE }).plus({ days: 1 }).toJSDate()), companyId: i.org_id, companyName: i.org_name, href: `/platform/companies/${i.org_id}?tab=billing`,
    });
  }
  for (const j of jobs) {
    out.push({
      id: `job_failing:${j.job}:${j.last_ok_at ? iso(j.last_ok_at) : 'never'}`, kind: 'job_failing', severity: 'critical', title: `Background job failing: ${j.job}`,
      detail: `${j.consecutive_failures} failed run${j.consecutive_failures === 1 ? '' : 's'} in a row${j.last_error ? ` – ${String(j.last_error).slice(0, 200)}` : ''}.`,
      at: iso(j.last_failed_at ?? new Date()), companyId: null, companyName: null, href: '/platform/settings',
    });
  }
  if (email && email.n > 0) {
    out.push({
      id: `email_failures:${today}`, kind: 'email_failures', severity: 'warning', title: 'E-mails not delivered',
      detail: `${email.n} e-mail${email.n === 1 ? '' : 's'} failed or bounced in the last 24 hours.`, at: iso(email.last), companyId: null, companyName: null, href: '/platform/emails',
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

// ── Per-administrator preferences (platform_admin_prefs, migration 055) ──
export const WIDGET_IDS = ['kpis', 'revenue', 'subscriptions', 'growth', 'finance', 'health', 'activity', 'renewals', 'editions'] as const;
export type WidgetId = (typeof WIDGET_IDS)[number];
const widget = z.enum(WIDGET_IDS);
const unique = (a: string[]) => new Set(a).size === a.length;
export const dashboardPrefsBody = z.union([
  z
    .object({ order: z.array(widget).max(WIDGET_IDS.length).refine(unique, 'Each widget once'), hidden: z.array(widget).max(WIDGET_IDS.length).refine(unique, 'Each widget once') })
    .strict(),
  z.object({ reset: z.literal(true) }).strict(),
]);

/** A stored layout made whole: unknown widgets dropped, widgets it does not mention appended in the default order. */
export function normaliseDashboard(raw: unknown): { order: WidgetId[]; hidden: WidgetId[] } {
  const known = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is WidgetId => (WIDGET_IDS as readonly string[]).includes(x)))] : []);
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const order = known(r.order);
  return { order: [...order, ...WIDGET_IDS.filter((w) => !order.includes(w))], hidden: known(r.hidden) };
}

export async function loadPrefs(adminId: string, db?: Queryable) {
  return one<{ dashboard: unknown; notification_reads: Record<string, string>; updated_at: Date }>(
    'SELECT dashboard, notification_reads, updated_at FROM platform_admin_prefs WHERE admin_id = $1',
    [adminId],
    db,
  );
}

export function dashboardView(row: { dashboard: unknown; updated_at: Date } | null) {
  return { ...normaliseDashboard(row?.dashboard), isDefault: !row?.dashboard, widgets: WIDGET_IDS, updatedAt: row?.dashboard ? row.updated_at : null };
}

export async function saveDashboard(adminId: string, value: { order: WidgetId[]; hidden: WidgetId[] } | null, db?: Queryable) {
  return one(
    `INSERT INTO platform_admin_prefs (admin_id, dashboard) VALUES ($1, $2)
     ON CONFLICT (admin_id) DO UPDATE SET dashboard = EXCLUDED.dashboard, updated_at = now()
     RETURNING dashboard, notification_reads, updated_at`,
    [adminId, value === null ? null : JSON.stringify(value)],
    db,
  );
}

/** Read marks pruned to the notifications that still exist, so the row stays small. */
export async function saveReads(adminId: string, reads: Record<string, string>, db?: Queryable) {
  await q(
    `INSERT INTO platform_admin_prefs (admin_id, notification_reads) VALUES ($1, $2)
     ON CONFLICT (admin_id) DO UPDATE SET notification_reads = EXCLUDED.notification_reads, updated_at = now()`,
    [adminId, JSON.stringify(reads)],
    db,
  );
}

// ── CSV exports ──
export const EXPORT_KINDS = ['companies', 'subscriptions', 'payments', 'overdue'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** Header row and rows of an export. `range` filters: companies by sign-up, subscriptions by term overlap, payments by date; overdue is as of today. */
export async function exportRows(kind: ExportKind, range: { from: string; to: string } | null, db?: Queryable): Promise<{ headers: string[]; rows: unknown[][] }> {
  const t = range ? rangeInstants(range) : null;
  switch (kind) {
    case 'companies': {
      const rows = await q(
        `SELECT o.id, o.name, o.phone, o.created_at, e.name AS edition_name, ${STANDING_COLUMNS},
                (SELECT count(*)::int FROM users u WHERE u.org_id = o.id AND u.role = 'EMPLOYEE' AND u.is_active) AS employees,
                (SELECT count(*)::int FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.org_id = o.id AND u.role = 'ADMIN' AND u.is_active AND ap.access IN ('SUPERVISOR', 'MANAGER')) AS supervisors,
                (SELECT string_agg(u.full_name || ' <' || u.email || '>', '; ' ORDER BY u.created_at) FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.org_id = o.id AND u.role = 'ADMIN' AND ap.access = 'OWNER') AS owners,
                (SELECT max(u.last_login_at) FROM users u WHERE u.org_id = o.id) AS last_sign_in_at
         FROM organizations o JOIN editions e ON e.code = o.edition_code
         WHERE ($1::timestamptz IS NULL OR (o.created_at >= $1 AND o.created_at < $2)) ORDER BY o.name LIMIT 50000`,
        [t?.start ?? null, t?.end ?? null],
        db,
      );
      const out: unknown[][] = [];
      for (const r of rows) {
        const s = await standingFromRow(r);
        out.push([
          r.name, r.id, r.edition_name, consoleStatus(s), s.subscription.startsOn ?? '', s.subscription.endsOn ?? '', s.subscription.daysLeft ?? '',
          r.employees, r.supervisors, r.owners ?? '', r.phone ?? '', inr(s.subscription.billing.amountDuePaise), istDateTime(r.created_at), istDateTime(r.last_sign_in_at),
        ]);
      }
      return {
        headers: ['Company', 'Company ID', 'Edition', 'Status', 'Subscription starts', 'Subscription ends', 'Days left', 'Active employees', 'Supervisors and managers', 'Owners', 'Phone', 'Amount due (INR)', 'Created (IST)', 'Last sign-in (IST)'],
        rows: out,
      };
    }
    case 'subscriptions': {
      const rows = await q(
        `SELECT s.*, s.starts_on::text AS starts, s.ends_on::text AS ends, ${monthlyValueSql('s')} AS monthly_paise, o.name AS org_name
         FROM subscriptions s JOIN organizations o ON o.id = s.org_id
         WHERE ($1::date IS NULL OR (s.starts_on <= $2::date AND s.ends_on >= $1::date))
         ORDER BY o.name, s.starts_on DESC LIMIT 50000`,
        [range?.from ?? null, range?.to ?? null],
        db,
      );
      return {
        headers: ['Company', 'Plan', 'Plan code', 'Status', 'Current', 'Starts on', 'Ends on', 'Billing frequency', 'List price (INR)', 'Discount (INR)', 'Commitment (INR)', 'Monthly value (INR)', 'Auto-renew', 'Grace days', 'Created (IST)'],
        rows: rows.map((r) => [
          r.org_name, r.plan_snapshot?.name ?? '', r.plan_snapshot?.code ?? '', r.status, r.current ? 'Yes' : 'No', r.starts, r.ends, r.billing_frequency,
          inr(r.list_price_paise), inr(r.discount_paise), inr(r.commitment_paise), inr(r.monthly_paise), r.auto_renew ? 'Yes' : 'No', r.grace_days, istDateTime(r.created_at),
        ]),
      };
    }
    case 'payments': {
      const rows = await q(
        `SELECT p.*, o.name AS org_name, i.number AS invoice_number FROM payments p JOIN organizations o ON o.id = p.org_id LEFT JOIN invoices i ON i.id = p.invoice_id
         WHERE ($1::timestamptz IS NULL OR (p.created_at >= $1 AND p.created_at < $2)) ORDER BY p.created_at DESC LIMIT 50000`,
        [t?.start ?? null, t?.end ?? null],
        db,
      );
      return {
        headers: ['Date (IST)', 'Company', 'Invoice', 'Gateway', 'Gateway payment ID', 'Method', 'Status', 'Amount (INR)', 'Refunded (INR)', 'Verified (IST)', 'Error'],
        rows: rows.map((r) => [
          istDateTime(r.created_at), r.org_name, r.invoice_number ?? '', r.gateway, r.gateway_payment_id, r.method ?? '', r.status, inr(r.amount_paise), inr(r.refunded_paise),
          istDateTime(r.verified_at), r.error_description ?? r.error_code ?? '',
        ]),
      };
    }
    case 'overdue': {
      const today = billingToday();
      const rows = await q(
        `SELECT i.number, i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.total_paise, i.paid_paise, i.credited_paise, ${invoiceOpenSql('i')} AS open_paise, i.status, o.name AS org_name
         FROM invoices i JOIN organizations o ON o.id = i.org_id WHERE ${openInvoiceWhere('i')} AND i.due_date < $1::date
         ORDER BY i.due_date, i.number LIMIT 50000`,
        [today],
        db,
      );
      return {
        headers: ['Company', 'Invoice', 'Issue date', 'Due date', 'Total (INR)', 'Paid (INR)', 'Credited (INR)', 'Outstanding (INR)', 'Days overdue', 'Status'],
        rows: rows.map((r) => [
          r.org_name, r.number, day(r.issue_date), day(r.due_date), inr(r.total_paise), inr(r.paid_paise), inr(r.credited_paise), inr(r.open_paise),
          Math.round((Date.parse(today) - Date.parse(r.due_date)) / 864e5), r.status,
        ]),
      };
    }
  }
}
