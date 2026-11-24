/**
 * A payslip as approval freezes it (payslips.data), for tests and sample renders: monthly salary with loss of pay,
 * overtime, a bonus, statutory deductions, an advance, a reimbursement, and (optionally) loan EMI lines as the loans
 * module adds them to the payslip lines.
 */
import { calculatePay, EMPLOYEE_STATUTORY_DEFAULT, STATUTORY_OFF } from '../../src/modules/payroll/calc.js';
import type { PayslipLoanLine } from '../../src/modules/payroll/payroll.service.js';

export const FIXTURE_STATUTORY = { ...STATUTORY_OFF, pfEnabled: true, esiEnabled: true, ptEnabled: true };

export function fixturePayslipData(opts: { month?: string; amount?: number; reimbursement?: number; tds?: number; id?: string } = {}) {
  const month = opts.month ?? '2026-10';
  const pay = { payType: 'MONTHLY' as const, amount: opts.amount ?? 20000, otMultiplier: 2, hoursPerDay: 8 };
  const attendance = { daysInMonth: 31, employedDays: 31, scheduled: 26, present: 24, late: 1, paidLeave: 1, unpaidLeave: 1, holidays: 1, absent: 0, workedMinutes: 24 * 480, overtimeMinutes: 300, leftEarly: 0 };
  const reimbursement = opts.reimbursement ?? 1250;
  const adjustments = [
    { id: 'a1', kind: 'BONUS', amount: 1000, note: 'Diwali', source: 'MANUAL' },
    { id: 'a2', kind: 'ADVANCE', amount: 500, note: null, source: 'MANUAL' },
    ...(reimbursement ? [{ id: 'a3', kind: 'REIMBURSEMENT', amount: reimbursement, note: 'Fuel', source: 'MANUAL' }] : []),
  ];
  const result = calculatePay(pay, attendance, { advance: 500, bonus: 1000, allowance: 0, deduction: 0, reimbursement }, FIXTURE_STATUTORY, { ...EMPLOYEE_STATUTORY_DEFAULT, tdsMonthly: opts.tds ?? 300 });
  return {
    employee: { id: opts.id ?? '00000000-0000-4000-8000-000000000001', fullName: 'Asha Rao', employeeCode: 'E-101', department: 'Security', designation: 'Guard' },
    pay, attendance, adjustments, statutorySettings: FIXTURE_STATUTORY, employeeStatutory: EMPLOYEE_STATUTORY_DEFAULT, result, companyName: 'Acme', month,
  };
}

/** Payslip loan lines as payroll.service.ts payslipLines returns them (labels from calc.ts loanLabel). */
export const FIXTURE_LOANS: PayslipLoanLine[] = [
  { loanId: 'loan-1', type: 'LOAN', label: 'Loan EMI 3/12', instalmentNo: 3, instalments: 12, principal: 900, interest: 100, amount: 1000, deferred: 0 },
  { loanId: 'loan-2', type: 'ADVANCE', label: 'Salary advance 1/3', instalmentNo: 1, instalments: 3, principal: 500, interest: 0, amount: 500, deferred: 0 },
];
