/**
 * Payroll files, built from the register (buildRegister) so a file can never disagree with the screens:
 *   salarySheet      the salary sheet's columns and rows (CSV, Excel and PDF of GET /payroll/:month/salary.csv)
 */
import type { RegisterRow, RegisterTotals, RunStatus } from './payroll.service.js';

const r2 = (n: number) => Math.round(n * 100) / 100;

type Register = { month: string; status: RunStatus; run: { revision: number } | null; rows: RegisterRow[]; totals: RegisterTotals };

/** The salary sheet: the first 16 columns are unchanged from earlier releases; the statutory breakdown follows them. */
export function salarySheet(month: string, register: Register) {
  const head = [
    'Month', 'Status', 'Employee ID', 'Employee', 'Pay type', 'Rate', 'Payable days', 'Loss-of-pay days', 'Hours worked', 'Overtime hours', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay',
    'Department', 'Gross earnings', 'Carried forward from last month', 'PF (employee)', 'ESI (employee)', 'Professional tax', 'TDS', 'Total deductions', 'Carried forward to next month',
  ];
  const table = register.rows.map((r) => [
    month, register.status, r.employeeCode, r.fullName, r.payType, r.rate, r.daysPayable ?? '', r.lossOfPayDays,
    r.hoursWorked.toFixed(2), r.overtimeHours, r.earnings.basic, r.earnings.lossOfPay, r.earnings.overtime, r2(r.earnings.bonus + r.earnings.allowance), r2(r.deductions.advance + r.deductions.other), r.netPay,
    r.department ?? '', r.earnings.gross, r.deductions.carriedForward, r.deductions.pf, r.deductions.esi, r.deductions.professionalTax, r.deductions.tds, r.deductions.total, r.carryForwardToNextMonth,
  ]);
  return { head, table };
}
