/**
 * Billing e-mails: who receives them and what they carry. Every message goes through lib/email queueEmail (the mail
 * agent's outbox) with a dedupe key, so a job that runs again never sends the same message twice.
 */
import { config } from '../../config.js';
import { one, q, type Queryable } from '../../db/pool.js';
import { queueEmail, type EmailAttachment, type EmailTemplate } from '../../lib/email/index.js';
import { logger } from '../../lib/logger.js';
import { rupees } from './money.js';
import { getSeller } from './settings.js';

/** Where a company's billing mail goes: its billing e-mail, otherwise every active owner. */
export async function billingRecipients(orgId: string, db: Queryable): Promise<string[]> {
  const p = await one('SELECT billing_email FROM company_billing_profiles WHERE org_id = $1', [orgId], db);
  if (p?.billing_email) return [p.billing_email];
  const owners = await q(
    `SELECT u.email FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id
     WHERE u.org_id = $1 AND u.role = 'ADMIN' AND u.is_active AND ap.access = 'OWNER' ORDER BY u.created_at`,
    [orgId],
    db,
  );
  return owners.map((o) => o.email as string);
}

export const payLink = (invoiceId: string) => `${config.dashboardUrl.replace(/\/+$/, '')}/billing?invoice=${invoiceId}`;

/** The support contact printed in billing mail: the seller profile's, else the platform's support settings (032). */
export async function supportContact(db: Queryable) {
  const s = await getSeller(db);
  const platform = (await one(`SELECT value FROM platform_settings WHERE key = 'support'`, [], db))?.value ?? {};
  return { email: s.supportEmail ?? platform.email ?? null, phone: s.supportPhone ?? platform.phone ?? null };
}

const money = (k: string, paise: number | null | undefined) => (paise == null ? {} : { [`${k}Paise`]: paise, [k]: rupees(paise) });

/** Builds the common data block and plain-text body; the mail agent's templates may render their own from `data`. */
export function billingData(d: {
  company: string;
  plan?: string | null;
  invoiceNumber?: string | null;
  amountDuePaise?: number | null;
  dueDate?: string | null;
  amountPaidPaise?: number | null;
  outstandingPaise?: number | null;
  payLink?: string | null;
  support: { email: string | null; phone: string | null };
  subject: string;
  lines: string[];
  extra?: Record<string, unknown>;
}) {
  const text = [
    ...d.lines,
    '',
    ...(d.invoiceNumber ? [`Invoice: ${d.invoiceNumber}`] : []),
    ...(d.amountDuePaise != null ? [`Amount due: ${rupees(d.amountDuePaise)}`] : []),
    ...(d.dueDate ? [`Due date: ${d.dueDate}`] : []),
    ...(d.amountPaidPaise != null ? [`Already paid: ${rupees(d.amountPaidPaise)}`] : []),
    ...(d.outstandingPaise != null ? [`Outstanding: ${rupees(d.outstandingPaise)}`] : []),
    ...(d.payLink ? ['', `Pay or view the invoice: ${d.payLink}`] : []),
    ...(d.support.email || d.support.phone ? ['', `Questions? ${[d.support.email, d.support.phone].filter(Boolean).join(' · ')}`] : []),
  ].join('\n');
  return {
    company: d.company,
    plan: d.plan ?? null,
    invoiceNumber: d.invoiceNumber ?? null,
    ...money('amountDue', d.amountDuePaise),
    dueDate: d.dueDate ?? null,
    ...money('amountPaid', d.amountPaidPaise),
    ...money('outstanding', d.outstandingPaise),
    payLink: d.payLink ?? null,
    supportEmail: d.support.email,
    supportPhone: d.support.phone,
    subject: d.subject,
    text,
    ...(d.extra ?? {}),
  };
}

const filled = (v: unknown) => v !== undefined && v !== null && v !== '';

/**
 * The field names of the mail templates (API-CONTRACT-MAIL.md: companyName, planName, issueDate, totalPaise, …) filled
 * in from billingData's names and from the invoice (`invoiceId`) and subscription (`subscriptionId`, else the company's
 * current one) the mail is about. Values the caller gave are kept. Without these the templates refuse the data
 * (EmailDataError) and the mail is never queued.
 */
