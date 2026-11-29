/**
 * Reading pasted or uploaded employee rows for the import (components/import-employees.tsx). Pure, so
 * lib/employee-import.test.ts can check it.
 */
import type { EmploymentType } from './employment';
import { aadhaarToLast4, type PaymentMode } from './pay-identity';

/** Optional pay and statutory columns (API-CONTRACT-CORE.md § 2, CSV import). */
export type ImportPayFields = { pfNumber?: string; uan?: string; esiNumber?: string; pan?: string; aadhaar?: string; paymentMode?: PaymentMode; bankAccountHolder?: string; bankName?: string; bankBranch?: string; bankIfsc?: string; bankAccountNumber?: string };
export type ImportRow = { fullName: string; email: string; employeeCode: string; phone?: string; department?: string; designation?: string; employmentType?: EmploymentType; contractorAgency?: string } & ImportPayFields;
type Column = Exclude<keyof ImportRow, 'employmentType' | 'paymentMode'> | 'employmentTypeText' | 'paymentModeText';

/** The optional pay columns, as named in the template and on the import screen. */
export const PAY_COLUMNS = ['PF number', 'UAN', 'ESI number', 'PAN', 'Aadhaar last 4', 'Payment mode', 'Account holder', 'Bank name', 'Branch', 'IFSC', 'Account number'] as const;

export const IMPORT_TEMPLATE =
  `Full name,Email,Employee ID,Phone,Department,Designation,Employment type,Agency,${PAY_COLUMNS.join(',')}\n` +
  `Ravi Kumar,ravi@example.com,EMP-101,9800000001,Stores,Helper,In-house,${','.repeat(PAY_COLUMNS.length)}\n` +
  `Asha Devi,asha@example.com,EMP-102,9800000002,Housekeeping,Cleaner,Contract,Sunrise Facility Services${','.repeat(PAY_COLUMNS.length)}\n`;

/** Minimal CSV reader: commas, tabs (pasted from Excel), quoted fields, doubled quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === '\t') (row.push(cell), (cell = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim())) out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) out.push(row);
  return out;
}

// Header names people actually use, mapped to API fields.
const HEADERS: Record<string, Column> = {
  'full name': 'fullName', name: 'fullName', 'employee name': 'fullName',
  email: 'email', 'e-mail': 'email', 'email address': 'email',
  'employee id': 'employeeCode', 'employee code': 'employeeCode', code: 'employeeCode', id: 'employeeCode', 'emp id': 'employeeCode',
  phone: 'phone', mobile: 'phone', 'phone number': 'phone', 'mobile number': 'phone',
  department: 'department', dept: 'department',
  designation: 'designation', role: 'designation', title: 'designation',
  'employment type': 'employmentTypeText', type: 'employmentTypeText', 'employee type': 'employmentTypeText', 'staff type': 'employmentTypeText', employment: 'employmentTypeText', 'in-house / contract': 'employmentTypeText', 'in-house or contract': 'employmentTypeText',
  'pf number': 'pfNumber', 'pf no': 'pfNumber', 'pf no.': 'pfNumber', 'pf account number': 'pfNumber', pf: 'pfNumber',
  uan: 'uan', 'uan number': 'uan', 'uan no': 'uan',
  'esi number': 'esiNumber', 'esi no': 'esiNumber', 'esic number': 'esiNumber', 'esi ip number': 'esiNumber', esi: 'esiNumber',
  pan: 'pan', 'pan number': 'pan', 'pan no': 'pan',
  aadhaar: 'aadhaar', aadhar: 'aadhaar', 'aadhaar number': 'aadhaar', 'aadhaar last 4': 'aadhaar', 'aadhar last 4': 'aadhaar', 'aadhaar (last 4)': 'aadhaar',
  'payment mode': 'paymentModeText', 'pay mode': 'paymentModeText', 'payment method': 'paymentModeText',
  'account holder': 'bankAccountHolder', 'account holder name': 'bankAccountHolder', 'bank account holder': 'bankAccountHolder',
  bank: 'bankName', 'bank name': 'bankName',
  branch: 'bankBranch', 'bank branch': 'bankBranch',
  ifsc: 'bankIfsc', 'ifsc code': 'bankIfsc', 'bank ifsc': 'bankIfsc',
  'account number': 'bankAccountNumber', 'account no': 'bankAccountNumber', 'a/c no': 'bankAccountNumber', 'bank account': 'bankAccountNumber', 'bank account number': 'bankAccountNumber',
  agency: 'contractorAgency', contractor: 'contractorAgency', 'contractor agency': 'contractorAgency', 'contractor / agency': 'contractorAgency', 'agency name': 'contractorAgency', 'contractor name': 'contractorAgency', vendor: 'contractorAgency',
};

/** A header cell as a column, ignoring case, extra spaces and a trailing "*" or ":". */
export const importColumn = (header: string): Column | undefined => HEADERS[header.trim().toLowerCase().replace(/[*:]+$/, '').replace(/\s+/g, ' ').trim()];

const TYPE_ALIASES: Record<string, EmploymentType> = {
  inhouse: 'IN_HOUSE', internal: 'IN_HOUSE', permanent: 'IN_HOUSE', own: 'IN_HOUSE', direct: 'IN_HOUSE', ih: 'IN_HOUSE',
  contract: 'CONTRACT', contractor: 'CONTRACT', contractual: 'CONTRACT', outsourced: 'CONTRACT', agency: 'CONTRACT', c: 'CONTRACT',
};

