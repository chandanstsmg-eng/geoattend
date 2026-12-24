/**
 * Pure logic for the platform console's billing screens (plans, company billing, reports, settings):
 * money in Indian grouping, status labels, and form validation. No React, no fetch: tested with
 * node --test (platform-billing.test.ts). Money is always integer paise, as the API sends it.
 */

// ── Money ──

/** "12345678" → "1,23,45,678" (Indian grouping: last three digits, then pairs). */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const parts: string[] = [];
  while (rest.length > 2) {
    parts.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest) parts.unshift(rest);
  return `${parts.join(',')},${last3}`;
}

/**
 * Paise as rupees: "₹24,000" for whole rupees, "₹1,47,412.90" when there are paise (always two decimals),
 * "−₹500" for a negative amount (credit notes, refunds). `decimals: 'always'` forces ".00" (invoice tables).
 * null/undefined → "—".
 */
export function fmtINR(paise: number | null | undefined, opts: { decimals?: 'auto' | 'always' | 'never' } = {}): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—';
  const p = Math.round(paise);
  const neg = p < 0;
  const abs = Math.abs(p);
  const decimals = opts.decimals ?? 'auto';
  let rupees = Math.floor(abs / 100);
  let fraction = abs % 100;
  if (decimals === 'never' && fraction) {
    rupees += fraction >= 50 ? 1 : 0;
    fraction = 0;
  }
  const showFraction = decimals === 'always' || (decimals === 'auto' && fraction !== 0);
  const text = `₹${groupIndian(String(rupees))}${showFraction ? `.${String(fraction).padStart(2, '0')}` : ''}`;
  return neg ? `−${text}` : text;
}

/** Compact for KPI tiles: ₹950, ₹12.5K, ₹3.2L, ₹1.05Cr (lakh / crore, as Indian finance reads them). */
export function fmtINRCompact(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—';
  const neg = paise < 0;
  const r = Math.abs(paise) / 100;
  const trim = (n: number, d: number) => n.toFixed(d).replace(/\.?0+$/, '');
  let t: string;
  if (r >= 1e7) t = `₹${trim(r / 1e7, 2)}Cr`;
  else if (r >= 1e5) t = `₹${trim(r / 1e5, 2)}L`;
  else if (r >= 1e4) t = `₹${trim(r / 1e3, 1)}K`;
  else return fmtINR(paise, { decimals: 'never' });
  return neg ? `−${t}` : t;
}

/**
 * What was typed in a rupee box → paise. Accepts "24000", "24,000", "₹ 2,000.5", "1,47,412.90".
 * Returns null when it is not a non-negative amount with at most two decimals.
 */
