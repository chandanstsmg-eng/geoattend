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
/** The dashboard's billing page (no particular invoice). */
export const billingPage = () => `${config.dashboardUrl.replace(/\/+$/, '')}/billing`;

/** The plan name of a company's current subscription, for mail that is about the subscription. */
export async function currentPlanName(db: Queryable, orgId: string): Promise<string | null> {
  return (await one(`SELECT plan_snapshot->>'name' AS name FROM subscriptions WHERE org_id = $1 AND current`, [orgId], db))?.name ?? null;
}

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
    // The field names the mail templates read (lib/email/templates, API-CONTRACT-MAIL.md). Each call site adds the
    // template's own required fields through `extra`; tests render every billing mail (billing-mail.test.ts).
    companyName: d.company,
    planName: d.plan || 'TimeSync subscription',
    ...(d.payLink ? { payUrl: d.payLink } : {}),
    ...(d.amountPaidPaise != null ? { paidPaise: d.amountPaidPaise } : {}),
    supportEmail: d.support.email,
    supportPhone: d.support.phone,
    subject: d.subject,
    text,
    ...(d.extra ?? {}),
  };
}

/** Queues one template to each recipient. Returns the first message id (null when deduplicated or not sent). */
export async function sendBilling(
  db: Queryable,
  e: { template: EmailTemplate; orgId: string | null; to: string[]; data: Record<string, unknown>; dedupeKey: string; attachments?: EmailAttachment[] },
) {
  let first: string | null = null;
  for (const to of e.to) {
    try {
      const id = await queueEmail({ template: e.template, to, data: e.data, orgId: e.orgId, dedupeKey: `${e.dedupeKey}:${to.toLowerCase()}`, attachments: e.attachments, category: 'billing' }, db);
      first ??= id;
    } catch (err) {
      // The stub sends at once over SMTP; a mail server problem must not undo a payment or an invoice. The outbox
      // (mail agent) queues inside the transaction instead, so this only catches transport errors.
      logger.error({ err, template: e.template, orgId: e.orgId }, 'billing e-mail could not be queued');
    }
  }
  return first;
}

/** Platform administrators to tell about overdue companies. */
export async function platformAdminEmails(db: Queryable) {
  return (await q(`SELECT email FROM platform_admins WHERE is_active ORDER BY created_at`, [], db)).map((r) => r.email as string);
}
