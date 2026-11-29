/**
 * An invoice and a receipt of a company, written as the platform would (migration 051), for the cross-company tests
 * that attack every route with a `scope` (invoice, receipt).
 */
import crypto from 'node:crypto';
import { one } from '../src/db/pool.js';

export async function billingDocs(orgId: string, tag: string) {
  const n = crypto.randomBytes(3).toString('hex');
  const invoice = await one(
    `INSERT INTO invoices (org_id, number, kind, fy, issue_date, due_date, seller, buyer, lines, supply_type, gst_rate_bp, taxable_paise, total_paise, paid_paise, status)
     VALUES ($1, $2, 'TAX_INVOICE', '2026-27', '2026-11-01', '2026-11-08', '{}', $3, '[]', 'NO_GST', 0, 100000, 100000, 100, 'PARTIALLY_PAID') RETURNING id`,
    [orgId, `T/${n}`, JSON.stringify({ name: `Buyer ${tag}` })],
  );
  const receipt = await one(
    `INSERT INTO payment_receipts (org_id, number, invoice_id, payment_id, amount_paise, applied_paise, method, provider, reference, paid_at)
     VALUES ($1, $2, $3, $4, 100, 100, 'upi', 'MOCK', $5, now()) RETURNING id`,
    [orgId, `R/${n}`, invoice.id, `pay-${n}-${tag}`, `Ref ${tag}`],
  );
  return { invoice: invoice.id as string, receipt: receipt.id as string };
}
