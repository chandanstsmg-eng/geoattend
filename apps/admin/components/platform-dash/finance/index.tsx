'use client';
/**
 * Financial command centre: how the range's payments ended up (successful / pending / failed / refunded),
 * the latest payments, invoice monitoring, the outstanding balance and the renewal forecast for the next
 * three months. Every figure is GET /insights/payments as sent; nothing is estimated here.
 */
import Link from 'next/link';
import { CalendarRange, CircleCheck, CircleX, Clock, FileText, RotateCcw, Wallet } from 'lucide-react';
import { cx } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { relativeTime } from '@/lib/platform-shell';
import {
  PAYMENT_STATUSES,
  fmtCount,
  fmtINR,
  fmtINRCompact,
  humanise,
  paymentCompany,
  paymentDistribution,
  paymentTone,
  plural,
  noteList,
  type PaymentStatusKey,
  type PaymentsInsights,
} from '@/lib/platform-insights';
import { useNow } from '../hooks';
import { css, MoreLink, Notes, Panel, PanelError, Pill, Shimmer } from '../primitives';
import { forecastAmount, forecastCount, monthLabel, usePayments } from './use-payments';

const STATUS_ICON: Record<PaymentStatusKey, typeof CircleCheck> = { successful: CircleCheck, pending: Clock, failed: CircleX, refunded: RotateCcw };
/* Each status also has its own bar texture, so the split reads without colour. */
const STATUS_FILL: Record<PaymentStatusKey, string> = {
  successful: 'var(--pd-success)',
  pending: 'repeating-linear-gradient(135deg, var(--pd-warning) 0 4px, #fbbf24 4px 7px)',
  failed: 'repeating-linear-gradient(90deg, var(--pd-danger) 0 5px, #f87171 5px 7px)',
  refunded: 'repeating-linear-gradient(45deg, var(--pd-slate) 0 2px, #b8c2cf 2px 5px)',
};

const METHOD: Record<string, string> = { upi: 'UPI', neft: 'NEFT', rtgs: 'RTGS', imps: 'IMPS', emi: 'EMI', card: 'Card', netbanking: 'Net banking' };
const methodLabel = (m: string) => METHOD[m.toLowerCase()] ?? humanise(m);

export default function FinanceCentre() {
  const q = usePayments();
  return (
    <div className={css.root}>
      <Panel
        id="finance"
        eyebrow="Finance"
        title="Financial command centre"
        description={`Payments: ${q.rangeLabel} · invoices and renewals as of today`}
        actions={
          <>
            <MoreLink href="/platform/billing?view=overdue">Overdue</MoreLink>
            <MoreLink href="/platform/billing">Billing</MoreLink>
          </>
        }
      >
        {q.isPending ? <FinanceSkeleton /> : q.error ? <PanelError error={q.error} onRetry={() => q.refetch()} what="Payments and invoices" /> : <FinanceBody d={q.data} />}
      </Panel>
    </div>
  );
}

function FinanceSkeleton() {
  return (
    <div role="status" aria-label="Loading payments and invoices" className="grid gap-6 lg:grid-cols-12">
      <div className="space-y-3 lg:col-span-7">
        <Shimmer className="h-3 w-full" />
        <Shimmer className="h-16 w-full" />
        {[0, 1, 2, 3].map((i) => (
          <Shimmer key={i} className="h-9 w-full" />
        ))}
      </div>
      <div className="space-y-3 lg:col-span-5">
        <Shimmer className="h-24 w-full" />
        <Shimmer className="h-20 w-full" />
        <Shimmer className="h-24 w-full" />
      </div>
    </div>
  );
}

function SubHead({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex items-baseline justify-between gap-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ps-muted">{children}</h3>
      {aside && <span className="text-[11px] text-ps-muted">{aside}</span>}
    </div>
  );
}

function FinanceBody({ d }: { d: PaymentsInsights }) {
  return (
    <div className="grid gap-x-8 gap-y-7 lg:grid-cols-12">
      <div className="min-w-0 space-y-7 lg:col-span-7">
        <StatusDistribution d={d} />
        <RecentPayments d={d} />
      </div>
      <div className="min-w-0 space-y-6 lg:col-span-5 lg:border-l lg:border-ps-line lg:pl-8">
        <Outstanding d={d} />
        <Invoices d={d} />
        <Forecast d={d} />
      </div>
      <div className="lg:col-span-12">
        <Notes notes={noteList((d as PaymentsInsights & { notes?: string[] | string }).notes)} />
      </div>
    </div>
  );
}

