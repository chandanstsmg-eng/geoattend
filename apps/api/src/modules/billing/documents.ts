/** Loads an invoice, credit note or receipt with what its PDF prints, and renders it. */
import { one, q, type Queryable } from '../../db/pool.js';
import { notFound } from '../../lib/errors.js';
import { loadInvoice, presentInvoice } from './invoices.js';
import { invoicePdf, receiptPdf } from './pdf.js';

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-');

export async function invoiceView(db: Queryable, id: string, today: string) {
  const row = await loadInvoice(id, db);
  const last = await one(`SELECT reference, paid_at, method FROM payment_receipts WHERE invoice_id = $1 ORDER BY paid_at DESC, issued_at DESC LIMIT 1`, [id], db);
  return presentInvoice(row, today, last);
}

export async function invoiceFile(db: Queryable, id: string, today: string) {
  const inv = await invoiceView(db, id, today);
  const related = inv.relatedInvoiceId ? await one(`SELECT number, issue_date FROM invoices WHERE id = $1`, [inv.relatedInvoiceId], db) : null;
  const pdf = await invoicePdf(inv, { related: related ? { number: related.number, issueDate: related.issue_date } : null });
  return { filename: `${inv.kind === 'CREDIT_NOTE' ? 'credit-note' : 'invoice'}-${safe(inv.number)}.pdf`, content: pdf, invoice: inv };
}

export function presentReceipt(r: any) {
  return {
    id: r.id,
    number: r.number,
    invoiceId: r.invoice_id,
    invoiceNumber: r.invoice_number ?? null,
    paymentId: r.payment_id,
    amountPaise: Number(r.amount_paise),
    appliedPaise: Number(r.applied_paise),
    creditPaise: Number(r.credit_paise),
    method: r.method,
    provider: r.provider,
    reference: r.reference,
    paidAt: r.paid_at,
    issuedAt: r.issued_at,
  };
}

export async function receiptFile(db: Queryable, id: string, today: string) {
  const r = await one(`SELECT pr.*, i.number AS invoice_number FROM payment_receipts pr JOIN invoices i ON i.id = pr.invoice_id WHERE pr.id = $1`, [id], db);
  if (!r) throw notFound('Receipt');
  const inv = await invoiceView(db, r.invoice_id, today);
  const rec = presentReceipt(r);
  const pdf = await receiptPdf(rec, inv);
  return { filename: `receipt-${safe(rec.number)}.pdf`, content: pdf, receipt: rec };
}

export const receiptsOf = async (db: Queryable, orgId: string) =>
  (await q(`SELECT pr.*, i.number AS invoice_number FROM payment_receipts pr JOIN invoices i ON i.id = pr.invoice_id WHERE pr.org_id = $1 ORDER BY pr.issued_at DESC`, [orgId], db)).map(presentReceipt);

export function sendPdf(res: any, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', f.content.length);
  res.end(f.content);
}
