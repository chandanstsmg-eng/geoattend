/**
 * Salary for one employee and month, from the monthly attendance summary. Pure: no database, no clock.
 *
 *  MONTHLY  amount per month. Loss of pay = per-day rate × (absent days + unpaid leave),
 *           per-day rate = amount ÷ calendar days in the month (weekly offs, holidays and
 *           paid leave are paid). Someone employed for part of the month earns those days only.
 *  DAILY    amount per day present (half-day paid leave counts as half a day).
 *  HOURLY   amount per hour worked.
 *  Overtime is paid per hour at the hourly equivalent × the employee's multiplier
 *  (monthly: amount ÷ (days in month × hours per day); daily: amount ÷ hours per day).
 *
 * Earnings (gross) = base earned (after loss of pay) + overtime + bonuses + allowances.
 * Deductions = advances + other deductions + amounts carried forward from last month
 *            + the optional statutory deductions below (each OFF unless the company turns it on).
 * Statutory deductions are taken first, in the order PF, ESI, PT, TDS, each capped so their running total
 * never exceeds gross (a capped line is what is actually withheld; statutory is never carried forward).
 * Loan and salary-advance instalments (modules/loans, migration 038) come next, each limited to what is left of gross
 * (plus reimbursements) after statutory and earlier instalments: an instalment never makes net pay negative; the part
 * not collected is `deferred` (the loan's schedule gets longer), never carried forward.
 * Advances, other deductions and amounts carried in come after them.
 * Reimbursements (expenses paid back with salary) are not earnings: they are not in gross, so never PF wages, ESI
 * wages or a reason for PT / TDS; they are added to what is paid.
 * Net = gross − deductions + reimbursements, rounded to whole rupees, never below zero. What the advances and other
 * deductions could not recover (after reimbursements) is reported as `carryForward`; approval posts it into the next month (payroll.routes.ts).
 *
 * Statutory deductions (employee share only; configurable deductions, NOT filed returns or challans):
 *  PF   rate% of PF wages. PF wages = the employee's separate monthly basic, prorated like the salary
 *       (basic × base earned ÷ full monthly amount), or, without one, basic share% of the base earned.
 *       PF wages never exceed the base earned. Overtime, bonuses and allowances are not PF wages. Capped at the wage ceiling when that is on.
 *  ESI  rate% of gross, when gross for the month is above 0 and not above the threshold.
 *  PT   a fixed monthly amount set by the owner (state slabs vary and are not modelled).
 *  TDS  a fixed monthly amount entered per employee (income tax itself is not computed).
 *  PT and TDS apply only in a month with earnings; an employee can be opted out of PF, ESI and PT.
 *  Each statutory deduction is rounded to the nearest rupee (half a rupee rounds up).
 */
export type PayType = 'MONTHLY' | 'DAILY' | 'HOURLY';

export interface PaySetup {
  payType: PayType;
  amount: number;
  otMultiplier: number;
  hoursPerDay: number;
}

export interface MonthAttendance {
  daysInMonth: number;
  /** Days of the month the person was employed; the whole month when not given. */
  employedDays?: number;
  scheduled: number;
  present: number;
  paidLeave: number;
  unpaidLeave: number;
  holidays: number;
  absent: number;
  workedMinutes: number;
  overtimeMinutes: number;
}

export interface Adjustments {
  advance: number;
  bonus: number;
  allowance: number;
  deduction: number;
  /** Shortfall carried forward from the previous month (an automatic deduction). */
  carriedForward?: number;
  /** Expenses paid back with salary: added to net pay only, never part of gross (REIMBURSEMENT adjustments). */
  reimbursement?: number;
  /** Loan / advance instalments due this month, in the order they are collected (modules/loans loanDuesForMonth). */
  loans?: LoanDue[];
}

/** One loan's instalment due in a month (modules/loans/schedule.ts nextInstalment). */
export interface LoanDue {
  loanId: string;
  type: 'ADVANCE' | 'LOAN';
  instalmentNo: number;
  instalments: number;
  principal: number;
  interest: number;
  /** principal + interest */
  amount: number;
}

/** What a month collected towards one loan: interest first, then principal; `deferred` = due − collected. */
export interface LoanLine {
  loanId: string;
  type: 'ADVANCE' | 'LOAN';
  /** "Loan EMI 3/12", "Salary advance 1/1" */
  label: string;
  instalmentNo: number;
  instalments: number;
  /** The instalment due (principal + interest). */
  due: number;
  principal: number;
  interest: number;
  /** Collected this month (principal + interest). */
  amount: number;
  /** Interest due but not covered (added to the loan's balance). */
  interestCapitalized: number;
  deferred: number;
}

export const loanLabel = (type: 'ADVANCE' | 'LOAN', no: number, of: number) => `${type === 'ADVANCE' ? 'Salary advance' : 'Loan EMI'} ${no}/${of}`;

const paise = (n: number) => Math.round(Math.round(n * 1000) / 10);

