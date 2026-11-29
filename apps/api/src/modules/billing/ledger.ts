/**
 * Billing ledger (docs/billing/DESIGN.md › Shared interfaces). The payments area calls these after a payment or refund
 * is VERIFIED with the gateway; names and signatures are fixed by DESIGN.md.
 *
 * Call them with an owner-login transaction: `asSystem(() => tx((db) => applyVerifiedPayment(db, {...})))`. They write
 * invoices, receipts and the company standing, which the company login may only read (BILLING_NEEDS_SYSTEM otherwise).
 *
 * Overpayment: HELD AS CREDIT. The part of a payment beyond what the invoice still needs is recorded as credit (the
 * receipt shows it), and applied automatically to the company's next invoice when it is issued; a refund of that
 * payment takes unused credit first. Refusing would leave money the gateway has already captured unaccounted for.
 */
import type { Queryable } from '../../db/pool.js';
import { one, q } from '../../db/pool.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { audit } from '../../lib/audit.js';
import { billingToday, rupees } from './money.js';
import { assertSystem, billingLock, creditBalance, syncStanding } from './subscriptions.js';
import { issueCreditNote, nextNumber, outstandingOf, setInvoiceSettlement } from './invoices.js';
import { invoiceFile, receiptFile } from './documents.js';
import { billingData, billingRecipients, currentPlanName, payLink, sendBilling, supportContact } from './notify.js';
import { afterStandingChange } from './events.js';

export interface VerifiedPayment {
  paymentId: string;
  orgId: string;
  invoiceId: string;
  amountPaise: number;
  method: string;
  provider: 'RAZORPAY' | 'STRIPE' | 'MANUAL' | 'MOCK';
  reference: string;
  paidAt: Date;
}

export interface ConfirmedRefund {
  refundId: string;
  paymentId: string;
  orgId: string;
  invoiceId: string;
  amountPaise: number;
  reason: string;
}

const companyName = async (db: Queryable, orgId: string) => (await one('SELECT name FROM organizations WHERE id = $1', [orgId], db))?.name ?? '';

async function lockedInvoice(db: Queryable, orgId: string, invoiceId: string) {
  const inv = await one(`SELECT * FROM invoices WHERE id = $1 AND org_id = $2 FOR UPDATE`, [invoiceId, orgId], db);
  if (!inv) throw notFound('Invoice');
  if (inv.kind !== 'TAX_INVOICE') throw conflict('NOT_A_TAX_INVOICE', 'Payments and refunds apply to invoices, not credit notes.');
  return inv;
}

/**
 * Records a VERIFIED payment against an invoice: updates invoice paid/outstanding, the instalment, the subscription
 * standing (restores access when nothing is overdue), issues the receipt and queues 'payment_successful' with the
 * invoice PDF. Idempotent on paymentId. Call inside the caller's transaction (owner login).
 */
