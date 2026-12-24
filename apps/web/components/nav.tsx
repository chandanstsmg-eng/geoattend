'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Languages, Menu, X } from 'lucide-react';
import { DashboardLink } from './dashboard-link';
import { Logo } from './logo';
import { DhishaaiLogo } from './dhishaai-logo';

type Props = {
  links: readonly (readonly [string, string])[];
  home: string;
  other: string;
  otherLang: string;
  t: { home: string; sections: string; lang: string; login: string; demo: string; menu: string };
};

/**
 * Sticky navigation. Clear over the hero; after the first scroll it becomes a light glass bar. The section in view
 * is marked with a sliding indicator. The phone menu is a <details>, so it also works before scripts load.
 */
export function Nav({ links, home, other, otherLang, t }: Props) {
  const [scrolled, setScrolled] = useState(false);
  const [current, setCurrent] = useState('');
  const navRef = useRef<HTMLElement>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    const ids = links.map(([h]) => h.slice(1));
    const seen = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0);
        const best = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
        setCurrent(best && best[1] > 0 ? best[0] : '');
      },
      { rootMargin: '-30% 0px -55% 0px', threshold: [0, 0.01, 0.2, 0.5] },
    );
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
    return () => {
      window.removeEventListener('scroll', onScroll);
      io.disconnect();
    };
  }, [links]);

  useEffect(() => {
    const a = navRef.current?.querySelector<HTMLAnchorElement>(`a[href="#${current}"]`);
    setBar(a ? { left: a.offsetLeft, width: a.offsetWidth } : null);
  }, [current]);

  return (
    <header className={`sticky top-0 z-40 pt-[env(safe-area-inset-top)] transition-[background-color,box-shadow,backdrop-filter] duration-500 ${scrolled ? 'nav-glass' : 'bg-transparent'}`}>
      <div className={`mx-auto flex max-w-7xl items-center gap-6 px-4 transition-[height] duration-500 sm:px-6 lg:px-8 ${scrolled ? 'h-16' : 'h-[72px]'}`}>
        <div className="flex shrink-0 items-center gap-3">
          <Link href={home} aria-label={t.home} className="shrink-0">
            <Logo className="h-9 w-auto" />
          </Link>
          {/* iamin365 is a Dhishaai product. Hidden only between lg and xl, where the full menu needs the room. */}
          <span aria-hidden className="h-6 w-px bg-navy-900/15 sm:h-8 lg:hidden xl:block" />
          <DhishaaiLogo className="h-6 w-auto sm:h-8 lg:hidden xl:block" />
        </div>
        <nav ref={navRef} className="relative hidden items-center gap-1 text-[14.5px] text-navy-900/75 lg:flex" aria-label={t.sections}>
          {links.map(([href, label]) => (
            <a key={href} href={href} aria-current={current === href.slice(1) ? 'true' : undefined} className={`relative whitespace-nowrap rounded-md px-3 py-2 transition-colors hover:text-navy-900 ${current === href.slice(1) ? 'text-navy-900' : ''}`}>
              {label}
            </a>
          ))}
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-0.5 h-[2px] rounded-full bg-accent-500 transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{ left: (bar?.left ?? 0) + 12, width: Math.max(0, (bar?.width ?? 0) - 24), opacity: bar ? 1 : 0 }}
          />
        </nav>
        <div className="ml-auto hidden items-center gap-1 lg:flex">
          <Link href={other} hrefLang={otherLang} lang={otherLang} className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm text-navy-900/75 transition-colors hover:text-navy-900">
            <Languages className="h-4 w-4" aria-hidden /> {t.lang}
          </Link>
          <DashboardLink className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-navy-900 transition-colors hover:bg-white/60">{t.login}</DashboardLink>
          <DashboardLink path="/signup" className="btn whitespace-nowrap rounded-full bg-navy-850 px-4 py-2 text-sm font-semibold text-white shadow-[0_6px_16px_-8px_rgb(6_44_64/0.7)] hover:bg-navy-900">
            {t.demo}
          </DashboardLink>
        </div>

        <details ref={menu} className="group ml-auto lg:hidden">
          <summary className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md text-navy-900" aria-label={t.menu}>
            <Menu className="h-6 w-6 group-open:hidden" aria-hidden />
            <X className="hidden h-6 w-6 group-open:block" aria-hidden />
          </summary>
          <div className="nav-glass absolute inset-x-0 top-full px-4 pb-5 pt-2">
            <nav className="flex flex-col text-base" aria-label={t.sections}>
              {links.map(([href, label]) => (
                <a key={href} href={href} onClick={() => menu.current?.removeAttribute('open')} className="border-b border-navy-900/10 py-3 text-navy-900">
                  {label}
                </a>
              ))}
              <Link href={other} hrefLang={otherLang} lang={otherLang} className="flex items-center gap-2 py-3 text-navy-900">
                <Languages className="h-4 w-4" aria-hidden /> {t.lang}
              </Link>
            </nav>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <DashboardLink className="btn inline-flex min-h-12 items-center justify-center rounded-full bg-white px-4 font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/15">{t.login}</DashboardLink>
              <DashboardLink path="/signup" className="btn inline-flex min-h-12 items-center justify-center rounded-full bg-accent-600 px-4 font-semibold text-white">
                {t.demo}
              </DashboardLink>
            </div>
          </div>
        </details>
      </div>
    </header>
  );
}
