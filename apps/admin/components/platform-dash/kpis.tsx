'use client';
/**
 * Executive overview: the money hero (MRR, ARR, payments received), compact company and user figures, and
 * the financial alerts. Every figure is the billing dashboard's (/billing/dashboard) or the platform
 * overview's (/overview); sparklines come only from the insights series for the selected range, and are
 * left out when that series has fewer than two real points. No deltas: the API sends no comparison period.
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpRight, Building2, CalendarClock, CircleX, FileWarning, Receipt, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '@/components/ui';
import { pget } from '@/lib/platform-api';
import { BILLING_PATHS, type Dashboard } from '@/lib/platform-billing-api';
import { notAvailable, NotAvailable } from '@/components/billing/platform-billing-ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { fetchGrowth, fetchRevenue, fmtCount, fmtINR, fmtINRCompact, insightKey, plural } from '@/lib/platform-insights';
import { useCountUp, useRangeValue } from './hooks';
import { css, PanelError, Shimmer } from './primitives';
import { Sparkline } from './charts/small';

export interface OverviewData {
  companies: number;
  byStatus: Record<string, number>;
  byEdition: Record<string, number>;
  bySubscription: Record<string, number>;
  activeEmployees: number;
  activeSupervisors: number;
  attention: import('@/lib/platform-api').Company[];
  settings: { graceDays: number; warningDays: number };
}

export const useBillingDashboard = () =>
  useQuery({ queryKey: ['platform', 'billing', 'overview'], queryFn: () => pget<Dashboard>(BILLING_PATHS.dashboard), staleTime: 60_000, retry: (n, e) => !notAvailable(e) && n < 2 });
export const useOverview = () => useQuery({ queryKey: ['platform', 'overview'], queryFn: () => pget<OverviewData>('/overview'), staleTime: 60_000 });

/** A number that counts up on first load. `money` formats paise. */
function Count({ value, money, compact }: { value: number; money?: boolean; compact?: boolean }) {
  const v = useCountUp(value) ?? 0;
  const done = v === value;
  if (money) {
    const shown = compact ? fmtINRCompact(done ? value : Math.round(v)) : fmtINR(done ? value : Math.round(v / 100) * 100, { decimals: 'never' });
    return <span title={fmtINR(value, { decimals: 'always' })}>{shown}</span>;
  }
  return <>{fmtCount(done ? value : Math.round(v))}</>;
}