export function rupeesToPaise(input: string): number | null {
  const s = input.replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [r, f = ''] = s.split('.');
  const paise = Number(r) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Paise → the value a rupee input shows: 2400000 → "24000", 247 → "2.47". */
export function paiseToInput(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '';
  const r = Math.floor(Math.abs(paise) / 100);
  const f = Math.abs(paise) % 100;
  return `${paise < 0 ? '-' : ''}${r}${f ? `.${String(f).padStart(2, '0')}` : ''}`;
}

/** GST rate in basis points → "18%", "12.5%". */
export const fmtRateBp = (bp: number | null | undefined) => (bp === null || bp === undefined ? '—' : `${Number((bp / 100).toFixed(2))}%`);

/** A percentage as typed ("18", "12.5") → basis points, or null. */
export function percentToBp(input: string): number | null {
  const s = input.trim().replace(/%$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp <= 10000 ? bp : null;
}

// ── Labels and tones ──

export type Tone = 'gray' | 'green' | 'blue' | 'amber' | 'orange' | 'red' | 'navy' | 'purple';
type Label = { label: string; tone: Tone; hint?: string };

export const BILLING_TYPES = ['MONTHLY', 'QUARTERLY', 'ANNUAL', 'ANNUAL_MONTHLY_INSTALMENTS', 'CUSTOM', 'TRIAL'] as const;
export type BillingType = (typeof BILLING_TYPES)[number];
export const BILLING_TYPE_LABEL: Record<BillingType, string> = {
  MONTHLY: 'Monthly',
  QUARTERLY: 'Quarterly',
  ANNUAL: 'Annual (paid at once)',
  ANNUAL_MONTHLY_INSTALMENTS: 'Annual, paid monthly',
  CUSTOM: 'Custom',
  TRIAL: 'Trial',
};
/** The term and instalments a billing type implies (CUSTOM is whatever is typed). */
export const BILLING_TYPE_DEFAULTS: Record<BillingType, { termMonths: number; instalments: number } | null> = {
  MONTHLY: { termMonths: 1, instalments: 1 },
  QUARTERLY: { termMonths: 3, instalments: 1 },
  ANNUAL: { termMonths: 12, instalments: 1 },
  ANNUAL_MONTHLY_INSTALMENTS: { termMonths: 12, instalments: 12 },
  CUSTOM: null,
  TRIAL: { termMonths: 1, instalments: 0 },
};

export const SUBSCRIPTION_STATUS: Record<string, Label> = {
  TRIAL: { label: 'Trial', tone: 'blue' },
  ACTIVE: { label: 'Active', tone: 'green' },
  PAST_DUE: { label: 'Past due', tone: 'orange', hint: 'An instalment is overdue; full access continues during the grace days.' },
  SUSPENDED: { label: 'Suspended', tone: 'red', hint: 'Read-only for administrators; employees keep recording attendance.' },
  EXPIRED: { label: 'Expired', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'gray' },
};

export const INSTALMENT_STATUS: Record<string, Label> = {
  SCHEDULED: { label: 'Scheduled', tone: 'gray' },
  DUE: { label: 'Due', tone: 'amber' },
  PARTIALLY_PAID: { label: 'Partly paid', tone: 'amber' },
  PAID: { label: 'Paid', tone: 'green' },
  OVERDUE: { label: 'Overdue', tone: 'red' },
  WAIVED: { label: 'Waived', tone: 'purple' },
  CANCELLED: { label: 'Cancelled', tone: 'gray' },
};

export const INVOICE_STATUS: Record<string, Label> = {
  ISSUED: { label: 'Unpaid', tone: 'amber' },
  PARTIALLY_PAID: { label: 'Partly paid', tone: 'amber' },
  PAID: { label: 'Paid', tone: 'green' },
  VOID: { label: 'Void', tone: 'gray' },
};

export const PAYMENT_STATUS: Record<string, Label> = {
  CREATED: { label: 'Started', tone: 'gray' },
  PENDING: { label: 'Pending', tone: 'amber' },
  AUTHORIZED: { label: 'Authorised', tone: 'blue' },
  CAPTURED: { label: 'Received', tone: 'green' },
  SUCCEEDED: { label: 'Received', tone: 'green' },
  PAID: { label: 'Received', tone: 'green' },
  FAILED: { label: 'Failed', tone: 'red' },
  REFUNDED: { label: 'Refunded', tone: 'purple' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'purple' },
};

export const EMAIL_STATUS: Record<string, Label> = {
  QUEUED: { label: 'Queued', tone: 'gray' },
  SENDING: { label: 'Sending', tone: 'blue' },
  SENT: { label: 'Sent', tone: 'green' },
  DELIVERED: { label: 'Delivered', tone: 'green' },
  FAILED: { label: 'Failed', tone: 'red' },
  BOUNCED: { label: 'Bounced', tone: 'red' },
  COMPLAINED: { label: 'Complaint', tone: 'red' },
  SUPPRESSED: { label: 'Suppressed', tone: 'orange' },
  SKIPPED: { label: 'Skipped', tone: 'gray' },
};

export const REFUND_STATUS: Record<string, Label> = {
  PENDING: { label: 'Refund pending', tone: 'amber' },
  PROCESSED: { label: 'Refunded', tone: 'purple' },
  FAILED: { label: 'Refund failed', tone: 'red' },
};

export const LEDGER_KIND: Record<string, Label> = {
  PAYMENT: { label: 'Payment', tone: 'green' },
  CREDIT: { label: 'Credit note', tone: 'purple' },
  CREDIT_APPLIED: { label: 'Credit used', tone: 'blue' },
  REFUND: { label: 'Refund', tone: 'purple' },
  REFUND_CREDIT: { label: 'Refund of credit', tone: 'purple' },
  PAYMENT_FAILED: { label: 'Failed payment', tone: 'red' },
  ADJUSTMENT: { label: 'Adjustment', tone: 'gray' },
};

export const RECON_KIND: Record<string, Label> = {
  MISSING_LOCALLY: { label: 'Not in iamin365', tone: 'red', hint: 'The gateway has a payment we have no record of. Sync it to apply it to its invoice.' },
  NOT_APPLIED: { label: 'Not applied', tone: 'red', hint: 'We know the payment but it was not applied to an invoice. Sync it.' },
  STATUS_DIFFERS: { label: 'Status differs', tone: 'amber' },
  AMOUNT_DIFFERS: { label: 'Amount differs', tone: 'red' },
  MISSING_AT_GATEWAY: { label: 'Not at the gateway', tone: 'amber' },
};

export const SUPPRESSION_REASON: Record<string, Label> = {
  HARD_BOUNCE: { label: 'Hard bounce', tone: 'red' },
  SPAM_COMPLAINT: { label: 'Spam complaint', tone: 'red' },
  PROVIDER_INACTIVE: { label: 'Deactivated by provider', tone: 'orange' },
  MANUAL: { label: 'Added by hand', tone: 'gray' },
};

/** Readable template name: "payment_reminder" → "Payment reminder". */
export const templateLabel = (t: string) => (t === 'otp' ? 'Sign-in or verification code' : t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, ' '));

const prettify = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');

/** The label for a status code from one of the tables above; an unknown code reads as itself ("Some status"). */
export function statusLabel(table: Record<string, Label>, code: string | null | undefined): Label {
  if (!code) return { label: '—', tone: 'gray' };
  return table[code] ?? { label: prettify(code), tone: 'gray' };
}

/**
 * The status an instalment should show today. The API's own status wins, except that a DUE or SCHEDULED
 * instalment whose due date has passed and is not fully paid shows as Overdue (the overdue job runs once a
 * day; the screen should not say "Due" the morning after).
 */
export function instalmentStatus(i: { status: string; dueOn: string; amountPaise: number; paidPaise: number }, today: string): string {
  if (['PAID', 'WAIVED', 'CANCELLED'].includes(i.status)) return i.status;
  if (i.paidPaise >= i.amountPaise && i.amountPaise > 0) return 'PAID';
  if (i.dueOn < today) return 'OVERDUE';
  if (i.paidPaise > 0) return 'PARTIALLY_PAID';
  return i.status;
}

/** "Nov 2026" from a due date, for the Month column of the instalment schedule. */
export function monthLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(date);
  if (!m) return date;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[Number(m[2]) - 1]} ${m[1]}`;
}

/** ISO date + n days. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The last day covered by a term of `months` starting on `start`: the same day `months` later, minus one
 * (1 Dec → 30 Nov next year). A start late in the month is clamped to the target month's end first
 * (31 Jan + 1 month → 28 Feb → ends 27 Feb).
 */
export function termEnd(start: string, months: number): string {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return addDays(target.toISOString().slice(0, 10), -1);
}

/** Days between two ISO dates (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/** "Due in 3 days", "Due today", "4 days overdue". */
export function dueText(dueOn: string, today: string): string {
  const d = daysBetween(today, dueOn);
  if (d === 0) return 'Due today';
  if (d > 0) return `Due in ${d} day${d === 1 ? '' : 's'}`;
  return `${-d} day${d === -1 ? '' : 's'} overdue`;
}

/** Totals of a schedule: what the commitment is, what is paid, what is left, what is overdue. */
export function scheduleTotals(rows: Array<{ status: string; dueOn: string; amountPaise: number; paidPaise: number }>, today: string) {
  let total = 0;
  let paid = 0;
  let overdue = 0;
  for (const r of rows) {
    if (r.status === 'CANCELLED' || r.status === 'WAIVED') continue;
    total += r.amountPaise;
    paid += Math.min(r.paidPaise, r.amountPaise);
    if (instalmentStatus(r, today) === 'OVERDUE') overdue += r.amountPaise - r.paidPaise;
  }
  return { totalPaise: total, paidPaise: paid, pendingPaise: total - paid, overduePaise: overdue };
}

// ── Validation ──

export type Errors<K extends string> = Partial<Record<K, string>>;
export const hasErrors = (e: Record<string, string | undefined>) => Object.values(e).some(Boolean);

const intIn = (v: string, min: number, max: number) => /^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= max;

export interface PlanForm {
  code: string;
  name: string;
  billingType: BillingType;
  termMonths: string;
  trialDays: string; // TRIAL plans only
  price: string; // rupees as typed, excluding GST
  instalments: string;
  editionCode: string;
  /** null: the edition's modules; otherwise this plan's own. */
  features: Record<'announcements' | 'tasks' | 'overtime' | 'payroll', boolean> | null;
  employeeLimit: string; // blank = no limit
  supervisorLimit: string;
  gstRate: string; // percent as typed
  sacCode: string;
  graceDays: string; // blank = the platform default
  autoRenew: boolean;
  renewalAdvanceDays: string;
  isActive: boolean;
  sortOrder: string;
  description: string;
}

export function validatePlan(f: PlanForm): Errors<keyof PlanForm> {
  const e: Errors<keyof PlanForm> = {};
  if (!/^[A-Z0-9][A-Z0-9_]{1,39}$/.test(f.code.trim())) e.code = 'Use 2–40 capital letters, digits or _ (for example STANDARD_ANNUAL).';
  if (f.name.trim().length < 2) e.name = 'Give the plan a name.';
  if (!BILLING_TYPES.includes(f.billingType)) e.billingType = 'Choose a billing type.';
  if (!intIn(f.termMonths, 1, 120)) e.termMonths = 'Between 1 and 120 months.';
  const price = rupeesToPaise(f.price);
  if (price === null) e.price = 'An amount in rupees, up to two decimals.';
  else if (f.billingType !== 'TRIAL' && price === 0) e.price = 'A paid plan needs a price (use a Trial plan for free).';
  if (f.billingType === 'TRIAL') {
    if (!intIn(f.instalments, 0, 120)) e.instalments = 'A whole number.';
  } else if (!intIn(f.instalments, 1, 120)) e.instalments = 'At least 1.';
  else if (!e.termMonths && Number(f.instalments) > Number(f.termMonths)) e.instalments = 'No more instalments than months in the term.';
  if (!f.editionCode) e.editionCode = 'Choose the edition this plan gives.';
  if (f.employeeLimit.trim() && !intIn(f.employeeLimit, 0, 1_000_000)) e.employeeLimit = 'A whole number, or blank for no limit.';
  if (f.supervisorLimit.trim() && !intIn(f.supervisorLimit, 0, 1_000_000)) e.supervisorLimit = 'A whole number, or blank for no limit.';
  if (percentToBp(f.gstRate) === null) e.gstRate = 'A percentage from 0 to 100 (for example 18).';
  if (f.sacCode.trim() && !/^\d{4,8}$/.test(f.sacCode.trim())) e.sacCode = '4 to 8 digits, or blank until it is confirmed.';
  if (f.graceDays.trim() && !intIn(f.graceDays, 0, 90)) e.graceDays = 'Between 0 and 90 days, or blank for the platform default.';
  if (f.billingType === 'TRIAL' && !intIn(f.trialDays, 1, 365)) e.trialDays = 'Between 1 and 365 days.';
  if (!intIn(f.renewalAdvanceDays || '0', 0, 90)) e.renewalAdvanceDays = 'Between 0 and 90 days.';
  if (f.sortOrder.trim() && !intIn(f.sortOrder, 0, 9999)) e.sortOrder = 'A whole number.';
  return e;
}

export const FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL', 'CUSTOM', 'NONE'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const FREQUENCY_LABEL: Record<Frequency, string> = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', ANNUAL: 'Annual', CUSTOM: 'Custom schedule', NONE: 'No payments' };
const FREQUENCY_MONTHS: Partial<Record<Frequency, number>> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };

/** The frequencies that divide a term into whole periods (the API refuses others with BAD_FREQUENCY). */
export function frequenciesFor(termMonths: number): Frequency[] {
  return FREQUENCIES.filter((f) => {
    const m = FREQUENCY_MONTHS[f];
    return m === undefined ? f !== 'NONE' : termMonths >= m && termMonths % m === 0;
  });
}

/** The frequency a plan's own instalments imply (12 over 12 months → MONTHLY; 1 → ANNUAL for a year). */
export function defaultFrequency(termMonths: number, instalments: number): Frequency {
  if (instalments <= 0) return 'NONE';
  const per = termMonths / instalments;
  const hit = (Object.entries(FREQUENCY_MONTHS) as Array<[Frequency, number]>).find(([, m]) => m === per);
  return hit ? hit[0] : 'CUSTOM';
}

/** Number of instalments a frequency gives over a term. */
export const instalmentsFor = (termMonths: number, f: Frequency) => (FREQUENCY_MONTHS[f] ? termMonths / FREQUENCY_MONTHS[f]! : f === 'NONE' ? 0 : null);

/** Per-instalment amount of a plan, shown under the price ("12 × ₹2,000"). Remainder paise go on the last one. */
export function instalmentSplit(pricePaise: number, instalments: number): number[] {
  if (instalments <= 0) return [];
  const base = Math.floor(pricePaise / instalments);
  const out = Array.from({ length: instalments }, () => base);
  out[instalments - 1] += pricePaise - base * instalments;
  return out;
}

export function splitText(pricePaise: number, instalments: number): string {
  const s = instalmentSplit(pricePaise, instalments);
  if (s.length === 0) return 'No payment';
  if (s.length === 1) return `${fmtINR(s[0])} once`;
  const last = s[s.length - 1];
  return last === s[0] ? `${s.length} × ${fmtINR(s[0])}` : `${s.length - 1} × ${fmtINR(s[0])} + ${fmtINR(last)}`;
}

/** Monthly value of a plan: price ÷ term (the overview's MRR rule). */
export const monthlyValuePaise = (pricePaise: number, termMonths: number) => (termMonths > 0 ? Math.round(pricePaise / termMonths) : 0);

export interface DiscountForm {
  amount: string;
  reason: string;
}
export function validateDiscount(f: DiscountForm, commitmentPaise: number): Errors<keyof DiscountForm> {
  const e: Errors<keyof DiscountForm> = {};
  const p = rupeesToPaise(f.amount);
  if (p === null) e.amount = 'An amount in rupees, up to two decimals.';
  else if (p > commitmentPaise) e.amount = `Cannot be more than the subscription value (${fmtINR(commitmentPaise)}).`;
  if (f.reason.trim().length < 3) e.reason = 'Say why (at least 3 characters). It is recorded in the audit log.';
  return e;
}

export const MANUAL_METHODS = ['bank_transfer', 'cheque', 'upi_direct', 'cash'] as const;
export const MANUAL_METHOD_LABEL: Record<(typeof MANUAL_METHODS)[number], string> = { bank_transfer: 'Bank transfer (NEFT/RTGS/IMPS)', cheque: 'Cheque', upi_direct: 'UPI to our account', cash: 'Cash' };

export interface ManualPaymentForm {
  invoiceId: string;
  method: (typeof MANUAL_METHODS)[number];
  amount: string;
  reference: string;
  receivedOn: string;
  proofNote: string;
}
export function validateManualPayment(f: ManualPaymentForm, outstandingPaise: number | null, today: string): Errors<keyof ManualPaymentForm> {
  const e: Errors<keyof ManualPaymentForm> = {};
  if (!f.invoiceId) e.invoiceId = 'Choose the invoice this transfer pays.';
  const p = rupeesToPaise(f.amount);
  if (p === null || p === 0) e.amount = 'The amount received, in rupees.';
  else if (outstandingPaise !== null && p > outstandingPaise) e.amount = `More than the invoice's outstanding ${fmtINR(outstandingPaise)}.`;
  if (f.reference.trim().length < 3) e.reference = f.method === 'cheque' ? 'The cheque number.' : 'The bank reference (UTR) of the transfer.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.receivedOn)) e.receivedOn = 'The date the money arrived.';
  else if (f.receivedOn > today) e.receivedOn = 'Cannot be in the future.';
  if (f.proofNote.trim().length < 3) e.proofNote = 'Where you checked it (for example "HDFC statement 28 Nov, line 14").';
  return e;
}

