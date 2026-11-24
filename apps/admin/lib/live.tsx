'use client';
/**
 * Live connection to the API's Server-Sent Events stream. Each event
 * invalidates the affected react-query caches; the UI exposes the connection
 * state so a broken stream is shown as "Reconnecting", never as live data.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';

type LiveState = 'connecting' | 'live' | 'reconnecting';
const LiveContext = createContext<{ state: LiveState; lastEventAt: number | null }>({ state: 'connecting', lastEventAt: null });

/** `enabled: false` (an accountant: the API has no stream for them) opens no connection at all. */
export function LiveProvider({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');
  const [lastEventAt, setLast] = useState<number | null>(null);
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    // Back off 3 s → 6 → 12 → … → 60 s while the API is down, so a stopped API
    // does not flood both terminals with 502s; reset once the stream says hello.
    let delay = 3000;
    let connectedBefore = false;

    // Coalesce bursts (e.g. a batch upload of 50 readings) into one refetch per key.
    const invalidate = (...keys: string[]) => {
      keys.forEach((k) => pending.current.add(k));
      if (timer.current) return;
      timer.current = setTimeout(() => {
        for (const k of pending.current) qc.invalidateQueries({ queryKey: [k] });
        pending.current.clear();
        timer.current = null;
      }, 400);
    };

    const connect = () => {
      es = new EventSource('/api/v1/notifications/stream');
      es.addEventListener('hello', () => {
        setState('live');
        delay = 3000;
        // After a reconnect, anything may have changed. The first connection has nothing to catch up on:
        // refreshing then fetched everything the page had only just loaded.
        if (connectedBefore) invalidate('live', 'overview', 'notifications', 'unread', 'attendance', 'absences', 'demo', 'overtime');
        connectedBefore = true;
      });
      es.addEventListener('session.updated', () => {
        setLast(Date.now());
        invalidate('live', 'overview', 'demo', 'session');
      });
      es.addEventListener('notification.created', () => {
        setLast(Date.now());
        invalidate('notifications', 'unread', 'overview', 'absences', 'demo', 'reviews', 'overtime', 'approvals');
      });
      es.addEventListener('attendance.recorded', () => {
        setLast(Date.now());
        invalidate('attendance', 'overview', 'live', 'demo');
      });
      es.addEventListener('workplace.updated', () => invalidate('workplaces', 'live'));
      es.onerror = () => {
        setState('reconnecting');
        es?.close();
        if (closed) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 60_000);
      };
    };
    // A page kept in the back/forward cache would otherwise hold its stream open
    // (browsers allow only ~6 connections per host), so close on pagehide.
    const onHide = () => {
      es?.close();
      if (retry) clearTimeout(retry);
    };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted && !closed) connect();
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    connect();
    return () => {
      closed = true;
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      es?.close();
      if (retry) clearTimeout(retry);
    };
  }, [qc, enabled]);

  return <LiveContext.Provider value={{ state, lastEventAt }}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);
