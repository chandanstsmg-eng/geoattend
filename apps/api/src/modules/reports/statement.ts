/**
 * Monthly attendance statement per employee: one row per calendar day and the month's totals.
 *
 *   GET /api/v1/reports/employee-month/:id?month=YYYY-MM&format=json|csv|xlsx|pdf   one employee (owners: anyone in
 *       the company; supervisors: their own team at their sites — the route's `scope: 'employee'` check, 404 otherwise)
 *   GET /api/v1/reports/employee-month/all?month=YYYY-MM&format=xlsx|pdf            everyone in scope, one sheet /
 *       one PDF section per employee (at most STATEMENT_MAX_EMPLOYEES)
 *   GET /api/v1/me/month-statement?month=YYYY-MM&format=json|pdf                    the signed-in employee's own
 *
 * The figures are the monthly report's own: the totals ARE the employee's row of monthlySummary (GET /reports/monthly),
 * and each day is classified by the same rules from the same roster (roster + withLeaveAndNoShow: leave, holidays,
 * no-shows), with hours from the same engine (loadWorkRecords + splitRecords, so the days add up to the totals).
 * A record waiting for verification is shown on its day as "Pending verification" with its time apart, and is never
 * counted (docs/PENDING-VERIFICATION.md). Days after the company's today are listed but not counted ("Upcoming").
 */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { asSupervisor, one, q } from '../../db/pool.js';
import { mount, route } from '../../lib/http.js';
import { heavyExport, yieldToEventLoop } from '../../lib/busy.js';
import { config } from '../../config.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { audit } from '../../lib/audit.js';
import { toCsv } from '../../lib/csv.js';
import { orgTimezone } from '../../lib/dates.js';
import { sendReport, type Column, type Section } from '../../lib/export.js';
import { employeeSite } from '../../lib/tenancy.js';
import type { AuthUser } from '../../lib/auth.js';
import { getSettings } from '../settings/settings.service.js';
import { attended, defaultDate, isPending, monthlySummary, rosterRange, scopeSites } from './reports.routes.js';
import { loadWorkRecords, splitRecords } from './hours.js';
import { companyName, filterLines } from './report-files.js';
import { employmentQuery, employmentTypeLabel, type EmploymentFilter, type EmploymentType } from '../../lib/employment.js';

/** Most employees in one bulk file (one sheet or PDF section each). Narrow by workplace or supervisor beyond it. */
export const STATEMENT_MAX_EMPLOYEES = 300;

export type DayStatus = 'PRESENT' | 'ABSENT' | 'LEAVE' | 'HALF_DAY_LEAVE' | 'HOLIDAY' | 'WEEK_OFF' | 'PENDING_VERIFICATION' | 'UPCOMING' | 'NOT_RECORDED' | 'NOT_EMPLOYED';

export interface StatementDay {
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
}

export interface Statement {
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
    /** In-house or contract staff (current profile); `contractorAgency`: the agency of contract staff, if any. */
    employmentType: EmploymentType;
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
}

export interface StatementScope {
  orgId: string;
  month: string;
  /** One employee, or null for everyone in scope. */
  employeeId: string | null;
  workplaceId?: string | null;
  /** The supervisor whose sites and team limit the statement (a supervisor's own requests, or an owner's filter). */
  supervisorId?: string | null;
  /** The caller's own workplaces (a supervisor's or manager's `user.sites`; null = company-wide). Only narrows. */
  sites?: string[] | null;
  includeSimulated: boolean;
  /** In-house or contract staff only, and/or one agency (the bulk statements' filters). */
  employment?: EmploymentFilter;
}

const words = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const local = (v: Date | string | null | undefined, zone: string, date: string) => {
  if (!v) return null;
  const t = DateTime.fromJSDate(new Date(v), { zone });
  const d = t.toISODate()!;
  return t.toFormat('HH:mm') + (d > date ? ' (+1)' : d < date ? ' (−1)' : '');
};

