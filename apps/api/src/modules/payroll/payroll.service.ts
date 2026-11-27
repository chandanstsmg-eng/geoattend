/**
 * Payroll for a month, the company's statutory settings, and the payroll register.
 *
 * `computeMonth` gives live numbers; an approved month reads its frozen payslips instead.
 * `buildRegister` turns either into one structured row per employee plus totals: the single source for
 * the register screen and any export of it (CSV, and later PDF/Excel), so they cannot disagree.
 */
import pg from 'pg';
import { one, onClient, q, type Queryable } from '../../db/pool.js';
import { monthlySummary } from '../reports/reports.routes.js';
import { calculatePay, daysIn, EMPLOYEE_STATUTORY_DEFAULT, SETTINGS_NOT_SAVED, type EmployeeStatutory, type LoanLine, type PayType, type StatutorySettings, type TdsMode } from './calc.js';
import { fyStartMonth, NO_TAX_YEAR_TO_DATE, type TaxYearToDate } from './tax.js';
import { loanDuesForMonth } from '../loans/loans.service.js';
import { assertPayrollEnabled } from './guard.js';

// ── company statutory settings ──

const SETTINGS_COLUMNS = `pf_enabled, pf_employee_rate::float AS pf_employee_rate, pf_apply_wage_ceiling, pf_wage_ceiling::float AS pf_wage_ceiling,
  pf_basic_share_percent::float AS pf_basic_share_percent, esi_enabled, esi_employee_rate::float AS esi_employee_rate,
  esi_gross_threshold::float AS esi_gross_threshold, pt_enabled, pt_monthly_amount::float AS pt_monthly_amount,
  pt_gross_threshold::float AS pt_gross_threshold, tds_mode, tds_standard_deduction::float AS tds_standard_deduction, updated_at`;

const fromRow = (r: any): StatutorySettings => ({
  pfEnabled: r.pf_enabled,
  pfEmployeeRate: r.pf_employee_rate,
  pfApplyWageCeiling: r.pf_apply_wage_ceiling,
  pfWageCeiling: r.pf_wage_ceiling,
  pfBasicSharePercent: r.pf_basic_share_percent,
  esiEnabled: r.esi_enabled,
  esiEmployeeRate: r.esi_employee_rate,
  esiGrossThreshold: r.esi_gross_threshold,
  ptEnabled: r.pt_enabled,
  ptMonthlyAmount: r.pt_monthly_amount,
  ptGrossThreshold: r.pt_gross_threshold,
  tdsMode: r.tds_mode as TdsMode,
  tdsStandardDeduction: r.tds_standard_deduction,
});

/**
 * The company's statutory settings. A company that never saved them (one from before the client's rules: new companies
 * get theirs written at creation, payroll/defaults.ts) has every deduction off and TDS typed per employee (SETTINGS_NOT_SAVED).
 */
export async function getPayrollSettings(orgId: string, db?: Queryable): Promise<StatutorySettings & { updatedAt: string | null }> {
  const r = await one(`SELECT ${SETTINGS_COLUMNS} FROM payroll_settings WHERE org_id = $1`, [orgId], db);
  return r ? { ...fromRow(r), updatedAt: r.updated_at } : { ...SETTINGS_NOT_SAVED, updatedAt: null };
}

