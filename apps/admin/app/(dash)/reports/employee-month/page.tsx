'use client';
/**
 * One employee's month, day by day: what was rostered, what happened, the times and hours, and the
 * month's totals (the same totals as their row of the Monthly summary). Exports the statement as
 * PDF, Excel or CSV, or every employee's statement in one file. Supervisors see their own team only;
 * the API enforces it and the employee list is already narrowed to it.
 */
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FileSpreadsheet, FileText, UserRound } from 'lucide-react';
import { get, qs } from '@/lib/api';
import { exportUrl } from '@/lib/download';
import { fmtDate, todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useIncludeSimulated } from '@/lib/sim-pref';
import { hm, isMonth, monthLabel, shiftMonth, statusMeta, type Statement, type StatementDay } from '@/lib/employee-month';
import { Badge, Button, Callout, Card, cx, EmptyState, Input, KeyValue, PageHeader, QueryState, Spinner, Table, Td, Th } from '@/components/ui';
import { Kpi, StatStrip } from '@/components/charts';
import { AgencySelect, EmployeeSelect, EmploymentTypeSelect, SupervisorSelect, WorkplaceSelect } from '@/components/filters';
import { employmentFilterLabel, employmentQs } from '@/lib/employment';
import { EmploymentBadge } from '@/components/state-badge';
import { ExportMenu } from '@/components/export-menu';

export default function EmployeeMonthPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <EmployeeMonth />
    </Suspense>
  );
}

