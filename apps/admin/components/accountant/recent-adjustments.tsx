'use client';
/** Adjustments of this month and the last (bonuses, allowances, advances, deductions, reimbursements). */
import { useQueries } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { adjustmentAddsToPay, adjustmentLabel, isCarry, monthLabel, prevMonth, type Adjustment } from '@/lib/payroll';
import { Card, EmptyState, LinkButton, LoadingRows } from '../ui';
import { inr } from '../pay-form';

export function RecentAdjustments({ month, limit = 8 }: { month: string; limit?: number }) {
  const months = [month, prevMonth(month)];
  const data = useQueries({ queries: months.map((m) => ({ queryKey: ['payroll', m], queryFn: () => get<any>(`/payroll/${m}`) })) });
  const items = data.flatMap((d, i) =>
    (d.data?.rows ?? []).flatMap((r: any) =>
      ((r.adjustments ?? []) as Array<Adjustment & { created_at?: string }>)
        .filter((a) => !isCarry(a))
        .map((a) => ({ ...a, month: months[i]!, name: (r.employee?.fullName as string) ?? '—' })),
    ),
  );
  // Newest first where the API says when; otherwise this month before last month.
  items.sort((a, b) => (b.created_at ?? b.month).localeCompare(a.created_at ?? a.month));
  return (
    <Card title="Recent adjustments" description="This month and last, including reimbursements." padded={false} actions={<LinkButton size="sm" href="/payroll">Payroll</LinkButton>}>
      {data.some((d) => d.isLoading) ? (
        <LoadingRows rows={4} label="Loading adjustments…" />
      ) : items.length === 0 ? (
        <EmptyState title="No adjustments yet">Add bonuses, advances or reimbursements on the payroll page (Adjust).</EmptyState>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.slice(0, limit).map((a, i) => {
            const plus = adjustmentAddsToPay(a.kind);
            return (
              <li key={a.id ?? i} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-gray-900">{a.name}</span>
                  <span className="block truncate text-xs text-gray-500">{adjustmentLabel(a.kind)}{a.note ? ` · ${a.note}` : ''} · {monthLabel(a.month)}</span>
                </span>
                <span className={plus ? 'tabular text-gray-900' : 'tabular text-red-700'}>
                  <span className="sr-only">{plus ? 'added' : 'deducted'} </span>
                  <span aria-hidden>{plus ? '+' : '−'}</span>{inr(a.amount)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
