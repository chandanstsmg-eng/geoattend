/**
 * The payroll report files (API-CONTRACT-REP.md): their URLs, the deep links to the Payroll reports page,
 * the year-to-date figures of one payslip, and what to say when a file is refused. Pure, so
 * lib/payroll-reports.test.ts checks it; the screens are app/(dash)/payroll/reports and the payslip page.
 */
import { ApiError } from './api';
import { exportUrl, type ExportFormat } from './download';
import { fyOf } from './financial-year';

export type ReportKey = 'payslips' | 'ytd' | 'reimbursements' | 'pf' | 'it';

export const REPORTS: Record<ReportKey, { title: string; short: string; description: string; formats: readonly ExportFormat[] }> = {
  payslips: { title: 'Monthly payslips', short: 'Payslips', description: 'Every payslip of an approved month: one PDF with a page per employee, or a ZIP with one PDF each.', formats: ['pdf'] },
  ytd: { title: 'YTD pay statement', short: 'YTD pay', description: 'Month by month earnings, deductions, reimbursements and net pay for the financial year to date, with FY totals.', formats: ['pdf', 'xlsx', 'csv'] },
  reimbursements: { title: 'Reimbursement report', short: 'Reimbursements', description: 'Reimbursements paid with salary in a period, by employee and by month. Not taxed and not part of gross.', formats: ['pdf', 'xlsx', 'csv'] },
  pf: { title: 'PF statement', short: 'PF statement', description: 'PF wages and contributions for the financial year: employee share and employer EPF / EPS shares. For information; not an ECR or challan.', formats: ['pdf', 'xlsx', 'csv'] },
  it: { title: 'IT statement', short: 'IT statement', description: 'Taxable gross, professional tax and TDS month by month for the financial year. For information; not Form 16.', formats: ['pdf', 'xlsx', 'csv'] },
};

export const REPORT_KEYS = Object.keys(REPORTS) as ReportKey[];
export const isReportKey = (k: string | null | undefined): k is ReportKey => !!k && k in REPORTS;

/** The Payroll reports page opened at one report with its filters filled in. */
export function reportsHref(report?: ReportKey, params: { fy?: string; employeeId?: string; month?: string } = {}): string {
  const s = new URLSearchParams();
  if (report) s.set('report', report);
  for (const [k, v] of Object.entries(params)) if (v) s.set(k, v);
  const q = s.toString();
  return `/payroll/reports${q ? `?${q}` : ''}${report ? `#report-${report}` : ''}`;
}

/** File URLs, admin side. */
/** `month` (YYYY-MM in the FY): year to date up to that month; empty, the whole FY. */
export const ytdUrl = (fy: string, employeeId: string, f: ExportFormat, month = '') => exportUrl('/payroll/reports/ytd', { fy, employeeId, month }, f);
export const pfUrl = (fy: string, employeeId: string, f: ExportFormat) => exportUrl('/payroll/reports/pf-statement', { fy, employeeId }, f);
export const itUrl = (fy: string, employeeId: string, f: ExportFormat) => exportUrl('/payroll/reports/it-statement', { fy, employeeId }, f);
export const reimbursementsUrl = (from: string, to: string, employeeId: string, f: ExportFormat) => exportUrl('/payroll/reports/reimbursements', { from, to, employeeId }, f);
/** Every payslip of a month: one PDF, or a ZIP of one PDF per employee; `employeeIds` narrows it. */
export function bulkPayslipsUrl(month: string, kind: 'pdf' | 'zip', employeeIds: string[] = []): string {
  const q = employeeIds.length ? `?employeeIds=${employeeIds.map(encodeURIComponent).join(',')}` : '';
  return `/api/v1/payroll/reports/payslips/${month}.${kind}${q}`;
}

/** A file name to fall back on when the server sends none. */
export function reportFileName(report: ReportKey, period: string, employeeCode?: string | null): string {
  const who = employeeCode ? `_${employeeCode.replace(/[^A-Za-z0-9_-]/g, '_')}` : '';
  const base = { payslips: 'payslips', ytd: 'ytd_pay_statement', reimbursements: 'reimbursements', pf: 'pf_statement', it: 'it_statement' }[report];
  return `${base}${who}_${period}`;
}

