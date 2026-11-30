'use client';
/**
 * Subscription health: an animated donut of the console statuses (/insights/subscriptions, the same rules as
 * the companies list), a legend whose rows highlight a segment and link to the filtered list, a health
 * summary computed from those counts, and the companies that need attention (/overview) with the grace note.
 */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, PieChart, ShieldAlert, ShieldCheck } from 'lucide-react';
import { cx } from '@/components/ui';
import { CompanyStateBadge, renewalText } from '@/components/platform-ui';
import { fetchSubscriptions, fmtCount, HEALTH_SEGMENTS, insightKey, percentages, subscriptionSummary } from '@/lib/platform-insights';
import { useOverview } from './kpis';
import { ChartEmpty, DataTable, MoreLink, Panel, PanelError, PanelSkeleton, ViewToggle } from './primitives';
import { Donut } from './charts/small';

export default function SubscriptionsWidget() {
  const q = useQuery({ queryKey: insightKey('subscriptions'), queryFn: fetchSubscriptions, staleTime: 60_000 });
  const o = useOverview();
  const [active, setActive] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const d = q.data;

  const items = useMemo(() => (d ? HEALTH_SEGMENTS.map((g) => ({ key: g.key, label: g.label, value: d[g.key] ?? 0, color: g.color })) : []), [d]);
  const pcts = useMemo(() => percentages(items.map((i) => i.value)), [items]);
  const sum = d ? subscriptionSummary(d) : null;

  return (
    <Panel
      id="subscriptions"
      eyebrow="Subscription health"
      title="Where every company stands"
      description="Same rules as the companies list: suspended first, then expired, grace, ending soon, trial, active."
      actions={
        <>
          <ViewToggle table={table} onChange={setTable} label="subscription health" />
          <MoreLink href="/platform/companies">Companies</MoreLink>
        </>
      }
    >
      {q.isLoading ? (
        <PanelSkeleton height={220} label="Loading subscription health" />
      ) : q.error ? (
        <PanelError error={q.error} onRetry={() => q.refetch()} what="Subscription health" />
      ) : d && sum ? (
        sum.total === 0 ? (
          <ChartEmpty title="No companies yet" icon={<PieChart className="h-6 w-6" />}>
            Subscription health appears once the first company is created.
          </ChartEmpty>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)] xl:grid-cols-[auto_minmax(0,1fr)_minmax(0,0.9fr)]">
            <div className="flex justify-center">
              {table ? (
                <div className="w-64">
                  <DataTable caption="Companies by subscription status" head={['Status', 'Companies', 'Share']} rows={items.map((it, i) => [it.label, fmtCount(it.value), `${pcts[i]}%`])} />
                </div>
              ) : (
                <Donut
                  items={items}
                  active={active}
                  onActive={setActive}
                  centre={{ value: fmtCount(sum.total), caption: sum.total === 1 ? 'company' : 'companies' }}
                  label={`Subscription status of ${sum.total} companies: ${items.map((it, i) => `${it.label} ${it.value} (${pcts[i]}%)`).join(', ')}`}
                />
              )}
            </div>
            <ul className="min-w-0 space-y-0.5 self-center" aria-label="Statuses (open the filtered company list)">
              {HEALTH_SEGMENTS.map((g, i) => {
                const v = items[i]!.value;
                return (
                  <li key={g.key}>
                    <Link
                      href={`/platform/companies?status=${g.status}`}
                      onPointerEnter={() => setActive(g.key)}
                      onPointerLeave={() => setActive(null)}
                      onFocus={() => setActive(g.key)}
                      onBlur={() => setActive(null)}
                      className={cx('group flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-sm transition-colors hover:bg-ps-sunken focus-visible:bg-ps-sunken', active === g.key && 'bg-ps-sunken', v === 0 && 'opacity-60')}
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: g.color }} aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-ps-text">{g.label}</span>
                      <span className="tabular font-semibold text-ps-ink-800">{fmtCount(v)}</span>
                      <span className="tabular w-10 text-right text-xs text-ps-muted">{pcts[i]}%</span>
                      <ArrowRight className="h-3.5 w-3.5 text-ps-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="min-w-0 lg:col-span-2 xl:col-span-1">
              <div className={cx('rounded-lg p-4', sum.tone === 'good' ? 'bg-teal-50' : sum.tone === 'risk' ? 'bg-red-50' : 'bg-amber-50')}>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-ps-ink-800">
                  {sum.tone === 'good' ? <ShieldCheck className="h-4 w-4 text-teal-700" aria-hidden /> : <ShieldAlert className={cx('h-4 w-4', sum.tone === 'risk' ? 'text-red-700' : 'text-amber-700')} aria-hidden />}
                  {sum.tone === 'good' ? 'Healthy' : sum.tone === 'risk' ? 'At risk' : 'Watch'}
                </p>
                <p className="mt-1 text-sm text-ps-text">
                  <span className="tabular font-semibold">{sum.goodPct}%</span> of companies are active or on trial
                  {sum.attention ? (
                    <>
                      ; <span className="tabular font-semibold">{fmtCount(sum.attention)}</span> need attention.
                    </>
                  ) : (
                    '. Nothing needs attention.'
                  )}
                </p>
              </div>
              <Attention overview={o} />
            </div>
          </div>
        )
      ) : null}
    </Panel>
  );
}

function Attention({ overview: o }: { overview: ReturnType<typeof useOverview> }) {
  if (o.isLoading) return null;
  if (o.error) return <PanelError error={o.error} onRetry={() => o.refetch()} what="Companies needing attention" />;
  const d = o.data;
  if (!d) return null;
  return (
    <div className="mt-4">
      <p className="text-xs font-semibold text-ps-ink-800">Needs attention · {fmtCount(d.attention.length)}</p>
      <p className="text-[11px] text-ps-muted">Grace period after the renewal date: {d.settings.graceDays} days. Data is never removed.</p>
      {d.attention.length === 0 ? (
        <p className="mt-2 text-xs text-ps-muted">Nothing needs attention.</p>
      ) : (
        <ul className="mt-2 max-h-56 divide-y divide-ps-line overflow-auto">
          {d.attention.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs">
              <Link href={`/platform/companies/${c.id}`} className="min-w-0 flex-1 truncate font-medium text-ps-blue-600 hover:underline">
                {c.name}
              </Link>
              <CompanyStateBadge company={c} />
              <span className="w-full text-[11px] text-ps-muted sm:w-auto">
                {renewalText(c)} · {c.edition.name}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
