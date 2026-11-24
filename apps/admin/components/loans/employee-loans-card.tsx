'use client';
/**
 * The employee drawer's "Advances & loans": each request's status and what is outstanding, linking to
 * the Advances & loans page. For owners and accountants, who see the company's loans in full (a
 * supervisor's or manager's list holds only the requests at or past their own step).
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { rupees, STATUS_TONE, statusText, totalOutstanding, TYPE_LABEL, type Loan } from '@/lib/loans';
import { Badge, Card, LinkButton, LoadingRows } from '../ui';

export function EmployeeLoansCard({ employeeId }: { employeeId: string }) {
  const q = useQuery({ queryKey: ['loans', 'list', 'employee', employeeId], queryFn: () => get<{ items: Loan[]; total: number }>(`/loans${qs({ employeeId, limit: 20 })}`) });
  const items = q.data?.items ?? [];
  const outstanding = totalOutstanding(items);
  return (
    <Card title="Advances & loans" padded={false} actions={<LinkButton size="sm" href="/loans">All requests</LinkButton>}>
      {q.isLoading ? (
        <LoadingRows rows={2} label="Loading advances and loans…" />
      ) : items.length === 0 ? (
        <p className="px-4 py-3 text-sm text-gray-500">No advances or loans.</p>
      ) : (
        <>
          {!items.some((l) => l.payHidden) && (
            <p className="px-4 pt-3 text-sm text-gray-700">
              Outstanding <strong className="tabular">{rupees(outstanding)}</strong>
            </p>
          )}
          <ul className="mt-2 divide-y divide-gray-100 border-t border-gray-100">
            {items.map((l) => (
              <li key={l.id}>
                <Link href={`/loans?id=${l.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm hover:bg-gray-50">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-gray-900">{TYPE_LABEL[l.type]} {rupees(l.amount)}</span>
                    <span className="block text-xs text-gray-500">
                      {fmtDate(l.createdAt)}
                      {l.status === 'ACTIVE' && l.outstanding !== undefined ? ` · ${rupees(l.outstanding)} outstanding` : ''}
                      {l.nextInstalment ? ` · next ${rupees(l.nextInstalment.amount)} (${l.nextInstalment.instalmentNo}/${l.nextInstalment.instalments})` : ''}
                    </span>
                  </span>
                  <Badge dot tone={STATUS_TONE[l.status]}>{statusText(l)}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
