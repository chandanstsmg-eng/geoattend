'use client';
/**
 * Activity timeline from GET /insights/activity: only events the platform actually recorded (audit log,
 * sign-ups, payments, billing). The newest page is polled every 30 s; older pages load on demand by
 * cursor. Items that arrive with a poll fade in; nothing is simulated.
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  Activity as ActivityIcon,
  Building2,
  CalendarClock,
  CircleSlash,
  FileText,
  IndianRupee,
  Loader2,
  RefreshCw,
  ShieldCheck,
  TimerOff,
  User,
  type LucideIcon,
} from 'lucide-react';
import { cx } from '@/components/ui';
import { fmtDateTime, fmtTime } from '@/lib/format';
import { errorMessage } from '@/lib/platform-api';
import { relativeTime } from '@/lib/platform-shell';
import { activityFamily, fetchActivity, humanise, insightKey, mergeActivity, paymentTone, type ActivityItem } from '@/lib/platform-insights';
import { useNow } from '../hooks';
import { css, Panel, PanelError, Pill, Shimmer, type Tone } from '../primitives';

const PAGE = 15;

const FAMILY: Record<ReturnType<typeof activityFamily>, { Icon: LucideIcon; cls: string; label: string }> = {
  company: { Icon: Building2, cls: 'bg-ps-blue-50 text-ps-blue-600', label: 'Company' },
  subscription: { Icon: CalendarClock, cls: 'bg-cyan-50 text-cyan-700', label: 'Subscription' },
  payment: { Icon: IndianRupee, cls: 'bg-teal-50 text-teal-700', label: 'Payment' },
  invoice: { Icon: FileText, cls: 'bg-indigo-50 text-indigo-700', label: 'Invoice' },
  suspend: { Icon: CircleSlash, cls: 'bg-slate-100 text-slate-700', label: 'Suspension' },
  expire: { Icon: TimerOff, cls: 'bg-red-50 text-red-700', label: 'Expiry' },
  admin: { Icon: ShieldCheck, cls: 'bg-violet-50 text-violet-700', label: 'Admin action' },
  user: { Icon: User, cls: 'bg-amber-50 text-amber-700', label: 'User' },
  other: { Icon: ActivityIcon, cls: 'bg-slate-100 text-slate-600', label: 'Event' },
};

/** The API's status words (success / pending / warning / danger / info / muted) → a chip; info and muted get none. */
const STATUS_CHIP: Record<string, { tone: Tone; label: string }> = {
  success: { tone: 'successful', label: 'Success' },
  pending: { tone: 'pending', label: 'Pending' },
  warning: { tone: 'overdue', label: 'Warning' },
  danger: { tone: 'failed', label: 'Alert' },
};
function statusChip(status: string | null) {
  if (!status) return null;
  const k = status.toLowerCase();
  if (k === 'info' || k === 'muted') return null;
  const c = STATUS_CHIP[k] ?? { tone: paymentTone(k) as Tone, label: humanise(status) };
  return <Pill tone={c.tone}>{c.label}</Pill>;
}

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (iso: string) => IST_DAY.format(new Date(iso));
function dayTitle(key: string, now: Date): string {
  const today = IST_DAY.format(now);
  const y = IST_DAY.format(new Date(now.getTime() - 86_400_000));
  if (key === today) return 'Today';
  if (key === y) return 'Yesterday';
  const [yy, mm, dd] = key.split('-').map(Number);
  return new Date(Date.UTC(yy!, mm! - 1, dd!)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function ActivityTimeline() {
  const now = useNow();
  const head = useQuery({ queryKey: [...insightKey('activity'), 'head', PAGE], queryFn: () => fetchActivity(null, PAGE), refetchInterval: 30_000, staleTime: 15_000 });

  // Older pages, loaded on demand. `cursor` is undefined until the first "Load more" (then the head's cursor is used).
  const [older, setOlder] = useState<ActivityItem[][]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const nextCursor = cursor === undefined ? (head.data?.nextCursor ?? null) : cursor;

  async function loadMore() {
    if (!nextCursor || loading) return;
    setLoading(true);
    setMoreError(null);
    try {
      const page = await fetchActivity(nextCursor, PAGE);
      setOlder((o) => [...o, page.items ?? []]);
      setCursor(page.nextCursor ?? null);
    } catch (e) {
      setMoreError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  // Ids present at first paint: anything new after that arrived with a poll and fades in.
  const firstIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (head.data && !firstIds.current) firstIds.current = new Set(head.data.items.map((i) => i.id));
  }, [head.data]);

  const items = mergeActivity([head.data?.items ?? [], ...older]);
  const groups: Array<{ key: string; items: ActivityItem[] }> = [];
  for (const it of items) {
    const k = dayKey(it.at);
    const g = groups[groups.length - 1];
    if (g && g.key === k) g.items.push(it);
    else groups.push({ key: k, items: [it] });
  }

  return (
    <div className={css.root}>
      <Panel
        id="activity"
        eyebrow="Live"
        title="Activity"
        description="Recorded platform events, newest first · updates every 30 s"
        actions={
          head.isFetching && !head.isPending ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-ps-muted" role="status">
              <RefreshCw className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden /> Updating
            </span>
          ) : null
        }
      >
        {head.isPending ? (
          <div role="status" aria-label="Loading activity" className="space-y-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex gap-3">
                <Shimmer className="h-8 w-8 shrink-0 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Shimmer className="h-3.5 w-2/3" />
                  <Shimmer className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ) : head.error ? (
          <PanelError error={head.error} onRetry={() => head.refetch()} what="Activity" />
        ) : items.length === 0 ? (
          <div className="rounded-lg bg-ps-sunken px-4 py-8 text-center">
            <ActivityIcon className="mx-auto h-6 w-6 text-ps-muted" aria-hidden />
            <p className="mt-2 text-sm font-medium text-ps-text">No activity recorded yet</p>
            <p className="mt-1 text-xs text-ps-muted">Sign-ups, subscription changes, payments and admin actions appear here as they happen.</p>
          </div>
        ) : (
          <div className="max-h-[560px] overflow-y-auto pr-1">
            {groups.map((g) => (
              <section key={g.key} aria-label={dayTitle(g.key, now)} className="mb-2 last:mb-0">
                <h3 className="sticky top-0 z-[1] bg-ps-surface/95 py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ps-muted backdrop-blur-sm">{dayTitle(g.key, now)}</h3>
                <ol className="relative">
                  {g.items.map((it, i) => {
                    const f = FAMILY[activityFamily(it.kind)];
                    const fresh = firstIds.current !== null && !firstIds.current.has(it.id) && (head.data?.items ?? []).some((h) => h.id === it.id);
                    const rel = relativeTime(it.at, now);
                    const last = i === g.items.length - 1;
                    return (
                      <li key={it.id} className={cx('relative flex gap-3 pb-4', fresh && css.enter)}>
                        {!last && <span className="absolute bottom-0 left-4 top-9 w-px bg-ps-line" aria-hidden />}
                        <span className={cx('relative z-[1] grid h-8 w-8 shrink-0 place-items-center rounded-full ring-4 ring-ps-surface', f.cls)} title={f.label}>
                          <f.Icon className="h-4 w-4" aria-hidden />
                          <span className="sr-only">{f.label}</span>
                        </span>
                        <div className="min-w-0 flex-1 pt-0.5">
                          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                            <p className="min-w-0 text-sm font-medium leading-snug text-ps-text">{it.title}</p>
                            {statusChip(it.status)}
                          </div>
                          {it.description && <p className="mt-0.5 text-xs leading-relaxed text-ps-muted">{it.description}</p>}
                          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-ps-muted">
                            {it.companyName &&
                              (it.companyId ? (
                                <Link href={`/platform/companies/${it.companyId}`} className="font-medium text-ps-blue-600 hover:underline">
                                  {it.companyName}
                                </Link>
                              ) : (
                                <span className="font-medium text-ps-text">{it.companyName}</span>
                              ))}
                            {it.companyName && <span aria-hidden>·</span>}
                            {it.actor && (
                              <>
                                <span>by {it.actor}</span>
                                <span aria-hidden>·</span>
                              </>
                            )}
                            <time dateTime={it.at} title={fmtDateTime(it.at)}>
                              {rel ? `${rel} · ${fmtTime(it.at)}` : fmtDateTime(it.at)}
                            </time>
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
            <div className="pt-1 text-center">
              {moreError && (
                <p role="alert" className="mb-2 text-xs text-ps-danger-ink">
                  Older activity could not be loaded. {moreError}
                </p>
              )}
              {nextCursor ? (
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-ps-line bg-ps-surface px-3 py-1.5 text-xs font-medium text-ps-text transition-colors hover:bg-ps-sunken disabled:opacity-60"
                >
                  {loading && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
                  {loading ? 'Loading…' : 'Load more'}
                </button>
              ) : (
                <p className="text-[11px] text-ps-muted">That is everything recorded.</p>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
