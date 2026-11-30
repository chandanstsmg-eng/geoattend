'use client';
/**
 * GET /insights/payments for the header's range, shared by the financial command centre and the renewals
 * widget (same query key, so the page makes one request for both).
 */
import { useQuery } from '@tanstack/react-query';
import { fetchPayments, forecastPaise, insightKey, type PaymentsInsights } from '@/lib/platform-insights';
import { useRangeValue } from '../hooks';

export function usePayments() {
  const { value, label } = useRangeValue();
  const q = useQuery({ queryKey: insightKey('payments', value), queryFn: () => fetchPayments(value), staleTime: 60_000 });
  return { ...q, rangeLabel: label };
}

/** "Dec 2026" from "2026-12" / "2026-12-01". */
export function monthLabel(month: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(month);
  if (!m) return month;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

type ForecastRow = PaymentsInsights['forecast'][number] & { scheduledPaise?: number; instalments?: number };
/** The API sends { month, instalments, scheduledPaise }; the shared type also allows paise / amountPaise / count. */
export const forecastAmount = (f: ForecastRow) => f.scheduledPaise ?? forecastPaise(f);
export const forecastCount = (f: ForecastRow): number | null => f.instalments ?? f.count ?? null;
