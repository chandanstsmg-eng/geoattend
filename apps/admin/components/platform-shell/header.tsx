'use client';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useMinuteClock } from './clock';
import { useEffect, useState } from 'react';
import { CircleUser, LogOut, Menu as MenuIcon, Plus, RefreshCw, ScrollText } from 'lucide-react';
import type { PlatformAdmin } from '@/lib/platform-api';
import { firstName, greeting, relativeTime } from '@/lib/platform-shell';
import { cx, LinkButton, Menu } from '@/components/ui';
import { Mark } from '@/components/brand';
import { HealthIndicator } from './health';
import NotificationCentre from './notifications';
import CommandPalette from './command-palette';
import { RangePicker } from './range-picker';
import { Avatar } from './sidebar';

const DATE_FMT = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

/** The newest time any platform answer on screen was loaded, and a button that reloads them all. */
function LastRefresh({ now }: { now: Date }) {
  const qc = useQueryClient();
  const fetching = useIsFetching({ queryKey: ['platform'] }) > 0;
  const [at, setAt] = useState<number>(0);
  useEffect(() => {
    const cache = qc.getQueryCache();
    const read = () => {
      let max = 0;
      for (const q of cache.findAll({ queryKey: ['platform'] })) {
        if (q.getObserversCount() > 0 && q.state.dataUpdatedAt > max && q.queryKey[1] !== 'me') max = q.state.dataUpdatedAt;
      }
      setAt(max);
    };
    // The cache notifies while another component renders (a query being created): read after that render.
    let live = true;
    let queued = false;
    const later = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (live) read();
      });
    };
    read();
    const off = cache.subscribe(later);
    return () => {
      live = false;
      off();
    };
  }, [qc]);
  const iso = at ? new Date(at).toISOString() : null;
  const rel = iso ? relativeTime(iso, now) : null;
  return (
    <button
      type="button"
      onClick={() => qc.refetchQueries({ queryKey: ['platform'], type: 'active' })}
      disabled={fetching}
      title={iso ? `Loaded at ${TIME_FMT.format(new Date(at))} IST. Reload everything on this page.` : 'Reload everything on this page'}
      className="-mx-1 inline-flex h-6 items-center gap-1.5 rounded-full px-1 text-xs text-ps-muted transition-colors hover:text-ps-ink-800 disabled:cursor-progress"
    >
      <RefreshCw className={cx('h-3 w-3', fetching && 'animate-spin')} aria-hidden />
      <span>{fetching ? 'Refreshing…' : rel ? `Updated ${rel}` : iso ? `Updated ${TIME_FMT.format(new Date(at))}` : 'Refresh'}</span>
      <span className="sr-only">: reload the data on this page</span>
    </button>
  );
}

export function PlatformHeader({
  admin,
  onSignOut,
  onOpenNav,
  showRange,
}: {
  admin: PlatformAdmin;
  onSignOut: () => void;
  onOpenNav: () => void;
  showRange: boolean;
}) {
  const now = useMinuteClock();
  const name = firstName(admin.fullName);

  return (
    <header className="sticky top-0 z-30 border-b lg:rounded-t-xl border-ps-line/80 bg-ps-canvas/85 backdrop-blur-md supports-[backdrop-filter]:bg-ps-canvas/75">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 sm:px-6 lg:px-8">
        <button type="button" onClick={onOpenNav} aria-label="Open navigation" className="-ml-1.5 grid h-9 w-9 place-items-center rounded-lg text-ps-ink-800 hover:bg-white hover:shadow-ps-raised lg:hidden">
          <MenuIcon className="h-5 w-5" aria-hidden />
        </button>
        <Mark className="h-7 w-7 shrink-0 sm:hidden" />

        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-tight tracking-[-0.01em] text-ps-ink-800">
            {now ? greeting(now) : 'Welcome'}
            {name && <span className="font-normal text-ps-muted">, {name}</span>}
          </p>
          <div className="mt-0.5 flex min-w-0 items-center gap-x-3 whitespace-nowrap text-xs text-ps-muted">
            <span className="hidden truncate md:inline">{now ? DATE_FMT.format(now) : ' '}</span>
            <span aria-hidden className="hidden h-3 w-px bg-ps-line-strong md:inline-block" />
            {now && <HealthIndicator now={now} />}
            <span aria-hidden className="hidden h-3 w-px bg-ps-line-strong xl:inline-block" />
            <span className="hidden xl:inline-flex">{now && <LastRefresh now={now} />}</span>
          </div>
        </div>

        {showRange && <RangePicker className="hidden 2xl:flex" />}

        <CommandPalette />

        <NotificationCentre />

        <LinkButton href="/platform/companies/new" variant="primary" size="sm" className="max-sm:w-9 max-sm:px-0 sm:!h-9 sm:px-3" aria-label="New company">
          <Plus className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">New company</span>
        </LinkButton>

        <Menu
          label="Your profile"
          width={248}
          triggerClassName="grid h-9 w-9 shrink-0 place-items-center rounded-full transition-shadow hover:shadow-[0_0_0_3px_var(--color-ps-blue-100)] aria-expanded:shadow-[0_0_0_3px_var(--color-ps-blue-100)]"
          trigger={<Avatar admin={admin} />}
          items={[
            {
              heading: (
                <span className="block leading-tight">
                  <span className="block truncate text-[13px] font-semibold text-ps-ink-800">{admin.fullName}</span>
                  <span className="block truncate">{admin.email}</span>
                  <span className="mt-1 inline-block rounded bg-ps-sunken px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-ps-muted">Platform administrator</span>
                </span>
              ),
            },
            'separator',
            { label: 'Account and security', href: '/platform/account', icon: <CircleUser /> },
            { label: 'Audit log', href: '/platform/audit', icon: <ScrollText /> },
            'separator',
            { label: 'Sign out', onSelect: onSignOut, icon: <LogOut />, danger: true },
          ]}
        />
      </div>
      {showRange && (
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 overflow-x-auto px-4 pb-2.5 sm:px-6 lg:px-8 2xl:hidden">
          <span className="hidden text-xs text-ps-muted sm:inline xl:invisible">{now && <LastRefresh now={now} />}</span>
          <RangePicker className="ml-auto" />
        </div>
      )}
    </header>
  );
}
