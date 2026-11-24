'use client';
/** The last few months: approved, paid or still open, with the approved net total. */
import { useQueries } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { monthLabel, monthsBefore, STATUS } from '@/lib/payroll';
import { Badge, Card, LoadingRows } from '../ui';
import { inr } from '../pay-form';

export function PastMonths({ month, count = 4 }: { month: string; count?: number }) {
  const months = monthsBefore(month, count);
  // Revisions only (cheap, no pay is recalculated): the current one is the run not superseded.
  const history = useQueries({ queries: months.map((m) => ({ queryKey: ['payroll', m, 'history'], queryFn: () => get<any[]>(`/payroll/${m}/history`) })) });
  return (
    <Card title="Last months" padded={false}>
      {history.some((h) => h.isLoading) ? (
        <LoadingRows rows={count} label="Loading the last months…" />
      ) : (
        <ul className="divide-y divide-gray-100">
          {months.map((m, i) => {
            const h = history[i]!;
            const run = h.data?.find((r) => !r.superseded_at);
            // Approved and processed (payslips published) but not yet paid.
            const s = run ? (run.status === 'APPROVED' && run.processed_at ? { label: 'Processed', tone: 'blue' as const } : (STATUS[run.status as keyof typeof STATUS] ?? STATUS.DRAFT)) : null;
            return (
              <li key={m} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <span className="min-w-32 flex-1 font-medium text-gray-900">{monthLabel(m)}</span>
                {h.error ? (
                  <span className="text-xs text-red-700">Could not load</span>
                ) : run && s ? (
                  <>
                    <span className="tabular text-gray-700">{inr(run.total_net)} · {run.employees} payslips</span>
                    <Badge tone={s.tone} title={run.status === 'PAID' ? `Paid ${fmtDate(run.paid_at?.slice(0, 10))}` : `Approved ${fmtDate(run.approved_at?.slice(0, 10))}`}>{s.label}</Badge>
                  </>
                ) : (
                  <Badge tone="amber">Not approved</Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
