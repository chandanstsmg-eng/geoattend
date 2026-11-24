/**
 * Employee pay identity (PF, UAN, ESI, PAN, Aadhaar last 4, payment mode, bank) and the company's
 * payslip details: the form values, the checks the API makes, and the request bodies. Pure, so
 * lib/pay-identity.test.ts checks it. The rules repeat the API's (API-CONTRACT-CORE.md) so a mistake is
 * shown next to its field before saving; the API checks again.
 */

export const PAYMENT_MODES = [
  { value: 'BANK', label: 'Bank transfer' },
  { value: 'CASH', label: 'Cash' },
  { value: 'CHEQUE', label: 'Cheque' },
] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number]['value'];
export const paymentModeLabel = (v: string | null | undefined) => PAYMENT_MODES.find((m) => m.value === v)?.label ?? '—';

/** As the API sends it (API-CONTRACT-CORE.md § 2): the bank account as its last 4 digits only. */
export interface PayIdentity {
  employeeId?: string;
  pfNumber: string | null;
  uan: string | null;
  esiNumber: string | null;
  pan: string | null;
  aadhaarLast4: string | null;
  paymentMode: PaymentMode | null;
  bankAccountHolder: string | null;
  bankName: string | null;
  bankBranch: string | null;
  bankIfsc: string | null;
  bankAccountLast4: string | null;
  bankAccountMasked?: string | null;
  /** True when an account number is stored (its last 4 are in bankAccountLast4). */
  hasBankAccount?: boolean;
  updatedAt?: string | null;
  updatedBy?: { id: string; fullName: string } | null;
  /** After a save: e.g. AADHAAR_TRUNCATED. */
  notices?: Array<{ code: string; message: string }>;
}

export type IdentityForm = {
  pfNumber: string; uan: string; esiNumber: string; pan: string; aadhaarLast4: string; paymentMode: string;
  bankAccountHolder: string; bankName: string; bankBranch: string; bankIfsc: string;
  /** Empty: keep the stored account number. Typed: replace it. */
  bankAccountNumber: string;
};
export type IdentityKey = keyof IdentityForm;

export const IDENTITY_LABEL: Record<IdentityKey, string> = {
  pfNumber: 'PF number', uan: 'UAN', esiNumber: 'ESI number', pan: 'PAN', aadhaarLast4: 'Aadhaar (last 4 digits)', paymentMode: 'Payment mode',
  bankAccountHolder: 'Account holder name', bankName: 'Bank name', bankBranch: 'Branch', bankIfsc: 'IFSC', bankAccountNumber: 'Bank account number',
};

export function identityToForm(p: Partial<PayIdentity> | null | undefined): IdentityForm {
  const s = (v: string | null | undefined) => v ?? '';
  return {
    pfNumber: s(p?.pfNumber), uan: s(p?.uan), esiNumber: s(p?.esiNumber), pan: s(p?.pan), aadhaarLast4: s(p?.aadhaarLast4), paymentMode: s(p?.paymentMode),
    bankAccountHolder: s(p?.bankAccountHolder), bankName: s(p?.bankName), bankBranch: s(p?.bankBranch), bankIfsc: s(p?.bankIfsc), bankAccountNumber: '',
  };
}

/** Spaces and dashes people type inside numbers are dropped; letters are upper-cased where the format is upper case. */
const digits = (v: string) => v.replace(/[\s-]+/g, '');
const upper = (v: string) => v.replace(/\s+/g, '').toUpperCase();
const tidy = (v: string) => v.trim().replace(/\s+/g, ' ');