export async function applyVerifiedPayment(db: Queryable, p: VerifiedPayment): Promise<{ applied: boolean }> {
  await assertSystem(db);
  if (!Number.isInteger(p.amountPaise) || p.amountPaise <= 0) throw new HttpError(400, 'BAD_AMOUNT', 'A payment needs an amount above zero, in whole paise.');
  await billingLock(db, p.orgId);
  if (await one(`SELECT 1 FROM payment_receipts WHERE payment_id = $1`, [p.paymentId], db)) return { applied: false };
  const inv = await lockedInvoice(db, p.orgId, p.invoiceId);
  if (inv.status === 'VOID') throw conflict('INVOICE_VOID', 'This invoice was cancelled. Refund the payment, or apply it to the replacement invoice.');
  const applied = Math.min(p.amountPaise, outstandingOf(inv));
  const credit = p.amountPaise - applied;
  const today = billingToday(p.paidAt);
  const { number } = await nextNumber(db, 'RECEIPT', billingToday());
  const receipt = await one(
    `INSERT INTO payment_receipts (org_id, number, invoice_id, payment_id, amount_paise, applied_paise, credit_paise, method, provider, reference, paid_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [p.orgId, number, inv.id, p.paymentId, p.amountPaise, applied, credit, p.method, p.provider, p.reference, p.paidAt],
    db,
  );
  const entry = (kind: string, amount: number) =>
    q(
      `INSERT INTO billing_ledger_entries (org_id, kind, invoice_id, amount_paise, payment_id, receipt_id, method, provider, reference, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [p.orgId, kind, inv.id, amount, p.paymentId, receipt!.id, p.method, p.provider, p.reference, p.paidAt],
      db,
    );
  await entry('PAYMENT', applied);
  if (credit > 0) await entry('CREDIT', credit);
  if (applied > 0) await setInvoiceSettlement(db, inv.id, Number(inv.paid_paise) + applied, Number(inv.credited_paise));
  await audit({ actor: null, orgId: p.orgId, action: 'billing.payment.applied', resourceType: 'invoice', resourceId: inv.id, after: { paymentId: p.paymentId, amountPaise: p.amountPaise, appliedPaise: applied, creditPaise: credit, provider: p.provider, reference: p.reference, receipt: number } }, db);
  const change = await syncStanding(db, p.orgId, billingToday());
  // Mail: the receipt and the invoice as it stands now (with its payment status).
  const invDoc = await invoiceFile(db, inv.id, today);
  const recDoc = await receiptFile(db, receipt!.id, today);
  const support = await supportContact(db);
  await sendBilling(db, {
    template: 'payment_successful',
    orgId: p.orgId,
    to: await billingRecipients(p.orgId, db),
    dedupeKey: `billing-paid:${p.paymentId}`,
    attachments: [
      { filename: recDoc.filename, contentType: 'application/pdf', content: recDoc.content },
      { filename: invDoc.filename, contentType: 'application/pdf', content: invDoc.content },
    ],
    data: billingData({
      company: await companyName(db, p.orgId),
      invoiceNumber: inv.number,
      amountPaidPaise: p.amountPaise,
      outstandingPaise: invDoc.invoice.outstandingPaise,
      support,
      subject: `Payment received: ${rupees(p.amountPaise)} for invoice ${inv.number}`,
      lines: [`Thank you. We received ${rupees(p.amountPaise)} for invoice ${inv.number} (receipt ${number}).`, ...(credit > 0 ? [`${rupees(credit)} more than the invoice needed is held as credit and will be used on your next invoice.`] : [])],
      plan: await currentPlanName(db, p.orgId),
      extra: { receiptNumber: number, reference: p.reference, amountPaise: p.amountPaise, paidAt: p.paidAt, method: p.method, totalPaise: Number(inv.total_paise), paidPaise: Number(inv.paid_paise) + applied, invoiceUrl: payLink(inv.id) },
    }),
  });
  await afterStandingChange(db, change);
  return { applied: true };
}

/** A refund confirmed by the gateway (or recorded by a platform admin): credit note + balances + email. */
export async function applyRefund(db: Queryable, r: ConfirmedRefund): Promise<{ creditNoteId: string }> {
  await assertSystem(db);
  if (!Number.isInteger(r.amountPaise) || r.amountPaise <= 0) throw new HttpError(400, 'BAD_AMOUNT', 'A refund needs an amount above zero, in whole paise.');
  await billingLock(db, r.orgId);
  const done = await q(`SELECT kind, credit_note_id FROM billing_ledger_entries WHERE refund_id = $1 AND kind IN ('REFUND', 'REFUND_CREDIT')`, [r.refundId], db);
  if (done.length) return { creditNoteId: done.find((d) => d.kind === 'REFUND')?.credit_note_id ?? '' };
  const receipt = await one(`SELECT * FROM payment_receipts WHERE payment_id = $1 AND org_id = $2`, [r.paymentId, r.orgId], db);
  if (!receipt) throw notFound('Payment');
  if (receipt.invoice_id !== r.invoiceId) throw conflict('WRONG_INVOICE', 'This payment was made against another invoice.');
  const refunded = Number((await one(`SELECT COALESCE(sum(amount_paise), 0)::bigint AS s FROM billing_ledger_entries WHERE payment_id = $1 AND kind IN ('REFUND', 'REFUND_CREDIT')`, [r.paymentId], db))!.s);
  if (refunded + r.amountPaise > Number(receipt.amount_paise)) throw conflict('REFUND_TOO_LARGE', `At most ${rupees(Number(receipt.amount_paise) - refunded)} of this payment can still be refunded.`);
  const inv = await lockedInvoice(db, r.orgId, r.invoiceId);
  const today = billingToday();
  // Unused credit from this payment first: it was never part of an invoice, so it needs no credit note.
  const fromCredit = Math.min(r.amountPaise, Number(receipt.credit_paise), await creditBalance(db, r.orgId));
  const fromInvoice = r.amountPaise - fromCredit;
  const entry = (kind: string, amount: number, creditNoteId: string | null) =>
    q(`INSERT INTO billing_ledger_entries (org_id, kind, invoice_id, amount_paise, payment_id, refund_id, credit_note_id, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [r.orgId, kind, inv.id, amount, r.paymentId, r.refundId, creditNoteId, r.reason], db);
  let creditNoteId = '';
  if (fromCredit > 0) await entry('REFUND_CREDIT', fromCredit, null);
  if (fromInvoice > 0) {
    const refundedFromInvoice = Number((await one(`SELECT COALESCE(sum(amount_paise), 0)::bigint AS s FROM billing_ledger_entries WHERE payment_id = $1 AND kind = 'REFUND'`, [r.paymentId], db))!.s);
    if (fromInvoice > Math.min(Number(receipt.applied_paise) - refundedFromInvoice, Number(inv.paid_paise))) throw conflict('REFUND_TOO_LARGE', 'The refund is more than was paid on this invoice.');
    const cn = await issueCreditNote(db, inv, fromInvoice, r.reason, today, null);
    creditNoteId = cn.id;
    await entry('REFUND', fromInvoice, cn.id);
    // The refunded value is credited: the invoice's outstanding balance does not come back.
    await setInvoiceSettlement(db, inv.id, Number(inv.paid_paise) - fromInvoice, Number(inv.credited_paise) + fromInvoice);
  }
  await audit({ actor: null, orgId: r.orgId, action: 'billing.refund.applied', resourceType: 'invoice', resourceId: inv.id, after: { refundId: r.refundId, paymentId: r.paymentId, amountPaise: r.amountPaise, fromCreditPaise: fromCredit, creditNoteId: creditNoteId || null }, reason: r.reason }, db);
  const change = await syncStanding(db, r.orgId, today);
  const attachments = creditNoteId ? [await invoiceFile(db, creditNoteId, today)].map((f) => ({ filename: f.filename, contentType: 'application/pdf', content: f.content })) : [];
  await sendBilling(db, {
    template: 'refund_processed',
    orgId: r.orgId,
    to: await billingRecipients(r.orgId, db),
    dedupeKey: `billing-refund:${r.refundId}`,
    attachments,
    data: billingData({
      company: await companyName(db, r.orgId),
      invoiceNumber: inv.number,
      support: await supportContact(db),
      subject: `Refund of ${rupees(r.amountPaise)} processed`,
      lines: [`We have refunded ${rupees(r.amountPaise)} of your payment for invoice ${inv.number}. Reason: ${r.reason}.`, 'Your bank may take a few working days to show it.'],
      extra: {
        refundPaise: r.amountPaise,
        refund: rupees(r.amountPaise),
        amountPaise: r.amountPaise,
        reason: r.reason,
        refundedAt: new Date(),
        creditNoteNumber: creditNoteId ? ((await one(`SELECT number FROM invoices WHERE id = $1`, [creditNoteId], db))?.number ?? null) : null,
      },
    }),
  });
  await afterStandingChange(db, change);
  return { creditNoteId };
}

/** Marks a payment attempt failed for reminders and dashboards and queues 'payment_failed' (deduplicated). */
export async function recordFailedPayment(db: Queryable, f: { orgId: string; invoiceId: string; reason: string; attemptId: string }): Promise<void> {
  await assertSystem(db);
  const inv = await one(`SELECT * FROM invoices WHERE id = $1 AND org_id = $2`, [f.invoiceId, f.orgId], db);
  if (!inv) throw notFound('Invoice');
  const ins = await one(
    `INSERT INTO billing_ledger_entries (org_id, kind, invoice_id, amount_paise, attempt_id, reason) VALUES ($1,'PAYMENT_FAILED',$2,0,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
    [f.orgId, inv.id, f.attemptId, f.reason.slice(0, 500)],
    db,
  );
  if (!ins) return;
  await sendBilling(db, {
    template: 'payment_failed',
    orgId: f.orgId,
    to: await billingRecipients(f.orgId, db),
    dedupeKey: `billing-failed:${f.attemptId}`,
    data: billingData({
      company: await companyName(db, f.orgId),
      invoiceNumber: inv.number,
      amountDuePaise: outstandingOf(inv),
      dueDate: inv.due_date,
      payLink: payLink(inv.id),
      support: await supportContact(db),
      subject: `Payment for invoice ${inv.number} did not go through`,
      lines: [`A payment for invoice ${inv.number} did not go through (${f.reason}). No money was taken for this attempt. You can try again.`],
      plan: await currentPlanName(db, f.orgId),
      outstandingPaise: outstandingOf(inv),
      extra: { amountPaise: outstandingOf(inv), reason: f.reason.slice(0, 200) },
    }),
  });
}
