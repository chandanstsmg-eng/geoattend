/**
 * Pure payroll helpers for the dashboard: the statutory settings form, payslip lines and labels.
 * No React and no requests, so they are tested on their own (payroll.test.ts).
 */

/** The company's statutory deduction settings, as GET/PUT /payroll/settings take them. */
export interface StatutorySettings {
  pfEnabled: boolean;
  pfEmployeeRate: number;
  pfApplyWageCeiling: boolean;
  pfWageCeiling: number;
  pfBasicSharePercent: number;
  esiEnabled: boolean;
  esiEmployeeRate: number;
  esiGrossThreshold: number;
  ptEnabled: boolean;
  ptMonthlyAmount: number;
  /** PT only when the month's gross is above this (₹); 0 = everyone with earnings. */
  ptGrossThreshold: number;
  /** AUTO: income tax worked out under the new regime; MANUAL: the monthly TDS typed per employee. */
  tdsMode: 'AUTO' | 'MANUAL';
  /** Taken off the projected annual salary before tax (AUTO). */
  tdsStandardDeduction: number;
}

/**
 * What the API answers for a company that never saved (one from before the client's rules): all off, TDS manual, PT
 * threshold ₹25,000 for when PT is turned on. A new company gets PF and PT on and TDS automatic, saved at creation.
 */
export const STATUTORY_DEFAULTS: StatutorySettings = {
  pfEnabled: false, pfEmployeeRate: 12, pfApplyWageCeiling: true, pfWageCeiling: 15000, pfBasicSharePercent: 50,
  esiEnabled: false, esiEmployeeRate: 0.75, esiGrossThreshold: 21000,
  ptEnabled: false, ptMonthlyAmount: 200, ptGrossThreshold: 25000,
  tdsMode: 'MANUAL', tdsStandardDeduction: 75000,
};

type NumberKey = 'pfEmployeeRate' | 'pfWageCeiling' | 'pfBasicSharePercent' | 'esiEmployeeRate' | 'esiGrossThreshold' | 'ptMonthlyAmount' | 'ptGrossThreshold' | 'tdsStandardDeduction';
/** The form keeps numbers as typed text, so a half-typed "0." is not rewritten. */
export type SettingsForm = Omit<StatutorySettings, NumberKey> & Record<NumberKey, string>;

const LIMITS: Record<NumberKey, { min: number; max: number; aboveMin?: boolean; label: string }> = {
  pfEmployeeRate: { min: 0, max: 100, label: 'PF rate' },
  pfWageCeiling: { min: 0, max: 10_000_000, label: 'PF wage ceiling' },
  pfBasicSharePercent: { min: 0, max: 100, aboveMin: true, label: 'Basic share' },
  esiEmployeeRate: { min: 0, max: 100, label: 'ESI rate' },
  esiGrossThreshold: { min: 0, max: 10_000_000, label: 'ESI threshold' },
  ptMonthlyAmount: { min: 0, max: 100_000, label: 'Professional tax' },
  ptGrossThreshold: { min: 0, max: 10_000_000, label: 'PT threshold' },
  tdsStandardDeduction: { min: 0, max: 1_000_000, label: 'Standard deduction' },
};

export function settingsToForm(s: Partial<StatutorySettings> | null | undefined): SettingsForm {
  const v = { ...STATUTORY_DEFAULTS, ...(s ?? {}) };
  const out = { ...v } as unknown as SettingsForm;
  for (const k of Object.keys(LIMITS) as NumberKey[]) out[k] = String(v[k]);
  return out;
}

/**
 * The form as the API body, or the errors to show next to each field. A number is checked only when
 * its deduction is on (a switched-off deduction keeps whatever it had), except the PF ceiling, which is
 * checked only while the ceiling applies.
 */
