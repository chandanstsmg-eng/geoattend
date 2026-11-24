'use client';
/**
 * Payroll months and their approval state (GET /payroll/approvals): the owner's inbox on Approvals and the
 * Overview, and the accountant's list on their dashboard (components/accountant/approval-requests.tsx).
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Wallet } from 'lucide-react';
import { get, qs } from '@/lib/api';
import { ago, fmtDateTime } from '@/lib/format';
import { useMe } from '@/lib/me';
import { monthLabel } from '@/lib/payroll';
import { workflowOf, type Workflow } from '@/lib/payroll-approval';
import { Badge, Card, LinkButton } from './ui';
import { inr } from './pay-form';

export interface ApprovalItem { month: string; monthEnded: boolean; workflow: Workflow; run: null | { id: string; status: string; totalNet: number; employees: number } }

/** The payroll page opened on a month. */
export const payrollHref = (month: string) => `/payroll${qs({ month })}`;

/**
 * The months (newest first). Only owners and accountants may ask, and only with payroll on; for anyone else
 * the query stays off and the list is empty.
 */
export function usePayrollApprovals(status: 'ALL' | 'PENDING' = 'ALL', months = 12) {
  const { me, canSeePay } = useMe();
  const on = !!me?.features?.payroll && canSeePay;
  const q = useQuery({
    queryKey: ['payroll-approvals', status, months],
    queryFn: () => get<{ items: any[]; pendingCount: number; accountantRequired: boolean }>(`/payroll/approvals${qs({ status, months })}`),
    enabled: on,
    refetchInterval: 120_000,
  });
  const items: ApprovalItem[] = (q.data?.items ?? []).map((i) => ({ ...i, workflow: workflowOf(i) }));
  return { on, query: q, items, pendingCount: q.data?.pendingCount ?? 0 };
}

/** One waiting request: who sent it, when, the note and the totals. */
function PendingRow({ item }: { item: ApprovalItem }) {
  const r = item.workflow.request;
  const s = r?.snapshot;
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
      <span className="mt-0.5 hidden h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gray-100 text-gray-600 sm:flex"><Wallet className="h-4 w-4" aria-hidden /></span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-gray-900">Payroll · {monthLabel(item.month)}</span>
          {r && <span className="text-xs text-gray-500">sent by {r.by?.fullName ?? 'someone'} · {ago(r.at)}</span>}
        </p>
        {s && <p className="mt-0.5 tabular text-gray-700">{s.employees} employee{s.employees === 1 ? '' : 's'} · gross {inr(s.gross)} · net pay <strong>{inr(s.net)}</strong></p>}
        {r?.note && <p className="mt-0.5 break-words text-gray-700">“{r.note}”</p>}
      </div>
      <div className="flex shrink-0">
        <LinkButton size="sm" variant="primary" href={payrollHref(item.month)} aria-label={`Review payroll for ${monthLabel(item.month)}`}>Review and approve</LinkButton>
      </div>
    </li>
  );
}

/** Approvals page: payroll months waiting for the owner. Nothing when none is waiting (or for non-owners). */
export function PayrollInbox() {
  const { isOwner } = useMe();
  const { items } = usePayrollApprovals('PENDING');
  if (!isOwner || items.length === 0) return null;
  return (
    <Card title={<>Payroll <Badge tone="amber">{items.length}</Badge></>} description="Months sent to you for approval. Check the totals on the payroll page, then approve or send back with a reason." padded={false}>
      <ul className="divide-y divide-gray-100">{items.map((i) => <PendingRow key={i.month} item={i} />)}</ul>
    </Card>
  );
}

/** Owner overview: a single line per waiting month, linking to the payroll page. */
export function PayrollWaitingBanner({ className }: { className?: string }) {
  const { isOwner } = useMe();
  const { items } = usePayrollApprovals('PENDING');
  if (!isOwner || items.length === 0) return null;
  return (
    <section aria-label="Payroll waiting for your approval" className={className}>
      <ul className="space-y-2">
        {items.map((i) => {
          const r = i.workflow.request;
          return (
            <li key={i.month} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Wallet className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <strong>Payroll for {monthLabel(i.month)}</strong> is waiting for your approval
                {r ? ` · sent by ${r.by?.fullName ?? 'someone'} ${fmtDateTime(r.at)}` : ''}
                {r?.snapshot ? ` · net pay ${inr(r.snapshot.net)}` : ''}
              </span>
              <Link href={payrollHref(i.month)} className="inline-flex items-center gap-1 font-medium text-amber-900 underline-offset-2 hover:underline">
                Review <span className="sr-only">payroll for {monthLabel(i.month)}</span><ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