/**
 * A type cell as a stored value: "In-house", "in house", "INHOUSE", "Contract", "Contractor"… in any case.
 * Blank: null (decided by the agency). Anything else: undefined (the row is refused).
 */
export function parseImportType(v: string | null | undefined): EmploymentType | null | undefined {
  const key = (v ?? '').toLowerCase().replace(/[\s_\-./]+/g, '');
  if (!key) return null;
  return TYPE_ALIASES[key];
}

const MODE_ALIASES: Record<string, PaymentMode> = { bank: 'BANK', banktransfer: 'BANK', neft: 'BANK', imps: 'BANK', rtgs: 'BANK', transfer: 'BANK', cash: 'CASH', cheque: 'CHEQUE', check: 'CHEQUE', chq: 'CHEQUE' };

/** A payment mode cell: blank is null (the server's default, bank), unknown is undefined (the row is refused). */
export function parseImportMode(v: string | null | undefined): PaymentMode | null | undefined {
  const key = (v ?? '').toLowerCase().replace(/[\s_\-./]+/g, '');
  if (!key) return null;
  return MODE_ALIASES[key];
}

/** Pay columns tidied for sending (blank ones left out). A full Aadhaar becomes its last 4 digits here, so it is never sent. */
function payFields(raw: Partial<Record<Column, string>>): ImportPayFields {
  const out: ImportPayFields = {};
  const keep = (k: Exclude<keyof ImportPayFields, 'paymentMode'>, v: string | undefined) => {
    if (v) out[k] = v;
  };
  const compact = (v?: string) => v?.replace(/[\s-]+/g, '');
  const oneSpace = (v?: string) => v?.replace(/\s+/g, ' ');
  const upper = (v?: string) => v?.replace(/\s+/g, '').toUpperCase();
  keep('pfNumber', upper(raw.pfNumber));
  keep('uan', compact(raw.uan));
  keep('esiNumber', compact(raw.esiNumber));
  keep('pan', upper(raw.pan));
  keep('aadhaar', raw.aadhaar ? aadhaarToLast4(raw.aadhaar).value : undefined);
  keep('bankAccountHolder', oneSpace(raw.bankAccountHolder));
  keep('bankName', oneSpace(raw.bankName));
  keep('bankBranch', oneSpace(raw.bankBranch));
  keep('bankIfsc', upper(raw.bankIfsc));
  keep('bankAccountNumber', compact(raw.bankAccountNumber));
  return out;
}

export type ImportProblem = { row: number; message: string };

/**
 * Rows from the pasted text, the required columns that are missing, and rows that cannot be imported as written.
 * A blank type is in-house, or contract when an agency is given; an agency with "In-house" is a problem.
 */
export function toImportRows(text: string): { rows: ImportRow[]; missing: string[]; problems: ImportProblem[] } {
  const [head, ...body] = parseCsv(text.trim());
  if (!head) return { rows: [], missing: [], problems: [] };
  const cols = head.map(importColumn);
  const missing = (['fullName', 'email', 'employeeCode'] as const).filter((k) => !cols.includes(k)).map((k) => ({ fullName: 'Full name', email: 'Email', employeeCode: 'Employee ID' })[k]);
  const problems: ImportProblem[] = [];
  const rows = body.map((cells, i) => {
    const raw: Partial<Record<Column, string>> = {};
    cols.forEach((k, c) => k && (raw[k] = (cells[c] ?? '').trim()));
    const { employmentTypeText, contractorAgency, paymentModeText, pfNumber, uan, esiNumber, pan, aadhaar, bankAccountHolder, bankName, bankBranch, bankIfsc, bankAccountNumber, ...rest } = raw;
    const agency = contractorAgency?.replace(/\s+/g, ' ') || '';
    const parsed = parseImportType(employmentTypeText);
    const mode = parseImportMode(paymentModeText);
    const r: ImportRow = { fullName: '', email: '', employeeCode: '', ...rest, ...payFields({ pfNumber, uan, esiNumber, pan, aadhaar, bankAccountHolder, bankName, bankBranch, bankIfsc, bankAccountNumber }) };
    if (mode) r.paymentMode = mode;
    if (mode === undefined) problems.push({ row: i + 1, message: `Payment mode “${paymentModeText}” is not Bank, Cash or Cheque` });
    if (parsed === undefined) problems.push({ row: i + 1, message: `Employment type “${employmentTypeText}” is not In-house or Contract` });
    else if (parsed === 'IN_HOUSE' && agency) problems.push({ row: i + 1, message: `In-house staff have no agency (“${agency}”): choose Contract or leave the agency empty` });
    else {
      r.employmentType = parsed ?? (agency ? 'CONTRACT' : 'IN_HOUSE');
      if (r.employmentType === 'CONTRACT' && agency) r.contractorAgency = agency;
    }
    return r;
  });
  return { rows, missing, problems };
}

/**
 * One cell of a CSV written in the browser (the import results file). A value a spreadsheet would run as a
 * formula (starting = + - @, or a tab or carriage return, which Excel strips before reading one) gets a
 * leading apostrophe, as the API's own exports do (apps/api/src/lib/csv.ts).
 */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s.startsWith("'") ? `"${s.replaceAll('"', '""')}"` : s;
}
