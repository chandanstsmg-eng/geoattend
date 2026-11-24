/**
 * Loan and advance arithmetic (pure: no database, no clock). Reducing balance, money in whole paise internally.
 *
 *   r   = annual rate / 12 / 100
 *   EMI = P·r·(1+r)^n / ((1+r)^n − 1), or P / n when r = 0, rounded to the paisa
 *
 * Each instalment: interest = balance × r (to the paisa), principal = EMI − interest. The last one takes the whole
 * remaining balance plus its interest, so the principal parts add up to exactly P.
 *
 * Payroll may collect less than an instalment (net pay too low). The part collected goes to interest first, then
 * principal; interest not covered is added to the balance; the schedule gets one more instalment ("deferred").
 * A skipped month (accountant's decision, or a month without payroll) collects nothing and charges no interest.
 * A lump-sum repayment reduces the balance; the EMI stays, so the schedule gets shorter.
 *
 * Paise, not whole rupees: net pay is rounded to the rupee (calc.ts), but adjustments and deductions are kept in
 * paise there too, and a schedule in whole rupees could not match the reducing-balance figures people check.
 */

const toPaise = (rupees: number) => Math.round(Math.round(rupees * 1000) / 10);
const toRupees = (paise: number) => paise / 100;

/** Monthly rate as a fraction. */
const monthlyRate = (annualRate: number) => annualRate / 12 / 100;

/** The fixed monthly instalment in rupees (2 decimals). */
export function emiFor(amount: number, annualRate: number, instalments: number): number {
  const P = toPaise(amount);
  const n = Math.max(1, Math.floor(instalments));
  const r = monthlyRate(annualRate);
  if (r === 0) return toRupees(Math.round(P / n));
  const f = Math.pow(1 + r, n);
  return toRupees(Math.round((P * r * f) / (f - 1)));
}

export interface LoanTerms {
  /** Approved amount (rupees). */
  amount: number;
  annualRate: number;
  /** Planned number of instalments. */
  instalments: number;
  /** Fixed instalment (rupees), emiFor(amount, annualRate, instalments) at approval. */
  emi: number;
}

/** Where a loan stands, from what has been recorded. */
export interface LoanState {
  /** Principal still owed, including interest that was not covered and was added to it (rupees). */
  balance: number;
  /** Payroll months that collected (or tried to collect) an instalment. */
  slotsUsed: number;
  /** Of those, the months that could not collect the whole instalment (each adds one instalment). */
  shortfalls: number;
}

export const freshState = (terms: LoanTerms): LoanState => ({ balance: terms.amount, slotsUsed: 0, shortfalls: 0 });

export interface Instalment {
  instalmentNo: number;
  /** Instalments planned now: the original number plus one per shortfall (never below this one's number). */
  instalments: number;
  openingBalance: number;
  principal: number;
  interest: number;
  /** principal + interest: what is due this month. */
  amount: number;
  closingBalance: number;
}

/** The next instalment due, or null when nothing is owed. */
export function nextInstalment(terms: LoanTerms, state: LoanState): Instalment | null {
  const B = toPaise(state.balance);
  if (B <= 0) return null;
  const E = toPaise(terms.emi);
  const i = Math.round(B * monthlyRate(terms.annualRate));
  const planned = terms.instalments + state.shortfalls;
  const no = state.slotsUsed + 1;
  const last = no >= planned || B + i <= E || E - i <= 0;
  const principal = last ? B : E - i;
  return {
    instalmentNo: no,
    instalments: Math.max(planned, no),
    openingBalance: toRupees(B),
    principal: toRupees(principal),
    interest: toRupees(i),
    amount: toRupees(principal + i),
    closingBalance: toRupees(B - principal),
  };
}

export interface Collection {
  /** What was collected (rupees): interest first, then principal. */
  amount: number;
  principal: number;
  interest: number;
  /** Interest due but not covered; added to the balance. */
  interestCapitalized: number;
  /** due − collected */
  deferred: number;
}

/** How a payment of `paid` (≤ the instalment) splits; the instalment's own figures when paid in full. */
export function collect(due: Instalment, paid: number): Collection {
  const amount = Math.max(0, Math.min(toPaise(paid), toPaise(due.amount)));
  const interestDue = toPaise(due.interest);
  const interest = Math.min(amount, interestDue);
  return {
    amount: toRupees(amount),
    principal: toRupees(amount - interest),
    interest: toRupees(interest),
    interestCapitalized: toRupees(interestDue - interest),
    deferred: toRupees(toPaise(due.amount) - amount),
  };
}

/** The state after a payroll month collected `c` towards instalment `due`. */
export function afterCollection(state: LoanState, c: Collection): LoanState {
  return {
    balance: toRupees(toPaise(state.balance) - toPaise(c.principal) + toPaise(c.interestCapitalized)),
    slotsUsed: state.slotsUsed + 1,
    shortfalls: state.shortfalls + (c.deferred > 0 ? 1 : 0),
  };
}

/** The month after `month` (YYYY-MM). */
export const addMonths = (month: string, k = 1) => {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + k;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
};

export interface ScheduleRow {
  instalmentNo: number | null;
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

/**
 * The instalments still to come from `state`, assuming each is paid in full, from `startMonth` on; months in
 * `skipped` are listed as SKIPPED and collect nothing. Stops when the balance is paid (or after `maxRows`).
 */
export function project(terms: LoanTerms, state: LoanState, startMonth: string, skipped: ReadonlySet<string> = new Set(), maxRows = 600): ScheduleRow[] {
  const rows: ScheduleRow[] = [];
  let s = state;
  let month = startMonth;
  while (rows.length < maxRows) {
    const due = nextInstalment(terms, s);
    if (!due) break;
    if (skipped.has(month)) {
      rows.push({ instalmentNo: null, month, status: 'SKIPPED', openingBalance: s.balance, principal: 0, interest: 0, emi: 0, paid: null, deferred: 0, closingBalance: s.balance });
    } else {
      rows.push({ instalmentNo: due.instalmentNo, month, status: 'DUE', openingBalance: due.openingBalance, principal: due.principal, interest: due.interest, emi: due.amount, paid: null, deferred: 0, closingBalance: due.closingBalance });
      s = afterCollection(s, collect(due, due.amount));
    }
    month = addMonths(month);
  }
  return rows;
}

/** EMI and the full plan for a new loan (the preview, and the schedule shown at approval). */
export function plan(amount: number, annualRate: number, instalments: number, firstMonth: string) {
  const terms: LoanTerms = { amount, annualRate, instalments, emi: emiFor(amount, annualRate, instalments) };
  const schedule = project(terms, freshState(terms), firstMonth);
  const totalInterest = toRupees(schedule.reduce((n, r) => n + toPaise(r.interest), 0));
  return { emi: terms.emi, totalInterest, totalPayable: toRupees(toPaise(amount) + toPaise(totalInterest)), schedule };
}

/** Sums of rupee amounts without floating-point drift. */
export const sumRupees = (xs: number[]) => toRupees(xs.reduce((n, x) => n + toPaise(x), 0));
