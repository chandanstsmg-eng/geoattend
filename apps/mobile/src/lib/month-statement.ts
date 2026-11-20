/**
 * The employee's own monthly statement (GET /me/month-statement): shape and how a day's status reads.
 * Every status has words as well as a colour; a day waiting for a manager is never shown as counted.
 */
import type { Tone } from './theme';

export type MonthDayStatus = 'PRESENT' | 'ABSENT' | 'LEAVE' | 'HALF_DAY_LEAVE' | 'HOLIDAY' | 'WEEK_OFF' | 'PENDING_VERIFICATION' | 'UPCOMING' | 'NOT_RECORDED' | 'NOT_EMPLOYED';

export interface MonthStatementDay {
  date: string;
  weekday: string;
  shifts: Array<{ name: string; start: string; end: string; workplace: string }>;
  status: MonthDayStatus;
  statusText: string;
  leaveType: string | null;
  holiday: string | null;
  checkIn: string | null;
  checkOut: string | null;
  workedMinutes: number;
  overtimeMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  pendingMinutes: number;
  corrected: boolean;
  notes: string;
}

export interface MonthStatement {
  month: string;
  from: string;
  to: string;
  countedUntil: string | null;
  employee: { id: string; fullName: string; employeeCode: string | null; department: string | null; designation: string | null; workplace: { id: string; name: string } | null; supervisor: { id: string; fullName: string } | null };
  days: MonthStatementDay[];
  totals: {
    scheduled: number;
    present: number;
    absent: number;
    leave: number;
    paidLeave: number;
    unpaidLeave: number;
    holidays: number;
    weekOffs: number;
    pendingDays: number;
    pendingMinutes: number;
    workedMinutes: number;
    overtimeMinutes: number;
    lateDays: number;
    leftEarlyDays: number;
    attendancePercent: number | null;
  };
}

const META: Record<MonthDayStatus, { label: string; tone: Tone }> = {
  PRESENT: { label: 'Present', tone: 'success' },
  ABSENT: { label: 'Absent', tone: 'danger' },
  LEAVE: { label: 'Leave', tone: 'info' },
  HALF_DAY_LEAVE: { label: 'Half-day leave', tone: 'info' },
  HOLIDAY: { label: 'Holiday', tone: 'info' },
  WEEK_OFF: { label: 'Week off', tone: 'neutral' },
  PENDING_VERIFICATION: { label: 'Waiting for manager check', tone: 'warning' },
  UPCOMING: { label: 'Upcoming', tone: 'neutral' },
  NOT_RECORDED: { label: 'Not recorded yet', tone: 'neutral' },
  NOT_EMPLOYED: { label: 'Not employed', tone: 'neutral' },
};

/** The server's wording first ("Leave (Sick)", "Holiday (Diwali)"); a pending day always says it is waiting. */
export function dayStatus(d: Pick<MonthStatementDay, 'status' | 'statusText'>): { label: string; tone: Tone } {
  const m = META[d.status] ?? { label: d.statusText || 'Being checked', tone: 'warning' as Tone };
  if (d.status === 'PENDING_VERIFICATION') return m;
  return { label: d.statusText?.trim() || m.label, tone: m.tone };
}

/** Days the employee is not expected to look at closely (no work was due). */
export const isQuietDay = (s: MonthDayStatus) => s === 'WEEK_OFF' || s === 'UPCOMING' || s === 'NOT_EMPLOYED';

/** Minutes as "8 h 55 min" / "45 min"; zero or none as an em dash. */
export function hoursText(m: number | null | undefined): string {
  if (!m) return '—';
  const a = Math.round(Math.abs(m));
  const h = Math.floor(a / 60);
  const min = a % 60;
  return h ? (min ? `${h} h ${min} min` : `${h} h`) : `${min} min`;
}

/** YYYY-MM moved by whole months. */
export function shiftMonth(month: string, by: number): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** A safe file name for the saved PDF. */
export const statementFileName = (month: string, code?: string | null) => `statement_${(code || 'me').replace(/[^A-Za-z0-9_-]/g, '_')}_${month}.pdf`;
