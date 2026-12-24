'use client';
import Link from 'next/link';
import { useLayoutEffect, useRef, useState } from 'react';
import { LogOut, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { PlatformAdmin } from '@/lib/platform-api';
import { initials } from '@/lib/platform-shell';
import { cx } from '@/components/ui';
import { Lockup, Mark } from '@/components/brand';
import { isActive, NAV, NAV_GROUP_LABEL, type NavItem } from './nav';

export const SIDEBAR_W = 248;
export const SIDEBAR_W_COLLAPSED = 72;

/** The PLATFORM tag beside the logo: tells iamin365 staff at a glance they are not in a company's dashboard. */
export function PlatformTag({ className }: { className?: string }) {
  return (
    <span className={cx('rounded-[5px] border border-ps-cyan-400/40 bg-ps-cyan-400/10 px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.12em] text-ps-cyan-300', className)}>
      Platform
    </span>
  );
}

export function Avatar({ admin, className }: { admin: Pick<PlatformAdmin, 'fullName' | 'email'>; className?: string }) {
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-ps-blue-500 to-ps-cyan-500 font-semibold text-white', className ?? 'h-8 w-8 text-xs')}>
      {initials(admin.fullName, admin.email)}
    </span>
  );
}

/**
 * The navigation itself, shared by the desktop sidebar and the phone drawer. One marker slides to the active item
 * (measured, so it follows any item height); collapsed, each item shows its name in a tooltip on hover or focus.
 */
export function SidebarBody({
  path,
  collapsed,
  admin,
  onSignOut,
  onToggle,
  onNavigate,
}: {
  path: string;
  collapsed: boolean;
  admin: PlatformAdmin;
  onSignOut: () => void;
  /** Absent in the drawer, which has its own close button. */
  onToggle?: () => void;
  onNavigate?: () => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  const [marker, setMarker] = useState<{ top: number; height: number } | null>(null);
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  const activeHref = NAV.find((n) => isActive(n.href, path))?.href;

  useLayoutEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el) return setMarker(null);
    const measure = () => setMarker({ top: el.offsetTop, height: el.offsetHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [activeHref, collapsed]);

  const showTip = (n: NavItem, el: HTMLElement) => {
    if (!collapsed) return;
    const r = el.getBoundingClientRect();
    setTip({ label: n.label, top: r.top + r.height / 2 });
  };

  const groups = (['main', 'configure', 'you'] as const).map((g) => ({ g, items: NAV.filter((n) => n.group === g) }));

  return (
    <div className="flex h-full flex-col">
      {/* Brand */}
      <div className={cx('flex h-16 shrink-0 items-center', collapsed ? 'justify-center px-2' : 'gap-2.5 px-5')}>
        {/* Named by its visible text ("iamin365 Platform"), plus where it goes. */}
        <Link href="/platform" onClick={onNavigate} className="flex min-w-0 items-center gap-2.5 rounded-md">
          {collapsed ? <Mark light className="h-8 w-8" /> : <Lockup inverse className="block h-8 w-[121px] shrink-0" />}
          <span className="sr-only">iamin365 </span>
          {collapsed ? <span className="sr-only">Platform</span> : <PlatformTag />}
          <span className="sr-only">: overview</span>
        </Link>
      </div>

      <nav ref={navRef} aria-label="Platform" className="ps-scroll-dark relative flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-2">
        {marker && (
          <span
            aria-hidden
            className="pointer-events-none absolute left-3 right-3 rounded-lg bg-white/[0.07] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)] transition-[transform,height] duration-[260ms] ease-ps motion-reduce:transition-none"
            style={{ transform: `translateY(${marker.top}px)`, height: marker.height, top: 0 }}
          >
            <span className="absolute -left-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-ps-cyan-400" />
          </span>
        )}
        {groups.map(({ g, items }, gi) => (
          <div key={g} className={gi ? 'mt-5' : undefined}>
            {collapsed ? (
              gi > 0 && <div aria-hidden className="mx-3 mb-3 border-t border-white/[0.07]" />
            ) : (
              <div className="mb-1.5 px-3 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-white/35">{NAV_GROUP_LABEL[g]}</div>
            )}
            <ul className="space-y-0.5">
              {items.map((n) => {
                const on = n.href === activeHref;
                const Icon = n.icon;
                return (
                  <li key={n.href}>
                    <Link
                      href={n.href}
                      aria-current={on ? 'page' : undefined}
                      aria-label={collapsed ? n.label : undefined}
                      onClick={onNavigate}
                      onMouseEnter={(e) => showTip(n, e.currentTarget)}
                      onMouseLeave={() => setTip(null)}
                      onFocus={(e) => showTip(n, e.currentTarget)}
                      onBlur={() => setTip(null)}
                      className={cx(
                        'group relative flex h-10 items-center rounded-lg text-[13.5px] font-medium transition-colors duration-150',
                        collapsed ? 'justify-center' : 'gap-3 px-3',
                        on ? 'text-white' : 'text-white/60 hover:bg-white/[0.04] hover:text-white',
                      )}
                    >
                      <Icon className={cx('h-[18px] w-[18px] shrink-0 transition-colors', on ? 'text-ps-cyan-300' : 'text-white/50 group-hover:text-white/80')} strokeWidth={1.75} aria-hidden />
                      {!collapsed && <span className="truncate">{n.label}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* You */}
      <div className="shrink-0 border-t border-white/[0.07] p-3">
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            className={cx('mb-2 flex h-9 w-full items-center rounded-lg text-[13px] text-white/50 transition-colors hover:bg-white/[0.04] hover:text-white', collapsed ? 'justify-center' : 'gap-3 px-3')}
          >
            {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden /> : <PanelLeftClose className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden />}
            {!collapsed && <span>Collapse</span>}
          </button>
        )}
        <div className={cx('flex items-center rounded-lg bg-white/[0.035] p-2', collapsed ? 'flex-col gap-2' : 'gap-2.5')}>
          <Avatar admin={admin} />
          {!collapsed && (
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-[13px] font-medium text-white">{admin.fullName}</div>
              <div className="truncate text-[11.5px] text-white/45">{admin.email}</div>
            </div>
          )}
          <button
            type="button"
            onClick={onSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-white/50 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      </div>

      {collapsed && tip && (
        <div
          role="tooltip"
          className="ps-drop pointer-events-none fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-md bg-ps-ink-950 px-2.5 py-1 text-xs font-medium text-white shadow-ps-float"
          style={{ top: tip.top, left: SIDEBAR_W_COLLAPSED + 6, transformOrigin: 'left center' }}
        >
          {tip.label}
        </div>
      )}
    </div>
  );
}
