'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, Building, CornerDownLeft, CreditCard, FileText, History, Plus, ReceiptText, ScrollText, Search, TriangleAlert, UserRound, X, type LucideIcon } from 'lucide-react';
import { errorMessage, type PlatformAdmin } from '@/lib/platform-api';
import { useDebounced } from '@/lib/use-debounced';
import { matchesQuery, SEARCH_GROUP_LABEL, SEARCH_MIN_CHARS, type SearchGroup } from '@/lib/platform-shell';
import { highlightParts, parseRecent, pushRecent, recentKey } from '@/lib/platform-shell-search';
import { cx } from '@/components/ui';
import { NAV } from './nav';
import { notYet, usePlatformSearch } from './data';

interface Entry {
  id: string;
  section: string;
  title: string;
  subtitle?: string | null;
  icon: LucideIcon;
  keywords?: string;
  /** Opens this console page… */
  href?: string;
  /** …or puts this text back in the search box (a recent search). */
  fill?: string;
  /** A record found by the API (remembered as a recent search when opened). */
  record?: boolean;
}

const ACTIONS: Entry[] = [
  { id: 'a:new', section: 'Quick actions', title: 'Create company', subtitle: 'Add a customer company and invite its owner', href: '/platform/companies/new', icon: Plus, keywords: 'new add onboard' },
  { id: 'a:companies', section: 'Quick actions', title: 'View companies', subtitle: 'Every customer company', href: '/platform/companies', icon: Building, keywords: 'list customers' },
  { id: 'a:subs', section: 'Quick actions', title: 'Manage subscriptions', subtitle: 'Invoices, payments, renewals and plans', href: '/platform/billing', icon: CreditCard, keywords: 'billing subscriptions renewals invoices payments open' },
  { id: 'a:ending', section: 'Quick actions', title: 'Subscriptions ending soon', subtitle: 'Companies whose renewal date is close', href: '/platform/companies?status=EXPIRING', icon: TriangleAlert, keywords: 'manage subscriptions renewals expiring' },
  { id: 'a:expired', section: 'Quick actions', title: 'Expired subscriptions', subtitle: 'Companies that are read-only', href: '/platform/companies?status=EXPIRED', icon: TriangleAlert, keywords: 'manage subscriptions lapsed' },
  { id: 'a:overdue', section: 'Quick actions', title: 'Overdue invoices', subtitle: 'Past their due date and unpaid', href: '/platform/billing?view=overdue', icon: ReceiptText, keywords: 'billing late unpaid' },
  { id: 'a:audit', section: 'Quick actions', title: 'Audit log', subtitle: 'Who changed what, and when', href: '/platform/audit', icon: ScrollText, keywords: 'history logs' },
];
// Every console section (Overview, Companies, Billing, Plans, Editions, E-mails, Settings, Audit log, Account).
const SECTIONS: Entry[] = NAV.map((n) => ({ id: `n:${n.href}`, section: 'Go to', title: n.label, subtitle: n.hint, href: n.href, icon: n.icon, keywords: n.keywords }));
const HIT_ICON: Record<SearchGroup, LucideIcon> = { companies: Building, admins: UserRound, subscriptions: FileText, invoices: ReceiptText };
const HIT_SECTION: Record<SearchGroup, string> = { ...SEARCH_GROUP_LABEL, admins: 'Administrators' };

