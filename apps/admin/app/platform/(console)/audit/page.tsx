'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { pget, qs } from '@/lib/platform-api';
import { fmtDateTime } from '@/lib/format';
import { changeSummary } from '@/lib/platform-status';
import { Button, Callout, Card, EmptyState, PageHeader, QueryState, Table, Td, Th } from '@/components/ui';

interface Row {
  id: number;
  action: string;
  org_id: string | null;
  org_name: string | null;
  target_type: string;
  target_id: string | null;
  before_data?: unknown;
  after_data?: unknown;
  reason: string | null;
  ip: string | null;
  created_at: string;
  admin_email: string | null;
  admin_name: string | null;
}
const PAGE = 100;

export default function PlatformAuditPage() {
  const [offset, setOffset] = useState(0);
  // /platform/audit?orgId=… (from a company's page) shows that company's entries only.
  const [orgId, setOrgId] = useState<string | null>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('orgId');
    if (v && /^[0-9a-f-]{36}$/i.test(v)) setOrgId(v);
  }, []);
  const q = useQuery({ queryKey: ['platform', 'audit', orgId, offset], queryFn: () => pget<Row[]>(`/audit${qs({ orgId, limit: PAGE, offset })}`) });
  const showAll = () => {
    setOrgId(null);
    setOffset(0);
    window.history.replaceState(null, '', '/platform/audit');
  };
  return (
    <>
      <PageHeader title="Platform audit log" description="Every platform sign-in and change, newest first. Entries cannot be edited or deleted." />
      {orgId && (
        <Callout tone="neutral" className="mb-3" action={<Button size="sm" onClick={showAll}>Show all</Button>}>
          Showing one company’s entries{q.data?.[0]?.org_name ? `: ${q.data[0].org_name}` : ''}.
        </Callout>
      )}
      <Card padded={false}>
        <QueryState query={q} isEmpty={(d) => d.length === 0 && offset === 0} empty={<EmptyState title="No entries yet" />}>
          {(rows) => (
            <>
              <Table minWidth={800}>
                <thead><tr><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Company</Th><Th>Reason and change</Th><Th>Address</Th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <Td>{fmtDateTime(r.created_at)}</Td>
                      <Td>{r.admin_name ?? 'System'}{r.admin_email && <span className="block text-xs text-gray-500">{r.admin_email}</span>}</Td>
                      <Td><code className="text-xs">{r.action}</code></Td>
                      <Td>{r.org_id ? <Link href={`/platform/companies/${r.org_id}`} className="text-primary-700 underline-offset-2 hover:underline">{r.org_name ?? r.org_id}</Link> : '—'}</Td>
                      <Td>
                        {r.reason ?? (changeSummary(r.before_data, r.after_data).length ? null : '—')}
                        {changeSummary(r.before_data, r.after_data, 3).map((l) => <span key={l} className="block text-xs text-gray-600">{l}</span>)}
                      </Td>
                      <Td>{r.ip ?? '—'}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <div className="flex justify-end gap-2 p-3">
                <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Newer</Button>
                <Button size="sm" disabled={rows.length < PAGE} onClick={() => setOffset(offset + PAGE)}>Older</Button>
              </div>
            </>
          )}
        </QueryState>
      </Card>
    </>
  );
}
