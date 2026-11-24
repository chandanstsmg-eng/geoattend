'use client';
/**
 * A repayment schedule: opening balance, principal, interest, EMI and closing balance per month, with
 * totals. With `status`, each row also says paid / part paid / upcoming / skipped and what was collected.
 * Scrolls sideways on narrow screens rather than stacking (a schedule is read down its columns).
 */
import { useQuery } from '@tanstack/react-query';
import { post } from '@/lib/api';
import { useDebounced } from '@/lib/use-debounced';
import { monthLabel, ROW_STATUS_LABEL, ROW_STATUS_TONE, rupees, scheduleTotals, type EmiPreview, type ScheduleRow } from '@/lib/loans';
import { Badge, cx, InlineError, Spinner } from '../ui';

export function EmiTable({ rows, status = false, caption }: { rows: ScheduleRow[]; status?: boolean; caption: string }) {
  const t = scheduleTotals(rows);
  const num = 'px-3 py-2 text-right tabular whitespace-nowrap';
  return (
    <div className="relative max-h-[28rem] overflow-auto rounded-md border border-gray-200" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full min-w-[560px] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-gray-50 text-xs font-semibold text-gray-500">
          <tr>
            <th scope="col" className="px-3 py-2 text-left">#</th>
            <th scope="col" className="px-3 py-2 text-left">Month</th>
            {status && <th scope="col" className="px-3 py-2 text-left">Status</th>}
            <th scope="col" className="px-3 py-2 text-right">Opening</th>
            <th scope="col" className="px-3 py-2 text-right">Principal</th>
            <th scope="col" className="px-3 py-2 text-right">Interest</th>
            <th scope="col" className="px-3 py-2 text-right">EMI</th>
            {status && <th scope="col" className="px-3 py-2 text-right">Collected</th>}
            <th scope="col" className="px-3 py-2 text-right">Closing</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.month}-${r.instalmentNo}`} className={cx('border-t border-gray-100', r.status === 'SKIPPED' && 'text-gray-500')}>
              <td className="px-3 py-2 tabular">{r.status === 'SKIPPED' ? '—' : r.instalmentNo}</td>
              <td className="px-3 py-2 whitespace-nowrap">{monthLabel(r.month)}</td>
              {status && (
                <td className="px-3 py-2">
                  <Badge dot tone={ROW_STATUS_TONE[r.status]}>{ROW_STATUS_LABEL[r.status]}</Badge>
                  {r.deferred > 0 && <span className="ml-1 text-xs text-amber-800">{rupees(r.deferred)} deferred</span>}
                </td>
              )}
              <td className={num}>{rupees(r.openingBalance)}</td>
              <td className={num}>{rupees(r.principal)}</td>
              <td className={num}>{rupees(r.interest)}</td>
              <td className={cx(num, 'font-medium')}>{rupees(r.emi)}</td>
              {status && <td className={num}>{r.paid == null ? '—' : rupees(r.paid)}</td>}
              <td className={num}>{rupees(r.closingBalance)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 border-gray-200 font-semibold">
          <tr>
            <th scope="row" colSpan={status ? 4 : 3} className="px-3 py-2 text-left">Total</th>
            <td className={num}>{rupees(t.principal)}</td>
            <td className={num}>{rupees(t.interest)}</td>
            <td className={num}>{rupees(t.emi)}</td>
            {status && <td className={num}>{rupees(t.paid)}</td>}
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Asks the API for the schedule of the given terms (nothing is saved); waits for a pause in typing. */
export function useEmiPreview(input: { amount: number; annualRate: number; instalments: number; firstMonth?: string } | null) {
  const settled = useDebounced(input, 350);
  return useQuery({
    queryKey: ['loans', 'emi-preview', settled],
    queryFn: () => post<EmiPreview>('/loans/emi-preview', settled),
    enabled: !!settled,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
}

/** The preview's summary line and table, or why there is none yet. */
export function EmiPreviewBlock({ input, note }: { input: Parameters<typeof useEmiPreview>[0]; note?: string }) {
  const q = useEmiPreview(input);
  if (!input) return <p className="text-sm text-gray-500">Enter the amount and instalments to see the schedule.</p>;
  if (q.error) return <InlineError error={q.error} />;
  if (!q.data) return <Spinner label="Working out the schedule…" />;
  const p = q.data;
  return (
    <div className="space-y-2" aria-live="polite">
      <p className="text-sm text-gray-700">
        EMI <strong className="tabular">{rupees(p.emi)}</strong> × {p.instalments} · interest <span className="tabular">{rupees(p.totalInterest)}</span> ({p.annualRate}% a year) · total <span className="tabular">{rupees(p.totalPayable)}</span>
      </p>
      {note && <p className="text-xs text-gray-500">{note}</p>}
      <EmiTable rows={p.schedule} caption="Repayment schedule preview" />
    </div>
  );
}