/** Statements for one employee or for everyone in scope, sorted by name. */
export async function buildStatements(s: StatementScope): Promise<Statement[]> {
  const first = DateTime.fromISO(`${s.month}-01`);
  const monthEnd = first.endOf('month');
  const dates: string[] = [];
  for (let d = first; d <= monthEnd; d = d.plus({ days: 1 })) dates.push(d.toISODate()!);
  const today = await defaultDate(s.orgId, s.workplaceId ?? null);
  const workplaceId = s.workplaceId ?? null;
  const employment = { employmentType: s.employment?.employmentType ?? null, agency: s.employment?.agency ?? null };
  const scope = { supervisorId: s.supervisorId ?? null, employeeId: s.employeeId, sites: s.sites ?? null, ...employment };

  // The monthly report's figures (its own function), so the totals cannot differ from GET /reports/monthly.
  const summary = await monthlySummary(s.orgId, s.month, workplaceId, s.includeSimulated, scope);
  const totalsOf = new Map(summary.rows.map((r) => [r.employee_id as string, r]));

  // Each day's roster, filtered and judged exactly as periodSummary does (also for the days after today, shown only).
  const sites = await scopeSites(scope);
  const asThem = <T,>(fn: () => Promise<T>) => (scope.supervisorId ? asSupervisor(scope.supervisorId, fn) : fn());
  const ranged = await asThem(() => rosterRange(s.orgId, dates[0]!, dates[dates.length - 1]!, workplaceId, s.includeSimulated, sites, employment, s.employeeId));
  const byDay = dates.map((d) => ranged.get(d) ?? []);

  // Hours per employee and day from the hours engine, over the same days the monthly report counts.
  const work = new Map<string, { regular: number; overtime: number; incomplete: boolean }>();
  if (summary.to) {
    const { workforce } = await getSettings(s.orgId);
    const records = await loadWorkRecords({ orgId: s.orgId, sites: scope.sites }, { from: first.toISODate()!, to: summary.to, workplaceId, includeSimulated: s.includeSimulated, supervisorId: scope.supervisorId, employeeId: s.employeeId, ...employment });
    for (const r of splitRecords(records, workforce, first.toISODate()!, summary.to)) {
      const key = `${r.employee_id}|${r.shift_date}`;
      const w = work.get(key) ?? { regular: 0, overtime: 0, incomplete: false };
      w.regular += r.regular;
      w.overtime += r.overtime;
      w.incomplete ||= r.incomplete;
      work.set(key, w);
    }
  }

  const ids = new Set<string>(summary.rows.map((r) => r.employee_id as string));
  for (const rows of byDay) for (const r of rows) ids.add(r.employee_id);
  if (s.employeeId) ids.add(s.employeeId);
  if (!ids.size) return [];
  const people = await q(
    `SELECT u.id, u.full_name, ep.employee_code, ep.department, ep.designation, ep.employment_type, ep.contractor_agency, to_char(ep.joined_on, 'YYYY-MM-DD') AS joined_on, to_char(ep.left_on, 'YYYY-MM-DD') AS left_on,
            w.id AS workplace_id, w.name AS workplace_name, su.id AS supervisor_id, su.full_name AS supervisor_name
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id
     LEFT JOIN workplaces w ON w.id = ${employeeSite('u.id')}
     LEFT JOIN users su ON su.id = ep.supervisor_id
     WHERE u.id = ANY($1::uuid[]) AND u.org_id = $2 AND u.role = 'EMPLOYEE'`,
    [[...ids], s.orgId],
  );

  // Each day's rows by employee, in their roster order (was: every day's rows filtered once per employee, which grew
  // with the square of the headcount: 300 people x 31 days x 300 rows).
  const byDayEmployee = byDay.map((rows) => {
    const m = new Map<string, any[]>();
    for (const r of rows) {
      const list = m.get(r.employee_id);
      if (list) list.push(r);
      else m.set(r.employee_id, [r]);
    }
    return m;
  });
  // Twenty people at a time, with a turn for other requests in between (one JavaScript thread serves everyone).
  const built: Statement[] = [];
  for (const [n, p] of people.entries()) {
    if (n && n % 20 === 0) await yieldToEventLoop();
    built.push(statementOf(p));
  }
  return built.sort((a, b) => a.employee.fullName.localeCompare(b.employee.fullName) || a.employee.id.localeCompare(b.employee.id));

  function statementOf(p: any): Statement {
      const days = dates.map((date, i) => judgeDay(date, today, byDayEmployee[i]!.get(p.id) ?? [], work.get(`${p.id}|${date}`), p));
      const t = totalsOf.get(p.id);
      const present = t?.present ?? 0;
      const absent = t?.absent ?? 0;
      return {
        month: s.month,
        from: dates[0]!,
        to: dates[dates.length - 1]!,
        countedUntil: summary.to,
        employee: {
          id: p.id,
          fullName: p.full_name,
          employeeCode: p.employee_code ?? null,
          department: p.department ?? null,
          designation: p.designation ?? null,
          employmentType: (p.employment_type as EmploymentType | null) ?? 'IN_HOUSE',
          contractorAgency: p.contractor_agency ?? null,
          workplace: p.workplace_id ? { id: p.workplace_id, name: p.workplace_name } : null,
          supervisor: p.supervisor_id ? { id: p.supervisor_id, fullName: p.supervisor_name } : null,
        },
        days,
        totals: {
          scheduled: t?.scheduled ?? 0,
          present,
          absent,
          leave: t?.leave ?? 0,
          paidLeave: t?.paid_leave ?? 0,
          unpaidLeave: t?.unpaid_leave ?? 0,
          holidays: t?.holidays ?? 0,
          weekOffs: days.filter((d) => d.status === 'WEEK_OFF').length,
          pendingDays: t?.pending_days ?? 0,
          pendingMinutes: t?.pending_minutes ?? 0,
          workedMinutes: t?.worked_minutes ?? 0,
          overtimeMinutes: t?.overtime_minutes ?? 0,
          lateDays: t?.late ?? 0,
          leftEarlyDays: t?.left_early ?? 0,
          attendancePercent: present + absent > 0 ? Math.round((present / (present + absent)) * 1000) / 10 : null,
        },
      };
  }
}