export function formToSettings(f: SettingsForm): { value: StatutorySettings | null; errors: Partial<Record<NumberKey, string>> } {
  const errors: Partial<Record<NumberKey, string>> = {};
  const value = { ...f } as unknown as StatutorySettings;
  const active: Record<NumberKey, boolean> = {
    pfEmployeeRate: f.pfEnabled,
    pfWageCeiling: f.pfEnabled && f.pfApplyWageCeiling,
    pfBasicSharePercent: f.pfEnabled,
    esiEmployeeRate: f.esiEnabled,
    esiGrossThreshold: f.esiEnabled,
    ptMonthlyAmount: f.ptEnabled,
    ptGrossThreshold: f.ptEnabled,
    tdsStandardDeduction: f.tdsMode === 'AUTO',
  };
  for (const k of Object.keys(LIMITS) as NumberKey[]) {
    const { min, max, aboveMin, label } = LIMITS[k];
    const raw = String(f[k] ?? '').trim();
    const n = raw === '' ? NaN : Number(raw);
    const ok = Number.isFinite(n) && (aboveMin ? n > min : n >= min) && n <= max;
    if (ok) value[k] = n;
    else if (active[k]) errors[k] = `${label}: enter a number ${aboveMin ? 'above' : 'from'} ${min} to ${max.toLocaleString('en-IN')}.`;
    else value[k] = STATUTORY_DEFAULTS[k]; // off and unreadable: send the default, the API needs a valid value
  }
  return { value: Object.keys(errors).length ? null : value, errors };
}

/** One sentence per deduction that is on, for the confirmation before saving. */
export function describeSettings(s: StatutorySettings): string[] {
  const out: string[] = [];
  if (s.pfEnabled) {
    out.push(`PF ${s.pfEmployeeRate}% of PF wages (${s.pfBasicSharePercent}% of earned basic unless an employee has a separate basic)${s.pfApplyWageCeiling ? `, wages capped at ₹${s.pfWageCeiling.toLocaleString('en-IN')}` : ', no wage ceiling'}`);
  }
  if (s.esiEnabled) out.push(`ESI ${s.esiEmployeeRate}% of gross when gross is ₹${s.esiGrossThreshold.toLocaleString('en-IN')} or less`);
  if (s.ptEnabled) {
    out.push(`Professional tax ₹${s.ptMonthlyAmount.toLocaleString('en-IN')} a month${s.ptGrossThreshold > 0 ? ` when gross is above ₹${s.ptGrossThreshold.toLocaleString('en-IN')}` : ' for everyone with earnings'}`);
  }
  if (s.tdsMode === 'AUTO') out.push(`TDS worked out automatically (new regime, standard deduction ₹${s.tdsStandardDeduction.toLocaleString('en-IN')}); none when taxable income is up to ₹12 lakh a year`);
  return out;
}

// ── payslip lines ──

export interface Adjustment {
  id?: string;
  kind: 'ADVANCE' | 'BONUS' | 'ALLOWANCE' | 'DEDUCTION' | 'REIMBURSEMENT';
  amount: number;
  note?: string | null;
  /** Missing on payslips approved before carry-forward existed: treated as entered by hand. */
  source?: 'MANUAL' | 'CARRY_FORWARD';
  carried_from_month?: string | null;
}

export const ADJUSTMENT_LABEL = { ADVANCE: 'Advance recovered', BONUS: 'Bonus', ALLOWANCE: 'Allowance', DEDUCTION: 'Deduction', REIMBURSEMENT: 'Reimbursement' } as const;

