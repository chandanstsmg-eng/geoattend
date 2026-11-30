'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Building, CornerDownLeft, CreditCard, FileText, Plus, ReceiptText, ScrollText, Search, TriangleAlert, UserRound, type LucideIcon } from 'lucide-react';
import { errorMessage } from '@/lib/platform-api';
import { useDebounced } from '@/lib/use-debounced';
import { matchesQuery, SEARCH_GROUP_LABEL, SEARCH_MIN_CHARS, type SearchGroup } from '@/lib/platform-shell';
import { cx } from '@/components/ui';
import { NAV } from './nav';
import { notYet, usePlatformSearch } from './data';

interface Entry {
  id: string;
  section: string;
  title: string;
  subtitle?: string | null;
  href: string;
  icon: LucideIcon;
  keywords?: string;
}

const ACTIONS: Entry[] = [
  { id: 'a:new', section: 'Quick actions', title: 'Create company', subtitle: 'Add a customer company and invite its owner', href: '/platform/companies/new', icon: Plus, keywords: 'new add onboard' },
  { id: 'a:companies', section: 'Quick actions', title: 'View companies', subtitle: 'Every customer company', href: '/platform/companies', icon: Building, keywords: 'list customers' },
  { id: 'a:ending', section: 'Quick actions', title: 'Subscriptions ending soon', subtitle: 'Companies whose renewal date is close', href: '/platform/companies?status=EXPIRING', icon: TriangleAlert, keywords: 'manage subscriptions renewals expiring' },
  { id: 'a:expired', section: 'Quick actions', title: 'Expired subscriptions', subtitle: 'Companies that are read-only', href: '/platform/companies?status=EXPIRED', icon: TriangleAlert, keywords: 'manage subscriptions lapsed' },
  { id: 'a:billing', section: 'Quick actions', title: 'Open billing', subtitle: 'Outstanding invoices and reconciliation', href: '/platform/billing', icon: CreditCard, keywords: 'invoices payments' },
  { id: 'a:overdue', section: 'Quick actions', title: 'Overdue invoices', subtitle: 'Past their due date and unpaid', href: '/platform/billing?view=overdue', icon: ReceiptText, keywords: 'billing late unpaid' },
  { id: 'a:audit', section: 'Quick actions', title: 'Audit log', subtitle: 'Who changed what, and when', href: '/platform/audit', icon: ScrollText, keywords: 'history' },
];
const SECTIONS: Entry[] = NAV.map((n) => ({ id: `n:${n.href}`, section: 'Go to', title: n.label, subtitle: n.hint, href: n.href, icon: n.icon, keywords: n.keywords }));
const HIT_ICON: Record<SearchGroup, LucideIcon> = { companies: Building, admins: UserRound, subscriptions: FileText, invoices: ReceiptText };

/**
 * Ctrl/⌘ + K: search companies, company administrators, subscriptions and invoices (GET /search), plus quick
 * actions and every console section. Arrow keys move, Enter opens, Escape closes (focus returns to the trigger).
 */
export default function CommandPalette() {
  const [open, onOpenChange] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label="Search and commands"
        aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
        className="group flex h-9 shrink-0 items-center gap-2 rounded-lg text-ps-muted transition-[background-color,box-shadow,color] duration-150 hover:text-ps-ink-800 max-md:w-9 max-md:justify-center max-md:hover:bg-white max-md:hover:shadow-ps-raised md:w-56 md:border md:border-ps-line md:bg-white md:px-3 md:shadow-ps-raised md:hover:border-ps-line-strong lg:w-64"
      >
        <Search className="h-4 w-4 shrink-0" strokeWidth={1.9} aria-hidden />
        <span className="hidden flex-1 truncate text-left text-[13px] md:block">Search or jump to…</span>
        <kbd className="hidden rounded border border-ps-line bg-ps-sunken px-1.5 font-sans text-[10.5px] font-medium leading-5 md:block">{mac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <PaletteDialog open={open} onOpenChange={onOpenChange} />
    </>
  );
}

function PaletteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const term = useDebounced(q, 200).trim();
  const search = usePlatformSearch(term);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  const entries = useMemo(() => {
    const typed = q.trim();
    const local = [...ACTIONS, ...SECTIONS].filter((e) => !typed || matchesQuery(`${e.title} ${e.subtitle ?? ''} ${e.keywords ?? ''}`, typed));
    const hits: Entry[] =
      term.length >= SEARCH_MIN_CHARS && typed.length >= SEARCH_MIN_CHARS
        ? (search.data ?? []).map((h) => ({ id: h.id, section: SEARCH_GROUP_LABEL[h.group], title: h.title, subtitle: h.subtitle, href: h.href, icon: HIT_ICON[h.group] }))
        : [];
    // With a query, records first (what was searched for), then matching actions and sections.
    return typed ? [...hits, ...local] : local;
  }, [q, term, search.data]);

  useEffect(() => setActive(0), [q, search.data]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (e: Entry | undefined) => {
    if (!e) return;
    onOpenChange(false);
    router.push(e.href);
  };

  const onKey = (ev: React.KeyboardEvent) => {
    const n = entries.length;
    if (!n) return;
    if (ev.key === 'ArrowDown') (ev.preventDefault(), setActive((a) => (a + 1) % n));
    else if (ev.key === 'ArrowUp') (ev.preventDefault(), setActive((a) => (a - 1 + n) % n));
    else if (ev.key === 'Home' && ev.ctrlKey) (ev.preventDefault(), setActive(0));
    else if (ev.key === 'End' && ev.ctrlKey) (ev.preventDefault(), setActive(n - 1));
    else if (ev.key === 'Enter') (ev.preventDefault(), go(entries[active]));
  };

  const typed = q.trim();
  const searching = typed.length >= SEARCH_MIN_CHARS && (search.isFetching || term !== typed);
  let lastSection = '';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ga-fade fixed inset-0 z-50 bg-ps-ink-950/45 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="ps-drop fixed left-1/2 top-[10vh] z-50 flex max-h-[min(34rem,80dvh)] w-[calc(100vw-1.5rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-xl bg-white shadow-ps-float sm:top-[14vh]"
          style={{ transformOrigin: 'top center' }}
        >
          <Dialog.Title className="sr-only">Search and commands</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-ps-line px-4">
            <Search className={cx('h-[18px] w-[18px] shrink-0 text-ps-muted', searching && 'animate-pulse')} aria-hidden />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKey}
              role="combobox"
              aria-expanded
              aria-controls={`${id}-list`}
              aria-activedescendant={entries[active] ? `${id}-${active}` : undefined}
              aria-autocomplete="list"
              aria-label="Search companies, administrators, subscriptions and invoices, or type a command"
              placeholder="Search companies, admins, invoices… or jump to"
              className="h-14 min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ps-text outline-none placeholder:text-ps-muted focus-visible:shadow-none"
            />
            <kbd className="hidden rounded border border-ps-line px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-ps-muted sm:block">Esc</kbd>
          </div>

          <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto py-2">
            {typed.length === 1 && <p className="px-4 pb-1 pt-1 text-xs text-ps-muted">Type one more letter to search records.</p>}
            {typed.length >= SEARCH_MIN_CHARS && search.error && (
              <p className="px-4 py-2 text-xs text-ps-muted">{notYet(search.error) ? 'Record search is not available on this API yet; sections and actions still work.' : errorMessage(search.error)}</p>
            )}
            {typed.length >= SEARCH_MIN_CHARS && !searching && !search.error && search.data?.length === 0 && (
              <p className="px-4 py-2 text-xs text-ps-muted">No company, administrator, subscription or invoice matches “{typed}”.</p>
            )}
            {entries.map((e, i) => {
              const head = e.section !== lastSection ? e.section : null;
              lastSection = e.section;
              const Icon = e.icon;
              const on = i === active;
              return (
                <div key={e.id}>
                  {head && <div role="presentation" className="px-4 pb-1 pt-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ps-muted first:pt-1">{head}</div>}
                  <div
                    id={`${id}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => !on && setActive(i)}
                    onClick={() => go(e)}
                    className={cx('mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2', on ? 'bg-ps-blue-50 text-ps-ink-800' : 'text-ps-text')}
                  >
                    <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-md border', on ? 'border-ps-blue-100 bg-white text-ps-blue-600' : 'border-ps-line bg-ps-sunken text-ps-muted')}>
                      <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium">{e.title}</span>
                      {e.subtitle && <span className="block truncate text-xs text-ps-muted">{e.subtitle}</span>}
                    </span>
                    {on ? <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-ps-blue-600" aria-hidden /> : <ArrowRight className="h-3.5 w-3.5 shrink-0 text-transparent" aria-hidden />}
                  </div>
                </div>
              );
            })}
            {entries.length === 0 && typed.length > 0 && !searching && !search.error && search.data?.length !== 0 && (
              <p className="px-4 py-6 text-center text-xs text-ps-muted">Nothing matches “{typed}”.</p>
            )}
          </div>

          <div className="hidden items-center gap-4 border-t border-ps-line bg-ps-sunken px-4 py-2 text-[11px] text-ps-muted sm:flex">
            <span><kbd className="font-sans font-semibold">↑ ↓</kbd> move</span>
            <span><kbd className="font-sans font-semibold">Enter</kbd> open</span>
            <span><kbd className="font-sans font-semibold">Esc</kbd> close</span>
            <span className="ml-auto">Records are searched from 2 letters</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
