'use client';
/**
 * The platform console's global date range (header selector → overview widgets). Shared contract with the
 * overview (components/platform-dash): `usePlatformRange()` returns { range, from, to, setRange, query, label }.
 *
 * Remembered per viewer in localStorage; on the overview it is also written to the URL (?range=90d or
 * ?range=custom&from=…&to=…) so a link reproduces the view. A range in the URL wins over the stored one.
 */
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DEFAULT_RANGE,
  normaliseRange,
  rangeFromSearch,
  rangeLabel,
  rangeQuery,
  searchWithRange,
  type PlatformRangeKey,
  type PlatformRangeValue,
} from '@/lib/platform-shell';

export type { PlatformRangeKey, PlatformRangeValue } from '@/lib/platform-shell';
export { rangeQuery } from '@/lib/platform-shell';

const STORE_KEY = 'ts.platform.range';
/** Pages whose address carries the range (the overview is the only page that reads it today). */
const URL_PATHS = new Set(['/platform']);

export interface PlatformRangeContext {
  range: PlatformRangeKey;
  from?: string;
  to?: string;
  /** setRange('90d') or setRange('custom', '2026-01-01', '2026-03-31'). An invalid custom range is ignored. */
  setRange: (range: PlatformRangeKey, from?: string, to?: string) => void;
  /** "range=30d" or "from=…&to=…", ready for /insights/*?{query}. */
  query: string;
  /** "Last 30 days" / "1 Jan 2026 – 31 Mar 2026". */
  label: string;
}

const Ctx = createContext<PlatformRangeContext | null>(null);

function readStored(): PlatformRangeValue | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? normaliseRange(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
function writeStored(v: PlatformRangeValue) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(v));
  } catch {
    /* private window or storage blocked: the choice lasts for this visit */
  }
}

export function PlatformRangeProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  // The console renders only in the browser (the layout waits for /auth/me), so the first state can read the
  // address and storage directly: a range in the URL wins over the stored one, which wins over the default.
  const [value, setValue] = useState<PlatformRangeValue>(() => {
    if (typeof window === 'undefined') return { range: DEFAULT_RANGE };
    return rangeFromSearch(window.location.search) ?? readStored() ?? { range: DEFAULT_RANGE };
  });
  useEffect(() => {
    const fromUrl = rangeFromSearch(window.location.search);
    if (fromUrl) writeStored(fromUrl);
  }, []);

  // Keep the overview's address in step with the selection (replaceState: no history entry per click).
  useEffect(() => {
    if (!URL_PATHS.has(path)) return;
    const next = searchWithRange(window.location.search, value);
    if (next !== window.location.search) window.history.replaceState(window.history.state, '', `${path}${next}${window.location.hash}`);
  }, [path, value]);

  const setRange = useCallback((range: PlatformRangeKey, from?: string, to?: string) => {
    const v = normaliseRange(range === 'custom' ? { range, from, to } : { range });
    if (!v) return;
    setValue(v);
    writeStored(v);
  }, []);

  const ctx = useMemo<PlatformRangeContext>(
    () => ({ range: value.range, from: value.from, to: value.to, setRange, query: rangeQuery(value), label: rangeLabel(value) }),
    [value, setRange],
  );
  return <Ctx.Provider value={ctx}>{children}</Ctx.Provider>;
}

export function usePlatformRange(): PlatformRangeContext {
  const c = useContext(Ctx);
  if (!c) throw new Error('usePlatformRange must be used inside <PlatformRangeProvider> (the platform console layout).');
  return c;
}
