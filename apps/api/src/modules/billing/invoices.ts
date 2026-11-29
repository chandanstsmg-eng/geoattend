/**
 * Invoices, credit notes and receipts.
 *
 *  - Numbers: gap-free per kind and financial year, from invoice_sequences, taken INSIDE the issuing transaction. The
 *    counter row stays locked until that transaction ends, so two issuers wait for each other, and a rolled-back
 *    issue gives its number back (no gap). Format `TS/2026-27/00001` (≤ 16 characters, CGST rule 46(b)).
 *  - Seller and buyer are copied onto the invoice when it is issued; later changes to either never alter it.
 *  - GST only when the seller GSTIN is configured; CGST+SGST within a state, IGST across states (money.ts gstSplit).
 *  - Issued invoices are never edited (database trigger). A mistake is corrected by voiding with a credit note.
 */
import { one, q, type Queryable } from '../../db/pool.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { documentNumber, financialYear, gstSplit, stateName, type SupplyType } from './money.js';
import { getInvoicing, getSeller } from './settings.js';
import { payLink } from './notify.js';

export type DocKind = 'TAX_INVOICE' | 'CREDIT_NOTE' | 'RECEIPT';

/** The next number of `kind` for the financial year of `issueDate`. Call inside the issuing transaction. */
export async function nextNumber(db: Queryable, kind: DocKind, issueDate: string) {
  const fy = financialYear(issueDate);
  const r = await one(
    `INSERT INTO invoice_sequences (kind, fy, last_value) VALUES ($1, $2, 1)
     ON CONFLICT (kind, fy) DO UPDATE SET last_value = invoice_sequences.last_value + 1, updated_at = now()
     RETURNING last_value`,
    [kind, fy],
    db,
  );
  const s = await getInvoicing(db);
  const prefix = kind === 'TAX_INVOICE' ? s.invoicePrefix : kind === 'CREDIT_NOTE' ? s.creditNotePrefix : s.receiptPrefix;
  return { number: documentNumber(prefix, fy, Number(r!.last_value)), fy };
}

export interface Buyer { name: string; address: string | null; stateCode: string | null; stateName: string | null; gstin: string | null; email: string | null; phone: string | null }

/** The buyer as it stands now: the company's billing contact, falling back to its registration details. */
export async function buyerFor(orgId: string, db: Queryable): Promise<Buyer> {
  const o = await one(
    `SELECT o.name, o.registration, p.billing_name, p.billing_email, p.phone, p.address, p.state_code, p.postal_code, p.gstin
     FROM organizations o LEFT JOIN company_billing_profiles p ON p.org_id = o.id WHERE o.id = $1`,
    [orgId],
    db,
  );
  if (!o) throw notFound('Company');
  const reg = o.registration ?? {};
  const regAddress = [reg.addressLine, reg.city, reg.state, reg.postalCode].filter(Boolean).join(', ') || null;
  const address = o.address ? [o.address, o.postal_code].filter(Boolean).join(' ') : regAddress;
  const stateCode = o.state_code ?? (o.gstin ? String(o.gstin).slice(0, 2) : null);
  return {
    name: o.billing_name || reg.legalName || o.name,
    address,
    stateCode,
    stateName: stateName(stateCode),
    gstin: o.gstin ?? null,
    email: o.billing_email ?? reg.contactEmail ?? null,
    phone: o.phone ?? reg.contactPhone ?? null,
  };
}

const INVOICE_COLS = `i.*, (SELECT r.number FROM invoices r WHERE r.id = i.related_invoice_id) AS related_number`;

export async function loadInvoice(id: string, db: Queryable, opts: { forUpdate?: boolean; orgId?: string } = {}) {
  const r = await one(`SELECT ${opts.forUpdate ? 'i.*' : INVOICE_COLS} FROM invoices i WHERE i.id = $1 ${opts.orgId ? 'AND i.org_id = $2' : ''} ${opts.forUpdate ? 'FOR UPDATE' : ''}`, opts.orgId ? [id, opts.orgId] : [id], db);
  if (!r) throw notFound('Invoice');
  return r;
}

export const outstandingOf = (i: { kind: string; status: string; total_paise: number; paid_paise: number; credited_paise: number }) =>
  i.kind === 'TAX_INVOICE' && i.status !== 'VOID' ? Math.max(0, Number(i.total_paise) - Number(i.paid_paise) - Number(i.credited_paise)) : 0;

export function invoiceStatus(i: { status: string; total_paise: number; paid_paise: number; credited_paise: number }) {
  if (i.status === 'VOID') return 'VOID';
  if (Number(i.paid_paise) + Number(i.credited_paise) >= Number(i.total_paise)) return 'PAID';
  return Number(i.paid_paise) > 0 ? 'PARTIALLY_PAID' : 'ISSUED';
}

