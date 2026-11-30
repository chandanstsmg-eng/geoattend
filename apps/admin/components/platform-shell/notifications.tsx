'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, Bell, CalendarClock, CheckCheck, CircleSlash, CreditCard, Info, ReceiptText, ServerCog, ShieldCheck, type LucideIcon } from 'lucide-react';
import { errorMessage, ppost } from '@/lib/platform-api';
import { fmtDateTime } from '@/lib/format';
import { relativeTime, type NotificationSeverity, type PlatformNotification } from '@/lib/platform-shell';
import { groupNoticesByDay, markRawRead, noticeKind, type NoticeKind } from '@/lib/platform-shell-search';
import { cx, Skeleton } from '@/components/ui';
import { Popover } from './popover';
import { notificationsKey, notYet, useNotifications } from './data';
import { useMinuteClock } from './clock';

const SEV: Record<NotificationSeverity, { cls: string; label: string }> = {
  critical: { cls: 'bg-red-50 text-ps-danger-ink', label: 'Needs action' },
  warning: { cls: 'bg-amber-50 text-ps-warning-ink', label: 'Attention' },
  info: { cls: 'bg-ps-blue-50 text-ps-blue-700', label: 'Information' },
};
const KIND_ICON: Record<NoticeKind, LucideIcon> = {
  failed_payment: CreditCard,
  renewal: CalendarClock,
  expired: CircleSlash,
  suspended: Ban,
  overdue_invoice: ReceiptText,
  system: ServerCog,
  admin: ShieldCheck,
  other: Info,
};

type ReadBody = { ids: string[] } | { all: true };
/** POST /notifications/read with an optimistic update of the cached answer; rolled back if the API refuses. */
function useMarkReadOptimistic() {
  const qc = useQueryClient();
  return useMutation({
    meta: { toastError: true },
    mutationFn: (body: ReadBody) => ppost('/notifications/read', body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: notificationsKey });
      const prev = qc.getQueryData(notificationsKey);
      if (prev !== undefined) qc.setQueryData(notificationsKey, markRawRead(prev, body, new Date().toISOString()));
      return { prev };
    },
    onError: (_e, _b, ctx) => {
      if (ctx?.prev !== undefined) qc.setQueryData(notificationsKey, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: notificationsKey }),
  });
}

function Item({ n, now, onOpen, onRead }: { n: PlatformNotification; now: Date; onOpen: () => void; onRead: () => void }) {
  const s = SEV[n.severity];
  const Icon = KIND_ICON[noticeKind(n.kind)];
  const unread = !n.readAt;
  const when = n.at ? relativeTime(n.at, now) ?? fmtDateTime(n.at) : null;
  const body = (
    <>
      <span className={cx('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg', s.cls)}>
        <Icon className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">{s.label}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className={cx('block text-[13px] leading-snug', unread ? 'font-semibold text-ps-ink-800' : 'text-ps-text')}>{n.title}</span>
        {n.companyName && !n.title.includes(n.companyName) && <span className="mt-0.5 block truncate text-xs font-medium text-ps-ink-700">{n.companyName}</span>}
        {n.detail && n.detail !== n.companyName && <span className="mt-0.5 block text-xs leading-snug text-ps-muted">{n.detail}</span>}
        {when && (
          <time dateTime={n.at ?? undefined} className="mt-1 block text-[11px] text-ps-muted">
            {when}
          </time>
        )}
      </span>
    </>
  );
  return (
    <li className={cx('group relative flex border-b border-ps-line last:border-b-0', unread && 'bg-ps-blue-50/40')}>
      {unread && <span aria-hidden className="absolute left-1.5 top-5 h-1.5 w-1.5 rounded-full bg-ps-blue-600" />}
      {n.href ? (
        <Link
          href={n.href}
          onClick={() => {
            if (unread) onRead();
            onOpen();
          }}
          className="flex min-w-0 flex-1 gap-3 px-4 py-3 outline-none transition-colors hover:bg-ps-sunken focus-visible:bg-ps-sunken"
        >
          {body}
          <span className="sr-only">{unread ? ' (unread)' : ''}</span>
        </Link>
      ) : (
        <div className="flex min-w-0 flex-1 gap-3 px-4 py-3">
          {body}
          <span className="sr-only">{unread ? ' (unread)' : ''}</span>
        </div>
      )}
      {unread && (
        <button
          type="button"
          onClick={onRead}
          className="mr-2 mt-2.5 h-7 shrink-0 self-start rounded-md px-2 text-[11px] font-medium text-ps-muted opacity-100 transition-colors hover:bg-gray-100 hover:text-ps-text sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
        >
          Mark read
          <span className="sr-only">: {n.title}</span>
        </button>
      )}
    </li>
  );
}