export default function ExecutiveKpis() {
  const k = useBillingDashboard();
  const o = useOverview();
  const { value: rangeValue, label: rangeLabel } = useRangeValue();
  const rev = useQuery({ queryKey: insightKey('revenue', rangeValue), queryFn: () => fetchRevenue(rangeValue), staleTime: 60_000 });
  const growth = useQuery({ queryKey: insightKey('growth', rangeValue), queryFn: () => fetchGrowth(rangeValue), staleTime: 60_000 });

  if (k.error && notAvailable(k.error)) return <NotAvailable what="Revenue, payment and invoice figures" />;
  if (k.error) return <PanelError error={k.error} onRetry={() => k.refetch()} what="The key figures" />;
  const d = k.data;
  const series = rev.data?.series ?? [];
  const mrrSpark = series.map((p) => p.mrrPaise);
  const collectedSpark = series.map((p) => p.collectedPaise);
  const g = growth.data?.series ?? [];

  return (
    <section aria-labelledby="kpis-h" className="space-y-3">
      <h2 id="kpis-h" className="sr-only">
        Executive overview
      </h2>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        {/* Money hero */}
        <div className={cx(css.hero, 'relative overflow-hidden rounded-xl p-5 text-white shadow-ps-raised sm:p-6')}>
          {!d ? (
            <div className="space-y-4" role="status" aria-label="Loading revenue figures">
              <Shimmer className="h-3 w-28 opacity-20" />
              <Shimmer className="h-10 w-48 opacity-20" />
              <Shimmer className="h-16 w-full opacity-10" />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-white/60">Monthly recurring revenue</p>
                  <p className="tabular mt-1 text-[2.6rem] font-semibold leading-none tracking-tight sm:text-5xl">
                    <Count value={d.mrrPaise} money />
                  </p>
                  <p className="mt-2 text-xs text-white/60">Active and past-due subscriptions at their value ÷ term months, excl. GST</p>
                </div>
                <div className="text-cyan-300">
                  <Sparkline values={mrrSpark} width={132} height={44} color="currentColor" label={`MRR at the end of each ${rev.data?.bucket ?? 'period'}, ${rangeLabel.toLowerCase()}`} />
                  {mrrSpark.filter((v) => v !== null).length >= 2 && <p className="mt-1 text-right text-[10px] text-white/50">MRR · {rangeLabel}</p>}
                </div>
              </div>
              <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-white/10 pt-4 sm:grid-cols-3">
                <div>
                  <dt className="text-[11px] text-white/60">ARR</dt>
                  <dd className="tabular mt-0.5 text-xl font-semibold">
                    <Count value={d.arrPaise} money compact />
                  </dd>
                  <dd className="text-[11px] text-white/50">12 × MRR</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-white/60">Received this month</dt>
                  <dd className="tabular mt-0.5 text-xl font-semibold">
                    <Count value={d.paymentsReceived.thisMonthPaise} money compact />
                  </dd>
                  <dd className="text-[11px] text-white/50">{fmtINRCompact(d.paymentsReceived.allTimePaise)} all time</dd>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <dt className="text-[11px] text-white/60">Collected · {rangeLabel.toLowerCase()}</dt>
                  <dd className="flex items-end gap-3">
                    <span className="tabular mt-0.5 text-xl font-semibold">{rev.data ? <span title={fmtINR(numberOr(rev.data.totals.collectedPaise), { decimals: 'always' })}>{fmtINRCompact(numberOr(rev.data.totals.collectedPaise))}</span> : '…'}</span>
                    <span className="mb-1 text-cyan-300">
                      <Sparkline values={collectedSpark} width={70} height={20} label="Collected per period" />
                    </span>
                  </dd>
                  <dd className="text-[11px] text-white/50">Verified payments minus refunds</dd>
                </div>
              </dl>
            </>
          )}
        </div>

        {/* Companies and people */}
        <div className="rounded-xl border border-ps-line bg-ps-surface p-5 shadow-ps-raised sm:p-6">
          <div className="mb-3 flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ps-muted">
              <Building2 className="h-3.5 w-3.5" aria-hidden /> Companies & people
            </p>
            <Link href="/platform/companies" className="text-xs font-medium text-ps-blue-600 hover:text-ps-blue-700">
              All companies
            </Link>
          </div>
          {!d ? (
            <div className="grid grid-cols-3 gap-3" role="status" aria-label="Loading company figures">
              {Array.from({ length: 6 }, (_, i) => <Shimmer key={i} className="h-14" />)}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
                <Link href="/platform/companies" className="group">
                  <span className="tabular block text-4xl font-semibold leading-none tracking-tight text-ps-ink-800 group-hover:text-ps-blue-700">
                    <Count value={d.companies.total} />
                  </span>
                  <span className="mt-1 block text-xs text-ps-muted">companies · {fmtCount(d.companies.withPlan)} on a paid plan</span>
                </Link>
                <div className="ml-auto text-ps-blue-600">
                  <Sparkline values={g.map((p) => p.activeCompanies)} width={110} height={34} label={`Active companies per period, ${rangeLabel.toLowerCase()}`} />
                </div>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg bg-ps-line sm:grid-cols-4">
                <Mini href="/platform/companies?status=ACTIVE" label="Active" value={d.companies.active} dot="var(--pd-success)" />
                <Mini href="/platform/companies?status=TRIAL" label="On trial" value={d.companies.trial} dot="var(--pd-blue)" />
                <Mini href="/platform/companies?status=SUSPENDED" label="Suspended" value={d.companies.suspended} dot="var(--pd-slate)" hint={d.companies.readOnly ? `${d.companies.readOnly} read-only for non-payment` : undefined} />
                <Mini href="/platform/companies?status=EXPIRED" label="Expired" value={d.subscriptions.expired} dot="var(--pd-danger)" />
              </ul>
              <div className="mt-4 grid grid-cols-2 gap-4 border-t border-ps-line pt-4 sm:grid-cols-3">
                <People icon={<Users className="h-3.5 w-3.5" aria-hidden />} label="Total users" value={d.users.total} />
                <People label="Active users" value={d.users.active30d} hint="Signed in within 30 days" spark={g.map((p) => p.activeUsers)} />
                <People
                  label="Need attention"
                  value={o.data?.attention.length ?? null}
                  hint={o.data ? `Ending within ${o.data.settings.warningDays} days, in grace, expired or suspended` : undefined}
                  tone={o.data?.attention.length ? 'amber' : undefined}
                  href="#subscriptions-h"
                />
              </div>
              {o.data && (
                <p className="mt-3 text-[11px] text-ps-muted">
                  {fmtCount(o.data.activeEmployees)} active employees and {fmtCount(o.data.activeSupervisors)} active supervisors across all companies.
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {/* Financial alerts */}
      {d && (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Financial alerts">
          <Alert
            icon={<Receipt className="h-4 w-4" aria-hidden />}
            label="Outstanding"
            value={<Count value={d.outstanding.amountPaise} money compact />}
            hint={plural(d.outstanding.invoices, 'unpaid invoice')}
            level={d.outstanding.amountPaise ? 'watch' : 'clear'}
            href="/platform/billing"
          />
          <Alert
            icon={<FileWarning className="h-4 w-4" aria-hidden />}
            label="Overdue invoices"
            value={<Count value={d.overdue.invoices} />}
            hint={`${fmtINRCompact(d.overdue.amountPaise)} · ${plural(d.overdue.companies, 'company', 'companies')}`}
            level={d.overdue.invoices ? 'critical' : 'clear'}
            href="/platform/billing?view=overdue"
          />
          <Alert
            icon={<CircleX className="h-4 w-4" aria-hidden />}
            label="Failed payments"
            value={<Count value={d.failedPayments30d} />}
            hint="Last 30 days"
            level={d.failedPayments30d ? 'critical' : 'clear'}
            href="/platform/billing"
          />
          <Alert
            icon={<CalendarClock className="h-4 w-4" aria-hidden />}
            label="Upcoming renewals"
            value={<Count value={d.upcomingRenewals.length} />}
            hint="Ending within 30 days"
            level={d.upcomingRenewals.length ? 'watch' : 'clear'}
            href="#renewals-h"
          >
            {d.upcomingRenewals.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-ps-line pt-2">
                {d.upcomingRenewals.slice(0, 4).map((r) => (
                  <li key={r.orgId} className="flex items-center gap-2 text-[11px]">
                    <Link href={`/platform/companies/${r.orgId}?tab=billing`} className="min-w-0 flex-1 truncate font-medium text-ps-text hover:text-ps-blue-700" title={`${r.name} · ${r.planName}`}>
                      {r.name}
                    </Link>
                    <span className="tabular text-ps-muted">{fmtDate(r.endsOn)}</span>
                    <span className={cx('rounded px-1.5 py-px font-medium', r.autoRenew ? 'bg-teal-50 text-teal-800' : 'bg-amber-50 text-amber-800')}>{r.autoRenew ? 'Auto' : 'By hand'}</span>
                  </li>
                ))}
                {d.upcomingRenewals.length > 4 && <li className="text-[11px] text-ps-muted">+{d.upcomingRenewals.length - 4} more below</li>}
              </ul>
            )}
          </Alert>
        </ul>
      )}
      {d && (
        <p className="text-[11px] text-ps-muted">
          Figures as of {fmtDateTime(d.generatedAt)}. MRR and ARR exclude GST; received, outstanding and overdue amounts include it where charged.
        </p>
      )}
    </section>
  );
}

const numberOr = (v: unknown) => (typeof v === 'number' ? v : 0);

function Mini({ href, label, value, dot, hint }: { href: string; label: string; value: number; dot: string; hint?: string }) {
  return (
    <li className="bg-ps-surface">
      <Link href={href} title={hint} className="block h-full px-3 py-2.5 transition-colors hover:bg-ps-sunken">
        <span className="flex items-center gap-1.5 text-[11px] text-ps-muted">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} aria-hidden />
          {label}
        </span>
        <span className="tabular mt-0.5 block text-lg font-semibold text-ps-ink-800">
          <Count value={value} />
        </span>
        {hint && <span className="block truncate text-[10px] text-ps-muted">{hint}</span>}
      </Link>
    </li>
  );
}

function People({ label, value, hint, icon, spark, tone, href }: { label: string; value: number | null; hint?: string; icon?: ReactNode; spark?: Array<number | null>; tone?: 'amber'; href?: string }) {
  const body = (
    <>
      <span className="flex items-center gap-1 text-[11px] text-ps-muted">
        {icon}
        {label}
      </span>
      <span className="flex items-end gap-2">
        <span className={cx('tabular text-xl font-semibold', tone === 'amber' ? 'text-amber-700' : 'text-ps-ink-800')}>{value === null ? '…' : <Count value={value} />}</span>
        {spark && (
          <span className="mb-1 text-ps-blue-600">
            <Sparkline values={spark} width={56} height={18} label={`${label} per period`} />
          </span>
        )}
      </span>
      {hint && <span className="block text-[10px] leading-snug text-ps-muted">{hint}</span>}
    </>
  );
  return href ? (
    <a href={href} className="block rounded-md hover:bg-ps-sunken">
      {body}
    </a>
  ) : (
    <div>{body}</div>
  );
}

const LEVEL = {
  clear: { ring: 'border-ps-line', icon: 'bg-slate-100 text-ps-muted', word: 'Clear', wordCls: 'text-ps-muted' },
  watch: { ring: 'border-amber-200', icon: 'bg-amber-50 text-amber-700', word: 'Watch', wordCls: 'text-amber-700' },
  critical: { ring: 'border-red-200', icon: 'bg-red-50 text-red-700', word: 'Action needed', wordCls: 'text-red-700' },
};

function Alert({ icon, label, value, hint, level, href, children }: { icon: ReactNode; label: string; value: ReactNode; hint: string; level: keyof typeof LEVEL; href: string; children?: ReactNode }) {
  const l = LEVEL[level];
  return (
    <li className={cx('relative rounded-xl border bg-ps-surface p-4 shadow-ps-raised', css.lift, l.ring)}>
      {level !== 'clear' && <span className={cx('absolute inset-y-3 left-0 w-[3px] rounded-r', level === 'critical' ? 'bg-red-500' : 'bg-amber-400')} aria-hidden />}
      <div className="flex items-start gap-3">
        <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-lg', l.icon)}>{icon}</span>
        <div className="min-w-0 flex-1">
          <a href={href} className="group flex items-center justify-between gap-2 text-xs font-medium text-ps-muted hover:text-ps-text">
            <span>{label}</span>
            <ArrowUpRight className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
          </a>
          <p className="tabular mt-0.5 text-2xl font-semibold leading-tight text-ps-ink-800">{value}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-ps-muted">
            <span>{hint}</span>
            <span className={cx('inline-flex items-center gap-0.5 font-medium', l.wordCls)}>
              {level !== 'clear' && <AlertTriangle className="h-3 w-3" aria-hidden />}
              {l.word}
            </span>
          </p>
          {children}
        </div>
      </div>
    </li>
  );
}
