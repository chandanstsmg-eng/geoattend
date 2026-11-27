/**
 * Payroll reports (docs/PAYROLL-REPORTS.md): YTD pay statement, reimbursements, PF statement, IT (salary / TDS) statement,
 * and the year-to-date figures printed on a payslip.
 *
 * Every figure comes from the FROZEN payslips of OFFICIAL runs: current (not superseded) runs whose status is in
 * OFFICIAL_RUN_STATUSES. Each payslip is read through payslipLines / registerRow (payroll.service.ts), the same code the
 * payslip and the register use, so a report can never disagree with the payslips it sums. Live (draft) numbers never
 * appear here. Pure functions take the payslip data; the loaders only read.
 */
import { q, one, type Queryable } from '../../db/pool.js';
import { payslipLines, registerRow, type RunStatus } from './payroll.service.js';

/**
 * Run statuses that make a month official for administrators' reports: approved or later. A PROCESSED month is a run
 * still in status APPROVED with processed_at set (approval.ts), so it is covered by 'APPROVED'.
 */
export const OFFICIAL_RUN_STATUSES = ['APPROVED', 'PAID'] as const;

/**
 * Who a report is for. An employee sees a month only once it is processed (its payslips published: me.routes.ts
 * /me/earnings and /me/payslips), so their own statements and their payslip's YTD count processed months only.
 */
export interface ReportScope { publishedOnly?: boolean }
/** The scope of the employee's own reports (/me/...). */
export const EMPLOYEE_SCOPE: ReportScope = { publishedOnly: true };

const r2 = (n: number) => Math.round(n * 100) / 100;
const rupee = (n: number) => Math.round(Math.round(n * 100) / 100);

// ───────────────────────────── financial year ─────────────────────────────

export const FY_PATTERN = /^(\d{4})-(\d{2})$/;

/** "2026-27" → its twelve months, April to March; null when not a financial year. */
export function fyMonths(fy: string): string[] | null {
  const m = FY_PATTERN.exec(fy);
  if (!m) return null;
  const y = Number(m[1]);
  if ((y + 1) % 100 !== Number(m[2]) || y < 2000 || y > 2100) return null;
  return Array.from({ length: 12 }, (_, i) => {
    const mm = ((i + 3) % 12) + 1;
    return `${mm <= 3 ? y + 1 : y}-${String(mm).padStart(2, '0')}`;
  });
}

/** The financial year a month (YYYY-MM) or date falls in: "2026-11" → "2026-27", "2027-02" → "2026-27". */
export function fyOf(monthOrDate: string) {
  const y = Number(monthOrDate.slice(0, 4));
  const start = Number(monthOrDate.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Months from `from` to `to` inclusive (YYYY-MM). */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7));
  while (y * 12 + m <= end) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m === 12 ? ((m = 1), y++) : m++;
  }
  return out;
}

// ───────────────────────────── one payslip's figures ─────────────────────────────

/** Loan EMI lines (added by the loans module as `lines.loans`; rendered generically, absent when there is none). */
export interface LoanLine { loanId: string; type?: string; label: string; instalmentNo?: number; instalments?: number; principal?: number; interest?: number; amount: number; deferred?: number }

export interface ReimbursementItem { label: string; note: string | null; amount: number }

export interface SlipFigures {
  month: string;
  payslipId: string | null;
  status: string;
  paidDays: number | null;
  lopDays: number;
  /** By line code; loss of pay is negative. Adds up to gross. */
  earnings: Record<string, number>;
  gross: number;
  /** By line code; loan EMIs together as LOAN_EMI. Adds up to totalDeductions. */
  deductions: Record<string, number>;
  totalDeductions: number;
  reimbursements: number;
  netPay: number;
  loans: LoanLine[];
  reimbursementItems: ReimbursementItem[];
  /** PF wages the employee's share was taken on (0 when PF was not deducted) and the share withheld. */
  pfWages: number;
  pf: number;
  professionalTax: number;
  tds: number;
  labels: Record<string, string>;
}

export const EARNING_ORDER = ['BASIC', 'LOSS_OF_PAY', 'OVERTIME', 'BONUS', 'ALLOWANCE'];
export const DEDUCTION_ORDER = ['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS', 'LOAN_EMI', 'ADVANCE', 'DEDUCTION', 'CARRIED_FORWARD'];

