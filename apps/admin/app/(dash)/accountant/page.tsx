'use client';
/**
 * The accountant's home (the owner can open it from Insights): this month's payroll, the last months,
 * gaps in pay details, recent adjustments and the month's files, the payroll approval requests
 * (accountant/approval-requests.tsx) and the advance and loan requests (accountant/loan-requests.tsx).
 */
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import { downloadsBlocked, workflowOf } from '@/lib/payroll-approval';
import { EmptyState, PageHeader } from '@/components/ui';
import { MonthStatus } from '@/components/accountant/month-status';
import { PastMonths } from '@/components/accountant/past-months';
import { MissingDetails } from '@/components/accountant/missing-details';
import { RecentAdjustments } from '@/components/accountant/recent-adjustments';
import { QuickLinks } from '@/components/accountant/quick-links';
import { ReportLinks } from '@/components/accountant/report-links';
import { PayrollApprovalRequests } from '@/components/accountant/approval-requests';
import { AdvanceLoanRequests } from '@/components/accountant/loan-requests';

export default function AccountantDashboardPage() {
  const { me, query } = useMe();
  if (query.isPending) return null;
  if (!me?.features?.payroll) {
    return (
      <>
        <PageHeader title="Accountant dashboard" />
        <EmptyState title="Payroll is not part of this release">This dashboard appears when payroll is switched on for the company.</EmptyState>
      </>
    );
  }
  return <Dashboard name={me.user.fullName} />;
}

function Dashboard({ name }: { name: string }) {
  const month = todayISO().slice(0, 7);
  // Shares the cache with MonthStatus: whether this month's files are still drafts.
  const data = useQuery({ queryKey: ['payroll', month], queryFn: () => get<any>(`/payroll/${month}`) });
  const blocked = data.data ? downloadsBlocked(workflowOf(data.data)) : 'Loading…';
  return (
    <>
      <PageHeader title="Accountant dashboard" description={`Payroll at a glance for ${name.split(' ')[0]}: this month, the last months and what still needs details.`} />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          <MonthStatus month={month} />
          <MissingDetails />
          <RecentAdjustments month={month} />
        </div>
        <div className="min-w-0 space-y-5">
          <QuickLinks month={month} blocked={blocked} />
          <ReportLinks month={month} />
          <PastMonths month={month} />
          <PayrollApprovalRequests />
          <AdvanceLoanRequests />
        </div>
      </div>
    </>
  );
}
