'use client';
/**
 * Payroll reports (owner and accountant): a card per report with its filters and a download button for
 * each format the API offers (API-CONTRACT-REP.md). Reports are made from approved and paid months only.
 * Deep links (`?report=pf&fy=2026-27&employeeId=…`) open with the filters filled in; see
 * lib/payroll-reports.ts › reportsHref.
 */
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { get } from '@/lib/api';
import { todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import { monthLabel, prevMonth } from '@/lib/payroll';
import { defaultReimbursementPeriod, fyLabel, fyMonths, fyOf, fyOptions, isFy, shortMonth } from '@/lib/financial-year';
import { bulkPayslipsUrl, isReportKey, itUrl, pfUrl, reimbursementsUrl, reportFileName, REPORTS, ytdUrl, type ReportKey } from '@/lib/payroll-reports';
import { Badge, Callout, Card, cx, EmptyState, Field, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { useEmployees } from '@/components/filters';
import { ReportFileButtons, type ReportFile } from '@/components/report-file-buttons';
import type { ExportFormat } from '@/lib/download';

export default function PayrollReportsPage() {
  const { me, query } = useMe();
  if (query.isPending) return null;
  if (!me?.features?.payroll) {
    return (
      <>
        <PageHeader title="Payroll reports" />
        <EmptyState title="Payroll is not part of this release">Payroll reports appear here when payroll is switched on for the company.</EmptyState>
      </>
    );
  }
  return (
    <Suspense fallback={<Spinner />}>
      <Reports />
    </Suspense>
  );
}

const EXT: Record<ExportFormat, string> = { pdf: 'pdf', xlsx: 'xlsx', csv: 'csv' };

function Reports() {
  const params = useSearchParams();
  const thisMonth = todayISO().slice(0, 7);
  const currentFy = fyOf(todayISO());
  const linked = isReportKey(params.get('report')) ? (params.get('report') as ReportKey) : null;
  const linkedFy = isFy(params.get('fy')) ? params.get('fy')! : currentFy;
  const linkedEmployee = params.get('employeeId') ?? '';
  const linkedMonth = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : prevMonth(thisMonth);
  const fys = fyOptions(currentFy, 6).includes(linkedFy) ? fyOptions(currentFy, 6) : [linkedFy, ...fyOptions(currentFy, 6)];

  // A deep link scrolls to its card once the page has laid out.
  useEffect(() => {
    if (linked) document.getElementById(`report-${linked}`)?.scrollIntoView({ block: 'start' });
  }, [linked]);

  return (
    <>
      <Link href="/payroll" className="mb-3 inline-flex items-center gap-1 text-sm text-primary-700 hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Payroll
      </Link>
      <PageHeader title="Payroll reports" description="Payslips and statements for a month, a period or a financial year (April to March). Every report is made from approved and paid months only; drafts never appear." />
      <Callout tone="info" className="mb-5">PF and IT statements are for information. They are not an ECR, challan or Form 16, and iamin365 files no returns.</Callout>
      {/* A new deep link while on the page starts the cards again from its filters. */}
      <div key={params.toString()} className="grid gap-5 lg:grid-cols-2">
        <PayslipsCard initialMonth={linkedMonth} initialEmployee={linked === 'payslips' ? linkedEmployee : ''} highlight={linked === 'payslips'} />
        <FyReportCard report="ytd" fys={fys} initialFy={linkedFy} initialEmployee={linked === 'ytd' ? linkedEmployee : ''} highlight={linked === 'ytd'} url={ytdUrl} thisMonth={thisMonth} initialMonth={linked === 'ytd' && params.get('month') && fyMonths(linkedFy).includes(params.get('month')!) ? params.get('month')! : ''} />
        <ReimbursementsCard initialEmployee={linked === 'reimbursements' ? linkedEmployee : ''} highlight={linked === 'reimbursements'} thisMonth={thisMonth} />
        <FyReportCard report="pf" fys={fys} initialFy={linkedFy} initialEmployee={linked === 'pf' ? linkedEmployee : ''} highlight={linked === 'pf'} url={pfUrl} />
        <FyReportCard report="it" fys={fys} initialFy={linkedFy} initialEmployee={linked === 'it' ? linkedEmployee : ''} highlight={linked === 'it'} url={itUrl} />
      </div>
    </>
  );
}

function ReportCard({ report, highlight, children, badge }: { report: ReportKey; highlight: boolean; children: ReactNode; badge?: ReactNode }) {
  const r = REPORTS[report];
  return (
    <div id={`report-${report}`} className={cx('min-w-0 scroll-mt-20 rounded-lg', highlight && 'ring-2 ring-primary-500 ring-offset-2')}>
      <Card title={r.title} description={r.description} actions={badge} className="h-full">
        <div className="space-y-4">{children}</div>
      </Card>
    </div>
  );
}

/** "All employees" or one employee (active and former: a statement may cover someone who has left). */
function EmployeePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const emps = useEmployees();
  return (
    <Field label="Employee">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All employees</option>
        {emps.data?.map((e) => (
          <option key={e.id} value={e.id}>
            {e.full_name} ({e.employee_code}){e.is_active === false ? ' · left' : ''}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function useEmployeeCode(id: string) {
  const emps = useEmployees();
  return id ? (emps.data?.find((e) => e.id === id)?.employee_code ?? null) : null;
}

function useEmployeeName(id: string) {
  const emps = useEmployees();
  return id ? (emps.data?.find((e) => e.id === id)?.full_name ?? 'one employee') : 'all employees';
}

function FyPicker({ fys, value, onChange }: { fys: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Financial year" hint={`Apr ${value.slice(0, 4)} – Mar ${Number(value.slice(0, 4)) + 1}`}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {fys.map((f) => (
          <option key={f} value={f}>{fyLabel(f, true)}</option>
        ))}
      </Select>
    </Field>
  );
}

/**
 * YTD only: "Whole year" or a month of the chosen FY, which ends the statement there (April to that month).
 * In the current FY only the months up to this one are offered: later months have no payroll yet.
 */
function MonthInFyPicker({ fy, thisMonth, value, onChange }: { fy: string; thisMonth: string; value: string; onChange: (v: string) => void }) {
  const months = fyMonths(fy).filter((m) => m <= thisMonth);
  return (
    <Field label="Month" hint={value ? `${shortMonth(fyMonths(fy)[0]!)} – ${shortMonth(value)}` : 'Whole financial year'}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Whole year</option>
        {months.map((m) => (
          <option key={m} value={m}>{`Up to ${shortMonth(m)}`}</option>
        ))}
      </Select>
    </Field>
  );
}

function FyReportCard({ report, fys, initialFy, initialEmployee, highlight, url, thisMonth, initialMonth = '' }: { report: 'ytd' | 'pf' | 'it'; fys: string[]; initialFy: string; initialEmployee: string; highlight: boolean; url: (fy: string, employeeId: string, f: ExportFormat, month?: string) => string; thisMonth?: string; initialMonth?: string }) {
  const [fy, setFy] = useState(initialFy);
  const [month, setMonth] = useState(initialMonth);
  const [employeeId, setEmployeeId] = useState(initialEmployee);
  const code = useEmployeeCode(employeeId);
  const who = useEmployeeName(employeeId);
  const byMonth = report === 'ytd' && !!thisMonth;
  // A month belongs to one FY: choosing another year goes back to the whole year.
  const chooseFy = (v: string) => {
    setFy(v);
    setMonth('');
  };
  const period = month ? `${fy}_to_${month}` : fy;
  const files: ReportFile[] = REPORTS[report].formats.map((f) => ({ kind: f, url: url(fy, employeeId, f, month), name: `${reportFileName(report, period, code)}.${EXT[f]}` }));
  return (
    <ReportCard report={report} highlight={highlight}>
      <div className="grid gap-3 sm:grid-cols-2">
        <FyPicker fys={fys} value={fy} onChange={chooseFy} />
        {byMonth ? <MonthInFyPicker fy={fy} thisMonth={thisMonth!} value={month} onChange={setMonth} /> : <EmployeePicker value={employeeId} onChange={setEmployeeId} />}
        {byMonth && (
          <div className="sm:col-span-2">
            <EmployeePicker value={employeeId} onChange={setEmployeeId} />
          </div>
        )}
      </div>
      <ReportFileButtons what={`${REPORTS[report].title}, ${who}, ${fyLabel(fy, true)}${month ? `, up to ${shortMonth(month)}` : ''}`} files={files} primary="pdf" />
    </ReportCard>
  );
}

function ReimbursementsCard({ initialEmployee, highlight, thisMonth }: { initialEmployee: string; highlight: boolean; thisMonth: string }) {
  const [period, setPeriod] = useState(() => defaultReimbursementPeriod(thisMonth));
  const [employeeId, setEmployeeId] = useState(initialEmployee);
  const code = useEmployeeCode(employeeId);
  const who = useEmployeeName(employeeId);
  const { from, to } = period;
  const months = from && to ? (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1 : 0;
  const error = !from || !to ? 'Choose both months.' : months < 1 ? 'The end month is before the start month.' : months > 36 ? 'Choose at most 36 months.' : undefined;
  const files: ReportFile[] = REPORTS.reimbursements.formats.map((f) => ({ kind: f, url: reimbursementsUrl(from, to, employeeId, f), name: `${reportFileName('reimbursements', `${from}_${to}`, code)}.${EXT[f]}` }));
  return (
    <ReportCard report="reimbursements" highlight={highlight}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From month">
          <Input type="month" value={from} max={to || undefined} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} />
        </Field>
        <Field label="To month" error={error}>
          <Input type="month" value={to} min={from || undefined} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} />
        </Field>
        <div className="sm:col-span-2">
          <EmployeePicker value={employeeId} onChange={setEmployeeId} />
        </div>
      </div>
      <ReportFileButtons what={`Reimbursement report, ${who}, ${from} to ${to}`} files={files} primary="pdf" disabled={!!error} />
    </ReportCard>
  );
}

function PayslipsCard({ initialMonth, initialEmployee, highlight }: { initialMonth: string; initialEmployee: string; highlight: boolean }) {
  const [month, setMonth] = useState(initialMonth);
  const [employeeId, setEmployeeId] = useState(initialEmployee);
  const code = useEmployeeCode(employeeId);
  const who = useEmployeeName(employeeId);
  const valid = /^\d{4}-\d{2}$/.test(month);
  // Shares the cache with the payroll page: whether the month has an approved run.
  const data = useQuery({ queryKey: ['payroll', month], queryFn: () => get<any>(`/payroll/${month}`), enabled: valid });
  const run = data.data?.run;
  const badge = !valid || data.isLoading ? null : run ? <Badge tone={run.status === 'PAID' ? 'green' : 'navy'}>{run.status === 'PAID' ? 'Paid' : 'Approved'}</Badge> : data.data ? <Badge tone="gray">Not approved</Badge> : null;
  const ids = employeeId ? [employeeId] : [];
  const files: ReportFile[] = [
    { kind: 'pdf', label: 'One PDF', url: bulkPayslipsUrl(month, 'pdf', ids), name: `${reportFileName('payslips', month, code)}.pdf` },
    ...(employeeId ? [] : [{ kind: 'zip' as const, label: 'ZIP, a PDF each', url: bulkPayslipsUrl(month, 'zip'), name: `${reportFileName('payslips', month)}.zip` }]),
  ];
  return (
    <ReportCard report="payslips" highlight={highlight} badge={badge}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Month" hint={valid ? monthLabel(month) : undefined}>
          <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        <EmployeePicker value={employeeId} onChange={setEmployeeId} />
      </div>
      {data.data && !run && <p className="text-sm text-amber-800">{monthLabel(month)} is not approved yet. Payslips exist once the owner approves the month.</p>}
      <ReportFileButtons what={`Payslips, ${who}, ${valid ? monthLabel(month) : 'no month'}`} files={files} primary="pdf" disabled={!valid || (!!data.data && !run)} />
    </ReportCard>
  );
}