/** The figures of one payslip (frozen data or a live row), from its payslip lines. Null when it has no calculation. */
export function slipFigures(data: any, month: string, status: string, payslipId: string | null = null, precomputed?: unknown): SlipFigures | null {
  const lines: any = precomputed ?? payslipLines(data);
  if (!lines) return null;
  const row = registerRow(data, (['APPROVED', 'PAID'].includes(status) ? status : 'DRAFT') as RunStatus, payslipId);
  const labels: Record<string, string> = {};
  const byCode = (items: Array<{ code: string; label: string; amount: number }>) => {
    const out: Record<string, number> = {};
    for (const it of items) {
      out[it.code] = r2((out[it.code] ?? 0) + it.amount);
      labels[it.code] ??= it.label;
    }
    return out;
  };
  const earnings = byCode(lines.earnings);
  const deductions = byCode(lines.deductions);
  const loans: LoanLine[] = Array.isArray(lines.loans) ? lines.loans : [];
  // Loan EMIs are their own lines (`lines.loans`), part of totalDeductions; unless the deductions already list them.
  if (loans.length && !lines.deductions.some((d: any) => String(d.code).startsWith('LOAN'))) {
    deductions.LOAN_EMI = r2(loans.reduce((n, l) => n + Number(l.amount || 0), 0));
    labels.LOAN_EMI = 'Loan EMI';
  }
  const reimbursementLines: any[] = lines.reimbursements ?? [];
  const reimbursements = r2(reimbursementLines.reduce((n, l) => n + l.amount, 0));
  // Each reimbursement on its own (the frozen adjustments), else the payslip's reimbursement line.
  const adj: any[] = (data.adjustments ?? []).filter((a: any) => a.kind === 'REIMBURSEMENT' && !a.voided_at);
  const fromAdj = adj.map((a) => ({ label: (a.note && String(a.note).trim()) || 'Reimbursement', note: a.note ?? null, amount: r2(Number(a.amount)) }));
  const reimbursementItems =
    fromAdj.length && Math.abs(fromAdj.reduce((n, a) => n + a.amount, 0) - reimbursements) < 0.01
      ? fromAdj
      : reimbursementLines.map((l) => ({ label: l.note || l.label, note: l.note ?? null, amount: l.amount }));
  const pfSt = data.result?.statutory?.pf;
  const pf = row.deductions.pf;
  return {
    month,
    payslipId,
    status,
    paidDays: row.daysPayable,
    lopDays: row.lossOfPayDays,
    earnings,
    gross: lines.gross,
    deductions,
    totalDeductions: lines.totalDeductions,
    reimbursements,
    netPay: lines.netPay,
    loans,
    reimbursementItems,
    pfWages: pf > 0 || pfSt?.applied ? r2(Number(pfSt?.wages ?? 0)) : 0,
    pf,
    professionalTax: row.deductions.professionalTax,
    tds: row.deductions.tds,
    labels,
  };
}

// ───────────────────────────── loading official payslips ─────────────────────────────

export interface OfficialSlip { id: string; month: string; employeeId: string; status: string; data: any }

/** Frozen payslips of the official runs of `months` (one employee or all), ordered by name then month. */
export async function officialPayslips(orgId: string, months: string[] | { from: string; to: string }, employeeId?: string | null, db?: Queryable, scope: ReportScope = {}): Promise<OfficialSlip[]> {
  const range = Array.isArray(months) ? null : months;
  const rows = await q(
    `SELECT p.id, p.month, p.employee_id, r.status, p.data
     FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
     WHERE r.org_id = $1 AND r.superseded_at IS NULL AND r.status = ANY($2::text[])
       AND ($3::text[] IS NULL OR p.month = ANY($3::text[])) AND ($5::text IS NULL OR p.month BETWEEN $5 AND $6)
       AND ($4::uuid IS NULL OR p.employee_id = $4) AND (NOT $7::boolean OR r.processed_at IS NOT NULL)
     ORDER BY p.data->'employee'->>'fullName', p.employee_id, p.month`,
    [orgId, [...OFFICIAL_RUN_STATUSES], range ? null : months, employeeId ?? null, range?.from ?? null, range?.to ?? null, !!scope.publishedOnly],
    db,
  );
  return rows.map((r) => ({ id: r.id, month: r.month, employeeId: r.employee_id, status: r.status, data: r.data }));
}

