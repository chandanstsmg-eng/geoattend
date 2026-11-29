/**
 * What follows a billing change: issuing an invoice (with any held credit applied and the invoice e-mailed), and the
 * mail sent when a company becomes read-only for non-payment or gets its access back.
 */
import { one, q, type Queryable } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { rupees } from './money.js';
import { creditBalance, type StandingChange } from './subscriptions.js';
import { issueInvoiceForInstalment, outstandingOf, setInvoiceSettlement } from './invoices.js';
import { invoiceFile } from './documents.js';
import { billingData, billingPage, billingRecipients, currentPlanName, payLink, sendBilling, supportContact } from './notify.js';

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
      outstandingPaise: file.invoice.outstandingPaise,
      payLink: file.invoice.outstandingPaise > 0 ? payLink(invoice.id) : null,
      support: await supportContact(db),
      subject: `TimeSync invoice ${invoice.number}: ${rupees(Number(invoice.total_paise))} due ${invoice.due_date}`,
      lines: [`Your TimeSync invoice ${invoice.number} is attached.`],
      extra: { totalPaise: Number(invoice.total_paise), issueDate: invoice.issue_date, periodFrom: invoice.period_from ?? null, periodTo: invoice.period_to ?? null },
    }),
  });
  return { invoice, created };
}

/** Read-only for non-payment begins or ends: tell the company (once per change). */
export async function afterStandingChange(db: Queryable, c: StandingChange) {
  if (c.readOnlyBefore === c.readOnlyAfter) return;
  const support = await supportContact(db);
  const company = await companyName(db, c.orgId);
  const plan = await currentPlanName(db, c.orgId);
  const to = await billingRecipients(c.orgId, db);
  await audit({ actor: null, orgId: c.orgId, action: c.readOnlyAfter ? 'billing.read_only.start' : 'billing.read_only.end', resourceType: 'organization', resourceId: c.orgId, after: { pastDueSince: c.pastDueSince, amountDuePaise: c.amountDuePaise, subscriptionStatus: c.statusAfter } }, db);
  if (c.readOnlyAfter) {
    await sendBilling(db, {
      template: 'subscription_suspended',
      orgId: c.orgId,
      to,
      dedupeKey: `billing-readonly:${c.orgId}:${c.pastDueSince ?? c.statusAfter}`,
      data: billingData({
        company,
        plan,
        outstandingPaise: c.amountDuePaise,
        payLink: billingPage(),
        support,
        subject: 'Your TimeSync account is read-only until payment is received',
        lines: [
          c.statusAfter === 'SUSPENDED' ? 'Your TimeSync subscription has been suspended.' : `Your TimeSync payment has been overdue since ${c.pastDueSince} and the grace period has ended.`,
          'Your data is kept. Administrators can still sign in, view and export; changes are paused. Employees keep recording attendance.',
          'Pay the outstanding amount to restore full access at once.',
        ],
      }),
    });
  } else {
    await sendBilling(db, {
      template: 'subscription_reactivated',
      orgId: c.orgId,
      to,
      dedupeKey: `billing-restored:${c.orgId}:${Date.now()}`,
      data: billingData({ company, plan, support, extra: { dashboardUrl: billingPage() }, subject: 'Your TimeSync account is fully active again', lines: ['Thank you. Full access to TimeSync has been restored.'] }),
    });
  }
}