export interface RefundForm {
  amount: string;
  reason: string;
}
export function validateRefund(f: RefundForm, refundablePaise: number): Errors<keyof RefundForm> {
  const e: Errors<keyof RefundForm> = {};
  const p = rupeesToPaise(f.amount);
  if (p === null || p === 0) e.amount = 'The amount to refund, in rupees.';
  else if (p > refundablePaise) e.amount = `At most ${fmtINR(refundablePaise)} can be refunded on this payment.`;
  if (f.reason.trim().length < 3) e.reason = 'Say why (at least 3 characters).';
  return e;
}

/**
 * Reminder offsets as typed ("-7, -3, -1, 0, +1, +3, +7") → sorted unique days relative to the due date,
 * or an error. Negative = before the due date. At most 15 offsets, each within ±90 days.
 */
export function parseOffsets(input: string): { offsets: number[]; error?: undefined } | { offsets?: undefined; error: string } {
  const parts = input.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { error: 'Add at least one day (0 is the due date).' };
  const out = new Set<number>();
  for (const p of parts) {
    if (!/^[+\-−]?\d{1,2}$/.test(p)) return { error: `"${p}" is not a whole number of days.` };
    const n = Number(p.replace('−', '-'));
    if (Math.abs(n) > 90) return { error: `${p}: keep reminders within 90 days of the due date.` };
    out.add(n);
  }
  if (out.size > 15) return { error: 'At most 15 reminders per instalment.' };
  return { offsets: [...out].sort((a, b) => a - b) };
}

