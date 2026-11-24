'use client';
/**
 * Active employees whose bank or statutory details are missing, each with a link that opens them on the
 * Employees page. One call: GET /employees/pay-identity/status (names of missing fields only, no values),
 * asking for the fields that matter while PF / ESI are deducted.
 */
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '@/lib/api';
import { missingLabel, statusFields, type PayIdentityStatus } from '@/lib/pay-identity';
import { Badge, Card, EmptyState, ErrorState, LinkButton, LoadingRows } from '../ui';

const SHOWN = 12;

function usePayIdentityGaps() {
  const settings = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get<any>('/payroll/settings') });
  // Without the settings (an error), PF / ESI numbers are simply not asked for.
  const fields = statusFields({ pf: !!settings.data?.pfEnabled, esi: !!settings.data?.esiEnabled });
  const status = useQuery({
    queryKey: ['pay-identity', 'status', fields.join(',')],
    queryFn: () => get<PayIdentityStatus>(`/employees/pay-identity/status${qs({ status: 'active', onlyMissing: true, fields: fields.join(','), limit: SHOWN })}`),
    enabled: !settings.isPending,
    staleTime: 60_000,
  });
  return {
    gaps: status.data?.items ?? [],
    incomplete: status.data?.incomplete ?? 0,
    loading: settings.isPending || status.isPending,
    error: status.error,
    retry: () => status.refetch(),
  };
}

export function MissingDetails() {
  const g = usePayIdentityGaps();
  return (
    <Card
      title="Missing bank or statutory details"
      description={`Bank account and IFSC for bank payments, PAN, and UAN / ESI number while PF / ESI are deducted.${g.incomplete ? ` ${g.incomplete} active employee${g.incomplete === 1 ? '' : 's'} to complete.` : ''}`}
      padded={false}
    >
      {g.error ? (
        <ErrorState error={g.error} onRetry={g.retry} />
      ) : g.loading ? (
        <LoadingRows rows={4} label="Checking pay details…" />
      ) : g.gaps.length === 0 ? (
        <EmptyState title="Nothing missing">Every active employee has the details needed for paying and filing.</EmptyState>
      ) : (
        <ul className="divide-y divide-gray-100">
          {g.gaps.map((e) => (
            <li key={e.employeeId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-gray-900">{e.fullName}</span>
                <span className="mt-0.5 flex flex-wrap gap-1">
                  {e.missing.map((m) => <Badge key={m} tone="amber">no {missingLabel(m)}</Badge>)}
                </span>
              </span>
              <LinkButton size="sm" href={`/employees${qs({ open: e.employeeId })}`} aria-label={`Fix pay details for ${e.fullName}`}>Fix</LinkButton>
            </li>
          ))}
          {g.incomplete > g.gaps.length && <li className="px-4 py-2.5 text-xs text-gray-500">…and {g.incomplete - g.gaps.length} more.</li>}
        </ul>
      )}
    </Card>
  );
}
