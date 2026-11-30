'use client';
import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { AlertTriangle, ArrowRight, CircleCheck, CircleHelp, CircleX, Clock, RotateCcw, Table2, BarChart3 } from 'lucide-react';
import { cx } from '@/components/ui';
import { errorMessage } from '@/lib/platform-api';
import s from './dash.module.css';

export { s as css };

/** A dashboard section: eyebrow + title + one-line purpose on the left, controls on the right. */
export function Panel({
  id,
  title,
  eyebrow,
  description,
  actions,
  children,
  className,
  bare,
}: {
  id: string;
  title: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** No surface (for content that brings its own). */
  bare?: boolean;
}) {
  return (
    <section aria-labelledby={`${id}-h`} className={cx(!bare && 'rounded-xl border border-ps-line bg-ps-surface shadow-ps-raised', 'min-w-0', className)}>
      <header className={cx('flex flex-wrap items-start justify-between gap-x-4 gap-y-2', bare ? 'mb-3' : 'px-5 pt-4 sm:px-6 sm:pt-5')}>
        <div className="min-w-0">
          {eyebrow && <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ps-muted">{eyebrow}</p>}
          <h2 id={`${id}-h`} className="text-[15px] font-semibold leading-snug text-ps-ink-800">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-xs leading-relaxed text-ps-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className={cx(!bare && 'px-5 pb-5 pt-3 sm:px-6')}>{children}</div>
    </section>
  );
}

export function Shimmer({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={cx(s.shimmer, className)} style={style} aria-hidden />;
}

/** A panel-sized loading state that keeps the layout from jumping. */
export function PanelSkeleton({ height = 260, label = 'Loading…' }: { height?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      <Shimmer className="h-4 w-40" />
      <Shimmer style={{ height }} className="w-full" />
    </div>
  );
}

export function PanelError({ error, onRetry, what }: { error: unknown; onRetry?: () => void; what: string }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">
      <CircleX className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {what} could not be loaded. {errorMessage(error)}
      </span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium hover:bg-red-100">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Retry
        </button>
      )}
    </div>
  );
}

/** An honest empty state for a chart: what would be here and why it is not yet. */
export function ChartEmpty({ title, children, icon, height = 220 }: { title: string; children?: ReactNode; icon?: ReactNode; height?: number }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-ps-line bg-ps-sunken px-6 text-center" style={{ minHeight: height }}>
      <span className="mb-2 text-ps-muted" aria-hidden>
        {icon ?? <BarChart3 className="h-6 w-6" />}
      </span>
      <p className="text-sm font-medium text-ps-text">{title}</p>
      {children && <div className="mt-1 max-w-md text-xs leading-relaxed text-ps-muted">{children}</div>}
    </div>
  );
}

export type Tone = 'successful' | 'pending' | 'failed' | 'overdue' | 'refunded' | 'neutral' | 'info' | 'unknown';
const TONE: Record<Tone, { cls: string; Icon: typeof CircleCheck }> = {
  successful: { cls: 'bg-teal-50 text-teal-800', Icon: CircleCheck },
  pending: { cls: 'bg-amber-50 text-amber-800', Icon: Clock },
  failed: { cls: 'bg-red-50 text-red-800', Icon: CircleX },
  overdue: { cls: 'bg-orange-50 text-orange-800', Icon: AlertTriangle },
  refunded: { cls: 'bg-slate-100 text-slate-700', Icon: RotateCcw },
  neutral: { cls: 'bg-slate-100 text-slate-700', Icon: CircleHelp },
  info: { cls: 'bg-blue-50 text-blue-800', Icon: CircleCheck },
  unknown: { cls: 'bg-slate-100 text-slate-600', Icon: CircleHelp },
};

/** A status chip: icon + words, so colour is never the only signal. */
export function Pill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  const t = TONE[tone];
  return (
    <span title={title} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium', t.cls)}>
      <t.Icon className="h-3 w-3" aria-hidden />
      {children}
    </span>
  );
}

export function MoreLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="group inline-flex items-center gap-1 text-xs font-medium text-ps-blue-600 hover:text-ps-blue-700">
      {children}
      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

/** Chart / table switch (every chart has a table view). */
export function ViewToggle({ table, onChange, label }: { table: boolean; onChange: (table: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!table)}
      aria-pressed={table}
      aria-label={table ? `Show ${label} as a chart` : `Show ${label} as a table`}
      title={table ? 'Show chart' : 'Show table'}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ps-muted transition-colors hover:bg-slate-100 hover:text-ps-text"
    >
      {table ? <BarChart3 className="h-4 w-4" aria-hidden /> : <Table2 className="h-4 w-4" aria-hidden />}
    </button>
  );
}

/** A small table used as the text alternative of a chart. */
export function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: Array<Array<ReactNode>> }) {
  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-ps-line">
      <table className="w-full text-left text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-ps-sunken text-ps-muted">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={cx('px-3 py-2 font-medium', i > 0 && 'text-right')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-ps-line">
              {r.map((c, j) => (
                <td key={j} className={cx('px-3 py-1.5', j > 0 ? 'tabular text-right text-ps-text' : 'text-ps-muted')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Notes the API sends about fields it cannot reconstruct. */
export function Notes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <ul className="mt-3 space-y-1 text-[11px] leading-relaxed text-ps-muted">
      {notes.map((n) => (
        <li key={n} className="flex gap-1.5">
          <CircleHelp className="mt-px h-3 w-3 shrink-0" aria-hidden />
          <span>{n}</span>
        </li>
      ))}
    </ul>
  );
}
