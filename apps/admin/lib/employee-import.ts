/**
 * Reading pasted or uploaded employee rows for the import (components/import-employees.tsx). Pure, so
 * lib/employee-import.test.ts can check it.
 */
import type { EmploymentType } from './employment';

export type ImportRow = { fullName: string; email: string; employeeCode: string; phone?: string; department?: string; designation?: string; employmentType?: EmploymentType; contractorAgency?: string };
type Column = Exclude<keyof ImportRow, 'employmentType'> | 'employmentTypeText';

export const IMPORT_TEMPLATE =
  'Full name,Email,Employee ID,Phone,Department,Designation,Employment type,Agency\n' +
  'Ravi Kumar,ravi@example.com,EMP-101,9800000001,Stores,Helper,In-house,\n' +
  'Asha Devi,asha@example.com,EMP-102,9800000002,Housekeeping,Cleaner,Contract,Sunrise Facility Services\n';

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
    const { employmentTypeText, contractorAgency, ...rest } = raw;
    const agency = contractorAgency?.replace(/\s+/g, ' ') || '';
    const parsed = parseImportType(employmentTypeText);
    const r: ImportRow = { fullName: '', email: '', employeeCode: '', ...rest };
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