export function presentInvoice(i: any, today?: string, lastPayment?: { reference: string; paid_at: string; method: string } | null) {
  const outstanding = outstandingOf(i);
  return {
    id: i.id,
    number: i.number,
    kind: i.kind,
    title: i.kind === 'CREDIT_NOTE' ? 'Credit note' : i.seller?.gstin ? 'Tax invoice' : 'Invoice',
    issueDate: i.issue_date,
    dueDate: i.due_date,
    periodFrom: i.period_from,
    periodTo: i.period_to,
    seller: i.seller,
    buyer: i.buyer,
    lines: i.lines,
    supplyType: i.supply_type as SupplyType,
    placeOfSupply: i.place_of_supply,
    placeOfSupplyName: stateName(i.place_of_supply),
    gstRateBp: i.gst_rate_bp,
    taxablePaise: Number(i.taxable_paise),
    cgstPaise: Number(i.cgst_paise),
    sgstPaise: Number(i.sgst_paise),
    igstPaise: Number(i.igst_paise),
    totalPaise: Number(i.total_paise),
    paidPaise: Number(i.paid_paise),
    creditedPaise: Number(i.credited_paise),
    outstandingPaise: outstanding,
    status: i.status,
    overdue: !!(today && outstanding > 0 && i.due_date && i.due_date < today),
    subscriptionId: i.subscription_id,
    instalmentId: i.instalment_id,
    relatedInvoiceId: i.related_invoice_id,
    relatedInvoiceNumber: i.related_number ?? null,
    reason: i.reason,
    voidReason: i.void_reason,
    voidedAt: i.voided_at,
    payLink: i.kind === 'TAX_INVOICE' && outstanding > 0 ? payLink(i.id) : null,
    lastPayment: lastPayment ? { reference: lastPayment.reference, paidAt: lastPayment.paid_at, method: lastPayment.method } : null,
    createdAt: i.created_at,
  };
}

/**
 * Issues the tax invoice of an instalment (once: an instalment that already has one is returned as is).
 * Returns the invoice row, and whether it was new.
 */
export async function issueInvoiceForInstalment(db: Queryable, instalmentId: string, issueDate: string, adminId: string | null = null) {
  const inst = await one(
    `SELECT si.*, s.plan_snapshot, bp.sac_code AS live_sac, bp.gst_rate_bp AS live_rate, (SELECT count(*)::int FROM subscription_instalments x WHERE x.subscription_id = si.subscription_id) AS of_n
     FROM subscription_instalments si JOIN subscriptions s ON s.id = si.subscription_id JOIN billing_plans bp ON bp.id = s.plan_id WHERE si.id = $1 FOR UPDATE OF si`,
    [instalmentId],
    db,
  );
  if (!inst) throw notFound('Instalment');
  if (inst.invoice_id) return { invoice: await loadInvoice(inst.invoice_id, db), created: false };
  if (!['SCHEDULED', 'DUE', 'OVERDUE'].includes(inst.status)) throw conflict('NOT_BILLABLE', `This instalment is ${inst.status.toLowerCase()} and is not invoiced.`);
  // The SAC and GST rate are tax classification, not price: the plan's current values apply (a CA may confirm them
  // after a company subscribed); the price and term stay as agreed (snapshot).
  const plan = { ...inst.plan_snapshot, sacCode: inst.live_sac ?? inst.plan_snapshot.sacCode ?? null, gstRateBp: inst.live_rate ?? inst.plan_snapshot.gstRateBp ?? 0 };
  const seller = await getSeller(db);
  const buyer = await buyerFor(inst.org_id, db);
  const taxable = Number(inst.amount_paise);
  // A registered seller's tax invoice needs the SAC (rule 46(g)); it is configured by the platform, never guessed.
  if (seller.gstin && Number(plan.gstRateBp ?? 0) > 0 && !plan.sacCode) {
    throw conflict('SAC_REQUIRED', `Plan ${plan.name} has no SAC code. Enter the SAC confirmed by your CA on the plan before tax invoices can be issued.`);
  }
  const g = gstSplit(taxable, Number(plan.gstRateBp ?? 0), seller.gstin, seller.stateCode, buyer.stateCode);
  const { number, fy } = await nextNumber(db, 'TAX_INVOICE', issueDate);
  const lines = [
    {
      description: `${plan.name} subscription, ${inst.period_from} to ${inst.period_to}${inst.of_n > 1 ? ` (instalment ${inst.seq} of ${inst.of_n})` : ''}`,
      sacCode: plan.sacCode ?? null,
      quantity: 1,
      ratePaise: taxable,
      taxablePaise: taxable,
    },
  ];
  const invoice = await one(
    `INSERT INTO invoices (org_id, number, kind, fy, subscription_id, instalment_id, issue_date, due_date, period_from, period_to, seller, buyer, lines,
                           supply_type, place_of_supply, gst_rate_bp, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, status, created_by)
     VALUES ($1,$2,'TAX_INVOICE',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'ISSUED',$21) RETURNING *`,
    [
      inst.org_id, number, fy, inst.subscription_id, inst.id, issueDate, inst.due_on, inst.period_from, inst.period_to,
      JSON.stringify(seller), JSON.stringify(buyer), JSON.stringify(lines), g.supplyType, g.placeOfSupply, g.rateBp,
      taxable, g.cgst, g.sgst, g.igst, taxable + g.cgst + g.sgst + g.igst, adminId,
    ],
    db,
  );
  await q(`UPDATE subscription_instalments SET invoice_id = $2, status = CASE WHEN status = 'SCHEDULED' THEN 'DUE' ELSE status END, updated_at = now() WHERE id = $1`, [inst.id, invoice!.id], db);
  return { invoice: invoice!, created: true };
}

