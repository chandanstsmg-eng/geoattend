/**
 * Advances and loans on the dashboard (API-CONTRACT-LOANS.md): shapes, labels, the approval chain as a
 * timeline, the approve form's checks and the schedule's totals. Pure (no React): tested in loans.test.ts.
 */

export type LoanType = 'ADVANCE' | 'LOAN';
export type LoanStatus = 'PENDING' | 'REJECTED' | 'WITHDRAWN' | 'ACTIVE' | 'CLOSED' | 'CANCELLED';
export type LoanStage = 'SUPERVISOR' | 'MANAGER' | 'ACCOUNTANT' | 'OWNER';
type Person = { id: string; fullName: string };

export interface Loan {
  id: string;
  type: LoanType;
  status: LoanStatus;
  stage: LoanStage | null;
  employee: { id: string; fullName: string; employeeCode: string; workplaceName: string | null };
  requestedAmount: number;
  requestedInstalments: number;
  amount: number;
  instalments: number;
  annualRate: number;
  emi: number | null;
  reason: string;
  requestedBy: Person & { role: string };
  disbursedOn: string | null;
  firstDeductionMonth: string | null;
  approvedAt: string | null;
  approvedBy: Person | null;
  rejection: { reason: string; stage: LoanStage | null; by: Person; at: string } | null;
  closedAt: string | null;
  closeReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /**
   * What payroll collected: absent for supervisors and managers (`payHidden`), who have no pay access (a partly
   * collected instalment would show the worker's net pay). Owners and accountants always get them.
   */
  writtenOff?: number;
  outstanding?: number;
  repaid?: { principal: number; interest: number; total: number };
  nextInstalment?: { month: string; instalmentNo: number; instalments: number; amount: number } | null;
  payHidden?: true;
  canAct: boolean;
  createdAt: string;
  updatedAt: string;
}

export type StepAction = 'REQUESTED' | 'SKIPPED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED' | 'MONTH_SKIPPED' | 'MONTH_UNSKIPPED' | 'REPAYMENT' | 'CLOSED' | 'REOPENED';
export interface LoanStep {
  id: string;
  stage: LoanStage | null;
  action: StepAction;
  actor: (Person & { role: string }) | null;
  amount: number | null;
  instalments: number | null;
  annualRate: number | null;
  month: string | null;
  comment: string | null;
  at: string;
}

export interface ScheduleRow {
  instalmentNo: number;
  month: string;
  status: 'PAID' | 'PARTIAL' | 'DUE' | 'SKIPPED';
  openingBalance: number;
  principal: number;
  interest: number;
  emi: number;
  paid: number | null;
  deferred: number;
  closingBalance: number;
}

export interface LoanDetail extends Loan {
  steps: LoanStep[];
  /** Absent with `payHidden`, as the collection figures above. */
  schedule?: ScheduleRow[];
  repayments?: Array<{ id: string; source: 'PAYROLL' | 'MANUAL'; month: string | null; paidOn: string | null; instalmentNo: number | null; due: number; amount: number; principal: number; interest: number; deferred: number; note: string | null; at: string }>;
  skippedMonths: Array<{ month: string; reason: string; by: Person; at: string }>;
}

export interface EmiPreview {
  amount: number;
  annualRate: number;
  instalments: number;
  emi: number;
  totalInterest: number;
  totalPayable: number;
  schedule: ScheduleRow[];
}

export type Tone = 'gray' | 'green' | 'amber' | 'red' | 'blue';

export const TYPE_LABEL: Record<LoanType, string> = { ADVANCE: 'Salary advance', LOAN: 'Loan' };
export const STATUS_LABEL: Record<LoanStatus, string> = { PENDING: 'Waiting', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn', ACTIVE: 'Active', CLOSED: 'Closed', CANCELLED: 'Cancelled' };
export const STATUS_TONE: Record<LoanStatus, Tone> = { PENDING: 'amber', REJECTED: 'red', WITHDRAWN: 'gray', ACTIVE: 'blue', CLOSED: 'green', CANCELLED: 'gray' };
export const STAGE_LABEL: Record<LoanStage, string> = { SUPERVISOR: 'Supervisor', MANAGER: 'Manager', ACCOUNTANT: 'Accountant', OWNER: 'Owner' };
export const ROW_STATUS_LABEL: Record<ScheduleRow['status'], string> = { PAID: 'Paid', PARTIAL: 'Part paid', DUE: 'Upcoming', SKIPPED: 'Skipped' };
export const ROW_STATUS_TONE: Record<ScheduleRow['status'], Tone> = { PAID: 'green', PARTIAL: 'amber', DUE: 'gray', SKIPPED: 'blue' };

/** The most instalments a type may have (an advance is recovered within 3 months). */
export const MAX_INSTALMENTS: Record<LoanType, number> = { ADVANCE: 3, LOAN: 60 };
export const MAX_AMOUNT = 10_000_000;

export const statusText = (l: Pick<Loan, 'status' | 'stage'>) => (l.status === 'PENDING' && l.stage ? `Waiting for ${STAGE_LABEL[l.stage].toLowerCase()}` : STATUS_LABEL[l.status]);

/** Rupees with paise when there are any: ₹4,223.30, ₹40,000. */
export const rupees = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);

