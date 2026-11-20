/**
 * The employee monthly statement (GET /reports/employee-month/:id): its shape, and how each day's
 * status is shown. Every status has a text label, so colour is never the only signal.
 */
export type DayStatus = 'PRESENT' | 'ABSENT' | 'LEAVE' | 'HALF_DAY_LEAVE' | 'HOLIDAY' | 'WEEK_OFF' | 'PENDING_VERIFICATION' | 'UPCOMING' | 'NOT_RECORDED' | 'NOT_EMPLOYED';

export type StatementDay = {
  date: string;
  weekday: string;
  shifts: Array<{ name: string; start: string; end: string; workplace: string }>;
  status: DayStatus;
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
};

export type Statement = {
  month: string;
  from: string;
  to: string;
  countedUntil: string | null;
  employee: {
    id: string;
    fullName: string;
    employeeCode: string | null;
    department: string | null;
    designation: string | null;
    /** In-house or contract staff; the agency of contract staff, if any. */
    employmentType: 'IN_HOUSE' | 'CONTRACT';
    contractorAgency: string | null;
    workplace: { id: string; name: string } | null;
    supervisor: { id: string; fullName: string } | null;
  };
  days: StatementDay[];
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
};

export type StatusTone = 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'gray' | 'navy';

/** Tone and fallback label per status. The API's statusText (e.g. "Leave (Sick)") is preferred when present. */
export const STATUS_META: Record<DayStatus, { tone: StatusTone; label: string }> = {
  PRESENT: { tone: 'green', label: 'Present' },
  ABSENT: { tone: 'red', label: 'Absent' },
  LEAVE: { tone: 'blue', label: 'Leave' },
  HALF_DAY_LEAVE: { tone: 'blue', label: 'Half-day leave' },
  HOLIDAY: { tone: 'purple', label: 'Holiday' },
  WEEK_OFF: { tone: 'gray', label: 'Week off' },
  PENDING_VERIFICATION: { tone: 'amber', label: 'Pending verification' },
  UPCOMING: { tone: 'gray', label: 'Upcoming' },
  NOT_RECORDED: { tone: 'navy', label: 'Not recorded yet' },
  NOT_EMPLOYED: { tone: 'gray', label: 'Not employed' },
};

export function statusMeta(d: Pick<StatementDay, 'status' | 'statusText'>): { tone: StatusTone; label: string } {
  const m = STATUS_META[d.status] ?? { tone: 'gray' as const, label: d.status };
  return { tone: m.tone, label: d.statusText?.trim() || m.label };
}

/** Minutes as "8:55" (hours:minutes), or an em dash for none. */
export function hm(m: number | null | undefined): string {
  if (!m) return '—';
  const sign = m < 0 ? '−' : '';
  const a = Math.abs(Math.round(m));
  return `${sign}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
}

/** Minutes as decimal hours with two places, as in the exports ("8.92"). */
export const hoursDecimal = (m: number) => (Math.round((m / 60) * 100) / 100).toFixed(2);

/** YYYY-MM moved by whole months. */
export function shiftMonth(month: string, by: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + by;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const isMonth = (v: string | null | undefined): v is string => !!v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** "November 2026". */
export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
