'use client';
/**
 * Growth analytics (/insights/growth) as small multiples for the global range: new companies (bars), active
 * companies, people (employees and supervisors), active users. A field the API cannot reconstruct comes back
 * null and is drawn as a gap; a field null throughout gets a short "not recorded" panel with the API's note.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TrendingUp } from 'lucide-react';
import { allNull, bucketTitle, fetchGrowth, fmtCount, insightKey, noteList, type Bucket, type GrowthPoint } from '@/lib/platform-insights';
import { useRangeValue } from './hooks';
import { ChartEmpty, DataTable, Notes, Panel, PanelError, PanelSkeleton, ViewToggle } from './primitives';
import { SeriesLegend, TrendChart, type TrendSeries } from './charts/trend-chart';

type Key = keyof Omit<GrowthPoint, 'period'>;
const LABEL: Record<Key, string> = { newCompanies: 'New companies', activeCompanies: 'Active companies', employees: 'Employees', supervisors: 'Supervisors', activeUsers: 'Active users' };

const CHARTS: Array<{ id: string; title: string; hint: string; series: Array<TrendSeries & { key: Key }>; bars?: boolean; total?: 'sum' | 'last' }> = [
  { id: 'new', title: 'New companies', hint: 'Companies created in each period', series: [{ key: 'newCompanies', label: 'New companies', color: 'var(--pd-s1)' }], bars: true, total: 'sum' },
  { id: 'active', title: 'Active companies', hint: 'Not suspended, at the end of each period', series: [{ key: 'activeCompanies', label: 'Active companies', color: 'var(--pd-s1)', area: true }], total: 'last' },
  {
    id: 'people',
    title: 'Employee & supervisor growth',
    hint: 'Active accounts at the end of each period',
    series: [
      { key: 'employees', label: 'Employees', color: 'var(--pd-s1)', area: true },
      { key: 'supervisors', label: 'Supervisors', color: 'var(--pd-s2)' },
    ],
    total: 'last',
  },
  { id: 'users', title: 'Active users (adoption)', hint: 'People who signed in during each period', series: [{ key: 'activeUsers', label: 'Active users', color: 'var(--pd-s1)', area: true }], total: 'last' },
];

export default function GrowthWidget() {
  const { value: range, label: rangeLabel, query } = useRangeValue();
  const q = useQuery({ queryKey: insightKey('growth', range), queryFn: () => fetchGrowth(range), staleTime: 60_000, placeholderData: (p) => p });
  const [table, setTable] = useState(false);
  const d = q.data;
  const bucket: Bucket = d?.bucket ?? 'month';
  const keys = Object.keys(LABEL) as Key[];

  return (
    <Panel
      id="growth"
      eyebrow="Growth analytics"
      title="Companies and adoption"
      description={`${rangeLabel}${d?.bucket ? `, by ${d.bucket}` : ''}. From sign-up, deactivation and sign-in records.`}
      actions={<ViewToggle table={table} onChange={setTable} label="growth" />}
    >
      {q.isLoading && !d ? (
        <PanelSkeleton height={200} label="Loading growth" />
      ) : q.error && !d ? (
        <PanelError error={q.error} onRetry={() => q.refetch()} what="Growth" />
      ) : d ? (
        d.series.length === 0 || d.hasHistory === false ? (
          <ChartEmpty title="No growth history for this range" icon={<TrendingUp className="h-6 w-6" />}>
            Companies and people created or active in these dates will appear here. Try a longer range.
          </ChartEmpty>
        ) : table ? (
          <DataTable
            caption={`Growth by ${bucket}, ${rangeLabel}`}
            head={['Period', ...keys.map((k) => LABEL[k])]}
            rows={d.series.map((p) => [bucketTitle(p.period, bucket), ...keys.map((k) => (p[k] === null || p[k] === undefined ? 'not known' : fmtCount(p[k])))])}
          />
        ) : (
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
            {CHARTS.map((c) => (
              <Mini key={c.id} chart={c} rows={d.series} bucket={bucket} animKey={query} />
            ))}
          </div>
        )
      ) : null}
      {d && <Notes notes={noteList(d.notes)} />}
    </Panel>
  );
}

function Mini({ chart, rows, bucket, animKey }: { chart: (typeof CHARTS)[number]; rows: GrowthPoint[]; bucket: Bucket; animKey: string }) {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const avail = chart.series.filter((s) => !allNull(rows, s.key));
  const shown = avail.filter((s) => !hidden.has(s.key));
  const first = avail[0];
  let headline: string | null = null;
  if (first) {
    const vals = rows.map((r) => r[first.key]).filter((v): v is number => typeof v === 'number');
    if (vals.length) headline = fmtCount(chart.total === 'sum' ? vals.reduce((a, b) => a + b, 0) : vals[vals.length - 1]!);
  }
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-ps-ink-800">{chart.title}</h3>
          <p className="text-[11px] text-ps-muted">{chart.hint}</p>
        </div>
        {headline && (
          <p className="tabular text-right text-lg font-semibold leading-none text-ps-ink-800">
            {headline}
            <span className="block text-[10px] font-normal text-ps-muted">{chart.total === 'sum' ? 'in range' : 'latest'}</span>
          </p>
        )}
      </div>
      {avail.length === 0 ? (
        <ChartEmpty title="Not recorded historically" height={150}>
          The data to rebuild this figure over time does not exist yet; see the note below.
        </ChartEmpty>
      ) : (
        <>
          {avail.length > 1 && (
            <div className="mb-1">
              <SeriesLegend
                series={avail}
                hidden={hidden}
                onToggle={(k) =>
                  setHidden((h) => {
                    const n = new Set(h);
                    if (n.has(k)) n.delete(k);
                    else n.add(k);
                    return n;
                  })
                }
              />
            </div>
          )}
          <TrendChart rows={rows} series={shown} bucket={bucket} format={(v) => fmtCount(v)} tick={(v) => fmtCount(v)} height={170} label={`${chart.title} by ${bucket}`} animKey={animKey} bars={chart.bars} integer />
        </>
      )}
    </div>
  );
}
