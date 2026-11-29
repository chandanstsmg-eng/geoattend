/**
 * The platform console's billing API: every path and response shape the billing screens use, in one place,
 * so a change in the API contracts (docs/billing/API-CONTRACT-CORE.md, -PAYMENTS.md, -MAIL.md) is a change
 * here only. Paths are relative to /api/v1/platform (lib/platform-api.ts adds the prefix, cookies and CSRF).
 * Money is integer paise; dates are YYYY-MM-DD, timestamps ISO.
 */
import { ApiError, failureMessage } from './api';
import { filenameFromDisposition } from './download';
import type { BillingType } from './platform-billing';

// ── Shapes ──

export interface BillingOverview {
  companies: { total: number; active: number; trial: number; suspended: number };
  subscriptions: { expired: number; pastDue?: number; upcomingRenewals: number };
  users: { total: number; active: number };
  mrrPaise: number;
  arrPaise: number;
  payments: { thisMonthPaise: number; allTimePaise: number; failedLast30Days: number };
  invoices: { outstandingPaise: number; outstandingCount?: number; overdueCount: number; overduePaise?: number };
  /** Optional lists the API may include. */
  renewals?: Array<{ orgId: string; orgName: string; endsOn: string; planName: string | null; status: string }>;
  generatedAt?: string;
}

export interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  billingType: BillingType;
  termMonths: number;
  pricePaise: number;
  instalments: number;
  editionCode: string;
  employeeLimit: number | null;
  supervisorLimit: number | null;
  gstRateBp: number;
  sacCode: string | null;
  graceDays: number;
  autoRenew: boolean;
  isActive: boolean;
  /** Companies currently on it (optional). */
  subscriptions?: number;
  updatedAt?: string;
}
export type PlanInput = Omit<Plan, 'id' | 'subscriptions' | 'updatedAt'>;

export interface Subscription {
  id: string;
  planId: string | null;
  plan: { code: string; name: string; billingType: BillingType; termMonths: number; instalments: number } | null;
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
  startsOn: string;
  endsOn: string | null;
  billingFrequency: string;
  commitmentPaise: number;
  discountPaise: number;
  discountReason: string | null;
  graceDays: number;
  employeeLimit: number | null;
  autoRenew?: boolean;
}

export interface Instalment {
  id: string;
  seq: number;
  dueOn: string;
  amountPaise: number;
  paidPaise: number;
  status: string;
  invoiceId: string | null;
  invoiceNumber?: string | null;
}

export interface Invoice {
  id: string;
  number: string;
  kind: 'TAX_INVOICE' | 'CREDIT_NOTE';
  orgId: string;
  orgName?: string;
  issueDate: string;
  dueDate: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  paidPaise: number;
  status: 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';
  /** Derived: total − paid (sent by the API, else computed). */
  outstandingPaise?: number;
  daysOverdue?: number;
}

export interface Payment {
  id: string;
  invoiceId: string | null;
  invoiceNumber?: string | null;
  orgId?: string;
  orgName?: string;
  amountPaise: number;
  refundedPaise?: number;
  method: string;
  provider: 'RAZORPAY' | 'STRIPE' | 'MANUAL' | 'MOCK' | string;
  reference: string | null;
  status: string;
  paidAt: string | null;
  createdAt: string;
  failureReason?: string | null;
}

export interface CompanyBilling {
  subscription: Subscription | null;
  instalments: Instalment[];
  invoices: Invoice[];
  payments: Payment[];
  /** Unpaid on issued invoices plus scheduled instalments not yet invoiced. */
  pendingPaise: number;
  overduePaise?: number;
  profile?: { billingEmail: string | null; billingName: string | null; gstin: string | null; stateCode: string | null } | null;
}

export interface SellerProfile {
  legalName: string | null;
  tradeName?: string | null;
  address: string | null;
  stateCode: string | null;
  gstin: string | null;
  pan: string | null;
  email: string | null;
  phone: string | null;
  paymentInstructions: string | null;
  invoicePrefix: string | null;
}

export interface BillingSettings {
  seller: SellerProfile;
  reminders: { offsets: number[] };
}

export interface ReconciliationRow {
  paymentId: string;
  orgName: string;
  invoiceNumber: string | null;
  provider: string;
  reference: string | null;
  amountPaise: number;
  gatewayAmountPaise: number | null;
  status: string;
  matched: boolean;
  note?: string | null;
  paidAt: string | null;
}

export interface EmailMessage {
  id: string;
  template: string;
  to: string;
  orgId: string | null;
  orgName?: string | null;
  category: string | null;
  status: string;
  attempts?: number;
  lastError?: string | null;
  createdAt: string;
  sentAt?: string | null;
  subject?: string | null;
}
export interface Suppression {
  email: string;
  reason: string;
  createdAt: string;
}

// ── Paths (relative to /api/v1/platform) ──

export const BILLING_PATHS = {
  overview: '/billing/overview',
  plans: '/billing/plans',
  plan: (id: string) => `/billing/plans/${id}`,
  companyBilling: (orgId: string) => `/companies/${orgId}/billing`,
  companySubscription: (orgId: string) => `/companies/${orgId}/billing/subscription`,
  companyDiscount: (orgId: string) => `/companies/${orgId}/billing/discount`,
  companyExtend: (orgId: string) => `/companies/${orgId}/billing/extend`,
  companySubscriptionStatus: (orgId: string) => `/companies/${orgId}/billing/status`,
  invoices: '/billing/invoices',
  invoicePdf: (id: string) => `/billing/invoices/${id}/pdf`,
  manualPayment: '/billing/payments/manual',
  refund: (paymentId: string) => `/billing/payments/${paymentId}/refund`,
  settings: '/billing/settings',
  outstandingReport: '/billing/reports/outstanding',
  reconciliation: '/billing/reports/reconciliation',
  emails: '/emails',
  suppressions: '/emails/suppressions',
  suppression: (email: string) => `/emails/suppressions/${encodeURIComponent(email)}`,
} as const;

/** Billing columns the companies list shows (sent with each company when the API has billing). */
export interface CompanyBillingSummary {
  status: Subscription['status'] | null;
  planName: string | null;
  outstandingPaise: number;
  overduePaise: number;
  nextDueOn: string | null;
}

export const outstandingOf = (i: Pick<Invoice, 'totalPaise' | 'paidPaise' | 'outstandingPaise' | 'status'>) =>
  i.status === 'VOID' ? 0 : (i.outstandingPaise ?? Math.max(0, i.totalPaise - i.paidPaise));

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
