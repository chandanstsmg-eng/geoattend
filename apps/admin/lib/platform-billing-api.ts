/**
 * The platform console's billing API: every path and response shape the billing screens use, in one place.
 * Source of truth: docs/billing/API-CONTRACT-CORE.md (bl-core), API-CONTRACT-PAYMENTS.md (bl-pay) and
 * API-CONTRACT-MAIL.md (bl-mail), first versions of 2026-11-29. Paths are relative to /api/v1/platform
 * (lib/platform-api.ts adds the prefix, cookies and CSRF). Money is integer paise; dates YYYY-MM-DD.
 */
import { ApiError, failureMessage, qs } from './api';
import { filenameFromDisposition } from './download';
import type { BillingType, Frequency } from './platform-billing';

export type Features = { announcements: boolean; tasks: boolean; overtime: boolean; payroll: boolean };
export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';

// ── Core (billing-core) ──

export interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  billingType: BillingType;
  termMonths: number;
  trialDays: number | null;
  /** Total for the term, excluding GST. */
  pricePaise: number;
  instalments: number;
  editionCode: string;
  features: Features | null;
  employeeLimit: number | null;
  supervisorLimit: number | null;
  gstRateBp: number;
  sacCode: string | null;
  /** null = the platform default (settings.subscriptions.graceDays). */
  graceDays: number | null;
  autoRenew: boolean;
  renewalAdvanceDays: number;
  isActive: boolean;
  sortOrder: number;
  subscriptions: number;
  createdAt: string;
  updatedAt: string;
}
export type PlanInput = Omit<Plan, 'id' | 'subscriptions' | 'createdAt' | 'updatedAt'>;

export interface Instalment {
  id: string;
  seq: number;
  dueOn: string;
  periodFrom: string;
  periodTo: string;
  amountPaise: number;
  paidPaise: number;
  creditedPaise: number;
  status: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceTotalPaise: number | null;
  invoiceOutstandingPaise: number | null;
  waivedReason: string | null;
}

export interface NextPayment {
  instalmentId: string;
  seq: number;
  dueOn: string;
  amountPaise: number;
  invoiceId: string | null;
  invoiceNumber: string | null;
  outstandingPaise: number;
}

export interface Figures {
  listPricePaise: number;
  discountPaise: number;
  commitmentPaise: number;
  amountPaidPaise: number;
  creditedPaise: number;
  waivedPaise: number;
  remainingPaise: number;
  invoicedPaise: number;
  receivedPaise: number;
  outstandingPaise: number;
  overduePaise: number;
  creditBalancePaise: number;
  instalmentsTotal: number;
  instalmentsPaid: number;
  instalmentsRemaining: number;
  nextPayment: NextPayment | null;
  pastDueSince: string | null;
  readOnlyFrom: string | null;
  readOnly: boolean;
}

export interface Subscription {
  id: string;
  status: SubscriptionStatus;
  current: boolean;
  plan: { id: string; code: string; name: string; billingType: BillingType; termMonths: number; editionCode: string; gstRateBp: number; sacCode: string | null };
  startsOn: string;
  endsOn: string;
  expiresOn: string;
  billingFrequency: Frequency;
  graceDays: number;
  autoRenew: boolean;
  discountPaise: number;
  discountReason: string | null;
  suspendedReason: string | null;
  cancelledAt: string | null;
  figures: Figures;
  createdAt: string;
}

export interface SellerProfile {
  legalName: string | null;
  tradeName: string | null;
  address: string | null;
  stateCode: string | null;
  gstin: string | null;
  pan: string | null;
  email: string | null;
  phone: string | null;
  paymentInstructions: string | null;
  bankDetails: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  signatory: string | null;
}