/** The kinds as offered when adding an adjustment (payroll page). */
export const ADJUSTMENT_KIND_OPTIONS = {
  ADVANCE: 'Advance (deducted)',
  BONUS: 'Bonus',
  ALLOWANCE: 'Allowance',
  DEDUCTION: 'Deduction',
  REIMBURSEMENT: 'Reimbursement (not taxed, added to net pay)',
} as const;
export const isCarry = (a: Pick<Adjustment, 'source'>) => a.source === 'CARRY_FORWARD';
/** Whether an adjustment raises pay (bonus, allowance, reimbursement) or is taken from it (advance, deduction). */
export const adjustmentAddsToPay = (kind: string) => kind !== 'ADVANCE' && kind !== 'DEDUCTION';
/** An adjustment's label; unknown kinds (a newer server) show as sent. */
export const adjustmentLabel = (kind: string) => (ADJUSTMENT_LABEL as Record<string, string>)[kind] ?? kind;

export type Line = { key: string; label: string; amount: number };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The `lines` the API attaches to every payslip and live row (API-CONTRACT-PAY.md › Payslip). */
export interface ServerLines {
  earnings: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  deductions: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  /** Only when there is one: paid with salary, added to net pay, not part of gross. */
  reimbursements?: Array<{ code: string; label: string; amount: number; note?: string | null }>;
  /** Only when there is one: loan and advance instalments, part of total deductions (API-CONTRACT-LOANS.md). */
  loans?: Array<{ loanId: string; type: 'ADVANCE' | 'LOAN'; label: string; instalmentNo: number; instalments: number; principal: number; interest: number; amount: number; deferred: number }>;
}

const STATUTORY_CODES = new Set(['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS']);
const rs = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** "Loan EMI 3/12 (₹7,884.88 principal + ₹1,000 interest)"; an advance has no interest to split out. */
export function loanLine(l: NonNullable<ServerLines['loans']>[number], i: number): Line {
  const split = num(l.interest) > 0 ? ` (${rs(num(l.principal))} principal + ${rs(num(l.interest))} interest)` : '';
  const deferred = num(l.deferred) > 0 ? ` · ${rs(num(l.deferred))} deferred` : '';
  return { key: `LOAN-${l.loanId}-${i}`, label: `${l.label}${split}${deferred}`, amount: num(l.amount) };
}

const sum = (l: Line[]) => Math.round(l.reduce((n, x) => n + x.amount, 0) * 100) / 100;

/**
 * Earnings and deductions of a payslip (or a live row). The API's `lines` are used when present: one
 * source with the register and the salary sheet. Without them (an older API), they are rebuilt from the
 * result the same way, in the same order; fields missing on payslips frozen before the statutory
 * breakdown count as 0. Loss of pay is a negative earning, so earnings add up to gross. Lines of 0 are
 * left out, except basic. `payLabel` ("₹20,000 per month") is added to the basic line.
 */