const weekdays = new Map<string, string>();
/** Mon, Tue… of a date (cached: asked for every employee and day of a bulk statement). */
const weekdayOf = (date: string) => {
  let w = weekdays.get(date);
  if (w === undefined) weekdays.set(date, (w = DateTime.fromISO(date).toFormat('ccc')));
  return w;
};

/** One day of one employee, by periodSummary's rules (reports.routes.ts). */
function judgeDay(date: string, today: string, shifts: any[], w: { regular: number; overtime: number; incomplete: boolean } | undefined, p: any): StatementDay {
  const day: StatementDay = {
    date,
    weekday: weekdayOf(date),
    shifts: shifts.map((r) => ({ name: r.shift_name, start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5), workplace: r.workplace_name })),
    status: 'WEEK_OFF',
    statusText: 'Week off',
    leaveType: null,
    holiday: null,
    checkIn: null,
    checkOut: null,
    workedMinutes: w?.regular ?? 0,
    overtimeMinutes: w?.overtime ?? 0,
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    pendingMinutes: 0,
    corrected: false,
    notes: '',
  };
  if (!shifts.length) {
    if (p.joined_on && date < p.joined_on) Object.assign(day, { status: 'NOT_EMPLOYED', statusText: 'Before joining' });
    else if (p.left_on && date > p.left_on) Object.assign(day, { status: 'NOT_EMPLOYED', statusText: 'After leaving' });
    // Hours on a day without a rostered shift (the roster changed since): counted in hours, as on the monthly report.
    if (w && (w.regular || w.overtime)) day.notes = 'Worked without a rostered shift';
    return day;
  }
  const r = shifts[0];
  const notes: string[] = [];
  const counted = shifts.filter(attended);
  const waiting = shifts.filter(isPending);
  const isToday = date === today;
  const decided = !isToday || shifts.some((x) => x.no_show || x.ended_at);
  const holiday = shifts.find((x) => x.holiday)?.holiday ?? null;
  const leave = r.on_leave as { leave_type: string; half_day: boolean } | null;
  day.holiday = holiday;
  day.leaveType = leave?.leave_type ?? null;
  const withRecord = shifts.filter((x) => x.attendance_id);
  const zone = r.timezone;
  const checkIn = withRecord.map((x) => x.recorded_at).filter(Boolean).sort((a, b) => +new Date(a) - +new Date(b))[0];
  const checkOut = withRecord.map((x) => x.ended_at).filter(Boolean).sort((a, b) => +new Date(b) - +new Date(a))[0];
  day.checkIn = local(checkIn, zone, date);
  day.checkOut = local(checkOut, zone, date);
  day.pendingMinutes = waiting.reduce((n, x) => n + (x.pending_minutes ?? 0), 0);
  day.lateMinutes = counted.filter((x) => x.is_late).reduce((n, x) => n + (x.late_by_minutes ?? 0), 0);
  day.earlyLeaveMinutes = counted.filter((x) => x.left_early).reduce((n, x) => n + (x.ended_early_minutes ?? 0), 0);
  day.corrected = withRecord.some((x) => ['CORRECTED', 'MANUAL_APPROVED'].includes(x.verification_status));
  const leaveText = leave ? `${leave.half_day ? 'Half-day leave' : 'Leave'} (${words(leave.leave_type)})` : '';

  if (date > today) {
    Object.assign(day, holiday ? { status: 'HOLIDAY', statusText: `Holiday (${holiday})` } : leave ? { status: leave.half_day ? 'HALF_DAY_LEAVE' : 'LEAVE', statusText: leaveText } : { status: 'UPCOMING', statusText: 'Upcoming' });
    notes.push('Not counted yet');
  } else if (counted.length) {
    Object.assign(day, { status: 'PRESENT', statusText: leave?.half_day ? `Present + ${leaveText.toLowerCase()}` : 'Present' });
    if (holiday) notes.push(`Worked on a holiday (${holiday})`);
    if (counted.some((x) => x.is_late)) notes.push('Late');
    if (counted.some((x) => x.left_early)) notes.push('Left early');
    const missed = shifts.filter((x) => !x.attendance_id && !x.holiday && !x.on_leave && (!isToday || x.no_show || x.ended_at));
    if (missed.length) notes.push(`Missed shift: ${missed.map((x) => x.shift_name).join(', ')}`);
    if (waiting.length) notes.push('Another shift is waiting for verification (not counted)');
  } else if (waiting.length) {
    Object.assign(day, { status: 'PENDING_VERIFICATION', statusText: 'Pending verification' });
    notes.push('Waiting for verification — not counted until approved');
  } else if (holiday) Object.assign(day, { status: 'HOLIDAY', statusText: `Holiday (${holiday})` });
  else if (leave) {
    Object.assign(day, { status: leave.half_day ? 'HALF_DAY_LEAVE' : 'LEAVE', statusText: leaveText });
    if (leave.half_day && decided) notes.push('Absent for the other half');
  } else if (decided) Object.assign(day, { status: 'ABSENT', statusText: 'Absent' });
  else Object.assign(day, { status: 'NOT_RECORDED', statusText: 'Not recorded yet' });

  for (const x of withRecord) {
    if (x.verification_status === 'CORRECTED') notes.push('Corrected by an administrator');
    else if (x.verification_status === 'MANUAL_APPROVED') notes.push('Manually approved');
    else if (x.verification_status === 'DISPUTED') notes.push('Disputed');
  }
  if (w?.incomplete) notes.push('No check-out');
  if (shifts.length > 1) notes.push(`${shifts.length} shifts`);
  day.notes = [...new Set(notes)].join('; ');
  return day;
}