/** Collects each instalment in turn from `room` (rupees available); never more than is left. */
export function collectLoans(dues: LoanDue[], room: number): LoanLine[] {
  let left = Math.max(0, Math.floor(room * 100 + 1e-6));
  return dues.map((d) => {
    const due = paise(d.amount);
    const amount = Math.min(due, left);
    left -= amount;
    const interest = Math.min(amount, paise(d.interest));
    return {
      loanId: d.loanId, type: d.type, label: loanLabel(d.type, d.instalmentNo, d.instalments), instalmentNo: d.instalmentNo, instalments: d.instalments,
      due: due / 100, principal: (amount - interest) / 100, interest: interest / 100, amount: amount / 100,
      interestCapitalized: (paise(d.interest) - interest) / 100, deferred: (due - amount) / 100,
    };
  });
}

/** The company's statutory settings (payroll_settings, migration 034). */
export interface StatutorySettings {
  pfEnabled: boolean;
  pfEmployeeRate: number; // percent
  pfApplyWageCeiling: boolean;
  pfWageCeiling: number; // ₹ per month
  pfBasicSharePercent: number; // percent of base earned used as PF wages without a separate basic
  esiEnabled: boolean;
  esiEmployeeRate: number; // percent
  esiGrossThreshold: number; // ₹ per month
  ptEnabled: boolean;
  ptMonthlyAmount: number; // ₹
}

/** One employee's statutory choices (employee_pay). */
export interface EmployeeStatutory {
  pfOptOut: boolean;
  esiOptOut: boolean;
  ptOptOut: boolean;
  /** TDS to deduct this month (₹), entered by the owner. */
  tdsMonthly: number;
  /** Separate monthly basic for PF wages (monthly salaries only); null: use the basic share. */
  basicMonthly: number | null;
}

export const STATUTORY_OFF: StatutorySettings = {
  pfEnabled: false, pfEmployeeRate: 12, pfApplyWageCeiling: true, pfWageCeiling: 15000, pfBasicSharePercent: 50,
  esiEnabled: false, esiEmployeeRate: 0.75, esiGrossThreshold: 21000,
  ptEnabled: false, ptMonthlyAmount: 200,
};
export const EMPLOYEE_STATUTORY_DEFAULT: EmployeeStatutory = { pfOptOut: false, esiOptOut: false, ptOptOut: false, tdsMonthly: 0, basicMonthly: null };

/** Why a statutory deduction is not taken (null when it is). */
export type NotAppliedReason = 'COMPANY_OFF' | 'OPTED_OUT' | 'NO_EARNINGS' | 'ABOVE_THRESHOLD' | 'NOT_SET' | null;

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Nearest rupee, half up, without floating-point slips (112.4999999 → 112.5 → 113). */
export const rupee = (n: number) => Math.round(Math.round(n * 100) / 100);

