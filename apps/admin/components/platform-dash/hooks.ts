'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePlatformRange, type PlatformRangeValue } from '@/components/platform-shell/range-context';

/** True when the viewer asked the system for less motion (re-read if they change it). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

/** Width of an element, kept up to date (charts draw to it). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * Counts from 0 to `value` once, the first time a value arrives (about 700 ms, ease-out). Later changes
 * (a refetch, another range) jump straight to the new value, so numbers never "spin" on every poll.
 * Reduced motion → the value at once.
 */
export function useCountUp(value: number | null | undefined, duration = 700): number | null {
  const reduced = useReducedMotion();
  const started = useRef(false);
  const [shown, setShown] = useState<number | null>(value ?? null);
  useEffect(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      setShown(value ?? null);
      return;
    }
    if (started.current || reduced || value === 0) {
      started.current = true;
      setShown(value);
      return;
    }
    started.current = true;
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / duration);
      const e = 1 - (1 - k) ** 3;
      setShown(k >= 1 ? value : value * e);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced, duration]);
  return shown;
}

/** Becomes true once the element is near the viewport (and stays true): for mounting below-the-fold widgets. */
export function useSeen<T extends HTMLElement>(margin = '300px') {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen(true);
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && setSeen(true), { rootMargin: margin });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen, margin]);
  return [ref, seen] as const;
}

/** A clock that ticks every `ms` (relative times stay right without refetching). */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** The global range as the insights client takes it (memoised, so query keys stay stable). */
export function useRangeValue() {
  const r = usePlatformRange();
  const value = useMemo<PlatformRangeValue>(() => ({ range: r.range, from: r.from, to: r.to }), [r.range, r.from, r.to]);
  return { value, label: r.label, query: r.query };
}
