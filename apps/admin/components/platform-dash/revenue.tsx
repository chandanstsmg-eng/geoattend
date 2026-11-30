'use client';
/**
 * Revenue centrepiece: collected, invoiced, MRR and outstanding per bucket (/insights/revenue) for the global
 * range. All four are rupees, so they share one axis. Legend buttons toggle series; MRR or any field the API
 * cannot reconstruct comes back null and is drawn as a gap with the API's note. No history → an empty state
 * that says why.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LineChart } from 'lucide-react';
import { allNull, bucketTitle, fetchRevenue, fmtINR, fmtINRCompact, inrTick, insightKey, noteList, type RevenuePoint } from '@/lib/platform-insights';
import { fmtDate } from '@/lib/format';
import { useRangeValue } from './hooks';
import { ChartEmpty, DataTable, MoreLink, Notes, Panel, PanelError, PanelSkeleton, ViewToggle } from './primitives';
import { SeriesLegend, TrendChart, type TrendSeries } from './charts/trend-chart';

const SERIES: Array<TrendSeries & { key: keyof RevenuePoint; total: string; note: string }> = [
  { key: 'collectedPaise', label: 'Payments received', color: 'var(--pd-s1)', area: true, total: 'collectedPaise', note: 'Verified payments minus refunds in each period' },
  { key: 'invoicedPaise', label: 'Invoiced', color: 'var(--pd-s2)', total: 'invoicedPaise', note: 'Invoices issued in each period' },
  { key: 'mrrPaise', label: 'MRR', color: 'var(--pd-s3)', dashed: true, total: 'mrrPaise', note: 'Monthly recurring revenue at the end of each period' },
  { key: 'outstandingPaise', label: 'Outstanding', color: 'var(--pd-s4)', total: 'outstandingPaise', note: 'Unpaid issued invoice balance at the end of each period' },
];

export default function RevenueWidget() {
  const { value: range, label: rangeLabel, query } = useRangeValue();
  const q = useQuery({ queryKey: insightKey('revenue', range), queryFn: () => fetchRevenue(range), staleTime: 60_000, placeholderData: (p) => p });
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [table, setTable] = useState(false);
  const d = q.data;

  // Series the API could not reconstruct at all (every bucket null) are left out of the chart and the legend.
  const available = useMemo(() => (d ? SERIES.filter((s) => !allNull(d.series, s.key)) : SERIES), [d]);
  const shown = useMemo(() => available.filter((s) => !hidden.has(s.key)), [available, hidden]);
  const toggle = (k: string) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const totals = d?.totals ?? {};
  const lastMrr = d ? [...d.series].reverse().find((p) => typeof p.mrrPaise === 'number')?.mrrPaise ?? null : null;
  const lastOutstanding = d ? [...d.series].reverse().find((p) => typeof p.outstandingPaise === 'number')?.outstandingPaise ?? null : null;
  const headline: Array<{ label: string; value: number | null; color: string; hint: string }> = [
    { label: 'Received', value: num(totals.collectedPaise), color: 'var(--pd-s1)', hint: rangeLabel },
    { label: 'Invoiced', value: num(totals.invoicedPaise), color: 'var(--pd-s2)', hint: rangeLabel },
    { label: 'MRR', value: num(totals.mrrPaise) ?? lastMrr, color: 'var(--pd-s3)', hint: 'at the end of the range' },
    { label: 'Outstanding', value: num(totals.outstandingPaise) ?? lastOutstanding, color: 'var(--pd-s4)', hint: 'at the end of the range' },
  ];

  return (
    <Panel
      id="revenue"
      eyebrow="Revenue analytics"
      title="Revenue performance"
      description={`${rangeLabel}${d ? `, by ${d.bucket}` : ''}. Amounts in rupees; payments include GST where charged.`}
      actions={
        <>
          <ViewToggle table={table} onChange={setTable} label="revenue" />
          <MoreLink href="/platform/billing">Billing</MoreLink>
        </>
      }
    >
      {q.isLoading && !d ? (
        <PanelSkeleton height={280} label="Loading revenue" />
      ) : q.error && !d ? (
        <PanelError error={q.error} onRetry={() => q.refetch()} what="Revenue" />
      ) : d ? (
        <>
          <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            {headline.map((h) => (
              <div key={h.label} className="min-w-0 border-l-2 pl-3" style={{ borderColor: h.color }}>
                <dt className="text-[11px] text-ps-muted">{h.label}</dt>
                <dd className="tabular text-lg font-semibold text-ps-ink-800" title={h.value === null ? 'Not known' : fmtINR(h.value, { decimals: 'always' })}>
                  {h.value === null ? '—' : fmtINRCompact(h.value)}
                </dd>
                <dd className="truncate text-[10px] text-ps-muted">{h.hint}</dd>
              </div>
            ))}
          </dl>
          {!d.hasHistory || d.series.length === 0 ? (
            <ChartEmpty title="No revenue history yet for this range" icon={<LineChart className="h-6 w-6" />} height={260}>
              The chart fills in as payments are verified and invoices are issued. Nothing was recorded between these dates — try a longer range from the header.
            </ChartEmpty>
          ) : table ? (
            <DataTable
              caption={`Revenue by ${d.bucket}, ${rangeLabel}`}
              head={['Period', ...available.map((s) => s.label)]}
              rows={d.series.map((p) => [bucketTitle(p.period, d.bucket), ...available.map((s) => (typeof p[s.key] === 'number' ? fmtINR(p[s.key] as number) : 'not known'))])}
            />
          ) : (
            <>
              {realPoints(d.series) < 2 && (
                <p className="mb-3 rounded-lg bg-ps-blue-50 px-3 py-2 text-xs text-ps-ink-800">
                  Only {realPoints(d.series) === 1 ? 'one period has' : 'a few periods have'} billing records in this range
                  {d.historyStartsAt ? ` (records start ${fmtDate(d.historyStartsAt)})` : ''}; earlier periods are blank because nothing was recorded, not because they were zero.
                </p>
              )}
              <div className="mb-3">
                <SeriesLegend series={available} hidden={hidden} onToggle={toggle} />
              </div>
              <div className={q.isFetching ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
                <TrendChart rows={d.series} series={shown} bucket={d.bucket} format={(v) => fmtINR(v)} tick={inrTick} height={280} label={`Revenue by ${d.bucket}, ${rangeLabel}`} animKey={query} />
              </div>
            </>
          )}
          <Notes notes={noteList(d.notes)} />
        </>
      ) : null}
    </Panel>
  );
}

const realPoints = (rows: RevenuePoint[]) => rows.filter((p) => typeof p.collectedPaise === 'number' || typeof p.invoicedPaise === 'number').length;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