// ───────────────────────────── files ─────────────────────────────

const hrs = (m: number) => (Math.round((m / 60) * 100) / 100).toFixed(2);
const shiftText = (d: StatementDay) => d.shifts.map((s) => `${s.name} ${s.start}–${s.end}`).join(', ');

const DAY_COLUMNS: Column[] = [
  { header: 'Date', type: 'date' },
  { header: 'Day', type: 'text' },
  { header: 'Shift', type: 'text' },
  { header: 'Status', type: 'text' },
  { header: 'Check-in', type: 'text' },
  { header: 'Check-out', type: 'text' },
  { header: 'Worked hours', type: 'hours' },
  { header: 'Late (min)', type: 'number' },
  { header: 'Early leave (min)', type: 'number' },
  { header: 'Overtime hours', type: 'hours' },
  { header: 'Pending hours (not counted)', type: 'hours' },
  { header: 'Notes', type: 'text' },
];

const dayRow = (d: StatementDay) => [d.date, d.weekday, shiftText(d), d.statusText, d.checkIn ?? '', d.checkOut ?? '', hrs(d.workedMinutes), d.lateMinutes || '', d.earlyLeaveMinutes || '', hrs(d.overtimeMinutes), d.pendingMinutes ? hrs(d.pendingMinutes) : '', d.notes];