/** The official run of a month, or null. */
export async function officialRun(orgId: string, month: string, db?: Queryable) {
  return one(`SELECT id, status, revision, paid_at FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL AND status = ANY($3::text[])`, [orgId, month, [...OFFICIAL_RUN_STATUSES]], db);
}

/** Months (of `months`) that have an official run (processed, for an employee's scope). */
export async function officialMonths(orgId: string, months: string[], db?: Queryable, scope: ReportScope = {}): Promise<string[]> {
  const rows = await q(
    `SELECT month FROM payroll_runs WHERE org_id = $1 AND superseded_at IS NULL AND status = ANY($2::text[]) AND month = ANY($3::text[]) AND (NOT $4::boolean OR processed_at IS NOT NULL) ORDER BY month`,
    [orgId, [...OFFICIAL_RUN_STATUSES], months, !!scope.publishedOnly],
    db,
  );
  return rows.map((r) => r.month);
}

export interface EmployeeInfo {
  id: string;
  fullName: string;
  employeeCode: string | null;
  department: string | null;
  designation: string | null;
  joinedOn: string | null;
  workplaceName: string | null;
  pan: string | null;
  uan: string | null;
  pfNumber: string | null;
  esiNumber: string | null;
  aadhaarLast4: string | null;
}

/** Current details of employees of the company (statutory numbers masked: Aadhaar last 4 only, no bank account). */
export async function employeeInfo(orgId: string, ids: string[], db?: Queryable): Promise<Map<string, EmployeeInfo>> {
  if (!ids.length) return new Map();
  const rows = await q(
    `SELECT u.id, u.full_name, ep.employee_code, ep.department, ep.designation, to_char(ep.joined_on, 'YYYY-MM-DD') AS joined_on,
            (SELECT w.name FROM workplace_assignments wa JOIN workplaces w ON w.id = wa.workplace_id WHERE wa.employee_id = u.id AND wa.effective_to IS NULL ORDER BY wa.effective_from DESC LIMIT 1) AS workplace_name,
            pi.pan, pi.uan, pi.pf_number, pi.esi_number, pi.aadhaar_last4
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id LEFT JOIN employee_pay_identity pi ON pi.employee_id = u.id
     WHERE u.org_id = $1 AND u.id = ANY($2::uuid[])`,
    [orgId, ids],
    db,
  );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id, fullName: r.full_name, employeeCode: r.employee_code ?? null, department: r.department ?? null, designation: r.designation ?? null, joinedOn: r.joined_on ?? null,
        workplaceName: r.workplace_name ?? null, pan: r.pan ?? null, uan: r.uan ?? null, pfNumber: r.pf_number ?? null, esiNumber: r.esi_number ?? null,
        aadhaarLast4: r.aadhaar_last4 ?? null,
      },
    ]),
  );
}

/** "XXXX XXXX 1234" (null without the last 4). */
export const maskedAadhaar = (last4: string | null | undefined) => (last4 && /^\d{4}$/.test(last4) ? `XXXX XXXX ${last4}` : null);

// ───────────────────────────── grouping ─────────────────────────────

interface Grouped { employeeId: string; frozen: any; figures: SlipFigures[] }

function groupByEmployee(slips: OfficialSlip[]): Grouped[] {
  const out = new Map<string, Grouped>();
  for (const s of slips) {
    const f = slipFigures(s.data, s.month, s.status, s.id);
    if (!f) continue;
    const g = out.get(s.employeeId) ?? { employeeId: s.employeeId, frozen: s.data.employee ?? {}, figures: [] };
    g.figures.push(f);
    out.set(s.employeeId, g);
  }
  for (const g of out.values()) g.figures.sort((a, b) => a.month.localeCompare(b.month));
  return [...out.values()];
}

const ordered = (codes: Set<string>, order: string[]) => [...order.filter((c) => codes.has(c)), ...[...codes].filter((c) => !order.includes(c)).sort()];

const addInto = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, v] of Object.entries(from)) into[k] = r2((into[k] ?? 0) + v);
};

