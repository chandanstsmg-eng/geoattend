/**
 * Money figures shared by the billing dashboard (platform-billing.routes.ts) and the platform console's insights
 * (modules/platform/insights.ts), so both always count the same way. SQL fragments only; no I/O.
 */

/**
 * A subscription's monthly value (MRR contribution) in paise: its commitment (list price less discount, excluding GST)
 * spread evenly over the term's months. NULL for terms of no months (trials), which add nothing.
 */
export const monthlyValueSql = (s = 's') =>
  `CASE WHEN (${s}.plan_snapshot->>'termMonths')::int > 0 THEN round(${s}.commitment_paise::numeric / (${s}.plan_snapshot->>'termMonths')::int) END`;

/** Subscription statuses whose monthly value counts as MRR today (the billing dashboard's rule). */
export const MRR_STATUSES_SQL = `('ACTIVE', 'PAST_DUE')`;

/** A ledger entry's effect on money received: payments and over-payment credit in, refunds out (paise). */
export const ledgerReceivedSql = (l = 'l') =>
  `CASE WHEN ${l}.kind IN ('PAYMENT', 'CREDIT') THEN ${l}.amount_paise WHEN ${l}.kind IN ('REFUND', 'REFUND_CREDIT') THEN -${l}.amount_paise ELSE 0 END`;

/** An issued tax invoice's open balance today (paise). */
export const invoiceOpenSql = (i = 'i') => `(${i}.total_paise - ${i}.paid_paise - ${i}.credited_paise)`;
/** Tax invoices that still have something to pay. */
export const openInvoiceWhere = (i = 'i') => `${i}.kind = 'TAX_INVOICE' AND ${i}.status IN ('ISSUED', 'PARTIALLY_PAID')`;
