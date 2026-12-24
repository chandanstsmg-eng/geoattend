'use client';
/**
 * Company billing API (owner; accountant read-only). Every endpoint the /billing page and the banner use is
 * in this file, so a contract change is one edit. Shapes: docs/billing/API-CONTRACT-CORE.md (bl-core) and
 * API-CONTRACT-PAYMENTS.md (bl-pay). Money is integer paise; dates YYYY-MM-DD.
 */
import { useQuery } from '@tanstack/react-query';
import { get, post, put } from './api';
import type { BillingProfileForm } from './billing';

export interface Figures {
  listPricePaise: number;
  discountPaise: number;
  /** Total value of the commitment (list − discount), excluding GST. */
  commitmentPaise: number;
  /** Excluding GST; equals the commitment only when every instalment is paid. */
  amountPaidPaise: number;
  creditedPaise: number;
  waivedPaise: number;
  remainingPaise: number;
  invoicedPaise: number;
  receivedPaise: number;
  /** Gross (incl. GST) unpaid on issued invoices. */
  outstandingPaise: number;
  overduePaise: number;
  creditBalancePaise: number;
  instalmentsTotal: number;
  instalmentsPaid: number;
  instalmentsRemaining: number;
  nextPayment: { instalmentId: string; seq: number; dueOn: string; amountPaise: number; invoiceId: string | null; invoiceNumber: string | null; outstandingPaise: number } | null;
  pastDueSince: string | null;
  readOnlyFrom: string | null;
  readOnly: boolean;
}
export interface Subscription {
  id: string;
  status: string;
  current: boolean;
  plan: { id: string; code: string; name: string; billingType: string; termMonths: number; editionCode: string; gstRateBp: number; sacCode: string | null };
  startsOn: string;
  endsOn: string;
  expiresOn: string;
  billingFrequency: string;
  graceDays: number;
  autoRenew: boolean;
  discountPaise: number;
  discountReason: string | null;
  suspendedReason: string | null;
  /** A lapsed subscription renewed by iamin365: view only until the first renewal invoice is paid (not overdue). */
  awaitingRenewalPayment?: boolean;
  cancelledAt: string | null;
  figures: Figures;
  createdAt: string;
}
export interface ApiBanner {
  kind: 'PAYMENT_DUE' | 'OVERDUE' | 'READ_ONLY' | 'SUSPENDED';
  message: string;
  amountDuePaise: number;
  dueOn: string | null;
  invoiceId: string | null;
  readOnlyFrom: string | null;
}
export interface BillingSummary {
  subscription: Subscription | null;
  banner: ApiBanner | null;
  paymentInstructions: string | null;
  bankDetails: string | null;
  support: { email: string | null; phone: string | null } | null;
}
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
export interface Invoice {
  id: string;
  number: string;
  kind: 'TAX_INVOICE' | 'CREDIT_NOTE';
  title: string;
  issueDate: string;
  dueDate: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  supplyType?: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  paidPaise: number;
  creditedPaise: number;
  outstandingPaise: number;
  status: string;
  overdue: boolean;
  relatedInvoiceNumber: string | null;
  reason: string | null;
  lastPayment: { reference: string; paidAt: string; method: string } | null;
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
/** One row of payment history, from either shape of GET /billing/payments (see normalizePayments). */
export interface PaymentRow {
  id: string;
  when: string | null;
  invoiceNumber: string | null;
  amountPaise: number;
  refundedPaise: number;
  status: string;
  method: string | null;
  instrument: string | null;
  reference: string | null;
  note: string | null;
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

/** POST /billing/invoices/:id/pay (mode checkout). */
export interface PayStart {
  mode: 'checkout' | 'link';
  gateway: 'RAZORPAY' | 'MOCK' | string;
  keyId?: string | null;
  orderId: string;
  amountPaise: number;
  currency: string;
  invoiceId: string;
  invoiceNumber: string;
  attemptId: string;
  reused: boolean;
  name?: string;
  description?: string;
  prefill?: { name?: string; email?: string; contact?: string };
}
/** The Checkout handler's response, sent to /payments/verify as is. */
export interface CheckoutResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
export interface VerifyResult {
  status: 'PAID' | 'PENDING' | 'FAILED';
  paymentId: string;
  invoiceId: string;
  applied: boolean;
}

const B = '/billing';
export const billingKeys = {
  all: ['billing'] as const,
  summary: ['billing', 'summary'] as const,
  schedule: ['billing', 'schedule'] as const,
  invoices: ['billing', 'invoices'] as const,
  payments: ['billing', 'payments'] as const,
  receipts: ['billing', 'receipts'] as const,
  profile: ['billing', 'profile'] as const,
};

/**
 * GET /billing/payments is in both contracts with different shapes: billing-core answers
 * `{ items: LedgerEntry[], gatewayPayments }`, payments `{ items: PaymentItem[], total }`. Both are read here.
 */
export function normalizePayments(r: { items?: any[]; gatewayPayments?: any[] } | null | undefined): PaymentRow[] {
  const items = r?.items ?? [];
  const ledger = items.length > 0 && 'kind' in items[0] && 'occurredAt' in items[0];
  if (!ledger) {
    const gw = [...items, ...(r?.gatewayPayments ?? [])];
    const seen = new Set<string>();
    return gw
      .filter((p) => p && !seen.has(p.id) && seen.add(p.id))
      .map((p) => ({
        id: p.id,
        when: p.verifiedAt ?? p.createdAt ?? null,
        invoiceNumber: p.invoiceNumber ?? null,
        amountPaise: p.amountPaise ?? 0,
        refundedPaise: p.refundedPaise ?? 0,
        status: p.status ?? 'CREATED',
        method: p.method ?? (p.gateway === 'MANUAL' ? 'MANUAL' : null),
        instrument: p.instrument ?? null,
        reference: p.gatewayPaymentId ?? null,
        note: p.errorDescription ?? null,
      }));
  }
  const KIND_STATUS: Record<string, string> = { PAYMENT: 'CAPTURED', PAYMENT_FAILED: 'FAILED', REFUND: 'REFUNDED', REFUND_CREDIT: 'REFUNDED', CREDIT: 'CREDIT', CREDIT_APPLIED: 'CREDIT_APPLIED', ADJUSTMENT: 'ADJUSTMENT' };
  return items.map((e) => ({
    id: e.id,
    when: e.occurredAt ?? null,
    invoiceNumber: e.invoiceNumber ?? null,
    amountPaise: e.amountPaise ?? 0,
    refundedPaise: 0,
    status: KIND_STATUS[e.kind] ?? e.kind,
    method: e.method ?? null,
    instrument: null,
    reference: e.reference ?? null,
    note: e.reason ?? null,
  }));
}

export const billingApi = {
  summary: () => get<BillingSummary>(`${B}/summary`),
  schedule: () => get<{ subscriptionId: string | null; instalments: Instalment[] }>(`${B}/schedule`),
  invoices: () => get<{ total: number; items: Invoice[] }>(`${B}/invoices?status=all&limit=100`),
  receipts: () => get<{ items: Receipt[] }>(`${B}/receipts`).then((r) => r.items ?? []),
  payments: () => get<{ items?: any[]; gatewayPayments?: any[] }>(`${B}/payments`).then(normalizePayments),
  profile: () => get<BillingProfile | null>(`${B}/profile`),
  saveProfile: (body: unknown) => put<BillingProfile>(`${B}/profile`, body),
  pay: (invoiceId: string) => post<PayStart>(`${B}/invoices/${encodeURIComponent(invoiceId)}/pay`, { mode: 'checkout' }),
  verify: (body: CheckoutResponse) => post<VerifyResult>(`${B}/payments/verify`, body),
  cancel: (orderId: string) => post<void>(`${B}/payments/cancel`, { orderId }),
  /** Development only (PAYMENT_GATEWAY=mock): what Razorpay Checkout's handler would receive. */
  mockComplete: (orderId: string, outcome: 'success' | 'failure') => post<CheckoutResponse>(`${B}/payments/mock/complete`, { orderId, outcome }),
  invoicePdfUrl: (id: string) => `/api/v1${B}/invoices/${encodeURIComponent(id)}/pdf`,
  receiptPdfUrl: (id: string) => `/api/v1${B}/receipts/${encodeURIComponent(id)}/pdf`,
};

/** Billing summary (owner and accountant): the page header figures and the banner. */
export function useBillingSummary(enabled: boolean) {
  return useQuery({ queryKey: billingKeys.summary, queryFn: billingApi.summary, enabled, staleTime: 60_000, refetchInterval: 5 * 60_000, retry: false });
}

export function profileToForm(p: BillingProfile | null | undefined): BillingProfileForm {
  return {
    billingName: p?.billingName ?? '',
    billingEmail: p?.billingEmail ?? '',
    phone: p?.phone ?? '',
    address: p?.address ?? '',
    postalCode: p?.postalCode ?? '',
    stateCode: p?.stateCode ?? '',
    gstin: p?.gstin ?? '',
  };
}
