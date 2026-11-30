'use client';
/**
 * The platform overview: widgets in the order of the brief (executive overview, revenue, subscription health,
 * growth, finance, platform health, activity, renewals, editions), each one reorderable and hideable per admin
 * (GET/PUT /preferences/dashboard). Widgets below the fold mount when they come near the viewport.
 */
import { useEffect, useMemo, useState, type ComponentType, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, GripVertical, LayoutGrid, Plus, RotateCcw, X } from 'lucide-react';
import { cx, LinkButton } from '@/components/ui';
import { toast } from '@/components/toast';
import { errorMessage } from '@/lib/platform-api';
import { DEFAULT_PREFS, fetchPrefs, insightKey, moveWidget, moveWidgetTo, normalisePrefs, samePrefs, savePrefs, WIDGET_LABEL, type WidgetId } from '@/lib/platform-insights';
import { useSeen } from './hooks';
import { css, Shimmer } from './primitives';
import ExecutiveKpis from './kpis';
import RevenueWidget from './revenue';
import SubscriptionsWidget from './subscriptions';
import GrowthWidget from './growth';
import EditionsWidget from './editions';
import ExportMenu from './export-menu';
import FinanceCentre from './finance';
import HealthWidget from './health';
// PENDING(dash2): swap for `import ActivityWidget from './activity'` and `import RenewalsWidget from './renewals'`.
const Pending = ({ what }: { what: string }) => <div className="rounded-xl border border-dashed border-ps-line p-6 text-sm text-ps-muted">{what} is being built.</div>;
const ActivityWidget = () => <Pending what="Activity" />;
const RenewalsWidget = () => <Pending what="Upcoming renewals" />;

const REGISTRY: Record<WidgetId, { C: ComponentType; span: string; lazy?: boolean; min: number }> = {
  kpis: { C: ExecutiveKpis, span: 'xl:col-span-12', min: 420 },
  revenue: { C: RevenueWidget, span: 'xl:col-span-12', min: 440 },
  subscriptions: { C: SubscriptionsWidget, span: 'xl:col-span-12', lazy: true, min: 320 },
  growth: { C: GrowthWidget, span: 'xl:col-span-12', lazy: true, min: 420 },
  finance: { C: FinanceCentre, span: 'xl:col-span-12', lazy: true, min: 420 },
  health: { C: HealthWidget, span: 'xl:col-span-5', lazy: true, min: 320 },
  activity: { C: ActivityWidget, span: 'xl:col-span-7', lazy: true, min: 320 },
  renewals: { C: RenewalsWidget, span: 'xl:col-span-7', lazy: true, min: 300 },
  editions: { C: EditionsWidget, span: 'xl:col-span-5', lazy: true, min: 200 },
};

function Lazy({ min, children }: { min: number; children: ReactNode }) {
  const [ref, seen] = useSeen<HTMLDivElement>('250px');
  return (
    <div ref={ref} style={seen ? undefined : { minHeight: min }}>
      {seen ? children : <Shimmer className="h-full w-full rounded-xl" style={{ height: min }} />}
    </div>
  );
}

