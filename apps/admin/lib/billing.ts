/**
 * Company billing: pure helpers for the /billing page and the payment-pending banner (no React, so
 * lib/billing.test.ts checks them). Money is integer paise everywhere; it is turned into text only here.
 */

// ---------------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------------

/** Indian digit grouping of a non-negative whole number: 1234567 → "12,34,567". */
export function groupIndian(n: bigint | number): string {
  const s = (typeof n === 'bigint' ? n : BigInt(Math.trunc(n))).toString().replace('-', '');
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

/**
 * Paise as rupees: ₹24,000 when whole, ₹1,47,412.90 when there are paise (always two digits), −₹500 when
 * negative (credit notes). Integer arithmetic only: no float rounding on large sums. `always2` forces
 * ".00" (invoice tables where columns line up).
 */
export function formatPaise(paise: number | bigint | null | undefined, opts: { always2?: boolean } = {}): string {
  if (paise === null || paise === undefined) return '—';
  if (typeof paise === 'number' && !Number.isFinite(paise)) return '—';
  const v = typeof paise === 'bigint' ? paise : BigInt(Math.round(paise));
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const rupees = abs / 100n;
  const p = abs % 100n;
  const frac = p !== 0n || opts.always2 ? `.${p.toString().padStart(2, '0')}` : '';
  return `${neg ? '−' : ''}₹${groupIndian(rupees)}${frac}`;
}

// ---------------------------------------------------------------------------------------------------
// Dates (plain YYYY-MM-DD company dates; compared as strings, never through a time zone)
// ---------------------------------------------------------------------------------------------------

const day = (d: string) => d.slice(0, 10);
export function addDays(iso: string, n: number): string {
  const t = new Date(`${day(iso)}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${day(to)}T12:00:00Z`) - Date.parse(`${day(from)}T12:00:00Z`)) / 86400_000);
}
/** "Nov 2026" for the instalment schedule's Month column. */
export const monthOf = (iso: string | null | undefined) => (iso ? new Date(`${day(iso)}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');

// ---------------------------------------------------------------------------------------------------
// Statuses and labels
// ---------------------------------------------------------------------------------------------------

export type Tone = 'gray' | 'green' | 'amber' | 'red' | 'blue' | 'purple';

export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
export const SUBSCRIPTION_LABEL: Record<SubscriptionStatus, string> = {
  TRIAL: 'Trial',
  ACTIVE: 'Active',
  PAST_DUE: 'Payment overdue',
  SUSPENDED: 'Suspended (view only)',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
};
export const SUBSCRIPTION_TONE: Record<SubscriptionStatus, Tone> = { TRIAL: 'blue', ACTIVE: 'green', PAST_DUE: 'amber', SUSPENDED: 'red', EXPIRED: 'red', CANCELLED: 'gray' };
export const subscriptionLabel = (s: string | null | undefined) => SUBSCRIPTION_LABEL[s as SubscriptionStatus] ?? (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '—');
export const subscriptionTone = (s: string | null | undefined): Tone => SUBSCRIPTION_TONE[s as SubscriptionStatus] ?? 'gray';

export type BillingFrequency = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'ANNUAL_MONTHLY_INSTALMENTS' | 'CUSTOM' | 'TRIAL';
export const FREQUENCY_LABEL: Record<BillingFrequency, string> = {
  MONTHLY: 'Monthly',
  QUARTERLY: 'Quarterly',
  ANNUAL: 'Annual (paid up front)',
  ANNUAL_MONTHLY_INSTALMENTS: 'Annual, paid monthly',
  CUSTOM: 'Custom schedule',
  TRIAL: 'Trial',
};
export const frequencyLabel = (f: string | null | undefined) => FREQUENCY_LABEL[f as BillingFrequency] ?? (f ?? '—');

export type InstalmentStatus = 'SCHEDULED' | 'DUE' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'WAIVED' | 'CANCELLED';
/** What the schedule shows. "Upcoming" is a scheduled instalment due within UPCOMING_DAYS. */
export type ScheduleLabel = 'Paid' | 'Due' | 'Part paid' | 'Upcoming' | 'Scheduled' | 'Overdue' | 'Waived' | 'Cancelled';
export const UPCOMING_DAYS = 30;
export const SCHEDULE_TONE: Record<ScheduleLabel, Tone> = { Paid: 'green', Due: 'amber', 'Part paid': 'amber', Upcoming: 'blue', Scheduled: 'gray', Overdue: 'red', Waived: 'gray', Cancelled: 'gray' };

/**
 * The label of one instalment as of `today`. The API's status wins for settled rows; a due or part-paid
 * row whose date has passed reads Overdue even if the nightly job has not run yet.
 */
export function instalmentLabel(i: { status: string; dueOn: string; amountPaise: number; paidPaise?: number }, today: string): ScheduleLabel {
  const paid = i.paidPaise ?? 0;
  switch (i.status) {
    case 'PAID':
      return 'Paid';
    case 'WAIVED':
      return 'Waived';
    case 'CANCELLED':
      return 'Cancelled';
    case 'OVERDUE':
      return 'Overdue';
  }
  if (paid >= i.amountPaise && i.amountPaise > 0) return 'Paid';
  const late = day(i.dueOn) < day(today);
  if (i.status === 'DUE' || i.status === 'PARTIALLY_PAID') return late ? 'Overdue' : paid > 0 ? 'Part paid' : 'Due';
  // SCHEDULED (or anything unknown)
  if (late) return 'Overdue';
  if (day(i.dueOn) === day(today)) return 'Due';
  return daysBetween(today, i.dueOn) <= UPCOMING_DAYS ? 'Upcoming' : 'Scheduled';
}

export type InvoiceStatus = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
export type InvoiceLabel = 'Paid' | 'Unpaid' | 'Part paid' | 'Overdue' | 'Void' | 'Credit note';
export const INVOICE_TONE: Record<InvoiceLabel, Tone> = { Paid: 'green', Unpaid: 'amber', 'Part paid': 'amber', Overdue: 'red', Void: 'gray', 'Credit note': 'purple' };

export function invoiceOutstanding(inv: { totalPaise: number; paidPaise: number; outstandingPaise?: number; status: string; kind?: string }): number {
  if (inv.kind === 'CREDIT_NOTE' || inv.status === 'VOID' || inv.status === 'PAID') return 0;
  return Math.max(0, inv.outstandingPaise ?? inv.totalPaise - inv.paidPaise);
}
export function invoiceLabel(inv: { status: string; dueDate: string | null; totalPaise: number; paidPaise: number; outstandingPaise?: number; kind?: string }, today: string): InvoiceLabel {
  if (inv.kind === 'CREDIT_NOTE') return 'Credit note';
  if (inv.status === 'VOID') return 'Void';
  if (inv.status === 'PAID' || invoiceOutstanding(inv) === 0) return 'Paid';
  if (inv.dueDate && day(inv.dueDate) < day(today)) return 'Overdue';
  return inv.paidPaise > 0 ? 'Part paid' : 'Unpaid';
}
export const isPayable = (inv: { status: string; kind?: string; totalPaise: number; paidPaise: number; outstandingPaise?: number }) =>
  inv.kind !== 'CREDIT_NOTE' && (inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID') && invoiceOutstanding(inv) > 0;

export const PAYMENT_STATUS_LABEL: Record<string, string> = {
  CAPTURED: 'Received',
  SUCCEEDED: 'Received',
  PAID: 'Received',
  AUTHORIZED: 'Authorised (being captured)',
  PENDING: 'Pending',
  CREATED: 'Started',
  FAILED: 'Failed',
  REFUNDED: 'Refunded',
  PARTIALLY_REFUNDED: 'Part refunded',
};
export const paymentStatusLabel = (s: string | null | undefined) => (s ? PAYMENT_STATUS_LABEL[s] ?? s.replace(/_/g, ' ').toLowerCase() : '—');
export const paymentStatusTone = (s: string | null | undefined): Tone =>
  s === 'CAPTURED' || s === 'SUCCEEDED' || s === 'PAID' ? 'green' : s === 'FAILED' ? 'red' : s === 'REFUNDED' || s === 'PARTIALLY_REFUNDED' ? 'purple' : 'amber';

export const METHOD_LABEL: Record<string, string> = { card: 'Card', upi: 'UPI', netbanking: 'Net banking', wallet: 'Wallet', emi: 'EMI', bank_transfer: 'Bank transfer', BANK_TRANSFER: 'Bank transfer', MANUAL: 'Recorded by iamin365', MOCK: 'Test payment', cheque: 'Cheque' };
export const methodLabel = (m: string | null | undefined) => (m ? METHOD_LABEL[m] ?? m : '—');

// ---------------------------------------------------------------------------------------------------
// Payment-pending banner
// ---------------------------------------------------------------------------------------------------

export type BannerLevel = 'due' | 'grace' | 'overdue' | 'readonly';
export interface BannerInput {
  status: string | null | undefined; // subscription status
  readOnly?: boolean; // the API's standing: admins read and export only
  overduePaise?: number;
  oldestOverdueOn?: string | null; // due date of the oldest unpaid overdue instalment / invoice
  readOnlyFrom?: string | null; // the day the company becomes read-only if still unpaid (end of grace)
  nextDueOn?: string | null;
  nextDuePaise?: number;
  /** A renewal that waits for its first invoice to be paid (the API's awaitingRenewalPayment): view only, but not overdue. */
  renewalAwaitingPayment?: boolean;
  /** What is to be paid now (all open invoices), when known. */
  duePaise?: number;
}
export interface Banner {
  level: BannerLevel;
  title: string;
  text: string;
  /** Only owners pay; others are told whom to ask. */
  action: 'pay' | 'ask-owner';
}

/**
 * What the dashboard tells the company about payments, or null when nothing is pending. Nothing is
 * blocked silently: read-only always comes with this message and a way to /billing.
 * `dueSoonDays` shows a gentle reminder for owners shortly before a due date.
 */
export function bannerFor(b: BannerInput, today: string, opts: { isOwner: boolean; fmtDate?: (d: string) => string; dueSoonDays?: number }): Banner | null {
  const f = opts.fmtDate ?? ((d: string) => d);
  const action = opts.isOwner ? 'pay' : 'ask-owner';
  const ask = opts.isOwner ? '' : ' Ask the company owner to pay it.';
  const amount = b.overduePaise ? formatPaise(b.overduePaise) : 'A payment';
  if (b.renewalAwaitingPayment) {
    return {
      level: 'readonly',
      title: 'Renewal awaiting payment — the dashboard is view only',
      text: `Your iamin365 subscription is renewed. ${b.duePaise ? `Pay the first renewal invoice (${formatPaise(b.duePaise)})` : 'Pay the first renewal invoice'} to make changes again. Your data is safe and you can still view and export it; employees keep recording attendance.${ask}`,
      action,
    };
  }
  const overdueNow = !!b.oldestOverdueOn || (b.overduePaise ?? 0) > 0;
  if ((b.readOnly || b.status === 'SUSPENDED') && !overdueNow) {
    return {
      level: 'readonly',
      title: 'The dashboard is view only',
      text: `Changes are paused until the iamin365 invoice under Billing is paid or iamin365 restores access. Your data is safe and you can still view and export it; employees keep recording attendance.${ask}`,
      action,
    };
  }
  if (b.readOnly || b.status === 'SUSPENDED') {
    return {
      level: 'readonly',
      title: 'Payment overdue — the dashboard is view only',
      text: `${b.overduePaise ? `${formatPaise(b.overduePaise)} is overdue` : 'A payment is overdue'}${b.oldestOverdueOn ? ` since ${f(b.oldestOverdueOn)}` : ''}. Your data is safe and you can still view and export it; employees keep recording attendance. Changes are paused until the payment is received.${ask}`,
      action,
    };
  }
  const overdue = b.status === 'PAST_DUE' || (b.overduePaise ?? 0) > 0;
  if (overdue) {
    const inGrace = !!b.readOnlyFrom && day(b.readOnlyFrom) > day(today);
    if (inGrace) {
      const left = daysBetween(today, b.readOnlyFrom!);
      return {
        level: 'grace',
        title: 'Payment overdue',
        text: `${amount} ${b.overduePaise ? 'is' : 'was'} due${b.oldestOverdueOn ? ` on ${f(b.oldestOverdueOn)}` : ''}. Everything keeps working for now; from ${f(b.readOnlyFrom!)}${left === 1 ? ' (tomorrow)' : ` (in ${left} days)`} the dashboard becomes view only until it is paid.${ask}`,
        action,
      };
    }
    return {
      level: 'overdue',
      title: 'Payment overdue',
      text: `${amount} ${b.overduePaise ? 'is' : 'was'} due${b.oldestOverdueOn ? ` on ${f(b.oldestOverdueOn)}` : ''}. Pay it to avoid the dashboard becoming view only.${ask}`,
      action,
    };
  }
  const soon = opts.dueSoonDays ?? 3;
  if (opts.isOwner && b.nextDueOn && b.nextDuePaise && daysBetween(today, b.nextDueOn) >= 0 && daysBetween(today, b.nextDueOn) <= soon) {
    const d = daysBetween(today, b.nextDueOn);
    return { level: 'due', title: 'Payment due soon', text: `${formatPaise(b.nextDuePaise)} is due ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : `on ${f(b.nextDueOn)}`}.`, action };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Checkout state machine (Razorpay Checkout or the mock gateway)
// ---------------------------------------------------------------------------------------------------

/**
 * idle → starting (POST /pay) → open (Checkout on screen) → verifying (POST /verify) → paid
 *                                     ↘ cancelled (closed by the user)   ↘ failed (gateway or verify refused)
 *  starting / verifying can also end in `error` (network, API refused). "Paid" is reached ONLY when the
 *  verify call answers status PAID (applied now, or already by the webhook); a Checkout success callback alone
 *  is "verifying", and PENDING (signature valid, not captured yet) is "pending".
 */
export type CheckoutState =
  | { s: 'idle' }
  | { s: 'starting'; invoiceId: string }
  | { s: 'open'; invoiceId: string; orderId: string }
  | { s: 'verifying'; invoiceId: string; orderId: string; paymentId: string }
  | { s: 'paid'; invoiceId: string; paymentId: string }
  | { s: 'pending'; invoiceId: string; paymentId: string } // verify said "received, not yet confirmed" (webhook will settle it)
  | { s: 'cancelled'; invoiceId: string }
  | { s: 'failed'; invoiceId: string; message: string }
  | { s: 'error'; invoiceId: string; message: string };

export type CheckoutEvent =
  | { t: 'start'; invoiceId: string }
  | { t: 'opened'; orderId: string }
  | { t: 'success'; paymentId: string }
  | { t: 'dismissed' }
  | { t: 'gatewayFailed'; message: string }
  | { t: 'verified'; status: 'PAID' | 'PENDING' | 'FAILED' | string; message?: string }
  | { t: 'verifyFailed'; message: string }
  | { t: 'error'; message: string }
  | { t: 'reset' };

export function checkoutReducer(st: CheckoutState, ev: CheckoutEvent): CheckoutState {
  if (ev.t === 'reset') return st.s === 'starting' || st.s === 'verifying' ? st : { s: 'idle' }; // never abandon an in-flight call
  switch (st.s) {
    case 'idle':
    case 'paid':
    case 'pending':
    case 'cancelled':
    case 'failed':
    case 'error':
      return ev.t === 'start' ? { s: 'starting', invoiceId: ev.invoiceId } : st;
    case 'starting':
      if (ev.t === 'opened') return { s: 'open', invoiceId: st.invoiceId, orderId: ev.orderId };
      if (ev.t === 'error') return { s: 'error', invoiceId: st.invoiceId, message: ev.message };
      return st;
    case 'open':
      if (ev.t === 'success') return { s: 'verifying', invoiceId: st.invoiceId, orderId: st.orderId, paymentId: ev.paymentId };
      if (ev.t === 'dismissed') return { s: 'cancelled', invoiceId: st.invoiceId };
      if (ev.t === 'gatewayFailed') return { s: 'failed', invoiceId: st.invoiceId, message: ev.message };
      if (ev.t === 'error') return { s: 'error', invoiceId: st.invoiceId, message: ev.message };
      return st;
    case 'verifying':
      if (ev.t === 'verified') {
        if (ev.status === 'PAID') return { s: 'paid', invoiceId: st.invoiceId, paymentId: st.paymentId };
        if (ev.status === 'FAILED') return { s: 'failed', invoiceId: st.invoiceId, message: ev.message ?? 'The payment provider reports that the payment failed.' };
        return { s: 'pending', invoiceId: st.invoiceId, paymentId: st.paymentId }; // PENDING or anything unknown: never Paid
      }
      if (ev.t === 'verifyFailed') return { s: 'failed', invoiceId: st.invoiceId, message: ev.message };
      if (ev.t === 'error') return { s: 'error', invoiceId: st.invoiceId, message: ev.message };
      return st; // a late "dismissed" from Checkout after success must not turn a payment into "cancelled"
  }
}

/** True while a payment is in flight: other Pay buttons are disabled and leaving the page warns. */
export const checkoutBusy = (st: CheckoutState) => st.s === 'starting' || st.s === 'open' || st.s === 'verifying';

export function checkoutMessage(st: CheckoutState): { tone: 'info' | 'success' | 'warning' | 'danger'; text: string } | null {
  switch (st.s) {
    case 'starting':
      return { tone: 'info', text: 'Opening secure payment…' };
    case 'open':
      return { tone: 'info', text: 'Complete the payment in the payment window.' };
    case 'verifying':
      return { tone: 'info', text: 'Verifying payment… Do not close this page.' };
    case 'paid':
      return { tone: 'success', text: 'Payment received and confirmed. The balance below is updated; the receipt is under Receipts and was e-mailed to the billing contact.' };
    case 'pending':
      return { tone: 'warning', text: 'Your payment was received by the payment provider and is being confirmed. This page updates when it is; you do not need to pay again.' };
    case 'cancelled':
      return { tone: 'warning', text: 'Payment cancelled. Nothing was charged. You can try again when you are ready.' };
    case 'failed':
      return { tone: 'danger', text: `Payment failed: ${/[.!?]$/.test(st.message) ? st.message : `.`} If money was taken from your account it is refunded automatically by your bank or the provider.` };
    case 'error':
      return { tone: 'danger', text: st.message };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------------
// Billing contact details form
// ---------------------------------------------------------------------------------------------------

/** GST state / union-territory codes (first two digits of a GSTIN; "place of supply"). */
export const GST_STATES: ReadonlyArray<[string, string]> = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'],
  ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'],
  ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'],
  ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'],
  ['24', 'Gujarat'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'],
  ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'],
  ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh'], ['97', 'Other territory'],
];
const STATE_CODES = new Set(GST_STATES.map(([c]) => c));
export const stateName = (code: string | null | undefined) => GST_STATES.find(([c]) => c === code)?.[1] ?? (code || '—');

const GSTIN_RE = /^(\d{2})([A-Z]{5}\d{4}[A-Z])([1-9A-Z])Z([0-9A-Z])$/;
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** The GSTIN check character (mod-36 weighted sum over the first 14 characters). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]!);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]!;
}
/** null when valid; otherwise why not. Expects the value upper-cased and trimmed (normalizeGstin). */
export function gstinProblem(g: string): string | null {
  if (g.length !== 15) return 'A GSTIN has 15 characters';
  const m = GSTIN_RE.exec(g);
  if (!m) return 'Not a GSTIN: 2-digit state code, 10-character PAN, entity number, Z, check character (e.g. 27AAPFU0939F1ZV)';
  if (!STATE_CODES.has(m[1]!)) return `Unknown state code ${m[1]}`;
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return 'The check character does not match — please re-check the GSTIN';
  return null;
}
export const normalizeGstin = (g: string) => g.replace(/\s+/g, '').toUpperCase();

export interface BillingProfileForm {
  billingName: string;
  billingEmail: string;
  phone: string;
  /** One multi-line address, as printed on invoices (PUT /billing/profile `address`). */
  address: string;
  postalCode: string;
  stateCode: string;
  gstin: string;
}
export const EMPTY_PROFILE: BillingProfileForm = { billingName: '', billingEmail: '', phone: '', address: '', postalCode: '', stateCode: '', gstin: '' };
export type ProfileErrors = Partial<Record<keyof BillingProfileForm, string>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export function validateProfile(f: BillingProfileForm): ProfileErrors {
  const e: ProfileErrors = {};
  const name = f.billingName.trim();
  if (!name) e.billingName = 'Enter the name to print on invoices (usually the registered business name)';
  else if (name.length > 200) e.billingName = 'At most 200 characters';
  const email = f.billingEmail.trim();
  if (!email) e.billingEmail = 'Enter the email that receives invoices and receipts';
  else if (!EMAIL_RE.test(email) || email.length > 254) e.billingEmail = 'Enter a valid email address';
  const phone = f.phone.replace(/[\s-]/g, '');
  if (phone && !/^(\+91)?[6-9]\d{9}$/.test(phone) && !/^\+\d{8,15}$/.test(phone)) e.phone = 'Enter a 10-digit mobile number or an international number starting with +';
  if (!f.address.trim()) e.address = 'Enter the billing address (it is printed on invoices)';
  else if (f.address.length > 500) e.address = 'At most 500 characters';
  if (f.postalCode.trim() && !/^[1-9]\d{5}$/.test(f.postalCode.trim())) e.postalCode = 'A PIN code has 6 digits';
  if (!f.stateCode) e.stateCode = 'Choose the state (it decides CGST + SGST or IGST)';
  else if (!STATE_CODES.has(f.stateCode)) e.stateCode = 'Choose a state from the list';
  const g = normalizeGstin(f.gstin);
  if (g) {
    const p = gstinProblem(g);
    if (p) e.gstin = p;
    else if (f.stateCode && STATE_CODES.has(f.stateCode) && g.slice(0, 2) !== f.stateCode) e.gstin = `This GSTIN is registered in ${stateName(g.slice(0, 2))}, but the state chosen is ${stateName(f.stateCode)}`;
  }
  return e;
}

/** The request body for PUT /billing/profile (trimmed; empty optional fields as null). */
export function profilePayload(f: BillingProfileForm) {
  const opt = (s: string) => (s.trim() ? s.trim() : null);
  return {
    billingName: f.billingName.trim(),
    billingEmail: f.billingEmail.trim().toLowerCase(),
    phone: opt(f.phone.replace(/[\s-]/g, '')),
    address: opt(f.address.replace(/\r\n/g, '\n')),
    postalCode: opt(f.postalCode),
    stateCode: f.stateCode || null,
    gstin: opt(normalizeGstin(f.gstin)),
  };
}

/** API error codes of PUT /billing/profile → the field they belong to. */
export const PROFILE_ERROR_FIELD: Record<string, keyof BillingProfileForm> = { INVALID_GSTIN: 'gstin', UNKNOWN_STATE: 'stateCode' };