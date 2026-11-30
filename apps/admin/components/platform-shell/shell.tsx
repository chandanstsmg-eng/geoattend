'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { PlatformAdmin } from '@/lib/platform-api';
import { cx } from '@/components/ui';
import { PlatformHeader } from './header';
import { SidebarBody } from './sidebar';

const COLLAPSE_KEY = 'ts.platform.sidebar';

/** Marks <html> as the platform console while mounted, so the scoped tokens in globals.css apply (portals too). */
export function usePlatformSurface() {
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.surface = 'platform';
    return () => {
      delete el.dataset.surface;
    };
  }, []);
}

/**
 * The console frame: a dark ink sidebar (collapsible on desktop, a drawer on tablets and phones) and a light
 * content sheet with the sticky header. Collapse state is remembered per viewer.
 */
export function PlatformShell({ admin, onSignOut, children }: { admin: PlatformAdmin; onSignOut: () => void; children: ReactNode }) {
  const path = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [ready, setReady] = useState(false);
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === 'collapsed');
    } catch {
      /* storage blocked: start expanded */
    }
    // Animate width changes only after the remembered state is applied, so a reload does not slide.
    const t = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(t);
  }, []);
  const toggle = () =>
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? 'expanded' : 'collapsed');
      } catch {
        /* the choice lasts for this visit */
      }
      return !c;
    });

  useEffect(() => setDrawer(false), [path]);

  return (
    <div className="min-h-dvh bg-ps-ink-900">
      <a href="#ps-main" className="sr-only z-[60] rounded-md bg-white px-3 py-2 text-sm font-medium text-ps-ink-800 focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>
      <aside
        aria-label="Sidebar"
        className={cx('fixed inset-y-0 left-0 z-40 hidden bg-ps-ink-900 lg:block', ready && 'transition-[width] duration-[240ms] ease-ps motion-reduce:transition-none', collapsed ? 'w-[72px]' : 'w-[248px]')}
      >
        <SidebarBody path={path} collapsed={collapsed} admin={admin} onSignOut={onSignOut} onToggle={toggle} />
      </aside>

      <Dialog.Root open={drawer} onOpenChange={setDrawer}>
        <Dialog.Portal>
          <Dialog.Overlay className="ga-fade fixed inset-0 z-50 bg-ps-ink-950/50 lg:hidden" />
          <Dialog.Content aria-describedby={undefined} className="ps-drawer fixed inset-y-0 left-0 z-50 w-[min(288px,86vw)] bg-ps-ink-900 shadow-ps-float outline-none lg:hidden">
            <Dialog.Title className="sr-only">Navigation</Dialog.Title>
            <Dialog.Close aria-label="Close navigation" className="absolute right-3 top-4 z-10 grid h-8 w-8 place-items-center rounded-md text-white/60 hover:bg-white/10 hover:text-white">
              <X className="h-5 w-5" aria-hidden />
            </Dialog.Close>
            <SidebarBody path={path} collapsed={false} admin={admin} onSignOut={onSignOut} onNavigate={() => setDrawer(false)} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <div className={cx('min-h-dvh lg:py-2 lg:pr-2', ready && 'transition-[padding] duration-[240ms] ease-ps motion-reduce:transition-none', collapsed ? 'lg:pl-[72px]' : 'lg:pl-[248px]')}>
        <div className="ps-sheet min-h-dvh bg-ps-canvas lg:min-h-[calc(100dvh-1rem)] lg:rounded-xl lg:shadow-[0_0_0_1px_rgb(255_255_255/0.04)]">
          <PlatformHeader admin={admin} onSignOut={onSignOut} onOpenNav={() => setDrawer(true)} showRange={path === '/platform'} />
          <main id="ps-main" tabIndex={-1} className="ps-main mx-auto max-w-[1440px] px-4 pb-16 pt-6 outline-none sm:px-6 lg:px-8 lg:pt-8">
            <div key={path} className="ps-rise">
              {children}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