/** The bell: what needs a platform administrator's attention, derived by the API from real records. */
export default function NotificationCentre() {
  const now = useMinuteClock() ?? new Date(0);
  const q = useNotifications();
  const mark = useMarkReadOptimistic();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const unread = q.data?.unread ?? 0;
  const items = (q.data?.items ?? []).filter((n) => filter === 'all' || !n.readAt);
  return (
    <Popover
      label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      width={400}
      triggerClassName="relative grid h-9 w-9 place-items-center rounded-lg text-ps-muted transition-colors hover:bg-white hover:text-ps-ink-800 hover:shadow-ps-raised aria-expanded:bg-white aria-expanded:text-ps-ink-800 aria-expanded:shadow-ps-raised"
      trigger={
        <>
          <Bell className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />
          {unread > 0 && (
            <span key={unread} aria-hidden className="ps-badge absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-ps-danger px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-ps-canvas">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </>
      }
    >
      {(close) => (
        <>
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-ps-line bg-white/95 px-4 py-3 backdrop-blur">
            <div className="flex-1">
              <div className="text-[13px] font-semibold text-ps-ink-800">Notifications</div>
              <div className="text-xs text-ps-muted">{q.data ? (unread ? `${unread} unread` : 'All caught up') : ' '}</div>
            </div>
            <div role="group" aria-label="Show" className="flex rounded-lg bg-gray-100 p-0.5 text-[11.5px] font-medium">
              {(['all', 'unread'] as const).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={cx('rounded-md px-2 py-1 capitalize transition-colors', filter === f ? 'bg-white text-ps-ink-800 shadow-ps-raised' : 'text-ps-muted hover:text-ps-text')}>
                  {f}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={!unread || mark.isPending}
              onClick={() => mark.mutate({ all: true })}
              title="Mark all as read"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium text-ps-blue-600 transition-colors hover:bg-ps-blue-50 disabled:cursor-not-allowed disabled:text-ps-muted disabled:opacity-50 disabled:hover:bg-transparent"
            >
              <CheckCheck className="h-4 w-4" aria-hidden />
              <span className="max-[400px]:sr-only">Mark all as read</span>
            </button>
          </div>
          {q.isLoading ? (
            <div className="space-y-3 p-4" role="status" aria-label="Loading notifications">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex gap-3">
                  <Skeleton className="h-7 w-7 rounded-lg" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : q.error ? (
            <div className="px-4 py-8 text-center text-xs text-ps-muted">
              {notYet(q.error) ? 'This API does not send notifications yet.' : errorMessage(q.error)}
              {!notYet(q.error) && (
                <button type="button" onClick={() => q.refetch()} className="mt-2 block w-full font-medium text-ps-blue-600 hover:underline">Try again</button>
              )}
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-ps-sunken text-ps-muted">
                <CheckCheck className="h-5 w-5" aria-hidden />
              </div>
              <div className="text-[13px] font-medium text-ps-ink-800">{filter === 'unread' ? 'Nothing unread' : 'Nothing needs you'}</div>
              <p className="mt-1 text-xs text-ps-muted">Failed payments, renewals within 7 days, expired or suspended companies, overdue invoices and failing jobs appear here.</p>
            </div>
          ) : (
            <div>
              {groupNoticesByDay(items, now).map((g) => (
                <section key={g.label} aria-label={g.label}>
                  <h3 className="sticky top-[61px] z-[5] bg-ps-sunken/95 px-4 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ps-muted backdrop-blur">{g.label}</h3>
                  <ul>
                    {g.items.map((n) => (
                      <Item key={n.id} n={n} now={now} onOpen={close} onRead={() => mark.mutate({ ids: [n.id] })} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </Popover>
  );
}