function StatusDistribution({ d }: { d: PaymentsInsights }) {
  const dist = paymentDistribution(d as PaymentsInsights & Record<string, unknown>);
  const counts = PAYMENT_STATUSES.map((s) => dist[s.key].count);
  // Not summed into a total or shares: a partly refunded payment is both successful and refunded (API notes).
  const total = counts.reduce((a, b) => a + b, 0);
  return (
    <section aria-labelledby="fin-dist-h">
      <SubHead aside={total ? 'Count · amount' : undefined}>
        <span id="fin-dist-h">Payment status</span>
      </SubHead>
      {total === 0 ? (
        <p className="rounded-lg bg-ps-sunken px-4 py-5 text-sm text-ps-muted">No payments were recorded in this range.</p>
      ) : (
        <>
          <div className="flex h-2.5 w-full gap-[3px] overflow-hidden rounded-full" aria-hidden>
            {PAYMENT_STATUSES.map((s, i) =>
              dist[s.key].count > 0 ? (
                <span key={s.key} className={cx('h-full first:rounded-l-full last:rounded-r-full', css.growX)} style={{ flexGrow: dist[s.key].count, background: STATUS_FILL[s.key], ['--d' as string]: `${i * 60}ms` }} />
              ) : null,
            )}
          </div>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            {PAYMENT_STATUSES.map((s) => {
              const Icon = STATUS_ICON[s.key];
              const v = dist[s.key];
              return (
                <li key={s.key} className="min-w-0">
                  <p className="flex items-center gap-1.5 text-xs text-ps-muted">
                    <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: STATUS_FILL[s.key] }} aria-hidden />
                    <Icon className="h-3 w-3 shrink-0" aria-hidden />
                    {s.label}
                  </p>
                  <p className="tabular mt-1 text-lg font-semibold leading-none text-ps-ink-800">
                    {fmtCount(v.count)}
                  </p>
                  <p className="tabular mt-1 truncate text-xs text-ps-muted" title={fmtINR(v.paise, { decimals: 'always' })}>
                    {fmtINR(v.paise)}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function RecentPayments({ d }: { d: PaymentsInsights }) {
  const now = useNow();
  const list = d.recent ?? [];
  return (
    <section aria-labelledby="fin-recent-h">
      <SubHead aside={list.length ? 'Latest first' : undefined}>
        <span id="fin-recent-h">Recent payments</span>
      </SubHead>
      {list.length === 0 ? (
        <p className="rounded-lg bg-ps-sunken px-4 py-5 text-sm text-ps-muted">No payments have been recorded yet.</p>
      ) : (
        <ul className="-mx-2 divide-y divide-ps-line">
          {list.map((p, i) => {
            const c = paymentCompany(p);
            const rel = relativeTime(p.at, now);
            const tone = paymentTone(p.status);
            const extra = p as typeof p & { refundedPaise?: number; invoiceNumber?: string | null };
            const refunded = extra.refundedPaise ?? 0;
            return (
              <li key={p.id ?? `${p.at}-${i}`} className="flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-ps-sunken">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-ps-blue-50 text-ps-blue-600" aria-hidden>
                  <Wallet className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ps-text">
                    {c.id ? (
                      <Link href={`/platform/companies/${c.id}?tab=billing`} className="hover:text-ps-blue-600 hover:underline">
                        {c.name}
                      </Link>
                    ) : (
                      c.name
                    )}
                  </p>
                  <p className="truncate text-xs text-ps-muted">
                    {p.method ? methodLabel(p.method) : 'Method not recorded'}
                    {extra.invoiceNumber ? ` · ${extra.invoiceNumber}` : ''} ·{' '}
                    <time dateTime={p.at} title={fmtDateTime(p.at)}>
                      {rel ?? fmtDateTime(p.at)}
                    </time>
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className={cx('tabular text-sm font-semibold', tone === 'refunded' || tone === 'failed' ? 'text-ps-muted' : 'text-ps-ink-800')}>{fmtINR(p.amountPaise)}</span>
                  {refunded > 0 && <span className="tabular text-[11px] text-ps-muted">{fmtINR(refunded)} refunded</span>}
                  <Pill tone={tone}>{humanise(p.status)}</Pill>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Outstanding({ d }: { d: PaymentsInsights }) {
  const inv = d.invoices;
  const overduePaise = inv?.overduePaise;
  return (
    <section aria-labelledby="fin-out-h" className="rounded-lg bg-ps-sunken px-4 py-4">
      <h3 id="fin-out-h" className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ps-muted">
        Outstanding balance
      </h3>
      <p className="tabular mt-1.5 text-[28px] font-semibold leading-none tracking-tight text-ps-ink-800" title={fmtINR(inv?.outstandingPaise ?? 0, { decimals: 'always' })}>
        {fmtINR(inv?.outstandingPaise ?? 0, { decimals: 'never' })}
      </p>
      <p className="mt-2 text-xs text-ps-muted">Unpaid balance of issued invoices.</p>
      {(inv?.overdue ?? 0) > 0 && (
        <Link href="/platform/billing?view=overdue" className="mt-3 flex items-center gap-2 rounded-md bg-orange-50 px-3 py-2 text-xs font-medium text-orange-800 hover:bg-orange-100">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="flex-1">
            {plural(inv.overdue, 'invoice')} overdue{typeof overduePaise === 'number' ? ` · ${fmtINR(overduePaise)}` : ''}
          </span>
          <span aria-hidden>→</span>
        </Link>
      )}
    </section>
  );
}

function Invoices({ d }: { d: PaymentsInsights }) {
  const inv = d.invoices ?? { issued: 0, paid: 0, overdue: 0, outstandingPaise: 0 };
  const paidPct = inv.issued > 0 ? Math.round((inv.paid / inv.issued) * 100) : null;
  const cells: Array<{ label: string; value: number; Icon: typeof FileText; cls: string }> = [
    { label: 'Issued', value: inv.issued, Icon: FileText, cls: 'text-ps-ink-800' },
    { label: 'Paid', value: inv.paid, Icon: CircleCheck, cls: 'text-ps-success-ink' },
    { label: 'Overdue', value: inv.overdue, Icon: Clock, cls: inv.overdue > 0 ? 'text-orange-700' : 'text-ps-ink-800' },
  ];
  return (
    <section aria-labelledby="fin-inv-h">
      <SubHead aside={paidPct !== null ? `${paidPct}% paid` : undefined}>
        <span id="fin-inv-h">Invoices</span>
      </SubHead>
      <dl className="grid grid-cols-3 divide-x divide-ps-line">
        {cells.map((c) => (
          <div key={c.label} className="px-3 first:pl-0">
            <dt className="flex items-center gap-1 text-xs text-ps-muted">
              <c.Icon className="h-3 w-3" aria-hidden />
              {c.label}
            </dt>
            <dd className={cx('tabular mt-1 text-lg font-semibold leading-none', c.cls)}>{fmtCount(c.value)}</dd>
          </div>
        ))}
      </dl>
      {paidPct !== null && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-ps-line" role="img" aria-label={`${fmtCount(inv.paid)} of ${fmtCount(inv.issued)} issued invoices paid`}>
          <span className={cx('block h-full rounded-full bg-ps-success', css.growX)} style={{ width: `${Math.min(100, paidPct)}%` }} />
        </div>
      )}
    </section>
  );
}

function Forecast({ d }: { d: PaymentsInsights }) {
  const rows = (d.forecast ?? []).slice(0, 3);
  const max = Math.max(0, ...rows.map(forecastAmount));
  const any = rows.some((r) => forecastAmount(r) > 0);
  return (
    <section aria-labelledby="fin-fc-h">
      <SubHead aside="Scheduled, next 3 months">
        <span id="fin-fc-h">Renewal forecast</span>
      </SubHead>
      {!any ? (
        <p className="flex items-center gap-2 rounded-lg bg-ps-sunken px-4 py-4 text-sm text-ps-muted">
          <CalendarRange className="h-4 w-4 shrink-0" aria-hidden />
          No renewals or instalments are scheduled for the next three months.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {rows.map((r, i) => {
            const v = forecastAmount(r);
            const n = forecastCount(r);
            return (
              <li key={r.month} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-xs">
                <span className="text-ps-muted">{monthLabel(r.month)}</span>
                <span className="h-2 overflow-hidden rounded-full bg-ps-line" aria-hidden>
                  <span className={cx('block h-full rounded-full', css.growX)} style={{ width: max ? `${Math.max(v > 0 ? 3 : 0, (v / max) * 100)}%` : 0, background: 'var(--pd-cyan)', ['--d' as string]: `${i * 80}ms` }} />
                </span>
                <span className="tabular text-right font-medium text-ps-text" title={fmtINR(v, { decimals: 'always' })}>
                  {fmtINRCompact(v)}
                  {n !== null && <span className="ml-1 font-normal text-ps-muted">· {plural(n, 'instalment')}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