export const monthLabel = (m: string | null | undefined) => (m ? new Date(`${m}-15T12:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '—');

/** The month after `today` (YYYY-MM-DD or YYYY-MM): the default first deduction month. */
export const monthAfter = (today: string) => {
  const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** The terms a step set, when it set any: "₹40,000 · 8 instalments · 12% a year". */
export function stepTerms(s: Pick<LoanStep, 'amount' | 'instalments' | 'annualRate' | 'month'>): string | null {
  const bits = [s.amount != null ? rupees(s.amount) : null, s.instalments != null ? `${s.instalments} instalment${s.instalments === 1 ? '' : 's'}` : null, s.annualRate != null ? `${s.annualRate}% a year` : null].filter(Boolean);
  return bits.length ? bits.join(' · ') : null;
}

export interface TimelineItem {
  key: string;
  title: string;
  tone: 'done' | 'skipped' | 'rejected' | 'current' | 'upcoming' | 'event';
  who: string | null;
  comment: string | null;
  terms: string | null;
  at: string | null;
}

const ORDER: LoanStage[] = ['SUPERVISOR', 'MANAGER', 'ACCOUNTANT'];
const ACTION_TITLE: Partial<Record<StepAction, string>> = {
  WITHDRAWN: 'Withdrawn by the employee',
  CANCELLED: 'Cancelled',
  MONTH_SKIPPED: 'Month skipped',
  MONTH_UNSKIPPED: 'Skipped month put back',
  REPAYMENT: 'Repayment recorded',
  CLOSED: 'Closed',
  REOPENED: 'Active again (payroll month reopened)',
};

/**
 * The approval chain as a vertical timeline: the request, each level with who decided, their comment and
 * when ("Manager — skipped, no manager"), the step it waits at now, and the levels still ahead while pending.
 * After approval, the accountant's later actions (skips, repayments, closing) follow in order.
 */
export function timeline(d: Pick<LoanDetail, 'status' | 'stage' | 'steps'>): TimelineItem[] {
  const items: TimelineItem[] = d.steps.map((s) => {
    const level = s.stage ? STAGE_LABEL[s.stage] : null;
    // An owner acting at someone else's level says so: "Asha Rao (owner)".
    const who = s.actor ? `${s.actor.fullName}${s.actor.role === 'OWNER' && s.stage && s.stage !== 'OWNER' ? ' (owner)' : ''}` : null;
    const base = { key: s.id, who, comment: s.comment, terms: stepTerms(s), at: s.at };
    switch (s.action) {
      case 'REQUESTED':
        return { ...base, title: s.actor?.role === 'EMPLOYEE' || !s.actor ? 'Requested' : 'Requested on the employee’s behalf', tone: 'done' };
      case 'SKIPPED':
        // Skipped because nobody is there, or because the raiser holds that level (nobody approves their own request).
        if (s.comment?.startsWith('Raised by')) return { ...base, title: `${level ?? 'Level'} — skipped, raised by them`, tone: 'skipped', who: null };
        return { ...base, title: `${level ?? 'Level'} — skipped, no ${(level ?? 'approver').toLowerCase()}`, tone: 'skipped', who: null };
      case 'APPROVED':
        return { ...base, title: `${level ?? 'Approver'} — approved`, tone: 'done' };
      case 'REJECTED':
        return { ...base, title: `${level ?? 'Approver'} — rejected`, tone: 'rejected' };
      default:
        return { ...base, title: `${ACTION_TITLE[s.action] ?? s.action}${s.month ? ` · ${monthLabel(s.month)}` : ''}`, tone: s.action === 'CANCELLED' ? 'rejected' : 'event' };
    }
  });
  if (d.status === 'PENDING' && d.stage) {
    items.push({ key: 'current', title: `${STAGE_LABEL[d.stage]} — waiting for a decision`, tone: 'current', who: null, comment: null, terms: null, at: null });
    const after = d.stage === 'OWNER' ? [] : ORDER.slice(ORDER.indexOf(d.stage) + 1);
    for (const st of after) items.push({ key: `next-${st}`, title: `${STAGE_LABEL[st]} — not reached yet`, tone: 'upcoming', who: null, comment: null, terms: null, at: null });
  }
  return items;
}

/** The final approval is the accountant's (or, with no accountant, the owner's): it sets the rate and dates. */
export const isFinalStage = (stage: LoanStage | null) => stage === 'ACCOUNTANT' || stage === 'OWNER';

export interface ApproveForm {
  amount: string;
  instalments: string;
  comment: string;
  annualRate: string;
  disbursedOn: string;
  firstDeductionMonth: string;
}

/**
 * Checks the approve form and builds the request body. Amount and instalments may only be lowered, and
 * are sent only when changed. Rate and dates are sent only at the final step (the API refuses them before).
 */
export function approveBody(f: ApproveForm, loan: Pick<Loan, 'type' | 'amount' | 'instalments' | 'stage'>, today: string): { body: Record<string, unknown> | null; errors: Partial<Record<keyof ApproveForm, string>> } {
  const errors: Partial<Record<keyof ApproveForm, string>> = {};
  const body: Record<string, unknown> = {};
  const amount = f.amount.trim() === '' ? loan.amount : Number(f.amount);
  if (!Number.isFinite(amount) || amount <= 0) errors.amount = 'Enter an amount above 0';
  else if (amount > loan.amount) errors.amount = `It can only be lowered (at most ${rupees(loan.amount)})`;
  else if (Math.round(amount * 100) !== amount * 100) errors.amount = 'At most 2 decimals';
  else if (amount !== loan.amount) body.amount = amount;
  const n = f.instalments.trim() === '' ? loan.instalments : Number(f.instalments);
  if (!Number.isInteger(n) || n < 1) errors.instalments = 'A whole number, 1 or more';
  else if (n > loan.instalments) errors.instalments = `It can only be lowered (at most ${loan.instalments})`;
  else if (n !== loan.instalments) body.instalments = n;
  if (f.comment.trim().length > 500) errors.comment = 'At most 500 characters';
  else if (f.comment.trim()) body.comment = f.comment.trim();
  if (isFinalStage(loan.stage)) {
    if (loan.type === 'LOAN') {
      const rate = Number(f.annualRate);
      if (f.annualRate.trim() === '' || !Number.isFinite(rate) || rate < 0 || rate > 60) errors.annualRate = 'Between 0 and 60 % a year';
      else body.annualRate = rate;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.disbursedOn)) errors.disbursedOn = 'Choose the date the money is paid';
    else body.disbursedOn = f.disbursedOn;
    if (!/^\d{4}-\d{2}$/.test(f.firstDeductionMonth)) errors.firstDeductionMonth = 'Choose a month';
    else if (f.firstDeductionMonth < today.slice(0, 7)) errors.firstDeductionMonth = 'Not before this month';
    else body.firstDeductionMonth = f.firstDeductionMonth;
  }
  return Object.keys(errors).length ? { body: null, errors } : { body, errors };
}

/** Checks the "new request" form (both the dashboard's on-behalf form and its preview). */
export function requestErrors(f: { type: LoanType; amount: string; instalments: string; reason: string }): Partial<Record<'amount' | 'instalments' | 'reason', string>> {
  const e: Partial<Record<'amount' | 'instalments' | 'reason', string>> = {};
  const a = Number(f.amount);
  if (f.amount.trim() === '' || !Number.isFinite(a) || a <= 0) e.amount = 'Enter an amount above 0';
  else if (a > MAX_AMOUNT) e.amount = `At most ${rupees(MAX_AMOUNT)}`;
  else if (Math.round(a * 100) !== a * 100) e.amount = 'At most 2 decimals';
  const n = Number(f.instalments);
  const max = MAX_INSTALMENTS[f.type];
  if (!Number.isInteger(n) || n < 1 || n > max) e.instalments = `A whole number from 1 to ${max}`;
  const r = f.reason.trim().length;
  if (r < 3) e.reason = 'At least 3 characters';
  else if (r > 500) e.reason = 'At most 500 characters';
  return e;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Totals of a schedule (principal, interest, EMI; what was paid and deferred), to the paisa. */
export function scheduleTotals(rows: ScheduleRow[]) {
  const t = { principal: 0, interest: 0, emi: 0, paid: 0, deferred: 0 };
  for (const r of rows) {
    t.principal += r.principal;
    t.interest += r.interest;
    t.emi += r.emi;
    t.paid += r.paid ?? 0;
    t.deferred += r.deferred;
  }
  return { principal: round2(t.principal), interest: round2(t.interest), emi: round2(t.emi), paid: round2(t.paid), deferred: round2(t.deferred) };
}

/** Months a skip may still be put on: upcoming instalments not yet collected, from the current month on. */
export const skippableMonths = (rows: ScheduleRow[], today: string) => rows.filter((r) => r.status === 'DUE' && r.month >= today.slice(0, 7)).map((r) => r.month);

/** Before the first deduction an approved loan may still be cancelled (the API also checks no repayment exists). */
export const canCancel = (l: Pick<LoanDetail, 'status' | 'repayments'>) => l.status === 'PENDING' || (l.status === 'ACTIVE' && (l.repayments?.length ?? 0) === 0);

/** Sum of outstanding principal over active loans (the accountant's and the employee drawer's total). */
export const totalOutstanding = (loans: Array<Pick<Loan, 'status' | 'outstanding'>>) => round2(loans.filter((l) => l.status === 'ACTIVE').reduce((n, l) => n + (l.outstanding ?? 0), 0));
