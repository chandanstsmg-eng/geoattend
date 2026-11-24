'use client';
/**
 * Reports for the accountant: the payroll files of a month (salary sheet, payroll register) and its
 * payslips. Attendance analytics stay with the operations roles.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { todayISO } from '@/lib/format';
import { monthLabel, STATUS } from '@/lib/payroll';
import { exportUrl } from '@/lib/download';
import { useMe } from '@/lib/me';
import { downloadsBlocked, workflowOf } from '@/lib/payroll-approval';
import { Badge, Card, EmptyState, Field, Input, LinkButton, PageHeader, QueryState, Table, Td, Th } from './ui';
import { ExportMenu } from './export-menu';
import { inr } from './pay-form';

export function payrollFiles(month: string, approved: boolean) {
  const draft = approved ? '' : '_draft';
  return [
    { label: 'Salary sheet', name: `salary_${month}${draft}`, url: (fmt: 'csv' | 'xlsx' | 'pdf') => exportUrl(`/payroll/${month}/salary.csv`, {}, fmt), disabled: !month },
    { label: 'Payroll register', name: `payroll_register_${month}${draft}`, url: (fmt: 'csv' | 'xlsx' | 'pdf') => exportUrl(`/payroll/${month}/register`, {}, fmt), formats: ['xlsx', 'pdf'] as const, disabled: !month },
  ];
}

export function PayrollReports() {
  const { me } = useMe();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const monthData = useQuery({ queryKey: ['payroll', month], queryFn: () => get<any>(`/payroll/${month}`), enabled: !!me?.features?.payroll && !!month });
  const register = useQuery({ queryKey: ['payroll', month, 'register'], queryFn: () => get<any>(`/payroll/${month}/register`), enabled: !!me?.features?.payroll && !!month });
  if (!me?.features?.payroll) {
    return (
      <>
        <PageHeader title="Reports" />
        <EmptyState title="Payroll is not part of this release">Payroll reports appear here when payroll is switched on for the company.</EmptyState>
      </>
    );
  }
  const approved = register.data?.rows?.some((r: any) => r.payslipId) ?? false;
  // The salary sheet and register are refused until the owner approves the month (workflow.downloadsAllowed).
  const blocked = monthData.data ? downloadsBlocked(workflowOf(monthData.data)) : 'Loading…';
  return (
    <>
      <PageHeader title="Payroll reports" description="The salary sheet, payroll register and payslips of a month. The files can be downloaded once the owner approves the month." />
      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="Files for the month">
          <div className="space-y-3">
            <Field label="Month"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
            <p className="text-sm text-gray-700">{monthLabel(month || todayISO().slice(0, 7))}{approved ? '' : ' · draft, not approved'}</p>
            <ExportMenu variant="primary" className="w-full" label="Download" heading={month} reports={payrollFiles(month, approved)} blocked={blocked} />
            {blocked && <p className="text-xs text-gray-600">{blocked}</p>}
            <LinkButton href="/payroll/reports" className="w-full">YTD, PF, IT and reimbursement reports</LinkButton>
            <LinkButton href="/payroll" className="w-full">Open payroll</LinkButton>
          </div>
        </Card>
        <Card title="Payslips" className="lg:col-span-2" padded={false} description="Payslips exist once the owner approves the month.">
          <QueryState query={register} isEmpty={(d: any) => !d.rows?.length} empty={<EmptyState title="Nobody paid this month" />}>
            {(d: any) => (
              <Table>
                <thead><tr><Th>Employee</Th><Th className="text-right">Net pay</Th><Th>Status</Th><Th label="Payslip" /></tr></thead>
                <tbody>
                  {d.rows.map((r: any) => {
                    const s = STATUS[r.status as keyof typeof STATUS] ?? STATUS.DRAFT;
                    return (
                      <tr key={r.employeeId}>
                        <Td><span className="font-medium">{r.fullName}</span> <span className="text-xs text-gray-500">{r.employeeCode}</span></Td>
                        <Td className="text-right tabular">{inr(r.netPay)}</Td>
                        <Td><Badge tone={s.tone}>{s.label}</Badge></Td>
                        <Td>{r.payslipId ? <LinkButton size="sm" href={`/payroll/payslip/${r.payslipId}`}>Payslip</LinkButton> : <span className="text-xs text-gray-500">after approval</span>}</Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </QueryState>
        </Card>
      </div>
    </>
  );
}
