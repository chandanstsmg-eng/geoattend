/**
 * The dashboard (GET /api/v1/analytics/dashboard?format=csv|xlsx|pdf) as a file: the same figures the page shows.
 *   csv   one table: Metric, Value, Unit (period summary and today's KPIs)
 *   xlsx  sheets "Summary", "Hours by employee", "Workspaces" and, for owners, "Supervisors"
 *   pdf   the same tables one after the other
 * "Hours by employee" is the dashboard's own list (the 15 employees with the most hours); the full list per
 * employee is the hours export (/reports/hours.csv).
 */
import { audit } from '../../lib/audit.js';
import { toCsv } from '../../lib/csv.js';
import type { Section } from '../../lib/export.js';
import { sendReportFile, type Ctx } from './report-files.js';

const hours = (m: number | null | undefined) => (m == null ? '' : (Math.round((m / 60) * 100) / 100).toFixed(2));
const pct = (r: number | null | undefined) => (r == null ? '' : (Math.round(r * 1000) / 10).toFixed(1));

export async function sendDashboardFile(ctx: Ctx, format: 'csv' | 'xlsx' | 'pdf', query: Record<string, unknown>, d: any) {
  const s = d.summary ?? {};
  const k = d.kpis ?? {};
  const metrics: unknown[][] = [
    ['Attendance rate', pct(s.attendanceRate), '%'],
    ['Punctuality rate', pct(s.punctualityRate), '%'],
    ['Shifts expected', s.expected, 'shifts'],
    ['Shifts attended', s.present, 'shifts'],
    ['On time', s.onTime, 'shifts'],
    ['Late', s.late, 'shifts'],
    ['Absent', s.absent, 'shifts'],
    ['Pending verification (not counted)', s.pending, 'shifts'],
    ['Total hours', hours(s.totalMinutes), 'hours'],
    ['Overtime hours', hours(s.overtimeMinutes), 'hours'],
    ['Pending hours (not counted)', hours(s.pendingMinutes), 'hours'],
    ['Employees who worked', s.employeesWorked, 'people'],
    ['Average hours per employee', hours(s.avgMinutesPerEmployee), 'hours'],
    ['Shifts without check-out', s.incomplete, 'shifts'],
    ['Workers', k.totalWorkers, 'people'],
    ['Active workspaces', k.activeWorkspaces, 'workspaces'],
    [`Scheduled today (${d.today})`, k.scheduledToday, 'people'],
    ['Checked in now', k.checkedIn, 'people'],
    ['Not checked in yet today', k.notCheckedIn, 'people'],
    ['Absent today', k.absentToday, 'people'],
    ['Outside the workplace area now', k.outsideGeofence, 'people'],
  ];
  const period = { ...query, from: d.from, to: d.to };
  if (format === 'csv') {
    await audit({ actor: ctx.user, action: 'report.export', resourceType: 'dashboard_csv', after: { ...period, format, rows: metrics.length }, req: ctx.req });
    ctx.res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    ctx.res.setHeader('Content-Disposition', `attachment; filename="dashboard_${d.from}_${d.to}.csv"`);
    ctx.res.setHeader('Cache-Control', 'no-store');
    ctx.res.send(toCsv(['Metric', 'Value', 'Unit'], metrics));
    return;
  }
  const more: Section[] = [
    {
      title: 'Hours by employee',
      newPage: false,
      columns: [{ header: 'Employee' }, { header: 'Days worked', type: 'number' }, { header: 'Total hours', type: 'hours' }, { header: 'Overtime hours', type: 'hours' }, { header: 'Shifts without check-out', type: 'number' }],
      rows: (d.hoursByEmployee ?? []).map((e: any) => [e.name, e.days, hours(e.totalMinutes), hours(e.overtimeMinutes), e.incomplete]),
    },
    {
      title: 'Workspaces',
      newPage: false,
      columns: [{ header: 'Workspace' }, { header: 'Workers', type: 'number' }, { header: 'Assigned today', type: 'number' }, { header: 'Present now', type: 'number' }, { header: 'Absent today', type: 'number' }, { header: 'Shifts expected', type: 'number' }, { header: 'Shifts attended', type: 'number' }, { header: 'Late', type: 'number' }, { header: 'Attendance rate', type: 'percent' }, { header: 'Total hours', type: 'hours' }, { header: 'Overtime hours', type: 'hours' }, { header: 'Status' }],
      rows: (d.byWorkspace ?? []).map((w: any) => [w.name, w.homeWorkers, w.assignedToday, w.presentNow, w.absentToday, w.expected, w.present, w.late, pct(w.completionRate), hours(w.totalMinutes), hours(w.overtimeMinutes), w.status]),
    },
  ];
  if (d.supervisors)
    more.push({
      title: 'Supervisors',
      newPage: false,
      columns: [{ header: 'Supervisor' }, { header: 'Team', type: 'number' }, { header: 'Workers at their sites', type: 'number' }, { header: 'Workspaces', type: 'number' }, { header: 'Checked in now', type: 'number' }, { header: 'Attendance rate', type: 'percent' }, { header: 'Total hours', type: 'hours' }, { header: 'Overtime hours', type: 'hours' }],
      rows: d.supervisors.map((s: any) => [s.name, s.reports, s.workers, s.workspaces, s.checkedIn, pct(s.completionRate), hours(s.totalMinutes), hours(s.overtimeMinutes)]),
    });
  await sendReportFile(ctx, {
    base: 'dashboard',
    format,
    query: period,
    filename: `dashboard_${d.from}_${d.to}`,
    title: 'Dashboard summary',
    headers: ['Metric', 'Value', 'Unit'],
    rows: metrics,
    types: { Value: 'number' },
    extraLines: d.limited ? [`Limited to the last days the dashboard covers (asked from ${d.requestedFrom}).`] : [],
    more,
  });
}
