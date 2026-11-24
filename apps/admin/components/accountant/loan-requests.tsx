'use client';
/**
 * The accountant dashboard's advances and loans: how many requests wait for the accountant's final
 * approval (with the first few), and what active loans and advances still have outstanding.
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '@/lib/api';
import { rupees, totalOutstanding, TYPE_LABEL, type Loan } from '@/lib/loans';
import { Badge, Card, LinkButton, LoadingRows } from '../ui';

const SHOWN = 5;

export function AdvanceLoanRequests() {
  const waiting = useQuery({ queryKey: ['loans', 'list', 'mine', { atMyStep: true }, 0], queryFn: () => get<{ items: Loan[]; total: number }>(`/loans${qs({ atMyStep: true, limit: 50, offset: 0 })}`) });
  const active = useQuery({ queryKey: ['loans', 'list', 'active-all'], queryFn: () => get<{ items: Loan[]; total: number }>(`/loans${qs({ status: 'ACTIVE', limit: 500 })}`) });
  const count = waiting.data?.total ?? 0;
  const items = active.data?.items ?? [];
  const outstanding = totalOutstanding(items);
  const advances = totalOutstanding(items.filter((l) => l.type === 'ADVANCE'));
  return (
    <Card
      title="Advance & loan requests"
      description="Waiting for your final approval, and what is still to be recovered."
      padded={false}
      actions={<LinkButton size="sm" href="/loans">Open</LinkButton>}
    >
      {waiting.isLoading ? (
        <LoadingRows rows={3} label="Loading requests…" />
      ) : (
        <>
          <p className="flex items-center gap-2 px-4 pt-3 text-sm text-gray-700">
            <Badge tone={count > 0 ? 'amber' : 'gray'}>{count}</Badge> waiting for me
          </p>
          {count > 0 && (
            <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-100">
              {waiting.data!.items.slice(0, SHOWN).map((l) => (
                <li key={l.id}>
                  <Link href={`/loans?id=${l.id}`} className="flex items-start gap-3 px-4 py-2.5 text-sm hover:bg-gray-50">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-gray-900">{l.employee.fullName}</span>
                      <span className="block truncate text-xs text-gray-500">{TYPE_LABEL[l.type]} · {l.instalments} instalment{l.instalments === 1 ? '' : 's'}</span>
                    </span>
                    <span className="tabular text-gray-900">{rupees(l.amount)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {count > SHOWN && <p className="px-4 py-2 text-xs text-gray-500">and {count - SHOWN} more on the Advances & loans page</p>}
        </>
      )}
      <div className="mt-3 grid grid-cols-2 gap-3 border-t border-gray-100 px-4 py-3 text-sm">
        <div>
          <p className="text-xs text-gray-500">Outstanding (all active)</p>
          <p className="tabular text-base font-semibold text-gray-900">{active.isLoading ? '…' : rupees(outstanding)}</p>
          <p className="text-xs text-gray-500">{active.data ? `${active.data.total} active` : ''}</p>
        </div>
        <div>
          <p className="text-xs text-gray-500">of which advances</p>
          <p className="tabular text-base font-semibold text-gray-900">{active.isLoading ? '…' : rupees(advances)}</p>
        </div>
      </div>
    </Card>
  );
}
