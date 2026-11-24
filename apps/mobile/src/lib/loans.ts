/**
 * My advances and loans (API-CONTRACT-LOANS.md): shapes, labels, the approval chain as steps a worker
 * understands, the request form's checks and an EMI estimate at 0% (the accountant sets any interest at
 * the final approval). Pure: tested in loans.test.ts.
 */

export type LoanType = 'ADVANCE' | 'LOAN';
export type LoanStatus = 'PENDING' | 'REJECTED' | 'WITHDRAWN' | 'ACTIVE' | 'CLOSED' | 'CANCELLED';
export type LoanStage = 'SUPERVISOR' | 'MANAGER' | 'ACCOUNTANT' | 'OWNER';
type Person = { id: string; fullName: string };

export interface MyLoan {
  id: string;
  type: LoanType;
  status: LoanStatus;
  stage: LoanStage | null;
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
  rejection: { reason: string; stage: LoanStage | null; by: Person; at: string } | null;
  closeReason: string | null;
  cancelReason: string | null;
  outstanding: number;
  repaid: { principal: number; interest: number; total: number };
  nextInstalment: { month: string; instalmentNo: number; instalments: number; amount: number } | null;
  createdAt: string;
}

export interface LoanStep {
  id: string;
  stage: LoanStage | null;
  action: 'REQUESTED' | 'SKIPPED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED' | 'MONTH_SKIPPED' | 'MONTH_UNSKIPPED' | 'REPAYMENT' | 'CLOSED' | 'REOPENED';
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

export interface MyLoanDetail extends MyLoan {
  steps: LoanStep[];
  schedule: ScheduleRow[];
}

export type Tone = 'info' | 'warning' | 'success' | 'danger' | 'neutral';

export const TYPE_LABEL: Record<LoanType, string> = { ADVANCE: 'Salary advance', LOAN: 'Loan' };
export const STAGE_LABEL: Record<LoanStage, string> = { SUPERVISOR: 'Supervisor', MANAGER: 'Manager', ACCOUNTANT: 'Accountant', OWNER: 'Owner' };
export const STATUS: Record<LoanStatus, { label: string; tone: Tone }> = {
  PENDING: { label: 'Waiting', tone: 'warning' },
  REJECTED: { label: 'Not approved', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
  ACTIVE: { label: 'Approved', tone: 'success' },
  CLOSED: { label: 'Repaid', tone: 'info' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};
export const ROW_STATUS: Record<ScheduleRow['status'], string> = { PAID: 'Paid', PARTIAL: 'Part paid', DUE: 'Upcoming', SKIPPED: 'Skipped' };
export const MAX_INSTALMENTS: Record<LoanType, number> = { ADVANCE: 3, LOAN: 60 };

/** "Waiting for your manager" while pending; otherwise the status word. */
export const statusLine = (l: Pick<MyLoan, 'status' | 'stage'>) =>
  l.status === 'PENDING' && l.stage ? `Waiting for ${l.stage === 'OWNER' ? 'the owner' : `your ${STAGE_LABEL[l.stage].toLowerCase()}`}` : STATUS[l.status].label;

export interface ChainStep {
  key: string;
  label: string;
  state: 'done' | 'skipped' | 'rejected' | 'current' | 'upcoming';
  detail: string | null;
  comment: string | null;
}

const LEVELS: LoanStage[] = ['SUPERVISOR', 'MANAGER', 'ACCOUNTANT'];

/**
 * The chain as the worker sees it: each level approved (by whom), skipped ("no manager"), rejected, the
 * one it waits at now, and the levels still ahead. Without the detail's steps (the list), only the current
 * level and the ones ahead are known.
 */
export function chainSteps(l: Pick<MyLoan, 'status' | 'stage'> & { steps?: LoanStep[] }): ChainStep[] {
  const out: ChainStep[] = [];
  for (const s of l.steps ?? []) {
    if (!s.stage || !['SKIPPED', 'APPROVED', 'REJECTED'].includes(s.action)) continue;
    const level = STAGE_LABEL[s.stage];
    if (s.action === 'SKIPPED') out.push({ key: s.id, label: level, state: 'skipped', detail: `Skipped – no ${level.toLowerCase()}`, comment: null });
    else out.push({ key: s.id, label: level, state: s.action === 'APPROVED' ? 'done' : 'rejected', detail: `${s.action === 'APPROVED' ? 'Approved' : 'Not approved'}${s.actor ? ` by ${s.actor.fullName}` : ''}`, comment: s.comment });
  }
  if (l.status === 'PENDING' && l.stage) {
    out.push({ key: 'current', label: STAGE_LABEL[l.stage], state: 'current', detail: 'Deciding now', comment: null });
    const ahead = l.stage === 'OWNER' ? [] : LEVELS.slice(LEVELS.indexOf(l.stage) + 1);
    for (const st of ahead) out.push({ key: `next-${st}`, label: STAGE_LABEL[st], state: 'upcoming', detail: null, comment: null });
  }
  return out;
}

/** Checks the request form; empty object when it may be sent. */
export function requestErrors(f: { type: LoanType; amount: string; instalments: number; reason: string }): Partial<Record<'amount' | 'instalments' | 'reason', string>> {
  const e: Partial<Record<'amount' | 'instalments' | 'reason', string>> = {};
  const a = parseAmount(f.amount);
  if (a === null || a <= 0) e.amount = 'Enter the amount in rupees.';
  else if (a > 10_000_000) e.amount = 'That is more than allowed.';
  const max = MAX_INSTALMENTS[f.type];
  if (!Number.isInteger(f.instalments) || f.instalments < 1 || f.instalments > max) e.instalments = `Choose 1 to ${max} months.`;
  const r = f.reason.trim().length;
  if (r < 3) e.reason = 'Please write a short reason (at least 3 characters).';
  else if (r > 500) e.reason = 'At most 500 characters.';
  return e;
}

/** "12,000" or "12000.50" → 12000.5; anything else (or more than 2 decimals) → null. */
export function parseAmount(raw: string): number | null {
  const t = raw.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Number(t);
}

/**
 * Instalments at 0%: the amount split evenly to the paisa, the last instalment taking what is left so
 * they add up exactly (the API's rule for a 0% rate).
 */
export function flatInstalments(amount: number, n: number): number[] {
  if (!(amount > 0) || !Number.isInteger(n) || n < 1) return [];
  const paise = Math.round(amount * 100);
  const each = Math.round(paise / n);
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? each : paise - each * (n - 1)) / 100);
}

/** "₹4,000 a month for 3 months" (or "… then ₹3,999.99" when the last one differs). */
export function estimateText(amount: number, n: number, inr: (x: number) => string): string | null {
  const list = flatInstalments(amount, n);
  if (!list.length) return null;
  const first = list[0]!;
  const last = list[list.length - 1]!;
  if (n === 1) return `${inr(first)} taken from one month’s pay`;
  return `${inr(first)} a month for ${n} months${last !== first ? ` (last one ${inr(last)})` : ''}`;
}