export async function savePayrollSettings(orgId: string, s: StatutorySettings, userId: string, db?: Queryable) {
  await q(
    `INSERT INTO payroll_settings (org_id, pf_enabled, pf_employee_rate, pf_apply_wage_ceiling, pf_wage_ceiling, pf_basic_share_percent,
       esi_enabled, esi_employee_rate, esi_gross_threshold, pt_enabled, pt_monthly_amount, updated_by, pt_gross_threshold, tds_mode, tds_standard_deduction)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (org_id) DO UPDATE SET pf_enabled = EXCLUDED.pf_enabled, pf_employee_rate = EXCLUDED.pf_employee_rate,
       pf_apply_wage_ceiling = EXCLUDED.pf_apply_wage_ceiling, pf_wage_ceiling = EXCLUDED.pf_wage_ceiling,
       pf_basic_share_percent = EXCLUDED.pf_basic_share_percent, esi_enabled = EXCLUDED.esi_enabled,
       esi_employee_rate = EXCLUDED.esi_employee_rate, esi_gross_threshold = EXCLUDED.esi_gross_threshold,
       pt_enabled = EXCLUDED.pt_enabled, pt_monthly_amount = EXCLUDED.pt_monthly_amount, pt_gross_threshold = EXCLUDED.pt_gross_threshold,
       tds_mode = EXCLUDED.tds_mode, tds_standard_deduction = EXCLUDED.tds_standard_deduction, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [orgId, s.pfEnabled, s.pfEmployeeRate, s.pfApplyWageCeiling, s.pfWageCeiling, s.pfBasicSharePercent, s.esiEnabled, s.esiEmployeeRate, s.esiGrossThreshold, s.ptEnabled, s.ptMonthlyAmount, userId,
     s.ptGrossThreshold, s.tdsMode, s.tdsStandardDeduction],
    db,
  );
  return getPayrollSettings(orgId, db);
}

// ── live month ──

/** Days of `month` between joining and leaving (the whole month when those dates are not recorded). */
export function employedDaysIn(month: string, joinedOn: string | null, leftOn: string | null) {
  const days = daysIn(month);
  const first = joinedOn && joinedOn.slice(0, 7) === month ? Number(joinedOn.slice(8, 10)) : 1;
  const last = leftOn && leftOn.slice(0, 7) === month ? Number(leftOn.slice(8, 10)) : days;
  return Math.max(0, last - first + 1);
}

/** "Carried forward from Mar 2026" */
export const carryNote = (month: string) =>
  `Carried forward from ${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}`;

/** The month after `month` (YYYY-MM). */
export const nextMonth = (month: string) => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * What each employee was paid and had withheld in the approved months of `month`'s financial year before it (the frozen
 * payslips of current APPROVED / PAID runs): the year so far for automatic TDS. Reimbursements are never in gross.
 */
export async function taxYearToDate(orgId: string, month: string, db?: Queryable, employeeId?: string): Promise<Map<string, TaxYearToDate>> {
  const rows = await q(
    `SELECT p.employee_id, sum(COALESCE((p.data->'result'->>'gross')::numeric, 0))::float AS gross, sum(COALESCE((p.data->'result'->>'tds')::numeric, 0))::float AS tds, count(*)::int AS months
     FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
     WHERE r.org_id = $1 AND r.superseded_at IS NULL AND r.status IN ('APPROVED', 'PAID') AND p.month >= $2 AND p.month < $3 AND ($4::uuid IS NULL OR p.employee_id = $4)
     GROUP BY p.employee_id`,
    [orgId, fyStartMonth(month), month, employeeId ?? null],
    db,
  );
  return new Map(rows.map((r) => [r.employee_id as string, { taxableGross: Math.round(r.gross * 100) / 100, tds: Math.round(r.tds * 100) / 100, months: r.months }]));
}

/**
 * Live payroll for a month: everyone employed during it with a pay setup or a scheduled shift.
 * `db`: a transaction to read pay setup, adjustments and settings through (approval passes its own).
 */
export async function computeMonth(orgId: string, month: string, employeeId?: string, db?: Queryable) {
  assertPayrollEnabled();
  // Through the transaction too: approval holds the month lock and must not wait on more connections.
  const summarise = () => monthlySummary(orgId, month, null, false);
  const summary = await (db && !(db instanceof pg.Pool) ? onClient(db, summarise) : summarise());
  const people = await q(
    `SELECT u.id, u.full_name, ep.employee_code, ep.department, ep.designation, p.pay_type, p.amount::float AS amount, p.ot_multiplier::float AS ot_multiplier, p.hours_per_day::float AS hours_per_day,
            p.pf_opt_out, p.esi_opt_out, p.pt_opt_out, p.tds_monthly::float AS tds_monthly, p.tds_manual, p.basic_monthly::float AS basic_monthly, ep.joined_on, ep.left_on
     FROM users u JOIN employee_profiles ep ON ep.user_id = u.id LEFT JOIN employee_pay p ON p.employee_id = u.id
     WHERE u.org_id = $1 AND u.role = 'EMPLOYEE' AND NOT u.is_demo AND ($2::uuid IS NULL OR u.id = $2)
       AND (ep.joined_on IS NULL OR to_char(ep.joined_on, 'YYYY-MM') <= $3)
       AND (CASE WHEN ep.left_on IS NOT NULL THEN to_char(ep.left_on, 'YYYY-MM') >= $3 ELSE u.is_active END)
     ORDER BY u.full_name`,
    [orgId, employeeId ?? null, month],
    db,
  );
  const adjustments = await q(
    `SELECT a.id, a.employee_id, a.kind, a.amount::float AS amount, a.note, a.created_at, a.source, a.carried_from_month FROM pay_adjustments a JOIN users u ON u.id = a.employee_id
     WHERE u.org_id = $1 AND a.month = $2 AND a.voided_at IS NULL ORDER BY a.created_at`,
    [orgId, month],
    db,
  );
  const company = await getPayrollSettings(orgId, db);
  const statutory: StatutorySettings = fromSettings(company);
  // Loan and advance instalments due this month (modules/loans), collected after statutory deductions.
  const loanDues = await loanDuesForMonth(orgId, month, db, employeeId);
  // Automatic TDS projects the financial year from its approved months (frozen payslips; this month's draft is live).
  const taxYtd = statutory.tdsMode === 'AUTO' ? await taxYearToDate(orgId, month, db, employeeId) : new Map<string, TaxYearToDate>();
  const byEmp = new Map(summary.rows.map((r: any) => [r.employee_id, r]));
  const days = daysIn(month);
  return people
    .filter((p) => p.pay_type || byEmp.has(p.id))
    .map((p) => {
      const s: any = byEmp.get(p.id) ?? { scheduled: 0, present: 0, late: 0, paid_leave: 0, unpaid_leave: 0, holidays: 0, absent: 0, worked_minutes: 0, overtime_minutes: 0, left_early: 0 };
      const mine = adjustments.filter((a) => a.employee_id === p.id);
      const sum = (k: string, source = 'MANUAL') => mine.filter((a) => a.kind === k && a.source === source).reduce((n, a) => n + a.amount, 0);
      const attendance = {
        daysInMonth: days, employedDays: employedDaysIn(month, p.joined_on, p.left_on), scheduled: s.scheduled, present: s.present, late: s.late, paidLeave: s.paid_leave, unpaidLeave: s.unpaid_leave,
        holidays: s.holidays, absent: s.absent, workedMinutes: s.worked_minutes, overtimeMinutes: s.overtime_minutes, leftEarly: s.left_early,
      };
      const pay = p.pay_type ? { payType: p.pay_type as PayType, amount: p.amount, otMultiplier: p.ot_multiplier, hoursPerDay: p.hours_per_day } : null;
      const employeeStatutory: EmployeeStatutory = p.pay_type
        ? { pfOptOut: p.pf_opt_out, esiOptOut: p.esi_opt_out, ptOptOut: p.pt_opt_out, tdsMonthly: p.tds_monthly, tdsManual: p.tds_manual, basicMonthly: p.basic_monthly }
        : EMPLOYEE_STATUTORY_DEFAULT;
      return {
        employee: { id: p.id, fullName: p.full_name, employeeCode: p.employee_code, department: p.department, designation: p.designation },
        pay,
        attendance,
        adjustments: mine,
        statutorySettings: statutory,
        employeeStatutory,
        result: pay
          ? calculatePay(pay, attendance, { advance: sum('ADVANCE'), bonus: sum('BONUS'), allowance: sum('ALLOWANCE'), deduction: sum('DEDUCTION'), carriedForward: sum('DEDUCTION', 'CARRY_FORWARD'), reimbursement: sum('REIMBURSEMENT'), ...(loanDues.has(p.id) ? { loans: loanDues.get(p.id) } : {}) }, statutory, employeeStatutory, { month, ytd: taxYtd.get(p.id) ?? NO_TAX_YEAR_TO_DATE })
          : null,
      };
    });
}

const fromSettings = ({ updatedAt: _u, ...s }: StatutorySettings & { updatedAt: string | null }): StatutorySettings => s;

export type MonthRow = Awaited<ReturnType<typeof computeMonth>>[number];

// ── register ──

export type RunStatus = 'DRAFT' | 'APPROVED' | 'PAID';

export interface RegisterRow {
  employeeId: string;
  employeeCode: string | null;
  fullName: string;
  department: string | null;
  designation: string | null;
  payType: PayType;
  rate: number;
  daysInMonth: number;
  /** Days paid (null for hourly pay, which is paid by the hour). */
  daysPayable: number | null;
  lossOfPayDays: number;
  hoursWorked: number;
  overtimeHours: number;
  /** basic: pay for the days employed before loss of pay; base: what was earned (basic − loss of pay). */
  earnings: { basic: number; lossOfPay: number; base: number; overtime: number; bonus: number; allowance: number; gross: number };
  deductions: { advance: number; other: number; carriedForward: number; pf: number; esi: number; professionalTax: number; tds: number; total: number };
  /**
   * Expenses paid back with salary: included in netPay, not in earnings.gross or deductions. Present only when
   * there is one (rows keep exactly their earlier fields otherwise); read it as `reimbursement ?? 0`.
   */
  reimbursement?: number;
  /**
   * Loan and advance instalments deducted (modules/loans): included in deductions.total. Present only when there is
   * one; read it as `loans ?? 0`.
   */
  loans?: number;
  /**
   * PF wages the employee's PF was worked out on (calc.ts result.statutory.pf.wages). Present only when PF was taken;
   * read it as `pfWages ?? 0`.
   */
  pfWages?: number;
  netPay: number;
  /** Shortfall this month could not recover; posted into next month when the month is approved. */
  carryForwardToNextMonth: number;
  status: RunStatus;
  payslipId: string | null;
}

export interface RegisterTotals {
  employees: number;
  earnings: RegisterRow['earnings'];
  deductions: RegisterRow['deductions'];
  reimbursement: number;
  /** Loan and advance instalments (included in deductions.total). */
  loans: number;
  /** PF wages of the rows that had PF taken. */
  pfWages: number;
  netPay: number;
  carryForwardToNextMonth: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One register row from a live row or a frozen payslip's data. Payslips approved before the statutory
 * breakdown existed lack its fields: their adjustments give bonus/allowance/advance/deduction, statutory is 0.
 */
export function registerRow(d: any, status: RunStatus, payslipId: string | null = null): RegisterRow {
  const r = d.result;
  const adj: any[] = d.adjustments ?? [];
  const sumAdj = (kind: string, carry = false) => adj.filter((a) => a.kind === kind && (a.source === 'CARRY_FORWARD') === carry).reduce((n, a) => n + Number(a.amount), 0);
  const bonus = r.bonus ?? sumAdj('BONUS');
  const allowance = r.allowance ?? sumAdj('ALLOWANCE');
  const advance = r.advance ?? sumAdj('ADVANCE');
  const other = r.otherDeductions ?? sumAdj('DEDUCTION');
  const carriedForward = r.carriedForwardIn ?? sumAdj('DEDUCTION', true);
  const reimbursement = r2(r.reimbursement ?? sumAdj('REIMBURSEMENT'));
  const loans = r2(r.loanRecovery ?? 0);
  const pfSt = r.statutory?.pf;
  const pfWages = (r.pf ?? 0) > 0 || pfSt?.applied ? r2(Number(pfSt?.wages ?? 0)) : 0;
  return {
    employeeId: d.employee.id,
    employeeCode: d.employee.employeeCode ?? null,
    fullName: d.employee.fullName,
    department: d.employee.department ?? null,
    designation: d.employee.designation ?? null,
    payType: d.pay.payType,
    rate: d.pay.amount,
    daysInMonth: d.attendance.daysInMonth,
    daysPayable: r.payableDays ?? null,
    lossOfPayDays: r.lossOfPayDays,
    hoursWorked: r2((d.attendance.workedMinutes ?? 0) / 60),
    overtimeHours: r.overtimeHours,
    earnings: { basic: r.basic, lossOfPay: r.lossOfPay, base: r2(r.baseEarned ?? r.basic - r.lossOfPay), overtime: r.overtimePay, bonus: r2(bonus), allowance: r2(allowance), gross: r.gross },
    deductions: { advance: r2(advance), other: r2(other), carriedForward: r2(carriedForward), pf: r.pf ?? 0, esi: r.esi ?? 0, professionalTax: r.professionalTax ?? 0, tds: r.tds ?? 0, total: r.deductions },
    ...(reimbursement ? { reimbursement } : {}),
    ...(loans ? { loans } : {}),
    ...(pfWages ? { pfWages } : {}),
    netPay: r.net,
    carryForwardToNextMonth: r.carryForward ?? 0,
    status,
    payslipId,
  };
}

export function registerTotals(rows: RegisterRow[]): RegisterTotals {
  const add = <T extends Record<string, number>>(pick: (r: RegisterRow) => T): T => {
    const out: Record<string, number> = {};
    for (const r of rows) for (const [k, v] of Object.entries(pick(r))) out[k] = r2((out[k] ?? 0) + v);
    return (rows.length ? out : Object.fromEntries(Object.keys(pick(EMPTY_ROW)).map((k) => [k, 0]))) as T;
  };
  return {
    employees: rows.length,
    earnings: add((r) => r.earnings),
    deductions: add((r) => r.deductions),
    reimbursement: r2(rows.reduce((n, r) => n + (r.reimbursement ?? 0), 0)),
    loans: r2(rows.reduce((n, r) => n + (r.loans ?? 0), 0)),
    pfWages: r2(rows.reduce((n, r) => n + (r.pfWages ?? 0), 0)),
    netPay: r2(rows.reduce((n, r) => n + r.netPay, 0)),
    carryForwardToNextMonth: r2(rows.reduce((n, r) => n + r.carryForwardToNextMonth, 0)),
  };
}
const EMPTY_ROW = {
  earnings: { basic: 0, lossOfPay: 0, base: 0, overtime: 0, bonus: 0, allowance: 0, gross: 0 },
  deductions: { advance: 0, other: 0, carriedForward: 0, pf: 0, esi: 0, professionalTax: 0, tds: 0, total: 0 },
} as RegisterRow;

// ── payslip lines ──

export type EarningCode = 'BASIC' | 'LOSS_OF_PAY' | 'OVERTIME' | 'BONUS' | 'ALLOWANCE';
export type DeductionCode = 'PF' | 'ESI' | 'PROFESSIONAL_TAX' | 'TDS' | 'ADVANCE' | 'DEDUCTION' | 'CARRIED_FORWARD';
export interface PayslipLine<C extends string> { code: C; label: string; amount: number; note?: string }
/** One loan's instalment on a payslip: amount = principal + interest deducted; deferred = the part not collected. */
export interface PayslipLoanLine { loanId: string; type: 'ADVANCE' | 'LOAN'; label: string; instalmentNo: number; instalments: number; principal: number; interest: number; amount: number; deferred: number }
export interface PayslipLines {
  earnings: PayslipLine<EarningCode>[];
  deductions: PayslipLine<DeductionCode>[];
  /** Expenses paid back with salary, added to net pay (not earnings). Present only when there is one. */
  reimbursements?: PayslipLine<'REIMBURSEMENT'>[];
  /**
   * Loan and advance instalments, under Deductions after the statutory lines (modules/loans). Present only when one was
   * due. totalDeductions = Σ deductions + Σ loans.amount.
   */
  loans?: PayslipLoanLine[];
  gross: number;
  totalDeductions: number;
  netPay: number;
  /** Shortfall this month could not recover, carried into the next month at approval. */
  carryForwardToNextMonth: number;
}

/**
 * The lines a payslip shows, from a live row or a frozen payslip's data (old payslips included), built on
 * `registerRow` so a payslip and the register cannot disagree. Earnings add up to `gross` (loss of pay is a
 * negative earning); deductions add up to `totalDeductions`. Basic is always listed; other lines only when
 * not zero, so a statutory line appears exactly when that deduction was taken. Null for data without a
 * calculation (never written by approval; only hand-made rows).
 */
export function payslipLines(d: any): PayslipLines | null {
  if (!d?.result || !d?.pay || !d?.employee || !d?.attendance) return null;
  const r = registerRow(d, 'DRAFT');
  const adj: any[] = d.adjustments ?? [];
  const notes = (kind: string, carry: boolean) =>
    adj.filter((a) => a.kind === kind && (a.source === 'CARRY_FORWARD') === carry && a.note).map((a) => a.note).join('; ') || undefined;
  const earnings: PayslipLine<EarningCode>[] = [{ code: 'BASIC', label: 'Basic pay', amount: r.earnings.basic }];
  const e = (code: EarningCode, label: string, amount: number, note?: string) => { if (amount) earnings.push({ code, label, amount, ...(note ? { note } : {}) }); };
  e('LOSS_OF_PAY', 'Loss of pay', -r.earnings.lossOfPay, r.lossOfPayDays ? `${r.lossOfPayDays} day${r.lossOfPayDays === 1 ? '' : 's'}` : undefined);
  e('OVERTIME', 'Overtime pay', r.earnings.overtime, r.overtimeHours ? `${r.overtimeHours} h` : undefined);
  e('BONUS', 'Bonus', r.earnings.bonus, notes('BONUS', false));
  e('ALLOWANCE', 'Allowance', r.earnings.allowance, notes('ALLOWANCE', false));
  const deductions: PayslipLine<DeductionCode>[] = [];
  const x = (code: DeductionCode, label: string, amount: number, note?: string) => { if (amount) deductions.push({ code, label, amount, ...(note ? { note } : {}) }); };
  // A statutory line capped at the month's earnings shows what was withheld, noting what was due.
  const st = d.result.statutory ?? {};
  const capped = (k: string) => (st[k]?.capped ? `₹${st[k].due} due; capped at this month's earnings` : undefined);
  x('PF', 'Provident Fund (employee)', r.deductions.pf, capped('pf'));
  x('ESI', 'ESI (employee)', r.deductions.esi, capped('esi'));
  x('PROFESSIONAL_TAX', 'Professional Tax', r.deductions.professionalTax, capped('professionalTax'));
  x('TDS', 'TDS (income tax)', r.deductions.tds, capped('tds'));
  x('ADVANCE', 'Advance recovery', r.deductions.advance, notes('ADVANCE', false));
  x('DEDUCTION', 'Other deduction', r.deductions.other, notes('DEDUCTION', false));
  x('CARRIED_FORWARD', 'Carried forward', r.deductions.carriedForward, notes('DEDUCTION', true));
  // Not earnings: added after deductions, so netPay = gross − totalDeductions + reimbursements (key only when there is one).
  const reimbursements: PayslipLine<'REIMBURSEMENT'>[] = r.reimbursement ? [{ code: 'REIMBURSEMENT', label: 'Reimbursement', amount: r.reimbursement, ...(notes('REIMBURSEMENT', false) ? { note: notes('REIMBURSEMENT', false) } : {}) }] : [];
  const loans: PayslipLoanLine[] = ((d.result.loans ?? []) as LoanLine[]).map((l) => ({
    loanId: l.loanId, type: l.type, label: l.label, instalmentNo: l.instalmentNo, instalments: l.instalments, principal: l.principal, interest: l.interest, amount: l.amount, deferred: l.deferred,
  }));
  return { earnings, deductions, ...(reimbursements.length ? { reimbursements } : {}), ...(loans.length ? { loans } : {}), gross: r.earnings.gross, totalDeductions: r.deductions.total, netPay: r.netPay, carryForwardToNextMonth: r.carryForwardToNextMonth };
}

// ── how each statutory deduction was worked out (printed on the payslip) ──

export type BasisCode = 'PF' | 'ESI' | 'PROFESSIONAL_TAX' | 'TDS';
/** One line of "How deductions were calculated": `amount` withheld (0 when not applied) and the sentence explaining it. */
export interface BasisLine { code: BasisCode; label: string; applied: boolean; amount: number; text: string }

const inrText = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
/** "₹15,000", "₹9,333.33" */
const inrPaise = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Whole rupees print without decimals; anything with paise prints both digits (₹1,47,412.90, never ₹1,47,412.9).
const rs = (n: number) => {
  const v = Math.round(Number(n) * 100) / 100;
  return `₹${Number.isInteger(v) ? inrText.format(v) : inrPaise.format(v)}`;
};
const pc = (n: number) => `${inrText.format(Number(n))}%`;

/**
 * The basis of each statutory deduction of a payslip or live row, from what its calculation recorded (calc.ts
 * result.statutory): PF wages × rate, ESI wages × rate or why not, PT against its gross threshold, and TDS from the
 * projected year (or "manual TDS"). A deduction the company has off is left out, as is TDS when none is set in manual
 * mode. Payslips frozen before the basis was recorded explain what they can (PF wages and rate; PT and TDS as fixed
 * amounts). Null when nothing statutory applies or the data has no statutory breakdown.
 */
export function statutoryBasis(d: any): BasisLine[] | null {
  const r = d?.result;
  const st = r?.statutory;
  if (!st) return null;
  const out: BasisLine[] = [];
  const withheld = (k: string, amount: number) => (st[k]?.capped ? `; ${rs(amount)} withheld (capped at this month's earnings)` : '');
  const off = (k: string) => !st[k] || st[k].reason === 'COMPANY_OFF';
  const notApplied = (reason: string) => (reason === 'OPTED_OUT' ? 'opted out' : reason === 'NO_EARNINGS' ? 'no earnings this month' : 'off');

  if (!off('pf')) {
    const pf = st.pf;
    const amount = Number(r.pf ?? 0);
    if (pf.applied) {
      const from = pf.source === 'BASIC' ? 'basic' : pf.source === 'BASIC_SHARE' ? `basic share ${pc(pf.basicShare)} of ${rs(r.baseEarned)} earned` : null;
      const ceiling = pf.ceilingApplied ? `capped at ${rs(pf.ceiling)}` : null;
      const why = [from, ceiling].filter(Boolean).join(', ');
      out.push({ code: 'PF', label: 'Provident Fund', applied: true, amount, text: `PF wages ${rs(pf.wages)}${why ? ` (${why})` : ''} × ${pc(pf.rate)} = ${rs(pf.due)}${withheld('pf', amount)}` });
    } else out.push({ code: 'PF', label: 'Provident Fund', applied: false, amount: 0, text: `PF not applied: ${notApplied(pf.reason)}` });
  }

  if (!off('esi')) {
    const esi = st.esi;
    const amount = Number(r.esi ?? 0);
    if (esi.applied) out.push({ code: 'ESI', label: 'ESI', applied: true, amount, text: `ESI wages ${rs(esi.wages)} (gross) × ${pc(esi.rate)} = ${rs(esi.due)}${withheld('esi', amount)}` });
    else if (esi.reason === 'ABOVE_THRESHOLD') out.push({ code: 'ESI', label: 'ESI', applied: false, amount: 0, text: `ESI not applicable: gross ${rs(r.gross)} above ${rs(esi.threshold)}` });
    else out.push({ code: 'ESI', label: 'ESI', applied: false, amount: 0, text: `ESI not applied: ${notApplied(esi.reason)}` });
  }

  if (!off('professionalTax')) {
    const pt = st.professionalTax;
    const amount = Number(r.professionalTax ?? 0);
    const threshold = Number(pt.threshold ?? 0);
    const label = 'Professional Tax';
    if (pt.applied) {
      out.push({ code: 'PROFESSIONAL_TAX', label, applied: true, amount, text: `${threshold > 0 ? `Gross ${rs(r.gross)} above ${rs(threshold)}` : 'Fixed monthly amount'} → ${rs(pt.due)}${withheld('professionalTax', amount)}` });
    } else if (pt.reason === 'BELOW_THRESHOLD') out.push({ code: 'PROFESSIONAL_TAX', label, applied: false, amount: 0, text: `PT not applied: gross ${rs(r.gross)} not above ${rs(threshold)}` });
    else out.push({ code: 'PROFESSIONAL_TAX', label, applied: false, amount: 0, text: `PT not applied: ${notApplied(pt.reason)}` });
  }

  const tds = st.tds;
  if (tds) {
    const amount = Number(r.tds ?? 0);
    const b = tds.basis;
    const label = 'TDS (income tax)';
    const projected = b ? `projected annual taxable income ${rs(b.projectedTaxable)} (after standard deduction ${rs(b.standardDeduction)})` : '';
    if (tds.mode === 'AUTO' && b) {
      if (tds.applied) {
        out.push({ code: 'TDS', label, applied: true, amount, text: `New regime, FY ${b.fy}: ${projected} → annual tax ${rs(b.annual.total)}, deducted so far ${rs(b.tdsToDate)}, this month ${rs(tds.due)} (${b.monthsLeft} month${b.monthsLeft === 1 ? '' : 's'} left)${withheld('tds', amount)}` });
      } else if (tds.reason === 'BELOW_THRESHOLD') {
        out.push({ code: 'TDS', label, applied: false, amount: 0, text: `No TDS: ${projected} is not above ₹12,00,000` });
      } else if (tds.reason === 'ALREADY_DEDUCTED') {
        out.push({ code: 'TDS', label, applied: false, amount: 0, text: `No TDS this month: ${projected} → annual tax ${rs(b.annual.total)}, already deducted (${rs(b.tdsToDate)} so far)` });
      }
    } else if (tds.mode === 'AUTO' && tds.reason === 'NO_EARNINGS') {
      out.push({ code: 'TDS', label, applied: false, amount: 0, text: 'No TDS: no earnings this month' });
    } else if (tds.applied) {
      out.push({ code: 'TDS', label, applied: true, amount, text: `Manual TDS ${rs(tds.due)} a month${tds.mode === 'EMPLOYEE_MANUAL' ? ', set for this employee' : ''}${withheld('tds', amount)}` });
    } else if (tds.mode === 'EMPLOYEE_MANUAL') {
      out.push({ code: 'TDS', label, applied: false, amount: 0, text: 'No TDS: manual TDS of ₹0 set for this employee' });
    }
  }
  return out.length ? out : null;
}

export async function currentRun(orgId: string, month: string, db?: Queryable) {
  return one(
    `SELECT r.*, r.total_net::float AS total_net, u.full_name AS approved_by_name FROM payroll_runs r LEFT JOIN users u ON u.id = r.approved_by WHERE r.org_id = $1 AND r.month = $2 AND r.superseded_at IS NULL`,
    [orgId, month],
    db,
  );
}

/**
 * The payroll register of a month: frozen payslips when approved, live numbers otherwise. Employees
 * without a pay setup are listed apart (they are not paid). Plain numbers and codes only, no labels.
 */
export async function buildRegister(orgId: string, month: string) {
  assertPayrollEnabled();
  const run = await currentRun(orgId, month);
  let rows: RegisterRow[];
  let withoutPaySetup: Array<{ employeeId: string; employeeCode: string | null; fullName: string }> = [];
  if (run) {
    const slips = await q(`SELECT id, data FROM payslips WHERE run_id = $1 ORDER BY data->'employee'->>'fullName'`, [run.id]);
    rows = slips.filter((s) => s.data?.result && s.data?.pay).map((s) => registerRow(s.data, run.status, s.id));
  } else {
    const live = await computeMonth(orgId, month);
    rows = live.filter((r) => r.result).map((r) => registerRow(r, 'DRAFT'));
    withoutPaySetup = live.filter((r) => !r.result).map((r) => ({ employeeId: r.employee.id, employeeCode: r.employee.employeeCode, fullName: r.employee.fullName }));
  }
  const status: RunStatus = run ? run.status : 'DRAFT';
  return {
    month,
    status,
    run: run
      ? { id: run.id, revision: run.revision, status: run.status as RunStatus, approvedAt: run.approved_at, approvedBy: run.approved_by_name ?? null, paidAt: run.paid_at, totalNet: run.total_net, employees: run.employees }
      : null,
    rows,
    totals: registerTotals(rows),
    withoutPaySetup,
  };
}

// ── company details printed on payslips (payroll_settings, migration 036) ──

export interface PayslipCompanyDetails {
  legalName: string | null;
  registeredAddress: string | null;
  pfEstablishmentCode: string | null;
  esiEmployerCode: string | null;
  tan: string | null;
  companyPan: string | null;
  showBankOnPayslip: boolean;
}
export const PAYSLIP_DETAILS_EMPTY: PayslipCompanyDetails = { legalName: null, registeredAddress: null, pfEstablishmentCode: null, esiEmployerCode: null, tan: null, companyPan: null, showBankOnPayslip: true };

/** The company's payslip details; all empty (bank details shown) when never saved. */
export async function getPayslipDetails(orgId: string, db?: Queryable): Promise<PayslipCompanyDetails & { updatedAt: string | null }> {
  const r = await one(
    `SELECT legal_name, registered_address, pf_establishment_code, esi_employer_code, tan, company_pan, show_bank_on_payslip, payslip_updated_at FROM payroll_settings WHERE org_id = $1`,
    [orgId],
    db,
  );
  if (!r) return { ...PAYSLIP_DETAILS_EMPTY, updatedAt: null };
  return {
    legalName: r.legal_name, registeredAddress: r.registered_address, pfEstablishmentCode: r.pf_establishment_code, esiEmployerCode: r.esi_employer_code,
    tan: r.tan, companyPan: r.company_pan, showBankOnPayslip: r.show_bank_on_payslip, updatedAt: r.payslip_updated_at,
  };
}

/** Saves the payslip details (the statutory settings in the same row are left as they are). */
export async function savePayslipDetails(orgId: string, d: PayslipCompanyDetails, userId: string, db?: Queryable) {
  await q(
    `INSERT INTO payroll_settings (org_id, legal_name, registered_address, pf_establishment_code, esi_employer_code, tan, company_pan, show_bank_on_payslip, payslip_updated_by, payslip_updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now())
     ON CONFLICT (org_id) DO UPDATE SET legal_name = EXCLUDED.legal_name, registered_address = EXCLUDED.registered_address,
       pf_establishment_code = EXCLUDED.pf_establishment_code, esi_employer_code = EXCLUDED.esi_employer_code, tan = EXCLUDED.tan,
       company_pan = EXCLUDED.company_pan, show_bank_on_payslip = EXCLUDED.show_bank_on_payslip, payslip_updated_by = EXCLUDED.payslip_updated_by, payslip_updated_at = now()`,
    [orgId, d.legalName, d.registeredAddress, d.pfEstablishmentCode, d.esiEmployerCode, d.tan, d.companyPan, d.showBankOnPayslip, userId],
    db,
  );
  return getPayslipDetails(orgId, db);
}

/**
 * What a payslip shows besides the pay: the company's details and the employee's statutory numbers (and, when the
 * company shows them, the bank details, account masked). Current saved values, not frozen at approval.
 */
export async function payslipDetailsFor(orgId: string, employeeId: string | null | undefined, db?: Queryable) {
  const { updatedAt: _u, showBankOnPayslip, ...company } = await getPayslipDetails(orgId, db);
  const r = employeeId
    ? await one(`SELECT pf_number, uan, esi_number, pan, payment_mode, bank_name, bank_ifsc, bank_account_last4 FROM employee_pay_identity WHERE employee_id = $1`, [employeeId], db)
    : null;
  const employee = r
    ? {
        pfNumber: r.pf_number, uan: r.uan, esiNumber: r.esi_number, pan: r.pan, paymentMode: r.payment_mode as string,
        ...(showBankOnPayslip ? { bankName: r.bank_name, bankIfsc: r.bank_ifsc, bankAccountMasked: r.bank_account_last4 ? `XXXXXX${r.bank_account_last4}` : null } : { bankName: null, bankIfsc: null, bankAccountMasked: null }),
      }
    : null;
  return { company, showBankOnPayslip, employee };
}
export type PayslipDetails = Awaited<ReturnType<typeof payslipDetailsFor>>;