function infoOrFrozen(info: EmployeeInfo | undefined, employeeId: string, frozen: any): EmployeeInfo {
  return (
    info ?? {
      id: employeeId, fullName: frozen.fullName ?? '', employeeCode: frozen.employeeCode ?? null, department: frozen.department ?? null, designation: frozen.designation ?? null,
      joinedOn: null, workplaceName: null, pan: null, uan: null, pfNumber: null, esiNumber: null, aadhaarLast4: null,
    }
  );
}

// ───────────────────────────── YTD pay statement ─────────────────────────────

export interface YtdTotals { earnings: Record<string, number>; gross: number; deductions: Record<string, number>; totalDeductions: number; reimbursements: number; netPay: number; lopDays: number }
const emptyTotals = (): YtdTotals => ({ earnings: {}, gross: 0, deductions: {}, totalDeductions: 0, reimbursements: 0, netPay: 0, lopDays: 0 });
function addTotals(t: YtdTotals, f: Pick<YtdTotals, 'earnings' | 'gross' | 'deductions' | 'totalDeductions' | 'reimbursements' | 'netPay'> & { lopDays?: number }) {
  addInto(t.earnings, f.earnings);
  addInto(t.deductions, f.deductions);
  t.gross = r2(t.gross + f.gross);
  t.totalDeductions = r2(t.totalDeductions + f.totalDeductions);
  t.reimbursements = r2(t.reimbursements + f.reimbursements);
  t.netPay = r2(t.netPay + f.netPay);
  t.lopDays = r2(t.lopDays + (f.lopDays ?? 0));
}

/** `throughMonth` (YYYY-MM inside the FY): year to date up to and including that month; absent, the whole FY. */
export async function ytdStatement(orgId: string, fy: string, employeeId?: string | null, db?: Queryable, scope: ReportScope = {}, throughMonth?: string) {
  const months = fyMonths(fy)!.filter((m) => !throughMonth || m <= throughMonth);
  const [slips, official] = await Promise.all([officialPayslips(orgId, months, employeeId, db, scope), officialMonths(orgId, months, db, scope)]);
  const groups = groupByEmployee(slips);
  const ids = employeeId ? [employeeId] : groups.map((g) => g.employeeId);
  const info = await employeeInfo(orgId, ids, db);
  if (employeeId && !groups.length) groups.push({ employeeId, frozen: {}, figures: [] });
  const labels: Record<string, string> = {};
  const earnCodes = new Set<string>();
  const dedCodes = new Set<string>();
  for (const g of groups) for (const f of g.figures) {
    Object.assign(labels, { ...f.labels, ...labels });
    Object.keys(f.earnings).forEach((c) => earnCodes.add(c));
    Object.keys(f.deductions).forEach((c) => dedCodes.add(c));
  }
  const all = emptyTotals();
  const employees = groups.map((g) => {
    const e = infoOrFrozen(info.get(g.employeeId), g.employeeId, g.frozen);
    const totals = emptyTotals();
    const rows = g.figures.map((f) => {
      addTotals(totals, f);
      return { month: f.month, payslipId: f.payslipId, status: f.status, paidDays: f.paidDays, lopDays: f.lopDays, earnings: f.earnings, gross: f.gross, deductions: f.deductions, totalDeductions: f.totalDeductions, reimbursements: f.reimbursements, netPay: f.netPay };
    });
    addTotals(all, totals);
    return {
      employee: { id: e.id, fullName: e.fullName, employeeCode: e.employeeCode, department: e.department, designation: e.designation, pan: e.pan, uan: e.uan, pfNumber: e.pfNumber },
      months: rows,
      totals,
    };
  });
  const col = (codes: Set<string>, order: string[]) => ordered(codes, order).map((code) => ({ code, label: labels[code] ?? code }));
  return {
    fy, from: months[0]!, to: months[months.length - 1]!, throughMonth: throughMonth ?? null, months, officialMonths: official,
    columns: { earnings: col(earnCodes, EARNING_ORDER), deductions: col(dedCodes, DEDUCTION_ORDER) },
    employees,
    totals: all,
  };
}
export type YtdStatement = Awaited<ReturnType<typeof ytdStatement>>;

// ───────────────────────────── reimbursements ─────────────────────────────

