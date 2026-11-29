/**
 * Pure billing helpers: money in integer paise, India's financial year, GST state codes, GSTIN checks, the GST split
 * and document numbers. No database access here, so each rule can be tested on its own.
 */
import { DateTime } from 'luxon';

/** Billing "today" is India's date (the seller is in India), whatever the server's zone. */
export const BILLING_ZONE = 'Asia/Kolkata';
export const billingToday = (now: Date = new Date()) => DateTime.fromJSDate(now, { zone: BILLING_ZONE }).toISODate()!;
export const addDays = (iso: string, days: number) => DateTime.fromISO(iso, { zone: 'utc' }).plus({ days }).toISODate()!;
export const addMonths = (iso: string, months: number) => DateTime.fromISO(iso, { zone: 'utc' }).plus({ months }).toISODate()!;
export const daysBetween = (from: string, to: string) => Math.round(DateTime.fromISO(to, { zone: 'utc' }).diff(DateTime.fromISO(from, { zone: 'utc' }), 'days').days);

/** GST state and union territory codes (first two digits of a GSTIN; place of supply). */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
export const stateName = (code: string | null | undefined) => (code ? (GST_STATES[code] ?? null) : null);

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The GSTIN check character (mod-36 scheme used by the GST network). */
export function gstinCheckChar(first14: string) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]!);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]!;
}

/** Why a GSTIN is not acceptable, or null. Checks shape, state code and check character (not registration status). */
export function gstinProblem(gstin: string, stateCode?: string | null): string | null {
  if (!GSTIN_SHAPE.test(gstin)) return 'A GSTIN has 15 characters: 2-digit state code, 10-character PAN, entity number, Z and a check character.';
  if (!GST_STATES[gstin.slice(0, 2)]) return 'The GSTIN starts with an unknown state code.';
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) return 'The GSTIN check character is wrong. Check for a typing mistake.';
  if (stateCode && gstin.slice(0, 2) !== stateCode) return `The GSTIN belongs to state ${gstin.slice(0, 2)}, but the state chosen is ${stateCode}.`;
  return null;
}

/** India's financial year (April–March) of a date, e.g. 2026-11-29 → "2026-27". */
export function financialYear(iso: string) {
  const d = DateTime.fromISO(iso, { zone: 'utc' });
  const start = d.month >= 4 ? d.year : d.year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Rule 46(b): a consecutive serial number of at most 16 characters (letters, digits, "-" and "/" only), unique for
 * the financial year. Format `TS/2627/000001` (docs/billing/research/GST_INVOICE_RULES.md §3): prefix, the year as
 * four digits (2026-27 → 2627), six-digit counter. Checked again at every issue.
 */
export const MAX_NUMBER_LENGTH = 16;
export const SEQ_DIGITS = 6;
const NUMBER_CHARS = /^[A-Za-z0-9/-]+$/;
export class NumberTooLong extends Error {}
export function documentNumber(prefix: string, fy: string, seq: number) {
  const n = `${prefix}/${fy.slice(2, 4)}${fy.slice(5, 7)}/${String(seq).padStart(SEQ_DIGITS, '0')}`;
  if (n.length > MAX_NUMBER_LENGTH || !NUMBER_CHARS.test(n)) throw new NumberTooLong(`Document number ${n} is longer than ${MAX_NUMBER_LENGTH} characters or has characters other than letters, digits, - and /`);
  return n;
}
/** Whether a prefix leaves room for a 16-character number: up to 4 characters, letters, digits and "-". */
export const prefixFits = (prefix: string) => /^[A-Z0-9-]{1,4}$/.test(prefix) && `${prefix}/2627/000001`.length <= MAX_NUMBER_LENGTH;

export type SupplyType = 'INTRA_STATE' | 'INTER_STATE' | 'NO_GST';

/**
 * GST on a taxable amount. No seller GSTIN → no GST at all. Place of supply for these services (IGST Act s.12(2)):
 * the recipient's state when known (from their GSTIN or billing address), otherwise the supplier's. Same state →
 * CGST + SGST (half the rate each, each rounded to the paisa); different state → IGST.
 */
export function gstSplit(taxablePaise: number, rateBp: number, sellerGstin: string | null | undefined, sellerState: string | null | undefined, buyerState: string | null | undefined) {
  if (!sellerGstin || rateBp <= 0) return { supplyType: 'NO_GST' as SupplyType, placeOfSupply: buyerState ?? null, cgst: 0, sgst: 0, igst: 0, rateBp: 0 };
  const seller = sellerState ?? sellerGstin.slice(0, 2);
  const place = buyerState ?? seller;
  if (place === seller) {
    const half = Math.round((taxablePaise * rateBp) / 20000);
    return { supplyType: 'INTRA_STATE' as SupplyType, placeOfSupply: place, cgst: half, sgst: half, igst: 0, rateBp };
  }
  return { supplyType: 'INTER_STATE' as SupplyType, placeOfSupply: place, cgst: 0, sgst: 0, igst: Math.round((taxablePaise * rateBp) / 10000), rateBp };
}

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** ₹1,47,412.90 */
export const rupees = (paise: number) => `₹${inr.format(paise / 100)}`;
/** Indian rupees in words for invoices ("Rupees Two Thousand Three Hundred Sixty Only"). */
export function rupeesInWords(paise: number) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? ones[n]! : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const three = (n: number) => (n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${two(n % 100)}` : ''}` : two(n));
  const words = (n: number): string => {
    if (n === 0) return 'Zero';
    const parts: string[] = [];
    const crore = Math.floor(n / 1e7);
    const lakh = Math.floor((n % 1e7) / 1e5);
    const thousand = Math.floor((n % 1e5) / 1e3);
    const rest = n % 1e3;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (rest) parts.push(three(rest));
    return parts.join(' ');
  };
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${words(r)}${p ? ` and ${two(p)} Paise` : ''} Only`;
}
