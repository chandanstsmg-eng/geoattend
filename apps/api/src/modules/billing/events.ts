/**
 * What follows a billing change: issuing an invoice (with any held credit applied and the invoice e-mailed), and the
 * mail sent when a company becomes read-only for non-payment or gets its access back.
 */
import { one, q, type Queryable } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { rupees } from './money.js';
import { creditBalance, RENEWAL_PAYMENT_PENDING, type StandingChange } from './subscriptions.js';
import { issueInvoiceForInstalment, outstandingOf, setInvoiceSettlement } from './invoices.js';
import { invoiceFile } from './documents.js';
import { billingData, billingRecipients, payLink, sendBilling, supportContact } from './notify.js';

const companyName = async (db: Queryable, orgId: string) => (await one('SELECT name FROM organizations WHERE id = $1', [orgId], db))?.name ?? '';

/** Uses the company's held credit (overpayments) on an open invoice. */
export async function applyCredit(db: Queryable, invoiceId: string) {
  const inv = await one(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId], db);
  const available = await creditBalance(db, inv.org_id);
  const use = Math.min(available, outstandingOf(inv));
  if (use <= 0) return 0;
  await q(`INSERT INTO billing_ledger_entries (org_id, kind, invoice_id, amount_paise, reason) VALUES ($1,'CREDIT_APPLIED',$2,$3,'Credit from an earlier overpayment')`, [inv.org_id, inv.id, use], db);
  await setInvoiceSettlement(db, inv.id, Number(inv.paid_paise) + use, Number(inv.credited_paise));
  return use;
}

/** Issues an instalment's invoice, applies held credit, audits it and e-mails it with the PDF. */
export async function issueAndNotify(db: Queryable, instalmentId: string, issueDate: string, adminId: string | null) {
  const { invoice, created } = await issueInvoiceForInstalment(db, instalmentId, issueDate, adminId);
  if (!created) return { invoice, created };
  const credit = await applyCredit(db, invoice.id);
  await audit({ actor: null, orgId: invoice.org_id, action: 'billing.invoice.issued', resourceType: 'invoice', resourceId: invoice.id, after: { number: invoice.number, totalPaise: Number(invoice.total_paise), dueDate: invoice.due_date, creditAppliedPaise: credit, byPlatformAdmin: adminId } }, db);
  const file = await invoiceFile(db, invoice.id, issueDate);
  const sub = await one(`SELECT plan_snapshot FROM subscriptions WHERE id = $1`, [invoice.subscription_id], db);
  await sendBilling(db, {
    template: 'invoice_generated',
    orgId: invoice.org_id,
    to: await billingRecipients(invoice.org_id, db),
    dedupeKey: `billing-invoice:${invoice.id}`,
    attachments: [{ filename: file.filename, contentType: 'application/pdf', content: file.content }],
    data: billingData({
      company: await companyName(db, invoice.org_id),
      plan: sub?.plan_snapshot?.name ?? null,
      invoiceNumber: invoice.number,
      amountDuePaise: file.invoice.outstandingPaise,
      dueDate: invoice.due_date,
      amountPaidPaise: file.invoice.paidPaise,
      payLink: file.invoice.outstandingPaise > 0 ? payLink(invoice.id) : null,
      support: await supportContact(db),
      subject: `TimeSync invoice ${invoice.number}: ${rupees(Number(invoice.total_paise))} due ${invoice.due_date}`,
      lines: [`Your TimeSync invoice ${invoice.number} is attached.`],
      extra: { invoiceId: invoice.id },
    }),
  });
  return { invoice, created };
}

/** One "access limited" mail: queued once per subscription and state (dedupe key), with what happened and what to do. */
async function limitedMail(db: Queryable, c: StandingChange, state: string, reason: string, company: string, to: string[], support: { email: string | null; phone: string | null }) {
  await sendBilling(db, {
    template: 'subscription_suspended',
    orgId: c.orgId,
    to,
    dedupeKey: `billing-suspended:${c.subscriptionId ?? c.orgId}:${state}`,
    data: billingData({
      company,
      outstandingPaise: c.amountDuePaise,
      payLink: `${payLink('').replace(/\?invoice=$/, '')}`,
      support,
      subject: 'Your TimeSync account is view only',
      lines: [reason, 'Your data is kept. Administrators can still sign in, view and export; changes are paused. Employees keep recording attendance.'],
      extra: { reason, ...(c.subscriptionId ? { subscriptionId: c.subscriptionId } : {}) },
    }),
  });
}

/**
 * The subscription ended (EXPIRED), or read-only for non-payment begins or ends: tell the company, once per
 * subscription and state.
 */
export async function afterStandingChange(db: Queryable, c: StandingChange) {
  const expired = c.statusAfter === 'EXPIRED' && c.statusBefore !== 'EXPIRED';
  if (c.readOnlyBefore === c.readOnlyAfter && !expired) return;
  const support = await supportContact(db);
  const company = await companyName(db, c.orgId);
  const to = await billingRecipients(c.orgId, db);
  const sub = c.subscriptionId ? await one(`SELECT ends_on, status, suspended_reason FROM subscriptions WHERE id = $1`, [c.subscriptionId], db) : null;
  if (expired) {
    await audit({ actor: null, orgId: c.orgId, action: 'billing.subscription.expired', resourceType: 'subscription', resourceId: c.subscriptionId, after: { endsOn: sub?.ends_on ?? null } }, db);
    await limitedMail(db, c, 'EXPIRED', `Your TimeSync subscription ended on ${sub?.ends_on}. Your data is kept and you can view and export it; renew, or pay the renewal invoice under Billing, to make changes again.`, company, to, support);
  }
  if (c.readOnlyBefore === c.readOnlyAfter) return;
  await audit({ actor: null, orgId: c.orgId, action: c.readOnlyAfter ? 'billing.read_only.start' : 'billing.read_only.end', resourceType: 'organization', resourceId: c.orgId, after: { pastDueSince: c.pastDueSince, amountDuePaise: c.amountDuePaise, subscriptionStatus: c.statusAfter } }, db);
  if (c.readOnlyAfter) {
    const pendingRenewal = sub?.status === 'SUSPENDED' && sub.suspended_reason === RENEWAL_PAYMENT_PENDING;
    const [state, reason] = pendingRenewal
      ? ['RENEWAL_PENDING', 'Your TimeSync subscription is renewed. Pay the first renewal invoice under Billing to make changes again.']
      : c.statusAfter === 'SUSPENDED'
        ? ['SUSPENDED', `TimeSync access is suspended${sub?.suspended_reason ? `: ${String(sub.suspended_reason).slice(0, 80)}` : ''}. Pay any outstanding amount or contact TimeSync support.`]
        : [`READ_ONLY:${c.pastDueSince}`, `A TimeSync payment has been overdue since ${c.pastDueSince} and the grace period has ended. Pay it under Billing to make changes again.`];
    await limitedMail(db, c, state, reason, company, to, support);
  } else {
    await sendBilling(db, {
      template: 'subscription_reactivated',
      orgId: c.orgId,
      to,
      dedupeKey: `billing-restored:${c.orgId}:${Date.now()}`,
      data: billingData({ company, support, subject: 'Your TimeSync account is fully active again', lines: ['Thank you. Full access to TimeSync has been restored.'] }),
    });
  }
}