export interface Invoice {
  id: string;
  number: string;
  kind: 'TAX_INVOICE' | 'CREDIT_NOTE';
  title: 'Tax invoice' | 'Invoice' | 'Credit note';
  issueDate: string;
  dueDate: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  buyer?: { name: string; gstin: string | null; email: string | null };
  supplyType: 'INTRA_STATE' | 'INTER_STATE' | 'NO_GST';
  gstRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  paidPaise: number;
  creditedPaise: number;
  outstandingPaise: number;
  status: 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
  overdue: boolean;
  relatedInvoiceId: string | null;
  relatedInvoiceNumber: string | null;
  reason: string | null;
  voidReason: string | null;
  lastPayment: { reference: string; paidAt: string; method: string } | null;
  /** In the platform invoice report (GET /billing/invoices). */
  orgId?: string;
  orgName?: string;
  companyName?: string;
  company?: string;
  daysOverdue?: number;
}

export interface Receipt {
  id: string;
  number: string;
  invoiceId: string;
  invoiceNumber: string;
  paymentId: string;
  amountPaise: number;
  appliedPaise: number;
  creditPaise: number;
  method: string;
  provider: string;
  reference: string;
  paidAt: string;
  issuedAt: string;
}

export interface LedgerEntry {
  id: string;
  kind: 'PAYMENT' | 'CREDIT' | 'CREDIT_APPLIED' | 'REFUND' | 'REFUND_CREDIT' | 'PAYMENT_FAILED' | 'ADJUSTMENT';
  invoiceId: string | null;
  invoiceNumber: string | null;
  amountPaise: number;
  paymentId: string | null;
  refundId: string | null;
  method: string | null;
  provider: string | null;
  reference: string | null;
  reason: string | null;
  occurredAt: string;
}

export interface BillingProfile {
  billingName: string | null;
  billingEmail: string | null;
  phone: string | null;
  address: string | null;
  stateCode: string | null;
  stateName: string | null;
  postalCode: string | null;
  gstin: string | null;
  updatedAt: string | null;
}

export interface CompanyBilling {
  company: { id: string; name: string; status: string; editionCode: string };
  profile: BillingProfile;
  subscription: Subscription | null;
  history: Subscription[];
  schedule: Instalment[];
  invoices: Invoice[];
  receipts: Receipt[];
  ledger: LedgerEntry[];
  pending: { outstandingPaise: number; overduePaise: number; nextPayment: NextPayment | null };
  reminders: Array<{ instalmentId: string; offsetDays: number; sentAt: string }>;
  audit: Array<{ action: string; reason: string | null; createdAt: string; adminName: string | null }>;
}

export interface AssignInput {
  planId: string;
  startsOn: string;
  billingFrequency?: Frequency;
  discountPaise?: number;
  discountReason?: string;
  graceDays?: number | null;
  applyPlanEntitlements?: boolean;
  replaceCurrent?: boolean;
  reason?: string;
}

export interface Dashboard {
  companies: { total: number; active: number; trial: number; suspended: number; readOnly: number; withPlan: number };
  subscriptions: { active: number; trial: number; pastDue: number; suspended: number; expired: number; cancelled: number };
  users: { total: number; active30d: number };
  mrrPaise: number;
  arrPaise: number;
  paymentsReceived: { thisMonthPaise: number; allTimePaise: number };
  outstanding: { invoices: number; amountPaise: number };
  overdue: { invoices: number; amountPaise: number; companies: number };
  upcomingRenewals: Array<{ orgId: string; name: string; endsOn: string; planName: string; autoRenew: boolean }>;
  failedPayments30d: number;
  generatedAt: string;
}

export interface CompanyBillingRow {
  id: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
  plan: { id: string; name: string; code: string } | null;
  subscriptionStatus: SubscriptionStatus | null;
  startsOn: string | null;
  endsOn: string | null;
  commitmentPaise: number;
  amountPaidPaise: number;
  remainingPaise: number;
  outstandingPaise: number;
  overduePaise: number;
  nextDueOn: string | null;
  pastDueSince: string | null;
  readOnly: boolean;
  billingEmail: string | null;
}
export const BILLING_STATES = ['ok', 'due', 'overdue', 'read_only', 'no_plan'] as const;
export type BillingState = (typeof BILLING_STATES)[number];
export const BILLING_STATE_LABEL: Record<BillingState, string> = { ok: 'Paid up', due: 'Payment due', overdue: 'Overdue', read_only: 'Read-only (unpaid)', no_plan: 'No plan' };