export async function reimbursementReport(orgId: string, from: string, to: string, employeeId?: string | null, db?: Queryable) {
  const slips = await officialPayslips(orgId, { from, to }, employeeId, db);
  const groups = groupByEmployee(slips);
  const info = await employeeInfo(orgId, groups.map((g) => g.employeeId), db);
  const items: Array<{ month: string; employeeId: string; employeeCode: string | null; fullName: string; label: string; note: string | null; amount: number; payslipId: string | null }> = [];
  for (const g of groups) {
    const e = infoOrFrozen(info.get(g.employeeId), g.employeeId, g.frozen);
    for (const f of g.figures) for (const it of f.reimbursementItems) items.push({ month: f.month, employeeId: g.employeeId, employeeCode: e.employeeCode, fullName: e.fullName, label: it.label, note: it.note, amount: it.amount, payslipId: f.payslipId });
  }
  items.sort((a, b) => a.month.localeCompare(b.month) || a.fullName.localeCompare(b.fullName));
  const byEmp = new Map<string, { employeeId: string; employeeCode: string | null; fullName: string; count: number; amount: number }>();
  const byMonth = new Map<string, { month: string; count: number; amount: number }>();
  for (const it of items) {
    const e = byEmp.get(it.employeeId) ?? { employeeId: it.employeeId, employeeCode: it.employeeCode, fullName: it.fullName, count: 0, amount: 0 };
    e.count++;
    e.amount = r2(e.amount + it.amount);
    byEmp.set(it.employeeId, e);
    const m = byMonth.get(it.month) ?? { month: it.month, count: 0, amount: 0 };
    m.count++;
    m.amount = r2(m.amount + it.amount);
    byMonth.set(it.month, m);
  }
  return {
    from, to,
    items,
    byEmployee: [...byEmp.values()].sort((a, b) => a.fullName.localeCompare(b.fullName)),
    byMonth: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)),
    total: r2(items.reduce((n, i) => n + i.amount, 0)),
  };
}
export type ReimbursementReport = Awaited<ReturnType<typeof reimbursementReport>>;

// ───────────────────────────── PF statement ─────────────────────────────

/** EPS (pension) wage ceiling, ₹ per month (statutory). */
export const EPS_WAGE_CEILING = 15000;
export const EPS_RATE = 8.33;

/**
 * Employer PF shares for one month, FOR THE PF STATEMENT ONLY (pay is never changed by this): the employer pays
 * `employerRate`% of PF wages, of which 8.33% of wages up to ₹15,000 goes to the pension scheme (EPS) and the rest to EPF.
 */
export function employerShares(pfWages: number, employerRate: number) {
  if (!(pfWages > 0)) return { employerEpf: 0, employerEps: 0, employerTotal: 0 };
  const employerTotal = rupee((pfWages * employerRate) / 100);
  const employerEps = Math.min(employerTotal, rupee((Math.min(pfWages, EPS_WAGE_CEILING) * EPS_RATE) / 100));
  return { employerEpf: employerTotal - employerEps, employerEps, employerTotal };
}

export async function pfStatement(orgId: string, fy: string, employerRate: number, employeeId?: string | null, db?: Queryable) {
  const months = fyMonths(fy)!;
  const [slips, official] = await Promise.all([officialPayslips(orgId, months, employeeId, db), officialMonths(orgId, months, db)]);
  let groups = groupByEmployee(slips);
  if (!employeeId) groups = groups.filter((g) => g.figures.some((f) => f.pfWages > 0 || f.pf > 0));
  else if (!groups.length) groups = [{ employeeId, frozen: {}, figures: [] }];
  const info = await employeeInfo(orgId, groups.map((g) => g.employeeId), db);
  const zero = () => ({ pfWages: 0, employeeShare: 0, employerEpf: 0, employerEps: 0, employerTotal: 0, total: 0 });
  type T = ReturnType<typeof zero>;
  const add = (t: T, m: T) => { for (const k of Object.keys(t) as Array<keyof T>) t[k] = r2(t[k] + m[k]); };
  const all = zero();
  const employees = groups.map((g) => {
    const e = infoOrFrozen(info.get(g.employeeId), g.employeeId, g.frozen);
    const totals = zero();
    const rows = g.figures.map((f) => {
      const s = employerShares(f.pfWages, employerRate);
      const m = { month: f.month, pfWages: f.pfWages, employeeShare: f.pf, ...s, total: f.pf + s.employerTotal };
      add(totals, m);
      return m;
    });
    add(all, totals);
    return { employee: { id: e.id, fullName: e.fullName, employeeCode: e.employeeCode, uan: e.uan, pfNumber: e.pfNumber }, months: rows, totals };
  });
  return { fy, from: months[0]!, to: months[11]!, officialMonths: official, basis: { employerRate, epsRate: EPS_RATE, epsWageCeiling: EPS_WAGE_CEILING }, employees, totals: all };
}
export type PfStatement = Awaited<ReturnType<typeof pfStatement>>;