const typingInField = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** The matched words of `text` in <mark>. */
function Hl({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  return (
    <>
      {highlightParts(text, q).map((p, i) =>
        p.match ? (
          <mark key={i} className="rounded-[3px] bg-ps-cyan-300/40 px-px text-inherit">
            {p.text}
          </mark>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * Ctrl/⌘ + K or "/": search companies, company administrators, subscriptions and invoices (GET /search), plus
 * quick actions and every console section. Arrow keys move, Enter opens, Escape closes (focus returns to the
 * trigger; Radix traps focus inside while open). Full screen on phones.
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
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typingInField(e.target)) {
        e.preventDefault();
        onOpenChange(true);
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
        aria-haspopup="dialog"
        aria-keyshortcuts={mac ? 'Meta+K /' : 'Control+K /'}
        className="group flex h-9 shrink-0 items-center gap-2 rounded-lg text-ps-muted transition-[background-color,box-shadow,color,border-color] duration-150 hover:text-ps-ink-800 max-md:w-9 max-md:justify-center max-md:hover:bg-white max-md:hover:shadow-ps-raised md:w-60 md:border md:border-ps-line md:bg-white md:px-3 md:shadow-ps-raised md:hover:border-ps-line-strong lg:w-72"
      >
        <Search className="h-4 w-4 shrink-0" strokeWidth={1.9} aria-hidden />
        <span className="sr-only md:not-sr-only md:flex-1 md:truncate md:text-left md:text-[13px]">Search companies, invoices…</span>
        <kbd aria-hidden className="hidden rounded border border-ps-line bg-ps-sunken px-1.5 font-sans text-[10.5px] font-medium leading-5 md:block">
          {mac ? '⌘ K' : 'Ctrl K'}
        </kbd>
      </button>
      <PaletteDialog open={open} onOpenChange={onOpenChange} />
    </>
  );
}

function PaletteDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const term = useDebounced(q, 250).trim();
  const search = usePlatformSearch(term);
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const storageKey = useCallback(() => recentKey(qc.getQueryData<{ admin: PlatformAdmin }>(['platform', 'me'])?.admin?.id), [qc]);
  useEffect(() => {
    if (!open) {
      setQ('');
      return;
    }
    try {
      setRecent(parseRecent(localStorage.getItem(storageKey())));
    } catch {
      setRecent([]);
    }
  }, [open, storageKey]);
  const remember = (text: string) => {
    const next = pushRecent(recent, text);
    setRecent(next);
    try {
      localStorage.setItem(storageKey(), JSON.stringify(next));
    } catch {
      /* private window or blocked storage: recent searches just are not kept */
    }
  };
  const forget = () => {
    setRecent([]);
    try {
      localStorage.removeItem(storageKey());
    } catch {
      /* ignore */
    }
  };

  const typed = q.trim();
  const settled = term === typed;
  const entries = useMemo(() => {
    const local = [...ACTIONS, ...SECTIONS].filter((e) => !typed || matchesQuery(`${e.title} ${e.subtitle ?? ''} ${e.keywords ?? ''}`, typed));
    if (!typed) return [...recent.map((r): Entry => ({ id: `r:${r}`, section: 'Recent searches', title: r, icon: History, fill: r })), ...local];
    const hits: Entry[] =
      term.length >= SEARCH_MIN_CHARS && typed.length >= SEARCH_MIN_CHARS
        ? (search.data ?? []).map((h) => ({ id: h.id, section: HIT_SECTION[h.group], title: h.title, subtitle: h.subtitle, href: h.href, icon: HIT_ICON[h.group], record: true }))
        : [];
    // With a query: the records searched for first, then matching actions and sections.
    return [...hits, ...local];
  }, [typed, term, search.data, recent]);

  const groups = useMemo(() => {
    const out: Array<{ section: string; items: Array<{ e: Entry; i: number }> }> = [];
    entries.forEach((e, i) => {
      const last = out[out.length - 1];
      if (last && last.section === e.section) last.items.push({ e, i });
      else out.push({ section: e.section, items: [{ e, i }] });
    });
    return out;
  }, [entries]);

  useEffect(() => setActive(0), [typed, search.data]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const go = (e: Entry | undefined) => {
    if (!e) return;
    if (e.fill !== undefined) {
      setQ(e.fill);
      inputRef.current?.focus();
      return;
    }
    if (e.record && typed.length >= SEARCH_MIN_CHARS) remember(typed);
    onOpenChange(false);
    if (e.href) router.push(e.href);
  };

  const onKey = (ev: React.KeyboardEvent) => {
    const n = entries.length;
    if (ev.key === 'Enter' && n === 0 && typed.length >= SEARCH_MIN_CHARS) return ev.preventDefault();
    if (!n) return;
    if (ev.key === 'ArrowDown') (ev.preventDefault(), setActive((a) => (a + 1) % n));
    else if (ev.key === 'ArrowUp') (ev.preventDefault(), setActive((a) => (a - 1 + n) % n));
    else if (ev.key === 'PageDown') (ev.preventDefault(), setActive((a) => Math.min(n - 1, a + 5)));
    else if (ev.key === 'PageUp') (ev.preventDefault(), setActive((a) => Math.max(0, a - 5)));
    else if (ev.key === 'Home' && ev.ctrlKey) (ev.preventDefault(), setActive(0));
    else if (ev.key === 'End' && ev.ctrlKey) (ev.preventDefault(), setActive(n - 1));
    else if (ev.key === 'Enter') (ev.preventDefault(), go(entries[active]));
  };

  const searching = typed.length >= SEARCH_MIN_CHARS && (search.isFetching || !settled);
  const hitCount = typed.length >= SEARCH_MIN_CHARS && settled && !search.isFetching ? (search.data?.length ?? 0) : null;
  const status =
    typed.length === 1
      ? 'Type one more letter to search records.'
      : searching
        ? 'Searching…'
        : typed.length >= SEARCH_MIN_CHARS && search.error
          ? notYet(search.error)
            ? 'Record search is not available on this API yet; sections and actions still work.'
            : errorMessage(search.error)
          : hitCount === 0
            ? `No company, administrator, subscription or invoice matches “${typed}”.`
            : hitCount
              ? `${hitCount} record${hitCount === 1 ? '' : 's'} found.`
              : '';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ga-fade fixed inset-0 z-50 bg-ps-ink-950/45 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus();
          }}
          className="ps-drop fixed inset-0 z-50 flex flex-col overflow-hidden bg-white shadow-ps-float sm:inset-auto sm:left-1/2 sm:top-[12vh] sm:max-h-[min(36rem,80dvh)] sm:w-[calc(100vw-2rem)] sm:max-w-[38rem] sm:-translate-x-1/2 sm:rounded-xl"
          style={{ transformOrigin: 'top center' }}
        >
          <Dialog.Title className="sr-only">Search and commands</Dialog.Title>
          <div className="flex items-center gap-3 border-b border-ps-line px-4">
            <Search className={cx('h-[18px] w-[18px] shrink-0 text-ps-muted transition-colors', searching && 'text-ps-blue-600 motion-safe:animate-pulse')} aria-hidden />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKey}
              role="combobox"
              aria-expanded
              aria-controls={`${id}-list`}
              aria-activedescendant={entries[active] ? `${id}-${active}` : undefined}
              aria-autocomplete="list"
              aria-label="Search companies, administrators, subscriptions and invoices, or type a command"
              placeholder="Search companies, admins, invoices…"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="go"
              maxLength={100}
              className="h-14 min-w-0 flex-1 border-0 bg-transparent text-[16px] text-ps-text !shadow-none !outline-none !ring-0 placeholder:text-ps-muted sm:text-[15px]"
            />
            {q && (
              <button type="button" onClick={() => (setQ(''), inputRef.current?.focus())} className="grid h-7 w-7 place-items-center rounded-md text-ps-muted hover:bg-gray-100 hover:text-ps-ink-800" aria-label="Clear search">
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
            <kbd className="hidden rounded border border-ps-line px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-ps-muted sm:block">Esc</kbd>
            <Dialog.Close className="-mr-1 rounded-md px-2 py-1 text-[13px] font-medium text-ps-blue-600 hover:bg-ps-blue-50 sm:hidden">Cancel</Dialog.Close>
          </div>

          <p role="status" aria-live="polite" className={cx('px-4 text-xs text-ps-muted', status ? 'pb-0.5 pt-2.5' : 'sr-only')}>
            {status}
          </p>

          <div ref={listRef} id={`${id}-list`} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 pt-1">
            {groups.map((g) => (
              <div key={g.section} role="group" aria-labelledby={`${id}-g-${g.section}`}>
                <div id={`${id}-g-${g.section}`} role="presentation" className="flex items-center justify-between px-4 pb-1 pt-3 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ps-muted">
                  <span>{g.section}</span>
                  {g.section === 'Recent searches' && (
                    <button type="button" tabIndex={-1} onClick={forget} className="normal-case tracking-normal text-ps-muted hover:text-ps-ink-800 hover:underline">
                      Clear
                    </button>
                  )}
                </div>
                {g.items.map(({ e, i }) => {
                  const Icon = e.icon;
                  const on = i === active;
                  return (
                    <div
                      key={e.id}
                      id={`${id}-${i}`}
                      data-index={i}
                      role="option"
                      aria-selected={on}
                      onMouseMove={() => !on && setActive(i)}
                      onClick={() => go(e)}
                      className={cx('mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-100', on ? 'bg-ps-blue-50 text-ps-ink-800' : 'text-ps-text')}
                    >
                      <span className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-md border transition-colors duration-100', on ? 'border-ps-blue-100 bg-white text-ps-blue-600' : 'border-ps-line bg-ps-sunken text-ps-muted')}>
                        <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium">
                          <Hl text={e.title} q={e.fill !== undefined ? '' : typed} />
                        </span>
                        {e.subtitle && (
                          <span className="block truncate text-xs text-ps-muted">
                            <Hl text={e.subtitle} q={e.record ? typed : ''} />
                          </span>
                        )}
                      </span>
                      {on ? <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-ps-blue-600" aria-hidden /> : <ArrowRight className="h-3.5 w-3.5 shrink-0 text-transparent" aria-hidden />}
                    </div>
                  );
                })}
              </div>
            ))}
            {entries.length === 0 && typed.length > 0 && !searching && (
              <div className="px-6 py-10 text-center">
                <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-ps-sunken text-ps-muted">
                  <Search className="h-5 w-5" aria-hidden />
                </div>
                <p className="text-[13px] font-medium text-ps-ink-800">Nothing matches “{typed}”</p>
                <p className="mt-1 text-xs text-ps-muted">Try a company name, an owner’s e-mail or an invoice number.</p>
              </div>
            )}
          </div>

          <div className="hidden items-center gap-4 border-t border-ps-line bg-ps-sunken px-4 py-2 text-[11px] text-ps-muted sm:flex">
            <span>
              <kbd className="font-sans font-semibold">↑ ↓</kbd> move
            </span>
            <span>
              <kbd className="font-sans font-semibold">Enter</kbd> open
            </span>
            <span>
              <kbd className="font-sans font-semibold">Esc</kbd> close
            </span>
            <span className="ml-auto">
              Press <kbd className="font-sans font-semibold">/</kbd> anywhere to search
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
