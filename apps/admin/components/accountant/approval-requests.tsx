'use client';
/** The accountant's view of the approval workflow: the last months, their state and what the owner said. */
import Link from 'next/link';
import { fmtDate } from '@/lib/format';
import { monthLabel } from '@/lib/payroll';
import { stateLabel, stateTone, type Workflow } from '@/lib/payroll-approval';
import { payrollHref, usePayrollApprovals } from '../payroll-approvals';
import { Badge, Card, EmptyState, ErrorState, LoadingRows } from '../ui';

/** One short line on where the month stands. */
function detail(w: Workflow, ended: boolean): string {
  const day = (iso?: string | null) => (iso ? fmtDate(iso.slice(0, 10)) : '');
  switch (w.state) {
    case 'PENDING_APPROVAL':
      return `Sent ${day(w.request?.at)}${w.request?.by ? ` by ${w.request.by.fullName}` : ''}`;
    case 'REJECTED':
      return `Sent back${w.decision?.by ? ` by ${w.decision.by.fullName}` : ''}${w.decision?.reason ? `: “${w.decision.reason}”` : ''}`;
    case 'APPROVED':
      return `Approved ${day(w.decision?.at)}: process it to publish payslips`;
    case 'PROCESSED':
      return `Payslips published ${day(w.processed?.at)}`;
    case 'PAID':
      return `Paid ${day(w.paid?.at)}`;
    default:
      return ended ? 'Ready to send for approval' : 'Month in progress';
  }
}

export function PayrollApprovalRequests() {
  const { query, items } = usePayrollApprovals('ALL', 6);
  return (
    <Card title="Payroll approval requests" description="Send a month to the owner from the payroll page; follow the answer here." padded={false}>
      {query.error ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : query.isLoading ? (
        <LoadingRows rows={4} label="Loading payroll months…" />
      ) : items.length === 0 ? (
        <EmptyState title="No months yet" />
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((i) => {
            const w = i.workflow;
            return (
              <li key={i.month}>
                <Link href={payrollHref(i.month)} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm hover:bg-gray-50 focus-visible:bg-gray-50">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-gray-900">{monthLabel(i.month)}</span>
                    <span className={w.state === 'REJECTED' ? 'block break-words text-xs text-red-700' : 'block truncate text-xs text-gray-500'}>{detail(w, i.monthEnded)}</span>
                  </span>
                  <Badge tone={stateTone(w.state)}>{stateLabel(w.state)}</Badge>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