export const RULES = {
  uan: { test: (v: string) => /^\d{12}$/.test(v), message: 'UAN is 12 digits.' },
  esiNumber: { test: (v: string) => /^(\d{10}|\d{17})$/.test(v), message: 'ESI number is 10 or 17 digits.' },
  pan: { test: (v: string) => /^[A-Z]{5}\d{4}[A-Z]$/.test(v), message: 'PAN is 5 letters, 4 digits and a letter, e.g. ABCDE1234F.' },
  aadhaarLast4: { test: (v: string) => /^\d{4}$/.test(v), message: 'Enter the last 4 digits of the Aadhaar number.' },
  bankIfsc: { test: (v: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v), message: 'IFSC is 11 characters: 4 letters, a zero, then 6 letters or digits, e.g. SBIN0001234.' },
  pfNumber: { test: (v: string) => /^[A-Z0-9/-]{1,30}$/.test(v), message: 'PF number: letters, digits, / and - only, at most 30 characters.' },
  bankAccountNumber: { test: (v: string) => /^\d{6,18}$/.test(v), message: 'Bank account number is 6 to 18 digits.' },
} as const;

/**
 * A full 12-digit Aadhaar typed or pasted into the field becomes its last 4 digits here, in the browser,
 * so the full number is never sent. Anything else is returned as typed (digits only).
 */
export function aadhaarToLast4(raw: string): { value: string; truncated: boolean } {
  const d = digits(raw);
  return /^\d{12}$/.test(d) ? { value: d.slice(-4), truncated: true } : { value: d, truncated: false };
}

/** The form as the API body (every field; blank = clear, an empty account number = keep), or the errors per field. */
export function formToIdentity(f: IdentityForm): { value: Record<string, string | null> | null; errors: Partial<Record<IdentityKey, string>> } {
  const errors: Partial<Record<IdentityKey, string>> = {};
  const clean: Record<IdentityKey, string> = {
    pfNumber: upper(f.pfNumber), uan: digits(f.uan), esiNumber: digits(f.esiNumber), pan: upper(f.pan), aadhaarLast4: aadhaarToLast4(f.aadhaarLast4).value, paymentMode: f.paymentMode,
    bankAccountHolder: tidy(f.bankAccountHolder), bankName: tidy(f.bankName), bankBranch: tidy(f.bankBranch), bankIfsc: upper(f.bankIfsc), bankAccountNumber: digits(f.bankAccountNumber),
  };
  for (const [k, rule] of Object.entries(RULES) as Array<[keyof typeof RULES, (typeof RULES)[keyof typeof RULES]]>) {
    if (errors[k]) continue;
    if (clean[k] && !rule.test(clean[k])) errors[k] = rule.message;
  }
  for (const k of ['bankAccountHolder', 'bankName', 'bankBranch'] as const) if (clean[k].length > 200) errors[k] = `${IDENTITY_LABEL[k]}: at most 200 characters.`;
  if (clean.paymentMode && !PAYMENT_MODES.some((m) => m.value === clean.paymentMode)) errors.paymentMode = 'Choose a payment mode.';
  if (Object.keys(errors).length) return { value: null, errors };
  const value: Record<string, string | null> = {};
  for (const k of Object.keys(clean) as IdentityKey[]) {
    if (k === 'bankAccountNumber') {
      if (clean[k]) value[k] = clean[k]; // left empty: the stored number is kept
      continue;
    }
    // Payment mode is never empty on the server (BANK by default).
    value[k] = clean[k] || (k === 'paymentMode' ? 'BANK' : null);
  }
  return { value, errors };
}

/** A row of GET /employees/pay-identity/status (API-CONTRACT-CORE.md § 2): names of missing fields only, no values. */
export interface PayIdentityStatusRow {
  employeeId: string;
  fullName: string;
  employeeCode: string | null;
  isActive: boolean;
  workplaceName: string | null;
  paymentMode: PaymentMode;
  hasRecord: boolean;
  updatedAt: string | null;
  missing: string[];
}
export interface PayIdentityStatus { items: PayIdentityStatusRow[]; total: number; incomplete: number; limit: number; offset: number }

/**
 * The fields that must be there to pay an employee and file for them, as the status endpoint's `fields`:
 * the bank account and IFSC (the API counts them only for bank payments), PAN, and the UAN / ESI number
 * while the company deducts PF / ESI.
 */