const totalsRow = (s: Statement) => {
  const sum = (k: 'lateMinutes' | 'earlyLeaveMinutes') => s.days.reduce((n, d) => n + d[k], 0);
  return ['Total', '', '', `${s.totals.present} present`, '', '', hrs(s.totals.workedMinutes), sum('lateMinutes'), sum('earlyLeaveMinutes'), hrs(s.totals.overtimeMinutes), s.totals.pendingMinutes ? hrs(s.totals.pendingMinutes) : '', ''];
};

const employeeLines = (s: Statement) => {
  const e = s.employee;
  const t = s.totals;
  return [
    `Employee: ${e.fullName}${e.employeeCode ? ` (${e.employeeCode})` : ''}`,
    `Department: ${e.department ?? '—'} · Designation: ${e.designation ?? '—'}`,
    `Employment type: ${employmentTypeLabel(e.employmentType)}${e.employmentType === 'CONTRACT' ? ` · Agency: ${e.contractorAgency ?? '—'}` : ''}`,
    `Workplace: ${e.workplace?.name ?? '—'} · Supervisor: ${e.supervisor?.fullName ?? '—'}`,
    `Month: ${DateTime.fromISO(`${s.month}-01`).toFormat('LLLL yyyy')}${s.countedUntil && s.countedUntil < s.to ? ` (counted up to ${DateTime.fromISO(s.countedUntil).toFormat('d LLL')})` : ''}`,
    `Present ${t.present} · Absent ${t.absent} · Leave ${t.leave} · Holidays ${t.holidays} · Week offs ${t.weekOffs} · Pending ${t.pendingDays} (not counted) · Late ${t.lateDays} · Left early ${t.leftEarlyDays} · Attendance ${t.attendancePercent == null ? '—' : `${t.attendancePercent}%`}`,
    `Hours worked ${hrs(t.workedMinutes)} · Overtime ${hrs(t.overtimeMinutes)}${t.pendingMinutes ? ` · Pending ${hrs(t.pendingMinutes)} h (not counted)` : ''}`,
  ];
};

const fileName = (s: Statement) => `statement_${(s.employee.employeeCode ?? s.employee.fullName).replace(/[^A-Za-z0-9_-]+/g, '_')}_${s.month}`;

interface Who {
  user: Pick<AuthUser, 'id' | 'role' | 'orgId'>;
  req: any;
  res: any;
}

const record = (w: Who, type: string, after: object) => (rows: number) => audit({ actor: w.user, action: 'report.export', resourceType: type, after: { ...after, rows }, req: w.req });

