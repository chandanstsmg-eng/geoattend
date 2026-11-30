'use client';
/**
 * Upcoming renewals from GET /insights/payments `renewals` (next 60 days plus companies in grace, expired or
 * suspended), with quick filters and an attention marker per row. A table from 768 px, stacked rows below.
 */
import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, CalendarCheck2, CircleSlash, Clock, Repeat, TimerOff, type LucideIcon } from 'lucide-react';
import { cx } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { daysText, editionName, fmtCount, fmtINR, humanise, paymentTone, renewalUrgency, type RenewalRow } from '@/lib/platform-insights';
import { CONSOLE_STATUS, type ConsoleStatus } from '@/lib/platform-status';
import { usePayments } from '../finance/use-payments';
import { css, Panel, PanelError, Pill, Shimmer, type Tone } from '../primitives';

type Filter = 'all' | 'week' | 'grace' | 'expired' | 'suspended';
const up = (s: string | null | undefined) => (s ?? '').toUpperCase();
const FILTERS: Array<{ value: Filter; label: string; test: (r: RenewalRow) => boolean }> = [
  { value: 'all', label: 'All', test: () => true },
  { value: 'week', label: '≤ 7 days', test: (r) => r.daysLeft !== null && r.daysLeft >= 0 && r.daysLeft <= 7 && !/SUSPENDED|EXPIRED/.test(up(r.status)) },
  { value: 'grace', label: 'Grace', test: (r) => /GRACE/.test(up(r.status)) },
  { value: 'expired', label: 'Expired', test: (r) => /EXPIRED/.test(up(r.status)) },
  { value: 'suspended', label: 'Suspended', test: (r) => /SUSPENDED/.test(up(r.status)) },
];

const STATUS_TONE: Record<string, Tone> = { ACTIVE: 'successful', TRIAL: 'info', EXPIRING: 'pending', GRACE: 'overdue', EXPIRED: 'failed', SUSPENDED: 'neutral' };
function statusChip(s: string) {
  const k = up(s);
  const label = (CONSOLE_STATUS as Record<string, { label: string } | undefined>)[k as ConsoleStatus]?.label ?? humanise(s);
  return <Pill tone={STATUS_TONE[k] ?? 'neutral'}>{label}</Pill>;
}

const URGENCY: Record<ReturnType<typeof renewalUrgency>, { bar: string; Icon: LucideIcon; text: string; label: string }> = {
  critical: { bar: 'bg-ps-danger', Icon: AlertTriangle, text: 'text-ps-danger-ink', label: 'Needs action' },
  soon: { bar: 'bg-ps-warning', Icon: Clock, text: 'text-ps-warning-ink', label: 'Within a week' },
  upcoming: { bar: 'bg-ps-blue-600', Icon: CalendarCheck2, text: 'text-ps-text', label: 'Within 30 days' },
  later: { bar: 'bg-ps-line-strong', Icon: CalendarCheck2, text: 'text-ps-muted', label: 'Later' },
};
function urgencyOf(r: RenewalRow) {
  const s = up(r.status);
  const u = renewalUrgency(r);
  const base = URGENCY[u];
  if (/SUSPENDED/.test(s)) return { ...base, Icon: CircleSlash, label: 'Suspended' };
  if (/EXPIRED/.test(s)) return { ...base, Icon: TimerOff, label: 'Expired' };
  return base;
}

function Days({ r }: { r: RenewalRow }) {
  const u = urgencyOf(r);
  return (
    <span className={cx('inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium', u.text)}>
      <u.Icon className="h-3.5 w-3.5" aria-hidden />
      <span className="tabular">{daysText(r.daysLeft)}</span>
      <span className="sr-only">({u.label})</span>
    </span>
  );
}

function AutoRenew({ v }: { v: boolean | null }) {
  if (v === null || v === undefined) return <span className="text-xs text-ps-muted">—</span>;
  return (
    <span className={cx('inline-flex items-center gap-1 text-xs', v ? 'text-ps-text' : 'text-ps-muted')}>
      <Repeat className={cx('h-3.5 w-3.5', !v && 'opacity-40')} aria-hidden />
      {v ? 'On' : 'Off'}
    </span>
  );
}

/** paymentStatus as the API derives it: OVERDUE (past due), DUE (amount due), CLEAR (nothing due), NO_PLAN. */
const PAY: Record<string, { tone: Tone; label: string }> = {
  OVERDUE: { tone: 'overdue', label: 'Overdue' },
  DUE: { tone: 'pending', label: 'Due' },
  CLEAR: { tone: 'successful', label: 'Nothing due' },
  NO_PLAN: { tone: 'unknown', label: 'No plan' },
};
function PayChip({ r }: { r: RenewalRow }) {
  if (!r.paymentStatus) return <span className="text-xs text-ps-muted">—</span>;
  const p = PAY[up(r.paymentStatus)] ?? { tone: paymentTone(r.paymentStatus), label: humanise(r.paymentStatus) };
  const due = (r as RenewalRow & { amountDuePaise?: number }).amountDuePaise ?? 0;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Pill tone={p.tone}>{p.label}</Pill>
      {due > 0 && <span className="tabular text-[11px] text-ps-muted">{fmtINR(due)}</span>}
    </span>
  );
}

const manageHref = (r: RenewalRow) => `/platform/companies/${r.orgId}?tab=billing`;