/**
 * A credit note against a tax invoice for `amountPaise` (gross). Its taxable part and tax follow the invoice's
 * proportions and add up to the amount exactly.
 */
export async function issueCreditNote(db: Queryable, inv: any, amountPaise: number, reason: string, issueDate: string, adminId: string | null) {
  if (amountPaise <= 0) throw new HttpError(400, 'BAD_AMOUNT', 'A credit note needs an amount above zero.');
  const total = Number(inv.total_paise);
  const taxable = total === 0 ? 0 : Math.round((amountPaise * Number(inv.taxable_paise)) / total);
  const tax = amountPaise - taxable;
  const cgst = inv.supply_type === 'INTRA_STATE' ? Math.floor(tax / 2) : 0;
  const sgst = inv.supply_type === 'INTRA_STATE' ? tax - cgst : 0;
  const igst = inv.supply_type === 'INTER_STATE' ? tax : 0;
  const { number, fy } = await nextNumber(db, 'CREDIT_NOTE', issueDate);
  const lines = [{ description: `Credit against invoice ${inv.number}: ${reason}`, sacCode: inv.lines?.[0]?.sacCode ?? null, quantity: 1, ratePaise: taxable, taxablePaise: taxable }];
  const cn = await one(
    `INSERT INTO invoices (org_id, number, kind, fy, subscription_id, instalment_id, related_invoice_id, issue_date, due_date, period_from, period_to, seller, buyer, lines,
                           supply_type, place_of_supply, gst_rate_bp, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, status, reason, created_by)
     VALUES ($1,$2,'CREDIT_NOTE',$3,$4,$5,$6,$7,NULL,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'ISSUED',$21,$22) RETURNING *`,
    [
      inv.org_id, number, fy, inv.subscription_id, inv.instalment_id, inv.id, issueDate, inv.period_from, inv.period_to,
      JSON.stringify(inv.seller), JSON.stringify(inv.buyer), JSON.stringify(lines), inv.supply_type, inv.place_of_supply, inv.gst_rate_bp,
      taxable, cgst, sgst, igst, amountPaise, reason, adminId,
    ],
    db,
  );
  return cn!;
}

/**
 * Brings an invoice's paid and credited amounts to the given values, and its instalment with it.
 * The instalment's paid amount is the share of its (pre-GST) amount that is settled: exact once the invoice is fully
 * settled, rounded DOWN before that, so the amount paid never reaches the commitment while anything is unpaid.
 */
export async function setInvoiceSettlement(db: Queryable, invoiceId: string, paidPaise: number, creditedPaise: number) {
  const inv = await one(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId], db);
  const status = invoiceStatus({ ...inv, paid_paise: paidPaise, credited_paise: creditedPaise });
  await q(`UPDATE invoices SET paid_paise = $2, credited_paise = $3, status = $4, updated_at = now() WHERE id = $1`, [invoiceId, paidPaise, creditedPaise, status], db);
  if (!inv.instalment_id) return;
  const inst = await one(`SELECT * FROM subscription_instalments WHERE id = $1 FOR UPDATE`, [inv.instalment_id], db);
  if (!inst || inst.invoice_id !== invoiceId) return;
  const amount = Number(inst.amount_paise);
  const total = Number(inv.total_paise);
  const creditedTaxable = Number((await one(`SELECT COALESCE(sum(taxable_paise), 0)::bigint AS t FROM invoices WHERE related_invoice_id = $1 AND kind = 'CREDIT_NOTE'`,[invoiceId], db))!.t);
  const credited = Math.min(amount, creditedTaxable);
  const settled = paidPaise + creditedPaise >= total;
  let paid = settled ? amount - credited : total === 0 ? 0 : Math.floor((paidPaise * amount) / total);
  if (!settled && amount - credited > 0) paid = Math.min(paid, amount - credited - 1);
  paid = Math.max(0, Math.min(paid, amount - credited));
  await q(`UPDATE subscription_instalments SET paid_paise = $2, credited_paise = $3, updated_at = now() WHERE id = $1`, [inst.id, paid, credited], db);
}