export interface Reminders {
  enabled: boolean;
  offsets: number[];
  notifyPlatformAdmins: boolean;
}
export interface Invoicing {
  invoicePrefix: string;
  creditNotePrefix: string;
  receiptPrefix: string;
  issueAdvanceDays: number;
}
export interface BillingSettings {
  seller: SellerProfile;
  reminders: Reminders;
  invoicing: Invoicing;
  missingSellerFields: string[];
}

// ── Payments (payments agent) ──

export interface GatewayPayment {
  id: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  gateway: 'RAZORPAY' | 'MOCK' | 'MANUAL' | string;
  gatewayPaymentId: string | null;
  status: 'CREATED' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | string;
  amountPaise: number;
  refundedPaise: number;
  currency: string;
  method: string | null;
  instrument: string | null;
  errorCode: string | null;
  errorDescription: string | null;
  verifiedAt: string | null;
  createdAt: string;
  refunds: Array<{ id: string; amountPaise: number; status: string; reason: string | null; createdAt: string }>;
  orgId?: string;
  orgName?: string;
  manual?: { reference: string; proofNote: string | null; receivedOn: string } | null;
}

export interface Reconciliation {
  from: string;
  to: string;
  gateway: string;
  checked: { ours: number; gateway: number };
  mismatches: Array<{
    kind: string;
    gatewayPaymentId: string;
    paymentId?: string;
    orgId?: string;
    ours?: { status: string; amountPaise: number };
    theirs?: { status: string; amountPaise: number; orderId: string };
  }>;
}

// ── Mail (mail agent) ──

export interface EmailMessage {
  id: string;
  orgId: string | null;
  companyName: string | null;
  template: string;
  category: string;
  to: string;
  from: string;
  subject: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  provider: string | null;
  providerMessageId: string | null;
  sentAt: string | null;
  bouncedAt: string | null;
  bounceType: string | null;
  containsSecret: boolean;
  hasBody: boolean;
  attachments: Array<{ filename: string; contentType: string; sizeBytes: number; kept: boolean }>;
  createdAt: string;
  updatedAt: string;
}
export interface Suppression {
  address: string;
  reason: string;
  source: string;
  details: string | null;
  messageId: string | null;
  createdAt: string;
}
export interface EmailStatus {
  provider: 'ses' | 'smtp' | 'postmark' | 'outbox' | 'none' | string;
  ready: boolean;
  fromAuth: string;
  fromBilling: string;
  replyTo: string | null;
  supportEmail: string | null;
  /** `path` is null for providers without a bounce webhook (smtp, outbox, none). */
  webhook: { path: string | null; configured: boolean };
  last24h: Record<string, number>;
}

// ── Paths (relative to /api/v1/platform) ──

type Q = Record<string, string | number | boolean | null | undefined>;

