'use client';
/**
 * Active employees whose bank or statutory details are missing, each with a link that opens them on the
 * Employees page. There is no list endpoint for pay identity yet, so each employee's record is read on
 * its own, for the first MAX employees only (said on the card). Replace usePayIdentityGaps with one call
 * when the API offers it.
 */
import { useQueries, useQuery } from '@tanstack/react-query';
import { get, qs } from '@/lib/api';
import { missingIdentity, type PayIdentity } from '@/lib/pay-identity';
import { Badge, Card, EmptyState, ErrorState, LinkButton, LoadingRows } from '../ui';

const MAX = 60;

function usePayIdentityGaps() {
  const employees = useQuery({ queryKey: ['employees', 'active-for-pay'], queryFn: () => get<any[]>(`/employees${qs({ status: 'active' })}`), staleTime: 5 * 60_000 });
  const settings = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get<any>('/payroll/settings') });
  const list = (employees.data ?? []).filter((e) => e.is_active !== false);
  const checked = list.slice(0, MAX);
  const ids = useQueries({
    queries: checked.map((e) => ({ queryKey: ['pay-identity', e.id], queryFn: () => get<PayIdentity>(`/employees/${e.id}/pay-identity`), staleTime: 5 * 60_000 })),
  });
  const statutory = { pf: !!settings.data?.pfEnabled, esi: !!settings.data?.esiEnabled };
  const gaps = checked
    .map((e, i) => ({ e, missing: ids[i]?.data ? missingIdentity(ids[i]!.data, statutory) : [] }))
    .filter((g) => g.missing.length > 0);
  return {
    gaps,
    total: list.length,
    checked: checked.length,
    loading: employees.isLoading || ids.some((q) => q.isLoading),
    error: employees.error ?? ids.find((q) => q.error)?.error ?? null,
    retry: () => employees.refetch(),
  };
}

export function MissingDetails() {
  const g = usePayIdentityGaps();
  return (
    <Card
      title="Missing bank or statutory details"
      description={g.total > g.checked ? `First ${g.checked} of ${g.total} active employees checked.` : 'Bank account and IFSC for bank payments, PAN, and UAN / ESI number while PF / ESI are deducted.'}
      padded={false}
    >
      {g.error ? (
        <ErrorState error={g.error} onRetry={g.retry} />
      ) : g.loading ? (
        <LoadingRows rows={4} label="Checking pay details…" />
      ) : g.gaps.length === 0 ? (
        <EmptyState title="Nothing missing">Every employee checked has the details needed for paying and filing.</EmptyState>
      ) : (
        <ul className="divide-y divide-gray-100">
          {g.gaps.slice(0, 12).map(({ e, missing }) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-gray-900">{e.full_name}</span>
                <span className="mt-0.5 flex flex-wrap gap-1">
                  {missing.map((m) => <Badge key={m} tone="amber">no {m}</Badge>)}
                </span>
              </span>
              <LinkButton size="sm" href={`/employees${qs({ open: e.id })}`} aria-label={`Fix pay details for ${e.full_name}`}>Fix</LinkButton>
            </li>
          ))}
          {g.gaps.length > 12 && <li className="px-4 py-2.5 text-xs text-gray-500">…and {g.gaps.length - 12} more.</li>}
        </ul>
      )}
    </Card>
  );
}