/** One employee's statement as csv / xlsx / pdf. */
export async function sendStatement(w: Who, s: Statement, format: 'csv' | 'xlsx' | 'pdf') {
  const after = { employeeId: s.employee.id, month: s.month, format };
  if (format === 'csv') {
    const head = employeeLines(s).map((l) => [l]);
    const body = toCsv(DAY_COLUMNS.map((c) => c.header), [...s.days.map(dayRow), totalsRow(s)]);
    await record(w, 'employee_month_csv', after)(s.days.length);
    w.res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    w.res.setHeader('Content-Disposition', `attachment; filename="${fileName(s)}.csv"`);
    w.res.setHeader('Cache-Control', 'no-store');
    // The employee's details first, a blank line, then the day table (toCsv adds the byte-order mark once).
    w.res.send(toCsv(['Monthly attendance statement'], [...head, []]) + body.replace(/^﻿/, ''));
    return;
  }
  return sendReport(w.res, {
    format,
    filename: fileName(s),
    title: 'Monthly attendance statement',
    company: await companyName(w.user.orgId),
    timezone: await orgTimezone(w.user.orgId).catch(() => undefined),
    sections: [{ title: s.employee.fullName, lines: employeeLines(s), columns: DAY_COLUMNS, rows: s.days.map(dayRow), totals: totalsRow(s) }],
    record: record(w, `employee_month_${format}`, after),
  });
}

const SUMMARY_COLUMNS: Column[] = [
  { header: 'Employee ID', type: 'text' },
  { header: 'Employee', type: 'text' },
  { header: 'Employment type', type: 'text' },
  { header: 'Agency', type: 'text' },
  { header: 'Workplace', type: 'text' },
  { header: 'Present', type: 'number' },
  { header: 'Absent', type: 'number' },
  { header: 'Leave (days)', type: 'number' },
  { header: 'Holidays', type: 'number' },
  { header: 'Week offs', type: 'number' },
  { header: 'Pending days (not counted)', type: 'number' },
  { header: 'Late days', type: 'number' },
  { header: 'Hours worked', type: 'hours' },
  { header: 'Overtime hours', type: 'hours' },
  { header: 'Attendance %', type: 'percent' },
];

/** Everyone's statements in one file: a summary, then one sheet / one PDF section (new page) per employee. */
export async function sendAllStatements(w: Who, list: Statement[], format: 'xlsx' | 'pdf', query: Record<string, unknown>) {
  if (list.length > STATEMENT_MAX_EMPLOYEES)
    throw new HttpError(422, 'TOO_MANY_EMPLOYEES', `${list.length} employees match. One file holds at most ${STATEMENT_MAX_EMPLOYEES} statements — choose a workplace or a supervisor's team.`, { employees: list.length, limit: STATEMENT_MAX_EMPLOYEES });
  const summary: Section = {
    title: 'Summary',
    columns: SUMMARY_COLUMNS,
    rows: list.map((s) => [s.employee.employeeCode ?? '', s.employee.fullName, employmentTypeLabel(s.employee.employmentType), s.employee.contractorAgency ?? '', s.employee.workplace?.name ?? '', s.totals.present, s.totals.absent, s.totals.leave, s.totals.holidays, s.totals.weekOffs, s.totals.pendingDays, s.totals.lateDays, hrs(s.totals.workedMinutes), hrs(s.totals.overtimeMinutes), s.totals.attendancePercent ?? '']),
  };
  return sendReport(w.res, {
    format,
    filename: `statements_${query.month}`,
    title: 'Monthly attendance statements',
    company: await companyName(w.user.orgId),
    timezone: await orgTimezone(w.user.orgId).catch(() => undefined),
    lines: await filterLines(w.user.orgId, query),
    sections: [summary, ...list.map((s) => ({ title: `${s.employee.employeeCode ? `${s.employee.employeeCode} ` : ''}${s.employee.fullName}`, lines: employeeLines(s), columns: DAY_COLUMNS, rows: s.days.map(dayRow), totals: totalsRow(s), newPage: true }))],
    record: record(w, `employee_month_all_${format}`, { ...query, format, employees: list.length }),
  });
}