export const BILLING_PATHS = {
  dashboard: '/billing/dashboard',
  plans: '/billing/plans',
  plan: (id: string) => `/billing/plans/${id}`,
  companies: (q: Q = {}) => `/billing/companies${qs(q)}`,
  company: (orgId: string) => `/billing/companies/${orgId}`,
  assign: (orgId: string) => `/billing/companies/${orgId}/subscriptions`,
  extend: (orgId: string) => `/billing/companies/${orgId}/subscription/extend`,
  renew: (orgId: string) => `/billing/companies/${orgId}/subscription/renew`,
  suspend: (orgId: string) => `/billing/companies/${orgId}/subscription/suspend`,
  reactivate: (orgId: string) => `/billing/companies/${orgId}/subscription/reactivate`,
  cancel: (orgId: string) => `/billing/companies/${orgId}/subscription/cancel`,
  instalmentInvoice: (orgId: string, instalmentId: string) => `/billing/companies/${orgId}/instalments/${instalmentId}/invoice`,
  instalmentWaive: (orgId: string, instalmentId: string) => `/billing/companies/${orgId}/instalments/${instalmentId}/waive`,
  voidInvoice: (orgId: string, invoiceId: string) => `/billing/companies/${orgId}/invoices/${invoiceId}/void`,
  sync: (orgId: string) => `/billing/companies/${orgId}/sync`,
  invoices: (q: Q = {}) => `/billing/invoices${qs(q)}`,
  invoicePdf: (id: string) => `/billing/invoices/${id}/pdf`,
  receiptPdf: (id: string) => `/billing/receipts/${id}/pdf`,
  settings: '/billing/settings',
  settingsSeller: '/billing/settings/seller',
  settingsReminders: '/billing/settings/reminders',
  settingsInvoicing: '/billing/settings/invoicing',
  runJob: '/billing/run',
  // payments
  payments: (q: Q = {}) => `/payments${qs(q)}`,
  manualPayment: '/payments/manual',
  refund: (paymentId: string) => `/payments/${paymentId}/refund`,
  reconciliation: (q: Q) => `/payments/reconciliation${qs(q)}`,
  syncPayment: '/payments/sync',
  // mail
  emails: (q: Q = {}) => `/email/messages${qs(q)}`,
  emailPreview: (id: string) => `/email/messages/${id}/preview`,
  emailRetry: (id: string) => `/email/messages/${id}/retry`,
  suppressions: (q: Q = {}) => `/email/suppressions${qs(q)}`,
  suppressionAdd: '/email/suppressions',
  suppressionRemove: '/email/suppressions/remove',
  emailStatus: '/email/status',
} as const;

/** What is still unpaid on an invoice (0 for void invoices and credit notes). */
export const outstandingOf = (i: Pick<Invoice, 'outstandingPaise' | 'status' | 'kind'>) => (i.status === 'VOID' || i.kind === 'CREDIT_NOTE' ? 0 : i.outstandingPaise);

/** Gateway payments that money was received on (and so can be refunded). */
export const isReceived = (p: Pick<GatewayPayment, 'status'>) => p.status === 'CAPTURED' || p.status === 'PARTIALLY_REFUNDED';
export const refundableOf = (p: Pick<GatewayPayment, 'amountPaise' | 'refundedPaise'>) => Math.max(0, p.amountPaise - (p.refundedPaise ?? 0));

// ── Downloads with the platform session ──

/** Saves a platform file (invoice PDF, report CSV/Excel/PDF). Same-origin GET with the platform cookies. */
export async function platformDownload(path: string, fallbackName: string): Promise<string> {
  const url = `/api/v1/platform${path}`;
  const send = () => fetch(url, { credentials: 'same-origin' });
  let res: Response;
  try {
    res = await send();
    if (res.status === 401) {
      const ok = await fetch('/api/v1/platform/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'same-origin' }).then((r) => r.ok, () => false);
      if (ok) res = await send();
    }
  } catch {
    throw new ApiError(0, 'NETWORK', failureMessage({ network: true }));
  }
  if (res.status === 401) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in again.');
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw new ApiError(res.status, json?.error?.code ?? 'HTTP_' + res.status, failureMessage({ status: res.status, apiMessage: json?.error?.message }));
  }
  const blob = await res.blob();
  return saveBlob(blob, filenameFromDisposition(res.headers.get('Content-Disposition'), fallbackName));
}

export function saveBlob(blob: Blob, name: string): string {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return name;
}

/** "TS/2026-27/0001" → "TS-2026-27-0001.pdf" (a file name without slashes). */
export const pdfName = (number: string) => `${number.replace(/[\\/]+/g, '-')}.pdf`;