export const offsetsText = (o: number[]) => o.map((n) => (n > 0 ? `+${n}` : String(n))).join(', ');

/** "7 days before", "On the due date", "3 days after". */
export function offsetLabel(n: number): string {
  if (n === 0) return 'On the due date';
  const d = Math.abs(n);
  return `${d} day${d === 1 ? '' : 's'} ${n < 0 ? 'before' : 'after'}`;
}

/** GSTIN: 2-digit state, 10-character PAN, entity number, Z, check character. */
export const GSTIN_RE = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** The GSTIN check character (mod-36 Luhn variant) — catches a mistyped GSTIN before it is printed on invoices. */
export function gstinChecksumOk(gstin: string): boolean {
  const g = gstin.toUpperCase();
  if (!GSTIN_RE.test(g)) return false;
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = chars.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return chars[(36 - (sum % 36)) % 36] === g[14];
}

export const SELLER_FIELDS = ['legalName', 'tradeName', 'address', 'stateCode', 'gstin', 'pan', 'email', 'phone', 'paymentInstructions', 'bankDetails', 'supportEmail', 'supportPhone', 'signatory'] as const;
export type SellerForm = Record<(typeof SELLER_FIELDS)[number], string>;

/** The form as the API wants it: every field, trimmed, blanks as null (cleared); GSTIN and PAN upper-case. */
export function sellerPayload(f: SellerForm): Record<(typeof SELLER_FIELDS)[number], string | null> {
  const out = {} as Record<(typeof SELLER_FIELDS)[number], string | null>;
  for (const k of SELLER_FIELDS) {
    const v = f[k].trim();
    out[k] = v ? (k === 'gstin' || k === 'pan' ? v.toUpperCase() : k === 'stateCode' ? v.padStart(2, '0') : v) : null;
  }
  return out;
}