// ───────────────────────────── IT statement ─────────────────────────────

export async function itStatement(orgId: string, fy: string, employeeId?: string | null, db?: Queryable, scope: ReportScope = {}) {
  const months = fyMonths(fy)!;
  const [slips, official] = await Promise.all([officialPayslips(orgId, months, employeeId, db, scope), officialMonths(orgId, months, db, scope)]);
  const groups = groupByEmployee(slips);
  if (employeeId && !groups.length) groups.push({ employeeId, frozen: {}, figures: [] });
  const info = await employeeInfo(orgId, groups.map((g) => g.employeeId), db);
  const zero = () => ({ taxableGross: 0, professionalTax: 0, tds: 0, reimbursementsExcluded: 0 });
  type T = ReturnType<typeof zero>;
  const add = (t: T, m: T) => { for (const k of Object.keys(t) as Array<keyof T>) t[k] = r2(t[k] + m[k]); };
  const all = zero();
  const employees = groups.map((g) => {
    const e = infoOrFrozen(info.get(g.employeeId), g.employeeId, g.frozen);
    const totals = zero();
    // Taxable gross is the payslip's gross: reimbursements are never part of it (listed apart, as excluded).
    const rows = g.figures.map((f) => {
      const m = { month: f.month, taxableGross: f.gross, professionalTax: f.professionalTax, tds: f.tds, reimbursementsExcluded: f.reimbursements };
      add(totals, m);
      return m;
    });
    add(all, totals);
    return { employee: { id: e.id, fullName: e.fullName, employeeCode: e.employeeCode, pan: e.pan }, months: rows, totals };
  });
  return { fy, from: months[0]!, to: months[11]!, officialMonths: official, employees, totals: all };
}
export type ItStatement = Awaited<ReturnType<typeof itStatement>>;

// ───────────────────────────── payslip YTD ─────────────────────────────

/** Year-to-date by line on a payslip: `earnings` / `deductions` by code, `loans` by loan id, and the totals. */
export interface PayslipYtd { fy: string; earnings: Record<string, number>; deductions: Record<string, number>; loans: Record<string, number>; reimbursements: number; gross: number; totalDeductions: number; netPay: number }

/**
 * FY to date for a payslip of `month`: the official payslips of the same FY before `month`, plus this payslip itself
 * (so a superseded or reprinted payslip counts its own figures, never another revision's). For the employee's own copy
 * (`scope` EMPLOYEE_SCOPE) only processed months count, as everything else they see.
 */
export async function payslipYtd(orgId: string, employeeId: string, month: string, own: SlipFigures, db?: Queryable, scope: ReportScope = {}): Promise<PayslipYtd> {
  const fy = fyOf(month);
  const before = fyMonths(fy)!.filter((m) => m < month);
  const slips = before.length ? await officialPayslips(orgId, before, employeeId, db, scope) : [];
  const ytd: PayslipYtd = { fy, earnings: {}, deductions: {}, loans: {}, reimbursements: 0, gross: 0, totalDeductions: 0, netPay: 0 };
  const add = (f: SlipFigures) => {
    addInto(ytd.earnings, f.earnings);
    addInto(ytd.deductions, f.deductions);
    for (const l of f.loans) ytd.loans[l.loanId] = r2((ytd.loans[l.loanId] ?? 0) + Number(l.amount || 0));
    ytd.reimbursements = r2(ytd.reimbursements + f.reimbursements);
    ytd.gross = r2(ytd.gross + f.gross);
    ytd.totalDeductions = r2(ytd.totalDeductions + f.totalDeductions);
    ytd.netPay = r2(ytd.netPay + f.netPay);
  };
  for (const s of slips) {
    const f = slipFigures(s.data, s.month, s.status, s.id);
    if (f) add(f);
  }
  add(own);
  return ytd;
}
