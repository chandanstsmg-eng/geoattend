/**
 * Billing settings kept in platform_settings (migration 051):
 *   'billing'            the seller profile (our business) printed on invoices — every field empty until configured;
 *   'billing_reminders'  reminder offsets in days from the due date (default −7, −3, −1, 0, +1, +3, +7);
 *   'billing_invoicing'  number prefixes and how many days before the due date an invoice is issued.
 * Never invented: GST is charged only once the seller's GSTIN is entered here.
 */
import { asSystem, one, q, type Queryable } from '../../db/pool.js';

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
export interface ReminderSettings { enabled: boolean; offsets: number[]; notifyPlatformAdmins: boolean }
export interface InvoicingSettings { invoicePrefix: string; creditNotePrefix: string; receiptPrefix: string; issueAdvanceDays: number }

export const EMPTY_SELLER: SellerProfile = {
  legalName: null, tradeName: null, address: null, stateCode: null, gstin: null, pan: null, email: null, phone: null,
  paymentInstructions: null, bankDetails: null, supportEmail: null, supportPhone: null, signatory: null,
};
export const DEFAULT_REMINDERS: ReminderSettings = { enabled: true, offsets: [-7, -3, -1, 0, 1, 3, 7], notifyPlatformAdmins: true };
export const DEFAULT_INVOICING: InvoicingSettings = { invoicePrefix: 'TS', creditNotePrefix: 'TSCN', receiptPrefix: 'TSRC', issueAdvanceDays: 7 };

async function read<T extends object>(key: string, defaults: T, db?: Queryable): Promise<T> {
  const r = await (db ? one('SELECT value FROM platform_settings WHERE key = $1', [key], db) : asSystem(() => one('SELECT value FROM platform_settings WHERE key = $1', [key])));
  const v = { ...defaults, ...(r?.value ?? {}) };
  // Only known keys, so a stray key in the stored value is never printed on a document.
  return Object.fromEntries(Object.keys(defaults).map((k) => [k, (v as any)[k]])) as T;
}

export const getSeller = (db?: Queryable) => read('billing', EMPTY_SELLER, db);
export const getReminderSettings = async (db?: Queryable) => {
  const r = await read('billing_reminders', DEFAULT_REMINDERS, db);
  return { ...r, offsets: [...new Set(r.offsets.map(Number).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b) };
};
export const getInvoicing = (db?: Queryable) => read('billing_invoicing', DEFAULT_INVOICING, db);
/** The default grace period from the existing subscription settings (032), used when a plan sets none. */
export const defaultGraceDays = async (db?: Queryable) => {
  const r = await (db ? one(`SELECT value FROM platform_settings WHERE key = 'subscriptions'`, [], db) : asSystem(() => one(`SELECT value FROM platform_settings WHERE key = 'subscriptions'`)));
  return Number(r?.value?.graceDays ?? 7);
};

export async function saveSetting(key: 'billing' | 'billing_reminders' | 'billing_invoicing', value: object, adminId: string, db: Queryable) {
  await q(
    `INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), adminId],
    db,
  );
}

/** Seller details a GST tax invoice needs (CGST Rules, rule 46) that are not configured yet. */
export function missingSellerFields(s: SellerProfile) {
  const need: Array<[keyof SellerProfile, string]> = [
    ['legalName', 'Legal name'],
    ['address', 'Address'],
    ['stateCode', 'State code'],
    ['gstin', 'GSTIN'],
    ['signatory', 'Authorised signatory'],
    ['supportEmail', 'Support e-mail'],
    ['paymentInstructions', 'Payment instructions'],
  ];
  return need.filter(([k]) => !s[k]).map(([, label]) => label);
}
