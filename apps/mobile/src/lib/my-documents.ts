/**
 * "My documents": my payslips, YTD pay statement and IT statement for a financial year (April–March,
 * `fy=2026-27`), as PDFs from /me/payslips/:id and /me/reports/... (API-CONTRACT-REP.md). Pure, so
 * my-documents.test.ts checks it; the screen is app/(app)/my-documents.tsx.
 */

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The FY containing a date or month (`YYYY-MM` or `YYYY-MM-DD`). */
export function fyOf(dateOrMonth: string): string {
  const y = Number(dateOrMonth.slice(0, 4));
  const start = Number(dateOrMonth.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${pad2((start + 1) % 100)}`;
}

/** The FY before / after (`step` −1 / +1). */
export function shiftFy(fy: string, step: number): string {
  const start = Number(fy.slice(0, 4)) + step;
  return `${start}-${pad2((start + 1) % 100)}`;
}

/** "FY 2026-27" and "Apr 2026 – Mar 2027". */
export const fyTitle = (fy: string) => `FY ${fy}`;
export const fySpan = (fy: string) => `Apr ${fy.slice(0, 4)} – Mar ${Number(fy.slice(0, 4)) + 1}`;

/** Is the month inside the FY? */
export const inFy = (month: string, fy: string) => fyOf(month) === fy;

/** My payslips of the FY, April first. */
export function payslipsInFy<T extends { month: string }>(payslips: T[], fy: string): T[] {
  return payslips.filter((p) => inFy(p.month, fy)).sort((a, b) => a.month.localeCompare(b.month));
}

export const ytdPath = (fy: string) => `/me/reports/ytd?fy=${fy}&format=pdf`;
export const itStatementPath = (fy: string) => `/me/reports/it-statement?fy=${fy}&format=pdf`;
export const payslipPath = (id: string) => `/me/payslips/${encodeURIComponent(id)}?format=pdf`;

const safe = (s: string | null | undefined) => (s || 'me').replace(/[^A-Za-z0-9_-]/g, '_');
export const ytdFileName = (fy: string, code?: string | null) => `ytd_pay_statement_${safe(code)}_${fy}.pdf`;
export const itFileName = (fy: string, code?: string | null) => `it_statement_${safe(code)}_${fy}.pdf`;
export const payslipFileName = (month: string, code?: string | null) => `payslip_${safe(code)}_${month}.pdf`;

/** A plain reason when a document cannot be downloaded (works on any error with `status` / `code`). */
export function documentProblem(err: unknown): string {
  const e = err as { status?: number; code?: string; message?: string } | null;
  if (e && (e.status === 429 || e.code === 'RATE_LIMITED')) return 'Too many downloads in a minute. Wait a moment, then try again.';
  if (e && (e.code === 'NOT_APPROVED' || e.status === 409)) return 'This month is not processed yet. Documents are made from processed months only (once your payslip is published).';
  if (e && e.status === 404) return 'This document is not available. Your employer may not use payroll in TimeSync.';
  return e?.message || 'Something went wrong.';
}