export function validateSeller(f: SellerForm): Errors<keyof SellerForm> {
  const e: Errors<keyof SellerForm> = {};
  const gstin = f.gstin.trim().toUpperCase();
  const pan = f.pan.trim().toUpperCase();
  const state = f.stateCode.trim();
  if (gstin) {
    if (!GSTIN_RE.test(gstin)) e.gstin = 'A GSTIN has 15 characters, like 29ABCDE1234F1Z5.';
    else if (!gstinChecksumOk(gstin)) e.gstin = 'The last character does not match: check the GSTIN for a typing mistake.';
    else if (state && gstin.slice(0, 2) !== state.padStart(2, '0')) e.gstin = `The GSTIN is registered in state ${gstin.slice(0, 2)}, not ${state}.`;
    else if (pan && gstin.slice(2, 12) !== pan) e.gstin = 'Characters 3–12 of the GSTIN should be the PAN.';
    if (!f.legalName.trim()) e.legalName = 'Invoices with GST need the registered legal name.';
    if (!f.address.trim()) e.address = 'Invoices with GST need the registered address.';
    if (!state) e.stateCode = 'Needed to decide between CGST + SGST and IGST.';
  }
  if (state && !(/^\d{1,2}$/.test(state) && Number(state) >= 1 && Number(state) <= 38) && state !== '97') e.stateCode = 'The 2-digit GST state code (for example 29 for Karnataka).';
  if (pan && !PAN_RE.test(pan)) e.pan = 'A PAN has 10 characters, like ABCDE1234F.';
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (f.email.trim() && !email.test(f.email.trim())) e.email = 'An e-mail address.';
  if (f.supportEmail.trim() && !email.test(f.supportEmail.trim())) e.supportEmail = 'An e-mail address.';
  return e;
}