export function statusFields(statutory: { pf?: boolean; esi?: boolean } = {}): string[] {
  return ['bankAccount', 'bankIfsc', 'pan', ...(statutory.pf ? ['uan'] : []), ...(statutory.esi ? ['esiNumber'] : [])];
}

const MISSING_LABEL: Record<string, string> = {
  pfNumber: 'PF number', uan: 'UAN', esiNumber: 'ESI number', pan: 'PAN', aadhaarLast4: 'Aadhaar', bankAccount: 'bank account',
  bankIfsc: 'IFSC', bankName: 'bank name', bankAccountHolder: 'account holder',
};
/** A missing field's name as the API sends it, in words ("bankIfsc" → "IFSC"); unknown names as sent. */
export const missingLabel = (field: string) => MISSING_LABEL[field] ?? field;

/** "•••• 1234", or a dash. */
export const masked = (last4: string | null | undefined) => (last4 ? `•••• ${last4}` : '—');

// ── company payslip details ──

export interface CompanyPayslip {
  legalName: string | null;
  registeredAddress: string | null;
  pfEstablishmentCode: string | null;
  esiEmployerCode: string | null;
  tan: string | null;
  companyPan: string | null;
  showBankOnPayslip: boolean;
}
export type CompanyForm = Omit<CompanyPayslip, 'showBankOnPayslip'> extends infer T ? { [K in keyof T]: string } & { showBankOnPayslip: boolean } : never;

export const companyToForm = (c: Partial<CompanyPayslip> | null | undefined): CompanyForm => ({
  legalName: c?.legalName ?? '', registeredAddress: c?.registeredAddress ?? '', pfEstablishmentCode: c?.pfEstablishmentCode ?? '',
  esiEmployerCode: c?.esiEmployerCode ?? '', tan: c?.tan ?? '', companyPan: c?.companyPan ?? '', showBankOnPayslip: c?.showBankOnPayslip ?? true, // the API's default
});

export const COMPANY_RULES = {
  tan: { test: (v: string) => /^[A-Z]{4}\d{5}[A-Z]$/.test(v), message: 'TAN is 4 letters, 5 digits and a letter, e.g. MUMA12345B.' },
  companyPan: RULES.pan,
  esiEmployerCode: { test: (v: string) => /^\d{17}$/.test(v), message: 'ESI employer code is 17 digits.' },
  pfEstablishmentCode: { test: (v: string) => /^[A-Z]{5}\d{7}(\d{3})?$/.test(v), message: 'PF establishment code is 5 letters and 7 digits, optionally 3 more digits, e.g. MHBAN0012345 or MHBAN0012345000.' },
} as const;

export function formToCompany(f: CompanyForm): { value: CompanyPayslip | null; errors: Partial<Record<keyof CompanyForm, string>> } {
  const errors: Partial<Record<keyof CompanyForm, string>> = {};
  const value: CompanyPayslip = {
    legalName: tidy(f.legalName) || null,
    registeredAddress: f.registeredAddress.trim() || null,
    pfEstablishmentCode: upper(f.pfEstablishmentCode).replace(/\//g, '') || null,
    esiEmployerCode: digits(f.esiEmployerCode) || null,
    tan: upper(f.tan) || null,
    companyPan: upper(f.companyPan) || null,
    showBankOnPayslip: f.showBankOnPayslip,
  };
  for (const [k, rule] of Object.entries(COMPANY_RULES) as Array<[keyof typeof COMPANY_RULES, { test: (v: string) => boolean; message: string }]>) {
    const v = value[k];
    if (v && !rule.test(v)) errors[k] = rule.message;
  }
  if ((value.legalName?.length ?? 0) > 200) errors.legalName = 'Legal name: at most 200 characters.';
  if ((value.registeredAddress?.length ?? 0) > 500) errors.registeredAddress = 'Registered address: at most 500 characters.';
  return { value: Object.keys(errors).length ? null : value, errors };
}