// ───────────────────────────── routes ─────────────────────────────

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
/** A supervisor's statements are their own team's; owners and managers may filter by a supervisor (managers within their own sites, `sites` below). */
const supervisorOf = (user: AuthUser, asked?: string) => (user.access === 'SUPERVISOR' ? user.id : asked ?? null);

/**
 * Per signed-in user: a statement reads a month of the roster, so one person (or a script with their session)
 * refreshing it in a loop must not load the database for everyone. Generous for a person, low for a loop.
 */
let testLimit: number | null = null;
/** Tests only: the limit per minute (null: the test default, effectively none). */
export const setStatementLimitForTests = (n: number | null) => void (testLimit = n);
export const statementLimiter = rateLimit({
  windowMs: 60_000,
  limit: () => (config.isTest ? (testLimit ?? 100_000) : 30),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `statement|${(req as any).user?.id ?? ''}`,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many statements requested. Try again in a minute.' } },
});

export const statementRouter = Router();
mount(statementRouter, '/api/v1/reports', 'reports', [
  route({
    method: 'get',
    path: '/employee-month/all',
    afterAuth: [statementLimiter, heavyExport({ always: true })],
    summary: 'Monthly statements of every employee in scope (optionally in-house or contract staff, or one agency): one XLSX sheet or one PDF section per employee (at most 300)',
    access: 'admin',
    raw: true,
    query: z.object({ month, workplaceId: z.guid().optional(), supervisorId: z.guid().optional(), ...employmentQuery, includeSimulated: z.enum(['true', 'false']).default('true'), format: z.enum(['xlsx', 'pdf']).default('xlsx') }),
    handler: async ({ query, user, req, res }) => {
      const list = await buildStatements({ orgId: user.orgId, month: query.month, employeeId: null, workplaceId: query.workplaceId ?? null, supervisorId: supervisorOf(user, query.supervisorId), sites: user.sites, includeSimulated: query.includeSimulated === 'true', employment: { employmentType: query.employmentType, agency: query.agency } });
      await sendAllStatements({ user, req, res }, list, query.format, query);
    },
  }),
  route({
    method: 'get',
    path: '/employee-month/:id',
    afterAuth: [statementLimiter],
    summary: "One employee's monthly statement: a row per day (shift, status, check-in/out, hours, late, early leave, overtime, notes) and the month's totals",
    access: 'admin',
    scope: 'employee',
    raw: true,
    params: z.object({ id: z.guid() }),
    query: z.object({ month, includeSimulated: z.enum(['true', 'false']).default('true'), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }),
    handler: async ({ params, query, user, req, res }) => {
      const [s] = await buildStatements({ orgId: user.orgId, month: query.month, employeeId: params.id, supervisorId: supervisorOf(user), sites: user.sites, includeSimulated: query.includeSimulated === 'true' });
      if (!s) throw notFound('Employee');
      if (query.format === 'json') return void res.json(s);
      await sendStatement({ user, req, res }, s, query.format);
    },
  }),
]);

export const meStatementRouter = Router();
mount(meStatementRouter, '/api/v1/me', 'me', [
  route({
    method: 'get',
    path: '/month-statement',
    afterAuth: [statementLimiter],
    summary: 'My monthly attendance statement (JSON or PDF)',
    access: 'employee',
    raw: true,
    query: z.object({ month: month.optional(), format: z.enum(['json', 'pdf']).default('json') }),
    handler: async ({ query, user, req, res }) => {
      const m = query.month ?? (await defaultDate(user.orgId)).slice(0, 7);
      // The employee's own days exactly as the company's monthly report shows them (its default includes simulated days).
      const [s] = await buildStatements({ orgId: user.orgId, month: m, employeeId: user.id, includeSimulated: true });
      if (!s) throw notFound('Employee');
      if (query.format === 'json') return void res.json(s);
      await sendStatement({ user, req, res }, s, 'pdf');
    },
  }),
]);