export default function UpcomingRenewals() {
  const q = usePayments();
  const [filter, setFilter] = useState<Filter>('all');
  const all = [...(q.data?.renewals ?? [])].sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
  const counts = Object.fromEntries(FILTERS.map((f) => [f.value, all.filter(f.test).length])) as Record<Filter, number>;
  const active = FILTERS.find((f) => f.value === filter)!;
  const rows = all.filter(active.test);
  const attention = all.filter((r) => renewalUrgency(r) === 'critical').length;

  return (
    <div className={css.root}>
      <Panel
        id="renewals"
        eyebrow="Subscriptions"
        title="Upcoming renewals"
        description={q.data ? `${fmtCount(all.length)} in the next 60 days or past their date${attention ? ` · ${fmtCount(attention)} need action` : ''}` : 'Next 60 days, plus grace, expired and suspended'}
      >
        {q.isPending ? (
          <div role="status" aria-label="Loading renewals" className="space-y-2">
            <Shimmer className="h-8 w-72 max-w-full" />
            {[0, 1, 2, 3].map((i) => (
              <Shimmer key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : q.error ? (
          <PanelError error={q.error} onRetry={() => q.refetch()} what="Renewals" />
        ) : (
          <>
            <div role="group" aria-label="Filter renewals" className="-mx-1 mb-4 flex flex-wrap gap-1.5 px-1">
              {FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={filter === f.value}
                  onClick={() => setFilter(f.value)}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    filter === f.value ? 'border-ps-ink-800 bg-ps-ink-800 text-white' : 'border-ps-line bg-ps-surface text-ps-text hover:bg-ps-sunken',
                  )}
                >
                  {f.label}
                  <span className={cx('tabular rounded-full px-1.5 text-[10px]', filter === f.value ? 'bg-white/15' : 'bg-ps-sunken text-ps-muted')}>{counts[f.value]}</span>
                </button>
              ))}
            </div>

            {rows.length === 0 ? (
              <p className="rounded-lg bg-ps-sunken px-4 py-6 text-center text-sm text-ps-muted">
                {all.length === 0 ? 'No subscriptions renew in the next 60 days, and none are in grace, expired or suspended.' : `Nothing matches “${active.label}”.`}
              </p>
            ) : (
              <>
                {/* ≥ 768 px: a compact table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Upcoming renewals ({active.label})</caption>
                    <thead>
                      <tr className="border-b border-ps-line text-[11px] uppercase tracking-[0.06em] text-ps-muted">
                        <th scope="col" className="py-2 pl-3 pr-3 font-medium">Company</th>
                        <th scope="col" className="px-3 py-2 font-medium">Status</th>
                        <th scope="col" className="px-3 py-2 font-medium">Renews</th>
                        <th scope="col" className="px-3 py-2 font-medium">Days</th>
                        <th scope="col" className="px-3 py-2 font-medium">Payment</th>
                        <th scope="col" className="px-3 py-2 font-medium">Auto-renew</th>
                        <th scope="col" className="py-2 pl-3 text-right font-medium">
                          <span className="sr-only">Action</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.orgId} className={cx('group border-b border-ps-line last:border-0 hover:bg-ps-sunken', css.enter)}>
                          <td className="relative py-2.5 pl-3 pr-3">
                            <span className={cx('absolute inset-y-2 left-0 w-[3px] rounded-full', urgencyOf(r).bar)} aria-hidden />
                            <Link href={`/platform/companies/${r.orgId}`} className="font-medium text-ps-text hover:text-ps-blue-600 hover:underline">
                              {r.name}
                            </Link>
                            <span className="block text-xs text-ps-muted">{editionName(r.edition)}</span>
                          </td>
                          <td className="px-3 py-2.5">{statusChip(r.status)}</td>
                          <td className="tabular whitespace-nowrap px-3 py-2.5 text-ps-text">{r.endsOn ? fmtDate(r.endsOn) : '—'}</td>
                          <td className="px-3 py-2.5">
                            <Days r={r} />
                          </td>
                          <td className="px-3 py-2.5"><PayChip r={r} /></td>
                          <td className="px-3 py-2.5">
                            <AutoRenew v={r.autoRenew} />
                          </td>
                          <td className="py-2.5 pl-3 text-right">
                            <Link href={manageHref(r)} className="rounded-md px-2 py-1 text-xs font-medium text-ps-blue-600 hover:bg-ps-blue-50" aria-label={`Manage ${r.name}'s billing`}>
                              Manage
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* < 768 px: stacked rows */}
                <ul className="divide-y divide-ps-line md:hidden" aria-label={`Upcoming renewals (${active.label})`}>
                  {rows.map((r) => (
                    <li key={r.orgId} className="relative py-3 pl-3">
                      <span className={cx('absolute inset-y-3 left-0 w-[3px] rounded-full', urgencyOf(r).bar)} aria-hidden />
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <Link href={`/platform/companies/${r.orgId}`} className="block truncate text-sm font-medium text-ps-text">
                            {r.name}
                          </Link>
                          <p className="text-xs text-ps-muted">
                            {editionName(r.edition)} · {r.endsOn ? fmtDate(r.endsOn) : 'No date'}
                          </p>
                        </div>
                        <Days r={r} />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {statusChip(r.status)}
                        <PayChip r={r} />
                        <span className="text-xs text-ps-muted">
                          Auto-renew <AutoRenew v={r.autoRenew} />
                        </span>
                        <Link href={manageHref(r)} className="ml-auto text-xs font-medium text-ps-blue-600">
                          Manage →
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}
