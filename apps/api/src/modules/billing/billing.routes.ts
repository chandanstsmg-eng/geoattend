/**
 * The company's own billing (/api/v1/billing): its subscription and figures, schedule, invoices, receipts, payments,
 * billing contact and payment instructions. Owners; accountants read only. Every query runs on the company login, so
 * the database shows a company only its own billing (migration 051 row security); the billing tables are read-only
 * to that login apart from the billing contact. Paying is the payments area's (POST /invoices/:id/pay).
 */
import { Router } from 'express';
import { z } from 'zod';
import { asSystem, getPool, one, q, tx } from '../../db/pool.js';
import { idParams, mount, route } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { billingToday, rupees } from './money.js';
import { presentSubscription, scheduleOf } from './subscriptions.js';
import { presentInvoice } from './invoices.js';
import { invoiceFile, invoiceView, receiptFile, receiptsOf, sendPdf } from './documents.js';
import { getSeller } from './settings.js';
import { presentProfile, profileBody, saveProfile } from './profile.js';
import { billingMailErrorsThrow, supportContact } from './notify.js';
import { queueEmail } from '../../lib/email/index.js';

const READERS = ['OWNER', 'ACCOUNTANT'] as const;
const sysPool = () => getPool();

async function instructions() {
  return asSystem(async () => {
    const s = await getSeller(sysPool());
    return { paymentInstructions: s.paymentInstructions, bankDetails: s.bankDetails, support: await supportContact(sysPool()) };
  });
}