export async function mailFields(db: Queryable, orgId: string | null, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const d: Record<string, unknown> = { ...data };
  const put = (k: string, v: unknown) => {
    if (!filled(d[k]) && filled(v)) d[k] = v;
  };
  put('companyName', d.company);
  put('planName', d.plan);
  put('payUrl', d.payLink);
  const inv =
    typeof d.invoiceId === 'string'
      ? await one(
          `SELECT number, issue_date, due_date, period_from, period_to, total_paise, paid_paise, credited_paise, kind, status, subscription_id,
                  CASE WHEN kind = 'TAX_INVOICE' AND status IN ('ISSUED', 'PARTIALLY_PAID') THEN GREATEST(0, total_paise - paid_paise - credited_paise) ELSE 0 END AS outstanding
           FROM invoices WHERE id = $1`,
          [d.invoiceId],
          db,
        )
      : null;
  if (inv) {
    put('invoiceNumber', inv.number);
    put('issueDate', inv.issue_date);
    put('dueDate', inv.due_date ?? inv.issue_date);
    put('periodFrom', inv.period_from);
    put('periodTo', inv.period_to);
    put('totalPaise', Number(inv.total_paise));
    put('paidPaise', Number(inv.paid_paise));
    put('outstandingPaise', Number(inv.outstanding));
    put('invoiceUrl', payLink(d.invoiceId as string));
  }
  const subId = typeof d.subscriptionId === 'string' ? d.subscriptionId : (inv?.subscription_id ?? null);
  const sub = subId
    ? await one(`SELECT plan_snapshot, starts_on, ends_on, commitment_paise, billing_frequency FROM subscriptions WHERE id = $1`, [subId], db)
    : orgId
      ? await one(`SELECT plan_snapshot, starts_on, ends_on, commitment_paise, billing_frequency FROM subscriptions WHERE org_id = $1 AND current`, [orgId], db)
      : null;
  if (sub) {
    put('planName', sub.plan_snapshot?.name);
    put('startsOn', sub.starts_on);
    put('endsOn', sub.ends_on);
    put('commitmentPaise', Number(sub.commitment_paise));
    put('billingFrequency', sub.billing_frequency);
  }
  put('planName', 'TimeSync');
  if (orgId) put('companyName', (await one('SELECT name FROM organizations WHERE id = $1', [orgId], db))?.name);
  return d;
}

/**
 * Tests never swallow a billing mail error: a data/contract mismatch (EmailDataError) must fail the test that caused it.
 * A test that checks the production behaviour (logged, not thrown) sets BILLING_MAIL_ERRORS=log.
 */
export const billingMailErrorsThrow = () => process.env.NODE_ENV === 'test' && process.env.BILLING_MAIL_ERRORS !== 'log';

/**
 * Queues one template to each recipient. Returns the first message id (null when deduplicated or not sent).
 * Default: a failure is logged and the caller goes on (a mail problem must not undo a payment or an invoice).
 * `strict`: a failure throws, for callers that record the mail as sent (reminders) and must retry it instead.
 */
export async function sendBilling(
  db: Queryable,
  e: { template: EmailTemplate; orgId: string | null; to: string[]; data: Record<string, unknown>; dedupeKey: string; attachments?: EmailAttachment[]; strict?: boolean },
) {
  let first: string | null = null;
  const data = e.to.length ? await mailFields(db, e.orgId, e.data) : e.data;
  for (const to of e.to) {
    try {
      const id = await queueEmail({ template: e.template, to, data, orgId: e.orgId, dedupeKey: `${e.dedupeKey}:${to.toLowerCase()}`, attachments: e.attachments, category: 'billing' }, db);
      first ??= id;
    } catch (err) {
      logger.error({ err, template: e.template, orgId: e.orgId }, 'billing e-mail could not be queued');
      if (e.strict || billingMailErrorsThrow()) throw err;
    }
  }
  return first;
}

/** Platform administrators to tell about overdue companies. */
export async function platformAdminEmails(db: Queryable) {
  return (await q(`SELECT email FROM platform_admins WHERE is_active ORDER BY created_at`, [], db)).map((r) => r.email as string);
}