function EmployeeMonth() {
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const sim = useIncludeSimulated();
  const current = todayISO().slice(0, 7);
  const [employeeId, setEmployeeId] = useState(search.get('employeeId') ?? '');
  const [month, setMonth] = useState(isMonth(search.get('month')) ? search.get('month')! : current);

  // The address follows the choice, so a statement can be bookmarked or sent to a colleague.
  useEffect(() => {
    const next = qs({ employeeId, month: month === current ? '' : month });
    if (next !== (search.toString() ? `?${search.toString()}` : '')) router.replace(`${path}${next}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, month]);

  const params = { month, includeSimulated: String(sim.include) };
  const q = useQuery({
    queryKey: ['reports', 'employee-month', employeeId, params],
    queryFn: () => get<Statement>(`/reports/employee-month/${encodeURIComponent(employeeId)}${qs(params)}`),
    enabled: !!employeeId && isMonth(month),
    placeholderData: (p, prev) => (prev?.queryKey[2] === employeeId ? p : undefined),
  });
  const code = q.data?.employee.employeeCode || 'employee';

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/reports" className="hover:underline">Reports</Link>}
        title="Employee monthly report"
        description="One employee’s month, day by day: rostered shifts, check-in and check-out, hours, leave, holidays and absences, with the month’s totals."
        actions={
          <>
            <EmployeeSelect value={employeeId} onChange={setEmployeeId} allLabel="Choose an employee…" />
            <MonthPicker value={month} onChange={setMonth} max={shiftMonth(current, 1)} />
            <ExportMenu
              variant="primary"
              label="Export"
              heading={q.data ? `${q.data.employee.fullName} · ${monthLabel(month)}` : 'Choose an employee first'}
              reports={[{ name: `statement_${code}_${month}`, url: (fmt) => exportUrl(`/reports/employee-month/${encodeURIComponent(employeeId)}`, params, fmt), disabled: !q.data }]}
            />
          </>
        }
      />

      {!employeeId ? (
        <Card>
          <EmptyState title="Choose an employee" icon={<UserRound aria-hidden />}>
            Pick an employee and a month to see their day-by-day attendance. To download every employee’s statement at once, use “All employees” below.
          </EmptyState>
        </Card>
      ) : (
        <QueryState query={q}>{(d) => <StatementView d={d} />}</QueryState>
      )}

      <BulkExport month={month} includeSimulated={String(sim.include)} />
    </>
  );
}

function MonthPicker({ value, onChange, max }: { value: string; onChange: (m: string) => void; max: string }) {
  return (
    <div className="flex items-center gap-1">
      <Button aria-label="Previous month" title="Previous month" className="px-2.5" onClick={() => onChange(shiftMonth(value, -1))}>
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <Input type="month" aria-label="Month" value={value} max={max} onChange={(e) => isMonth(e.target.value) && onChange(e.target.value)} className="w-auto min-w-0 flex-1" />
      <Button aria-label="Next month" title="Next month" className="px-2.5" disabled={value >= max} onClick={() => onChange(shiftMonth(value, 1))}>
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}

function StatementView({ d }: { d: Statement }) {
  const e = d.employee;
  const t = d.totals;
  const pending = d.days.filter((x) => x.status === 'PENDING_VERIFICATION').length;
  return (
    <div className="space-y-5">
      <Card>
        <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg font-semibold text-navy-900">{e.fullName}</h2>
          {e.employeeCode && <Badge tone="navy">{e.employeeCode}</Badge>}
          <span className="text-sm text-gray-500">{monthLabel(d.month)} · {fmtDate(d.from)} – {fmtDate(d.to)}</span>
        </div>
        <KeyValue
          items={[
            ['Designation', e.designation || '—'],
            ['Department', e.department || '—'],
            ['Employment type', <EmploymentBadge key="type" type={e.employmentType} />],
            ...(e.employmentType === 'CONTRACT' ? [['Agency', e.contractorAgency || '—'] as [string, string]] : []),
            ['Home workplace', e.workplace?.name ?? '—'],
            ['Supervisor', e.supervisor?.fullName ?? '—'],
          ]}
        />
        {d.countedUntil && d.countedUntil < d.to && (
          <p className="mt-4 text-xs text-gray-500">Counted until {fmtDate(d.countedUntil)}. Later days are shown as upcoming and are not in the totals yet.</p>
        )}
        {!d.countedUntil && <p className="mt-4 text-xs text-gray-500">This month has not started: nothing is counted yet.</p>}
      </Card>

      <StatStrip label="Month totals" count={6}>
        <Kpi label="Present" value={t.present} sub={`of ${t.scheduled} rostered day${t.scheduled === 1 ? '' : 's'}`} />
        <Kpi label="Absent" value={t.absent} tone={t.absent ? 'bad' : undefined} sub={t.attendancePercent == null ? 'no counted days' : `${t.attendancePercent}% attendance`} />
        <Kpi label="Leave" value={t.leave} sub={`${t.paidLeave} paid · ${t.unpaidLeave} unpaid`} />
        <Kpi label="Holidays · week offs" value={`${t.holidays} · ${t.weekOffs}`} />
        <Kpi label="Hours worked" value={hm(t.workedMinutes)} unit="h" sub={t.overtimeMinutes ? `${hm(t.overtimeMinutes)} h overtime` : 'no overtime'} />
        <Kpi label="Late · left early" value={`${t.lateDays} · ${t.leftEarlyDays}`} tone={t.lateDays || t.leftEarlyDays ? 'warn' : undefined} sub="days" />
      </StatStrip>

      {(t.pendingDays > 0 || pending > 0) && (
        <Callout tone="warning">
          {t.pendingDays || pending} day{(t.pendingDays || pending) === 1 ? '' : 's'} pending verification ({hm(t.pendingMinutes)} h). Pending time is not counted until it is approved in{' '}
          <Link href="/approvals" className="font-medium underline">Approvals</Link>.
        </Callout>
      )}

      <Card title="Day by day" description="Times are local to each shift’s workplace. Hours are official worked time; pending time is not counted." padded={false}>
        {d.days.length === 0 ? (
          <EmptyState title="No days in this month" />
        ) : (
          <Table minWidth={1040}>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Shift</Th>
                <Th>Status</Th>
                <Th className="text-right">In</Th>
                <Th className="text-right">Out</Th>
                <Th className="text-right">Worked</Th>
                <Th className="text-right">Overtime</Th>
                <Th className="text-right">Late</Th>
                <Th className="text-right">Left early</Th>
                <Th>Notes</Th>
              </tr>
            </thead>
            <tbody>
              {d.days.map((x) => (
                <DayRow key={x.date} x={x} />
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-gray-50 font-semibold text-gray-900 max-sm:hidden">
                <Td colSpan={5}>Month total · {t.present} present, {t.absent} absent, {t.leave} leave</Td>
                <Td className="text-right tabular">{hm(t.workedMinutes)}</Td>
                <Td className="text-right tabular">{hm(t.overtimeMinutes)}</Td>
                <Td className="text-right tabular">{t.lateDays ? `${t.lateDays} d` : '—'}</Td>
                <Td className="text-right tabular">{t.leftEarlyDays ? `${t.leftEarlyDays} d` : '—'}</Td>
                <Td>{t.pendingDays ? `${t.pendingDays} pending` : ''}</Td>
              </tr>
            </tfoot>
          </Table>
        )}
      </Card>
    </div>
  );
}

function DayRow({ x }: { x: StatementDay }) {
  const s = statusMeta(x);
  const quiet = x.status === 'WEEK_OFF' || x.status === 'UPCOMING' || x.status === 'NOT_EMPLOYED';
  return (
    <tr className={cx(quiet && 'text-gray-500', x.status === 'PENDING_VERIFICATION' && 'bg-amber-50/50')}>
      <Td className="whitespace-nowrap">
        <span className={cx('font-medium', quiet ? 'text-gray-500' : 'text-gray-900')}>{fmtDate(x.date)}</span> <span className="text-xs text-gray-500">{x.weekday}</span>
      </Td>
      <Td>
        {x.shifts.length ? (
          x.shifts.map((sh, i) => (
            <span key={i} className="block whitespace-nowrap">
              {sh.name} <span className="tabular text-xs text-gray-500">{sh.start}–{sh.end}</span>
              {sh.workplace && <span className="block text-xs text-gray-500">{sh.workplace}</span>}
            </span>
          ))
        ) : (
          <span className="text-gray-500">—</span>
        )}
      </Td>
      <Td>
        <Badge dot tone={s.tone}>{s.label}</Badge>
        {x.corrected && <span className="ml-1.5 text-xs text-gray-500">corrected</span>}
      </Td>
      <Td className="text-right tabular">{x.checkIn ?? '—'}</Td>
      <Td className="text-right tabular">{x.checkOut ?? '—'}</Td>
      <Td className="text-right tabular">
        {hm(x.workedMinutes)}
        {x.pendingMinutes > 0 && <span className="block text-xs text-amber-800">{hm(x.pendingMinutes)} pending</span>}
      </Td>
      <Td className="text-right tabular">{hm(x.overtimeMinutes)}</Td>
      <Td className={cx('text-right tabular', x.lateMinutes > 0 && 'text-amber-800')}>{x.lateMinutes ? `${x.lateMinutes} min` : '—'}</Td>
      <Td className={cx('text-right tabular', x.earlyLeaveMinutes > 0 && 'text-amber-800')}>{x.earlyLeaveMinutes ? `${x.earlyLeaveMinutes} min` : '—'}</Td>
      <Td className="max-w-64 text-xs text-gray-600">{x.notes || ''}</Td>
    </tr>
  );
}

/** Every employee's statement for the month in one file: one PDF section or one Excel sheet each. */
function BulkExport({ month, includeSimulated }: { month: string; includeSimulated: string }) {
  const { isOwner } = useMe();
  const [workplaceId, setWorkplaceId] = useState('');
  const [supervisorId, setSupervisorId] = useState('');
  const [employmentType, setEmploymentType] = useState('');
  const [agency, setAgency] = useState('');
  const params = { month, workplaceId, supervisorId: isOwner ? supervisorId : '', includeSimulated, ...employmentQs(employmentType, agency) };
  const staff = employmentFilterLabel(employmentType, agency);
  return (
    <Card
      className="mt-5"
      title="All employees"
      description={`Every ${isOwner ? '' : 'team '}employee’s statement for ${monthLabel(month)} in one file: a PDF section or an Excel sheet each (Excel adds a summary sheet). Up to 300 employees per file; narrow by workplace${isOwner ? ' or supervisor' : ''} for more.`}
    >
      <div className="grid grid-cols-1 items-center gap-2 sm:flex sm:flex-wrap">
        <WorkplaceSelect value={workplaceId} onChange={setWorkplaceId} />
        {isOwner && <SupervisorSelect value={supervisorId} onChange={setSupervisorId} />}
        <EmploymentTypeSelect value={employmentType} onChange={(v) => { setEmploymentType(v); if (v === 'IN_HOUSE') setAgency(''); }} />
        {employmentType !== 'IN_HOUSE' && <AgencySelect value={agency} onChange={setAgency} />}
        <ExportMenu
          label="All employees (PDF / Excel)"
          heading={`${monthLabel(month)}${workplaceId ? ' · selected workplace' : ''}${params.supervisorId ? ' · selected supervisor' : ''}${staff ? ` · ${staff.toLowerCase()}` : ''}`}
          reports={[{ name: `statements_${month}`, formats: ['pdf', 'xlsx'], url: (fmt) => exportUrl('/reports/employee-month/all', params, fmt) }]}
        />
        <span className="flex items-center gap-3 text-xs text-gray-500 sm:ml-2">
          <span className="inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" aria-hidden /> PDF: a new page per employee</span>
          <span className="inline-flex items-center gap-1"><FileSpreadsheet className="h-3.5 w-3.5" aria-hidden /> Excel: a sheet per employee</span>
        </span>
      </div>
    </Card>
  );
}