export function calculatePay(pay: PaySetup, a: MonthAttendance, adj: Adjustments, company: StatutorySettings = STATUTORY_OFF, emp: EmployeeStatutory = EMPLOYEE_STATUTORY_DEFAULT) {
  const hourly =
    pay.payType === 'HOURLY' ? pay.amount : pay.payType === 'DAILY' ? pay.amount / pay.hoursPerDay : pay.amount / (a.daysInMonth * pay.hoursPerDay);

  let basic: number;
  let lossOfPayDays = 0;
  let lossOfPay = 0;
  let payableDays: number | null = null;
  if (pay.payType === 'MONTHLY') {
    const perDay = pay.amount / a.daysInMonth;
    const employed = a.employedDays ?? a.daysInMonth;
    lossOfPayDays = Math.min(employed, a.absent + a.unpaidLeave);
    lossOfPay = perDay * lossOfPayDays;
    basic = employed === a.daysInMonth ? pay.amount : perDay * employed;
    payableDays = employed - lossOfPayDays;
  } else if (pay.payType === 'DAILY') {
    payableDays = a.present + a.paidLeave;
    basic = pay.amount * payableDays;
  } else {
    basic = hourly * (a.workedMinutes / 60);
  }

  const overtimeHours = a.overtimeMinutes / 60;
  const overtimePay = overtimeHours * hourly * pay.otMultiplier;
  const baseEarned = basic - lossOfPay;
  const gross = baseEarned + overtimePay + adj.bonus + adj.allowance;
  const carriedForwardIn = adj.carriedForward ?? 0;
  const earned = gross > 0;

  // ── statutory (employee share) ──
  let pfWages = 0;
  let pf = 0;
  let pfReason: NotAppliedReason = null;
  if (!company.pfEnabled) pfReason = 'COMPANY_OFF';
  else if (emp.pfOptOut) pfReason = 'OPTED_OUT';
  else if (!earned || baseEarned <= 0) pfReason = 'NO_EARNINGS';
  else {
    const fromBasic = pay.payType === 'MONTHLY' && emp.basicMonthly != null && pay.amount > 0;
    pfWages = fromBasic ? emp.basicMonthly! * (baseEarned / pay.amount) : (baseEarned * company.pfBasicSharePercent) / 100;
    pfWages = Math.min(pfWages, baseEarned); // never more than the base pay earned (e.g. a basic above the salary)
    if (company.pfApplyWageCeiling) pfWages = Math.min(pfWages, company.pfWageCeiling);
    pf = rupee((pfWages * company.pfEmployeeRate) / 100);
  }

  let esi = 0;
  let esiReason: NotAppliedReason = null;
  if (!company.esiEnabled) esiReason = 'COMPANY_OFF';
  else if (emp.esiOptOut) esiReason = 'OPTED_OUT';
  else if (!earned) esiReason = 'NO_EARNINGS';
  else if (gross > company.esiGrossThreshold) esiReason = 'ABOVE_THRESHOLD';
  else esi = rupee((gross * company.esiEmployeeRate) / 100);

  let professionalTax = 0;
  let ptReason: NotAppliedReason = null;
  if (!company.ptEnabled) ptReason = 'COMPANY_OFF';
  else if (emp.ptOptOut) ptReason = 'OPTED_OUT';
  else if (!earned) ptReason = 'NO_EARNINGS';
  else professionalTax = rupee(company.ptMonthlyAmount);

  let tds = 0;
  let tdsReason: NotAppliedReason = null;
  if (!(emp.tdsMonthly > 0)) tdsReason = 'NOT_SET';
  else if (!earned) tdsReason = 'NO_EARNINGS';
  else tds = rupee(emp.tdsMonthly);

  // Statutory first, in the order PF, ESI, PT, TDS, each capped so their running total never exceeds this
  // month's gross (whole rupees, rounded down when capped): a line shows what is actually withheld, and a
  // statutory amount is never carried into another month. Advances and other deductions come after.
  const due = { pf, esi, professionalTax, tds };
  let room = Math.max(0, Math.floor(r2(gross)));
  const withhold = (amount: number) => {
    const taken = Math.min(amount, room);
    room -= taken;
    return taken;
  };
  pf = withhold(pf);
  esi = withhold(esi);
  professionalTax = withhold(professionalTax);
  tds = withhold(tds);
  const statutoryTotal = pf + esi + professionalTax + tds;
  const reimbursement = adj.reimbursement ?? 0;
  // Loan instalments next, from what statutory left (reimbursements included, as for the other deductions).
  const loans = adj.loans?.length ? collectLoans(adj.loans, gross - statutoryTotal + reimbursement) : null;
  const loanRecovery = loans ? loans.reduce((n, l) => n + paise(l.amount), 0) / 100 : 0;
  const deductions = adj.advance + adj.deduction + carriedForwardIn + statutoryTotal + loanRecovery;
  const raw = gross - deductions + reimbursement;
  const net = Math.max(0, Math.round(raw));
  return {
    hourlyRate: r2(hourly),
    basic: r2(basic),
    payableDays,
    lossOfPayDays,
    lossOfPay: r2(lossOfPay),
    overtimeHours: r2(overtimeHours),
    overtimePay: r2(overtimePay),
    additions: r2(adj.bonus + adj.allowance),
    /** Every deduction together: advances, other deductions, carried forward, statutory and loan instalments. */
    deductions: r2(deductions),
    gross: r2(gross),
    net,
    /** What this month could not recover (deductions above earnings); posted into next month at approval. */
    carryForward: raw < 0 ? Math.round(-raw) : 0,
    // Breakdown (added with statutory deductions; payslips approved earlier do not have it).
    baseEarned: r2(baseEarned),
    bonus: r2(adj.bonus),
    allowance: r2(adj.allowance),
    advance: r2(adj.advance),
    otherDeductions: r2(adj.deduction),
    carriedForwardIn: r2(carriedForwardIn),
    /** Paid with salary on top of net earnings; not in gross. */
    reimbursement: r2(reimbursement),
    pf,
    esi,
    professionalTax,
    tds,
    statutoryTotal,
    // Only when a loan or advance instalment was due this month (payslips without one keep exactly their fields).
    ...(loans ? { loans, loanRecovery } : {}),
    statutory: {
      // due: the amount before the cap at gross; capped: less than due was withheld (the rest is not carried forward).
      pf: { applied: pfReason === null, reason: pfReason, wages: r2(pfWages), rate: company.pfEmployeeRate, ceiling: company.pfApplyWageCeiling ? company.pfWageCeiling : null, due: due.pf, capped: pf < due.pf },
      esi: { applied: esiReason === null, reason: esiReason, wages: esiReason === null ? r2(gross) : 0, rate: company.esiEmployeeRate, threshold: company.esiGrossThreshold, due: due.esi, capped: esi < due.esi },
      professionalTax: { applied: ptReason === null, reason: ptReason, due: due.professionalTax, capped: professionalTax < due.professionalTax },
      tds: { applied: tdsReason === null, reason: tdsReason, due: due.tds, capped: tds < due.tds },
    },
  };
}

export type PayResult = ReturnType<typeof calculatePay>;

export const daysIn = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
