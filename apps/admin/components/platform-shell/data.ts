'use client';
/**
 * The shell's reads of the platform insights contract (docs/platform-dash/BRIEF.md). Raw answers are cached under
 * the same keys the overview may use, and read through the defensive normalisers in lib/platform-shell.ts.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, pget, ppost } from '@/lib/platform-api';
import { normaliseNotifications, normaliseSearch, SEARCH_MIN_CHARS } from '@/lib/platform-shell';

export interface PlatformHealth {
  generatedAt?: string;
  api: 'ok' | string | null;
  database: { ok: boolean | null; latencyMs: number | null } | null;
  jobs: Array<{ name: string; lastRunAt: string | null; lastStatus: string | null; overdue: boolean | null }> | null;
  email: { provider: string | null; configured: boolean | null; lastSentAt: string | null; failures24h: number | null } | null;
  payments: { gateway: string | null; mode: string | null } | null;
  backup: { lastAt: string | null; ageHours: number | null } | null;
}

/** An endpoint the API does not have yet answers 404: shown as "not available", not as a failure. */
export const notYet = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 501);
const retry = (n: number, e: unknown) => !(e instanceof ApiError && e.status < 500) && n < 2;

export const healthKey = ['platform', 'insights', 'health'] as const;
export function usePlatformHealth() {
  return useQuery({
    queryKey: healthKey,
    queryFn: () => pget<PlatformHealth>('/insights/health'),
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry,
  });
}

export const notificationsKey = ['platform', 'notifications'] as const;
export function useNotifications() {
  return useQuery({
    queryKey: notificationsKey,
    queryFn: () => pget<unknown>('/notifications'),
    select: normaliseNotifications,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry,
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    meta: { toastError: true },
    mutationFn: (body: { ids: string[] } | { all: true }) => ppost('/notifications/read', body),
    onSettled: () => qc.invalidateQueries({ queryKey: notificationsKey }),
  });
}

export function usePlatformSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: ['platform', 'search', term],
    queryFn: () => pget<unknown>(`/search?q=${encodeURIComponent(term)}`),
    select: normaliseSearch,
    enabled: term.length >= SEARCH_MIN_CHARS,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
    retry: false,
  });
}
