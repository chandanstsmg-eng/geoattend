/**
 * Indian financial years (April–March) as the payroll reports name them: `fy=2026-27` is April 2026 to
 * March 2027 (API-CONTRACT-REP.md › Common rules). Pure, so lib/financial-year.test.ts checks it.
 */

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The FY containing a date or month (`YYYY-MM` or `YYYY-MM-DD`). */
export function fyOf(dateOrMonth: string): string {
  const y = Number(dateOrMonth.slice(0, 4));
  const m = Number(dateOrMonth.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${pad2((start + 1) % 100)}`;
}

/** A well-formed FY whose two halves follow each other (2026-27, not 2026-28). */
export function isFy(fy: string | null | undefined): fy is string {
  const m = /^(\d{4})-(\d{2})$/.exec(fy ?? '');
  return !!m && (Number(m[1]) + 1) % 100 === Number(m[2]);
}

export const fyStartYear = (fy: string) => Number(fy.slice(0, 4));
/** First and last month of the FY: 2026-04 … 2027-03. */
export const fyFrom = (fy: string) => `${fyStartYear(fy)}-04`;
export const fyTo = (fy: string) => `${fyStartYear(fy) + 1}-03`;

/** The FY's twelve months, April first. */
export function fyMonths(fy: string): string[] {
  const y = fyStartYear(fy);
  return Array.from({ length: 12 }, (_, i) => (i < 9 ? `${y}-${pad2(i + 4)}` : `${y + 1}-${pad2(i - 8)}`));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "FY 2026-27 (Apr 2026 – Mar 2027)"; `short` gives "FY 2026-27". */
export function fyLabel(fy: string, short = false): string {
  const y = fyStartYear(fy);
  return short ? `FY ${fy}` : `FY ${fy} (Apr ${y} – Mar ${y + 1})`;
}

/** The current FY and the ones before it, newest first (for a picker). */
export function fyOptions(current: string, count = 6): string[] {
  const y = fyStartYear(current);
  return Array.from({ length: count }, (_, i) => `${y - i}-${pad2((y - i + 1) % 100)}`);
}

/** "Mar 2027" for 2027-03. */
export const shortMonth = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1] ?? month} ${month.slice(0, 4)}`;

/**
 * The reimbursement report's default period: April of the current FY to the current month
 * (the API's own default, sent explicitly so the screen shows what the file covers).
 */
export const defaultReimbursementPeriod = (currentMonth: string) => ({ from: fyFrom(fyOf(currentMonth)), to: currentMonth });