export const billingRouter = Router();
mount(billingRouter, '/api/v1/billing', 'billing', [
  route({
    method: 'get',
    path: '/summary',
    summary: 'Your subscription, its figures (commitment, paid, remaining, next payment) and the payment banner',
    access: 'admin',
    allow: READERS,
    handler: async ({ user }) => {
      const today = billingToday();
      return tx(async (db) => {
        const cur = await one(`SELECT * FROM subscriptions WHERE org_id = $1 AND current`, [user.orgId], db);
        const subscription = cur ? await presentSubscription(db, cur, today) : null;
        const org = await one(`SELECT billing_due_paise, billing_next_due_on, billing_past_due_since, billing_read_only FROM organizations WHERE id = $1`, [user.orgId], db);
        const due = Number(org?.billing_due_paise ?? 0);
        const firstOpen = await one(`SELECT id, due_date FROM invoices WHERE org_id = $1 AND kind = 'TAX_INVOICE' AND status IN ('ISSUED', 'PARTIALLY_PAID') ORDER BY due_date, number LIMIT 1`, [user.orgId], db);
        let banner = null;
        if (subscription?.awaitingRenewalPayment) banner = { kind: 'RENEWAL_PENDING', message: `Your iamin365 subscription is renewed. Pay the first renewal invoice${due > 0 ? ` (${rupees(due)})` : ''} to make changes again; until then the dashboard is view only. Your data is kept.` };
        else if (subscription?.status === 'SUSPENDED') banner = { kind: 'SUSPENDED', message: 'Your subscription is suspended. Your data is kept; changes are paused until it is reactivated.' };
        else if (org?.billing_read_only) banner = { kind: 'READ_ONLY', message: `Payment of ${rupees(due)} is overdue and the grace period has ended. You can view and export; pay to make changes again.` };
        else if (org?.billing_past_due_since) banner = { kind: 'OVERDUE', message: `Payment of ${rupees(due)} is overdue since ${org.billing_past_due_since}. Pay by ${subscription?.figures.readOnlyFrom ?? ''} to avoid read-only access.` };
        else if (due > 0) banner = { kind: 'PAYMENT_DUE', message: `${rupees(due)} is due on ${firstOpen?.due_date ?? org?.billing_next_due_on}.` };
        return {
          subscription,
          banner: banner && { ...banner, amountDuePaise: due, dueOn: firstOpen?.due_date ?? null, invoiceId: firstOpen?.id ?? null, readOnlyFrom: subscription?.figures.readOnlyFrom ?? null },
          ...(await instructions()),
        };
      });
    },
  }),
  route({
    method: 'get',
    path: '/schedule',
    summary: 'The payment schedule of your current (or a past) subscription',
    access: 'admin',
    allow: READERS,
    query: z.object({ subscriptionId: z.guid().optional() }),
    handler: async ({ user, query }) => {
      const s = await one(query.subscriptionId ? `SELECT id FROM subscriptions WHERE id = $1 AND org_id = $2` : `SELECT id FROM subscriptions WHERE org_id = $2 AND current AND $1::uuid IS NULL`, [query.subscriptionId ?? null, user.orgId]);
      return { subscriptionId: s?.id ?? null, instalments: s ? await scheduleOf(getPool(), s.id) : [] };
    },
  }),
  route({
    method: 'get',
    path: '/invoices',
    summary: 'Your invoices and credit notes',
    access: 'admin',
    allow: READERS,
    query: z.object({ status: z.enum(['open', 'paid', 'all']).default('all'), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }),
    handler: async ({ user, query }) => {
      const where = query.status === 'open' ? `AND i.kind = 'TAX_INVOICE' AND i.status IN ('ISSUED', 'PARTIALLY_PAID')` : query.status === 'paid' ? `AND i.kind = 'TAX_INVOICE' AND i.status = 'PAID'` : '';
      const rows = await q(`SELECT i.*, (SELECT r.number FROM invoices r WHERE r.id = i.related_invoice_id) AS related_number, count(*) OVER () AS total_count FROM invoices i WHERE i.org_id = $1 ${where} ORDER BY i.issue_date DESC, i.number DESC LIMIT $2 OFFSET $3`, [user.orgId, query.limit, query.offset]);
      const today = billingToday();
      return { total: Number(rows[0]?.total_count ?? 0), items: rows.map((r) => presentInvoice(r, today)) };
    },
  }),
  route({
    method: 'get',
    path: '/invoices/:id',
    summary: 'One invoice or credit note, with its receipts and credit notes',
    access: 'admin',
    allow: READERS,
    params: idParams,
    scope: 'invoice',
    handler: async ({ params }) => {
      const today = billingToday();
      const inv = await invoiceView(getPool(), params.id, today);
      const receipts = (await receiptsOf(getPool(), (await one(`SELECT org_id FROM invoices WHERE id = $1`, [params.id])).org_id)).filter((r) => r.invoiceId === params.id);
      const creditNotes = (await q(`SELECT * FROM invoices WHERE related_invoice_id = $1 ORDER BY issue_date`, [params.id])).map((r) => presentInvoice(r, today));
      return { ...inv, receipts, creditNotes };
    },
  }),
  route({
    method: 'get',
    path: '/invoices/:id/pdf',
    summary: 'An invoice or credit note as PDF',
    access: 'admin',
    allow: READERS,
    raw: true,
    params: idParams,
    scope: 'invoice',
    handler: async ({ params, res, user, req }) => {
      const f = await invoiceFile(getPool(), params.id, billingToday());
      await audit({ actor: user, action: 'billing.invoice.download', resourceType: 'invoice', resourceId: params.id, req });
      sendPdf(res, f);
    },
  }),
  route({
    method: 'get',
    path: '/receipts',
    summary: 'Your payment receipts',
    access: 'admin',
    allow: READERS,
    handler: async ({ user }) => ({ items: await receiptsOf(getPool(), user.orgId) }),
  }),
  route({
    method: 'get',
    path: '/receipts/:id/pdf',
    summary: 'A payment receipt as PDF',
    access: 'admin',
    allow: READERS,
    raw: true,
    params: idParams,
    scope: 'receipt',
    handler: async ({ params, res }) => sendPdf(res, await receiptFile(getPool(), params.id, billingToday())),
  }),
  route({
    method: 'get',
    path: '/payments',
    summary: 'Your payment history (verified payments, refunds, failed attempts)',
    access: 'admin',
    allow: READERS,
    handler: async ({ user }) => {
      const items = (
        await q(`SELECT l.*, i.number AS invoice_number FROM billing_ledger_entries l LEFT JOIN invoices i ON i.id = l.invoice_id WHERE l.org_id = $1 AND l.kind <> 'ADJUSTMENT' ORDER BY l.occurred_at DESC LIMIT 500`, [user.orgId])
      ).map((l) => ({ id: l.id, kind: l.kind, invoiceId: l.invoice_id, invoiceNumber: l.invoice_number, amountPaise: Number(l.amount_paise), paymentId: l.payment_id, refundId: l.refund_id, method: l.method, provider: l.provider, reference: l.reference, reason: l.reason, occurredAt: l.occurred_at }));
      // The payments area's own table (migration 052), when it is there; read under the same row security.
      const hasPayments = (await one(`SELECT to_regclass('public.payments') IS NOT NULL AS ok`))?.ok && (await one(`SELECT has_table_privilege('payments', 'SELECT') AS ok`))?.ok;
      const gatewayPayments = hasPayments ? (await q(`SELECT to_jsonb(p) AS p FROM payments p WHERE p.org_id = $1 LIMIT 500`, [user.orgId])).map((r) => r.p) : [];
      return { items, gatewayPayments };
    },
  }),
  route({
    method: 'get',
    path: '/profile',
    summary: 'Your billing contact (name, e-mail, address, state, GSTIN on invoices)',
    access: 'admin',
    allow: READERS,
    handler: ({ user }) => presentProfile(getPool(), user.orgId),
  }),
  route({
    method: 'put',
    path: '/profile',
    summary: 'Change your billing contact (owner; audited; a changed billing e-mail is announced to the previous one)',
    access: 'admin',
    ownerOnly: true,
    body: profileBody,
    handler: async ({ user, body, req }) => {
      const r = await tx(async (db) => {
        const out = await saveProfile(db, user.orgId, body, { userId: user.id });
        await audit({ actor: user, action: 'billing.profile.update', resourceType: 'company_billing_profile', resourceId: user.orgId, before: out.before, after: out.after, req }, db);
        return out;
      });
      const old = r.before.billingEmail;
      if (old && old.toLowerCase() !== body.billingEmail.toLowerCase()) {
        await queueEmail({
          template: 'account_security_notice',
          to: old,
          orgId: user.orgId,
          category: 'billing',
          dedupeKey: `billing-email-change:${user.orgId}:${Date.now()}`,
          // `event` and `occurredAt` are the template's required fields (API-CONTRACT-MAIL.md); without them the mail is refused.
          data: { event: `The billing e-mail of your company was changed to ${body.billingEmail} by ${user.email}`, occurredAt: new Date().toISOString(), recipientName: null, subject: 'Your iamin365 billing e-mail was changed', text: `${user.fullName} (${user.email}) changed the billing e-mail of your company from ${old} to ${body.billingEmail}. If this was not expected, contact iamin365 support.`, changedBy: user.email, newEmail: body.billingEmail },
        }).catch((err) => {
          if (billingMailErrorsThrow()) throw err;
          return null;
        });
      }
      return r.after;
    },
  }),
  route({
    method: 'get',
    path: '/payment-instructions',
    summary: 'How to pay iamin365 (bank details, instructions) and whom to ask',
    access: 'admin',
    allow: READERS,
    handler: () => instructions(),
  }),
]);