export function payslipLines(result: any, adjustments: Adjustment[] = [], payLabel?: string, server?: ServerLines | null) {
  const basicLabel = (l: string) => (payLabel ? `${l} (${payLabel})` : l);
  if (server && Array.isArray(server.earnings) && Array.isArray(server.deductions)) {
    const conv = (l: ServerLines['earnings'][number], i: number): Line => ({
      key: `${l.code}-${i}`,
      // A carry's note already says it all: "Carried forward from Oct 2026".
      label: l.code === 'CARRIED_FORWARD' && l.note ? l.note : `${l.code === 'BASIC' ? basicLabel(l.label) : l.label}${l.note ? ` (${l.note})` : ''}`,
      amount: num(l.amount),
    });
    const earnings = server.earnings.map(conv);
    // Loan instalments come right after the statutory lines, as on the payslip PDF.
    const all = server.deductions.map(conv);
    const cut = server.deductions.filter((d) => STATUTORY_CODES.has(d.code)).length;
    const deductions = [...all.slice(0, cut), ...(server.loans ?? []).map(loanLine), ...all.slice(cut)];
    const reimbursements = (server.reimbursements ?? []).map(conv);
    return { earnings, deductions, reimbursements, totalEarnings: sum(earnings), totalDeductions: sum(deductions), totalReimbursements: sum(reimbursements) };
  }

  const r = result ?? {};
  const manual = adjustments.filter((a) => !isCarry(a));
  const carries = adjustments.filter(isCarry);
  const adj = (a: Adjustment, i: number): Line => ({ key: a.id ?? `${a.kind}-${i}`, label: `${ADJUSTMENT_LABEL[a.kind] ?? a.kind}${a.note ? ` (${a.note})` : ''}`, amount: num(a.amount) });
  const days = num(r.lossOfPayDays);

  const earnings: Line[] = [
    { key: 'basic', label: basicLabel('Basic pay'), amount: num(r.basic) },
    { key: 'lop', label: `Loss of pay (${days} day${days === 1 ? '' : 's'})`, amount: -num(r.lossOfPay) },
    { key: 'overtime', label: r.overtimeHours ? `Overtime pay (${r.overtimeHours} h)` : 'Overtime pay', amount: num(r.overtimePay) },
    ...manual.filter((a) => a.kind === 'BONUS').map(adj),
    ...manual.filter((a) => a.kind === 'ALLOWANCE').map(adj),
  ].filter((l) => l.key === 'basic' || l.amount);

  const carried = r.carriedForwardIn !== undefined ? num(r.carriedForwardIn) : carries.reduce((n, a) => n + num(a.amount), 0);
  const carryNote = carries.length === 1 && carries[0]!.note ? carries[0]!.note : null;
  const deductions: Line[] = [
    { key: 'pf', label: 'Provident Fund (employee)', amount: num(r.pf) },
    { key: 'esi', label: 'ESI (employee)', amount: num(r.esi) },
    { key: 'pt', label: 'Professional Tax', amount: num(r.professionalTax) },
    { key: 'tds', label: 'TDS (income tax)', amount: num(r.tds) },
    ...manual.filter((a) => a.kind === 'ADVANCE').map(adj),
    ...manual.filter((a) => a.kind === 'DEDUCTION').map(adj),
    { key: 'carried', label: carryNote ?? 'Carried forward from last month', amount: carried },
  ].filter((l) => l.amount);
  // Reimbursements are not earnings: they are added to net pay after deductions (not taxed).
  const reimbursements = manual.filter((a) => a.kind === 'REIMBURSEMENT').map(adj);

  return { earnings, deductions, reimbursements, totalEarnings: sum(earnings), totalDeductions: sum(deductions), totalReimbursements: sum(reimbursements) };
}

// ── months and statuses ──

/** The month after YYYY-MM. */
export const nextMonth = (month: string) => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** The month before YYYY-MM. */
export const prevMonth = (month: string) => {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** The `n` months before YYYY-MM, newest first. */
export const monthsBefore = (month: string, n: number) => {
  const out: string[] = [];
  let m = month;
  for (let i = 0; i < n; i++) out.push((m = prevMonth(m)));
  return out;
};

/** What the server says about approving a month (GET /payroll/:month → approval), judged in the company's time zone. */
export interface ApprovalWindow { ended: boolean; today: string; approvableFrom: string }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Why "Approve month" is not offered yet, or null when it can be. The server refuses a month that has not ended;
 * this repeats its answer so the button is never enabled only to fail. e.g. "You can approve October after it ends on 31 Oct."
 */
export const approvalNotYet = (month: string, approval: ApprovalWindow | null | undefined): string | null => {
  if (!approval || approval.ended) return null;
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const name = MONTHS[m - 1]!;
  return `You can approve ${name} after it ends on ${lastDay} ${name.slice(0, 3)}.`;
};

export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

export const STATUS = {
  DRAFT: { label: 'Draft', tone: 'gray' },
  APPROVED: { label: 'Approved', tone: 'navy' },
  PAID: { label: 'Paid', tone: 'green' },
} as const;

/** A whole-rupee money amount typed into a form: a number from 0 to max, or null. Blank is 0. */
export function parseAmount(raw: string, max = 10_000_000): number | null {
  const t = raw.trim();
  if (t === '') return 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}
