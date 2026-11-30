'use client';
/** Companies per edition (/insights/subscriptions byEdition) as horizontal bars; each opens the filtered list. */
import Link from 'next/link';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Layers } from 'lucide-react';
import { editionShares, fetchSubscriptions, fmtCount, insightKey } from '@/lib/platform-insights';
import { ChartEmpty, css, MoreLink, Panel, PanelError, PanelSkeleton } from './primitives';

export default function EditionsWidget() {
  const q = useQuery({ queryKey: insightKey('subscriptions'), queryFn: fetchSubscriptions, staleTime: 60_000 });
  const rows = useMemo(() => editionShares(q.data?.byEdition ?? []), [q.data]);
  const total = rows.reduce((n, r) => n + r.count, 0);
  return (
    <Panel id="editions" eyebrow="Editions" title="Companies by edition" description="Share of all companies on each edition. Select one to see its companies." actions={<MoreLink href="/platform/editions">Editions</MoreLink>}>
      {q.isLoading ? (
        <PanelSkeleton height={140} label="Loading editions" />
      ) : q.error ? (
        <PanelError error={q.error} onRetry={() => q.refetch()} what="Editions" />
      ) : rows.length === 0 || total === 0 ? (
        <ChartEmpty title="No companies on any edition yet" icon={<Layers className="h-6 w-6" />} height={140} />
      ) : (
        <ul className="space-y-2.5" aria-label={`Companies by edition, ${total} in all`}>
          {rows.map((r, i) => (
            <li key={r.code}>
              <Link href={`/platform/companies?edition=${encodeURIComponent(r.code)}`} className="group block rounded-md p-1 -m-1 hover:bg-ps-sunken focus-visible:bg-ps-sunken">
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium text-ps-text group-hover:text-ps-blue-700">{r.name}</span>
                  <span className="tabular shrink-0 text-ps-ink-800">
                    <span className="font-semibold">{fmtCount(r.count)}</span> <span className="text-xs text-ps-muted">· {r.pct}%</span>
                  </span>
                </span>
                <span className="mt-1 block h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                  <span className={`${css.growX} block h-full rounded-full`} style={{ width: `${Math.max(r.count ? 2 : 0, r.ratio * 100)}%`, background: 'var(--pd-s1)', ['--d' as string]: `${i * 60}ms` }} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