/**
 * What to say when a report file is refused. The API's messages are kept, except where a plain
 * sentence helps more: a month not approved yet (409, or 404 NOT_APPROVED), the per-user download
 * limit (429), and roles that may not have the file.
 */
export function downloadProblem(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'NOT_APPROVED' || err.status === 409) return 'This month is not approved yet. Payslips and payroll reports are made only from approved months.';
    if (err.status === 429 || err.code === 'RATE_LIMITED') return 'Too many downloads in a minute. Wait a moment, then try again.';
    if (err.code === 'PAYROLL_DISABLED' || err.code === 'FEATURE_NOT_IN_PLAN') return 'Payroll is not switched on for this company.';
    if (err.code === 'OWNER_ONLY' || err.code === 'ACCESS_DENIED') return 'Only the owner and the accountant can download payroll reports.';
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong.';
}

// ── year to date on one payslip ──

export interface YtdFigures {
  earnings: Record<string, number>;
  deductions: Record<string, number>;
  reimbursements: number;
  gross: number;
  totalDeductions: number;
  netPay: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The FY-to-date figures for a payslip of `month`: the API's own `ytd` on the payslip when it sends one,
 * else the employee's months of the YTD statement up to and including this month, added by line code.
 * Null when there is nothing to show (no statement, or another FY).
 */
export function payslipYtd(month: string, fromSlip: any, statement: any): YtdFigures | null {
  if (fromSlip && typeof fromSlip === 'object' && fromSlip.earnings && fromSlip.deductions) {
    return { earnings: fromSlip.earnings, deductions: fromSlip.deductions, reimbursements: Number(fromSlip.reimbursements ?? 0), gross: Number(fromSlip.gross ?? 0), totalDeductions: Number(fromSlip.totalDeductions ?? 0), netPay: Number(fromSlip.netPay ?? 0) };
  }
  if (!statement || statement.fy !== fyOf(month)) return null;
  const months: any[] = statement.employees?.[0]?.months ?? [];
  const upTo = months.filter((m) => typeof m.month === 'string' && m.month <= month);
  if (!upTo.length) return null;
  const out: YtdFigures = { earnings: {}, deductions: {}, reimbursements: 0, gross: 0, totalDeductions: 0, netPay: 0 };
  const add = (into: Record<string, number>, from: Record<string, number> | undefined) => {
    for (const [k, v] of Object.entries(from ?? {})) into[k] = r2((into[k] ?? 0) + Number(v || 0));
  };
  for (const m of upTo) {
    add(out.earnings, m.earnings);
    add(out.deductions, m.deductions);
    out.reimbursements = r2(out.reimbursements + Number(m.reimbursements || 0));
    out.gross = r2(out.gross + Number(m.gross || 0));
    out.totalDeductions = r2(out.totalDeductions + Number(m.totalDeductions || 0));
    out.netPay = r2(out.netPay + Number(m.netPay || 0));
  }
  return out;
}

/** Keys of the lines rebuilt without the API's `lines` (lib/payroll payslipLines, older payslips). */
const FALLBACK_CODE: Record<string, string> = { basic: 'BASIC', lop: 'LOSS_OF_PAY', overtime: 'OVERTIME', pf: 'PF', esi: 'ESI', pt: 'PROFESSIONAL_TAX', tds: 'TDS', carried: 'CARRIED_FORWARD' };

/** A payslip line's key is `<CODE>-<index>` (lib/payroll payslipLines); the code is what YTD is kept by. */
export const lineCode = (key: string) => FALLBACK_CODE[key] ?? key.replace(/-\d+$/, '');

/**
 * The YTD figure to print beside each line: a code's FY total goes on its first line only (two bonus
 * lines in a month share one YTD figure). Null when there is no YTD.
 */
export function ytdByLine(lines: Array<{ key: string }>, byCode: Record<string, number> | null | undefined): Array<number | null> {
  if (!byCode) return lines.map(() => null);
  const seen = new Set<string>();
  return lines.map((l) => {
    const code = lineCode(l.key);
    if (seen.has(code)) return null;
    seen.add(code);
    return byCode[code] ?? null;
  });
}