export default function PlatformOverview() {
  const qc = useQueryClient();
  const prefsQ = useQuery({ queryKey: insightKey('prefs'), queryFn: fetchPrefs, staleTime: 5 * 60_000, retry: 1 });
  const saved = useMemo(() => normalisePrefs(prefsQ.data ?? DEFAULT_PREFS), [prefsQ.data]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(saved);
  const [dragId, setDragId] = useState<WidgetId | null>(null);
  const [overId, setOverId] = useState<WidgetId | null>(null);
  useEffect(() => {
    if (!editing) setDraft(saved);
  }, [saved, editing]);

  const save = useMutation({
    mutationFn: savePrefs,
    onSuccess: (p) => {
      qc.setQueryData(insightKey('prefs'), p);
      setEditing(false);
      toast('Dashboard layout saved');
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const layout = editing ? draft : saved;
  const hidden = new Set(layout.hidden);
  const order = layout.order.filter((id) => editing || !hidden.has(id));
  const dirty = !samePrefs(draft, saved);

  const move = (id: WidgetId, dir: -1 | 1) => setDraft((d) => ({ ...d, order: moveWidget(d.order, id, dir) }));
  const toggle = (id: WidgetId) => setDraft((d) => ({ ...d, hidden: d.hidden.includes(id) ? d.hidden.filter((x) => x !== id) : [...d.hidden, id] }));
  const handleKeys = (id: WidgetId) => (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      move(id, e.key === 'ArrowUp' ? -1 : 1);
      requestAnimationFrame(() => document.getElementById(`grip-${id}`)?.focus());
    }
  };
  const drop = (target: WidgetId) => (e: DragEvent) => {
    e.preventDefault();
    if (dragId) setDraft((d) => ({ ...d, order: moveWidgetTo(d.order, dragId, target) }));
    setDragId(null);
    setOverId(null);
  };

  return (
    <div className={cx(css.root, 'pb-10')}>
      <div className={cx(css.rise, 'mb-5 flex flex-wrap items-end justify-between gap-3')} style={{ ['--i' as string]: 0 }}>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ps-muted">Platform</p>
          <h1 className="text-2xl font-semibold tracking-tight text-ps-ink-800">Command centre</h1>
          <p className="text-sm text-ps-muted">Every company on TimeSync — revenue, subscriptions, growth and what needs attention.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {editing ? (
            <>
              <button type="button" onClick={() => setDraft(normalisePrefs(DEFAULT_PREFS))} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-ps-muted hover:bg-slate-100 hover:text-ps-text">
                <RotateCcw className="h-4 w-4" aria-hidden /> Reset to default
              </button>
              <button type="button" onClick={() => (setEditing(false), setDraft(saved))} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ps-line bg-ps-surface px-3 text-sm font-medium text-ps-text hover:bg-ps-sunken">
                <X className="h-4 w-4" aria-hidden /> Cancel
              </button>
              <button
                type="button"
                disabled={save.isPending || !dirty}
                onClick={() => save.mutate({ order: draft.order, hidden: draft.hidden })}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ps-blue-600 px-3 text-sm font-medium text-white shadow-ps-raised hover:bg-ps-blue-700 disabled:opacity-50"
              >
                <Check className="h-4 w-4" aria-hidden /> {save.isPending ? 'Saving…' : 'Save layout'}
              </button>
            </>
          ) : (
            <>
              <ExportMenu />
              <button type="button" onClick={() => (setDraft(saved), setEditing(true))} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ps-line bg-ps-surface px-3 text-sm font-medium text-ps-text shadow-ps-raised hover:bg-ps-sunken">
                <LayoutGrid className="h-4 w-4" aria-hidden /> Customise
              </button>
              <LinkButton href="/platform/companies/new" variant="primary">
                <Plus className="h-4 w-4" aria-hidden /> New company
              </LinkButton>
            </>
          )}
        </div>
      </div>
      {editing && (
        <p role="status" className="mb-4 rounded-lg bg-ps-blue-50 px-4 py-2.5 text-sm text-ps-ink-800">
          Drag sections by their handle, or focus a handle and use the arrow keys. Hide what you do not need. Changes apply when you save.
        </p>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {order.map((id, i) => {
          const w = REGISTRY[id];
          const isHidden = hidden.has(id);
          const body = w.lazy && !editing ? <Lazy min={w.min}>{<w.C />}</Lazy> : <w.C />;
          return (
            <div
              key={id}
              className={cx('min-w-0', w.span, css.rise, editing && dragId === id && css.dragging, editing && overId === id && dragId !== id && css.dropTarget)}
              style={{ ['--i' as string]: Math.min(i + 1, 6) }}
              onDragOver={editing ? (e) => (e.preventDefault(), setOverId(id)) : undefined}
              onDrop={editing ? drop(id) : undefined}
            >
              {editing && (
                <div className="mb-2 flex items-center gap-2 rounded-lg border border-ps-line bg-ps-surface px-2 py-1.5 shadow-ps-raised">
                  <button
                    id={`grip-${id}`}
                    type="button"
                    draggable
                    onDragStart={(e) => (setDragId(id), e.dataTransfer.setData('text/plain', id), (e.dataTransfer.effectAllowed = 'move'))}
                    onDragEnd={() => (setDragId(null), setOverId(null))}
                    onKeyDown={handleKeys(id)}
                    aria-label={`Move ${WIDGET_LABEL[id]} (position ${i + 1} of ${order.length}); use the up and down arrow keys`}
                    className="cursor-grab rounded p-1 text-ps-muted hover:bg-slate-100 active:cursor-grabbing"
                  >
                    <GripVertical className="h-4 w-4" aria-hidden />
                  </button>
                  <span className={cx('min-w-0 flex-1 truncate text-sm font-medium', isHidden ? 'text-ps-muted line-through' : 'text-ps-text')}>{WIDGET_LABEL[id]}</span>
                  <button type="button" onClick={() => move(id, -1)} disabled={i === 0} aria-label={`Move ${WIDGET_LABEL[id]} up`} className="rounded p-1 text-ps-muted hover:bg-slate-100 disabled:opacity-30">
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </button>
                  <button type="button" onClick={() => move(id, 1)} disabled={i === order.length - 1} aria-label={`Move ${WIDGET_LABEL[id]} down`} className="rounded p-1 text-ps-muted hover:bg-slate-100 disabled:opacity-30">
                    <ArrowDown className="h-4 w-4" aria-hidden />
                  </button>
                  <button type="button" onClick={() => toggle(id)} aria-pressed={!isHidden} className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-ps-muted hover:bg-slate-100 hover:text-ps-text">
                    {isHidden ? <Eye className="h-3.5 w-3.5" aria-hidden /> : <EyeOff className="h-3.5 w-3.5" aria-hidden />}
                    {isHidden ? 'Show' : 'Hide'}
                  </button>
                </div>
              )}
              {editing ? (isHidden ? null : <div className="pointer-events-none max-h-72 overflow-hidden rounded-xl opacity-90 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]" inert>{body}</div>) : body}
            </div>
          );
        })}
      </div>
    </div>
  );
}