export interface InvoicingForm {
  invoicePrefix: string;
  creditNotePrefix: string;
  receiptPrefix: string;
  issueAdvanceDays: string;
}

/** GST invoice numbers may have at most 16 characters: the longest this year's numbers can get with 4-digit counters. */
export function validateInvoicing(f: InvoicingForm, today: string): Errors<keyof InvoicingForm> {
  const e: Errors<keyof InvoicingForm> = {};
  for (const k of ['invoicePrefix', 'creditNotePrefix', 'receiptPrefix'] as const) {
    const p = f[k].trim();
    if (!/^[A-Z0-9-]{1,4}$/i.test(p)) e[k] = 'Up to 4 letters, digits or -, so the number stays within 16 characters.';
    else if (invoiceNumberPreview(p, today).length > 16) e[k] = `Too long: ${invoiceNumberPreview(p, today)} has more than 16 characters.`;
  }
  const ps = [f.invoicePrefix, f.creditNotePrefix, f.receiptPrefix].map((p) => p.trim().toUpperCase());
  if (!e.creditNotePrefix && ps[1] && (ps[1] === ps[0] || ps[1] === ps[2])) e.creditNotePrefix = 'Each kind of document needs its own prefix.';
  if (!e.receiptPrefix && ps[2] && ps[2] === ps[0]) e.receiptPrefix = 'Each kind of document needs its own prefix.';
  if (!intIn(f.issueAdvanceDays, 0, 30)) e.issueAdvanceDays = 'Between 0 and 30 days.';
  return e;
}

/** Invoices show GST only once the seller GSTIN is configured. */
export const gstEnabled = (seller: { gstin?: string | null } | null | undefined) => !!seller?.gstin?.trim();

/** The next invoice number as it will look: prefix + FY + sequence ("TS/2026-27/0001"). */
export function invoiceNumberPreview(prefix: string, today: string, seq = 1): string {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  // The API's format (billing-core documentNumber): PREFIX/YYZZ/NNNNNN, e.g. TS/2627/000001 for FY 2026-27.
  const fy = `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
  const p = prefix.trim().toUpperCase();
  return `${p ? `${p}/` : ''}${fy}/${String(seq).padStart(6, '0')}`;
}

// ── CSV (client-side fallback for tables the API offers only as JSON) ──

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // A leading = + - @ would run as a formula in Excel: prefix it so it stays text.
  // A plain negative number ("-500.00") is left as a number.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Paise → "1234.50" for a CSV/Excel cell (a number the spreadsheet can add up, no ₹ or commas). */
export const paiseCell = (p: number | null | undefined) => (p === null || p === undefined ? '' : (p / 100).toFixed(2));
