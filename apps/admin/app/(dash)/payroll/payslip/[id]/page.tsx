'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FileDown, Loader2, Printer } from 'lucide-react';
import { get, qs } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { useMe } from '@/lib/me';
import { fyOf } from '@/lib/financial-year';
import { downloadProblem, payslipYtd } from '@/lib/payroll-reports';
import { Button, EmptyState, PageHeader, QueryState } from '@/components/ui';
import { PayslipView } from '@/components/payslip-view';
import { useDownload } from '@/components/export-menu';
import { exportUrl } from '@/lib/download';

export default function PayslipPage() {
  const { id } = useParams<{ id: string }>();
  const { me, query } = useMe();
  const enabled = !!me?.features?.payroll;
  // While payroll is off the payslip is not even requested (the API refuses it too): same notice as /payroll.
  const slip = useQuery({ queryKey: ['payslip', id], queryFn: () => get(`/payroll/payslips/${id}`), enabled });
  const p = slip.data as any;
  const employeeId: string | undefined = p?.data?.employee?.id;
  const month: string | undefined = p?.month;
  // What the payslip JSON may not carry but the PDF prints: workplace and joining date (employee record),
  // the Aadhaar last 4 (pay identity) and the year to date (YTD statement up to this month). Each is optional:
  // a failed lookup only leaves its field out.
  const employee = useQuery({ queryKey: ['employees', employeeId], queryFn: () => get<any>(`/employees/${employeeId}`), enabled: !!employeeId });
  const identity = useQuery({ queryKey: ['pay-identity', employeeId], queryFn: () => get<any>(`/employees/${employeeId}/pay-identity`), enabled: !!employeeId && !p?.payslipDetails?.employee?.aadhaarLast4, retry: false });
  const statement = useQuery({
    queryKey: ['payroll-reports', 'ytd', month && fyOf(month), employeeId],
    queryFn: () => get<any>(`/payroll/reports/ytd${qs({ fy: fyOf(month!), employeeId })}`),
    enabled: !!employeeId && !!month && !p?.ytd,
    retry: false,
  });
  const pdf = useDownload();
  if (query.isPending) return null;
  if (!enabled) {
    return (
      <>
        <PageHeader title="Payslip" />
        <EmptyState title="Payroll is not part of this release">Attendance, working hours and overtime are in Reports. Payroll records already saved are kept.</EmptyState>
      </>
    );
  }
  const extras = {
    workplaceName: employee.data?.workplace_name ?? null,
    joinedOn: employee.data?.joined_on ?? null,
    aadhaarLast4: identity.data?.aadhaarLast4 ?? null,
    ytd: month ? payslipYtd(month, p?.ytd, statement.data) : null,
  };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href="/payroll" className="mr-auto inline-flex items-center gap-1 text-sm text-primary-700 hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Payroll
        </Link>
        <Button
          variant="primary"
          disabled={!p || !!pdf.busy}
          aria-busy={!!pdf.busy || undefined}
          onClick={() => void pdf.run({ url: exportUrl(`/payroll/payslips/${id}`, {}, 'pdf'), name: `payslip_${p?.data?.employee?.employeeCode ?? id}_${p?.month ?? ''}.pdf`, what: 'Payslip (PDF)', format: 'pdf', explain: downloadProblem })}
        >
          {pdf.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileDown className="h-4 w-4" aria-hidden />} {pdf.busy ? 'Preparing…' : 'Download PDF'}
        </Button>
        <Button onClick={() => window.print()}>
          <Printer className="h-4 w-4" aria-hidden /> Print
        </Button>
      </div>
      <span className="sr-only" role="status" aria-live="polite">{pdf.busy ? 'Preparing the payslip PDF…' : ''}</span>
      {pdf.dialog}
      <QueryState query={slip}>{(p: any) => <PayslipView extras={extras} slip={{ ...p.data, month: p.month ?? p.data?.month, lines: p.lines, basis: p.basis ?? null, payslipDetails: p.payslipDetails, companyName: p.company_name, status: p.run_status, approvedAt: fmtDate(p.approved_at?.slice(0, 10)), paidAt: p.paid_at ? fmtDate(p.paid_at.slice(0, 10)) : null }} />}</QueryState>
    </>
  );
}
