'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { pget, qs, type Company } from '@/lib/platform-api';
import { CONSOLE_STATUS, CONSOLE_STATUSES, countByStatus, endingWithin } from '@/lib/platform-status';
import { Badge, Card, CutNotice, EmptyState, LinkButton, PageHeader, QueryState, Table, Td, Th } from '@/components/ui';
import { CompanyStateBadge, renewalText } from '@/components/platform-ui';

/** The overview counts and the "ending soon" list come from the company list itself (the API's largest page). */
const FETCH = 500;
const ENDING_DAYS = 30;

interface Overview {
  companies: number;
  byStatus: Record<string, number>;
  byEdition: Record<string, number>;
  bySubscription: Record<string, number>;
  activeEmployees: number;
  activeSupervisors: number;
  attention: Company[];
  settings: { graceDays: number; warningDays: number };
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-card">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold text-navy-900">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-gray-500">{hint}</p>}
    </div>
  );
}

export default function PlatformOverviewPage() {
  const q = useQuery({ queryKey: ['platform', 'overview'], queryFn: () => pget<Overview>('/overview') });
  const all = useQuery({ queryKey: ['platform', 'companies', 'overview-all'], queryFn: () => pget<{ total: number; companies: Company[] }>(`/companies${qs({ limit: FETCH })}`) });
  return (
    <>
      <PageHeader title="Platform overview" description="Every company on GeoAttend, and the subscriptions that need attention." actions={<LinkButton href="/platform/companies/new" variant="primary"><Plus className="h-4 w-4" aria-hidden /> New company</LinkButton>} />
      <QueryState query={q}>
        {(d) => (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Companies" value={d.companies} hint={`${d.byStatus.SUSPENDED ?? 0} suspended`} />
              <Stat label="Active employees" value={d.activeEmployees} />
              <Stat label="Active supervisors" value={d.activeSupervisors} />
              <Stat label="Need attention" value={d.attention.length} hint={`Ending within ${d.settings.warningDays} days, in grace, expired or suspended`} />
            </div>
            <StatusCounts query={all} />
            <EndingSoon query={all} />
            <Card title="By edition">
              <ul className="space-y-1 text-sm">{Object.entries(d.byEdition).map(([k, v]) => <li key={k} className="flex justify-between"><span>{k}</span><span className="tabular">{v}</span></li>)}</ul>
            </Card>
            <Card title="Needs attention" description={`Grace period after the renewal date: ${d.settings.graceDays} days. Data is never removed.`} padded={false}>
              {d.attention.length === 0 ? (
                <EmptyState title="Nothing needs attention" />
              ) : (
                <Table>
                  <thead><tr><Th>Company</Th><Th>Status</Th><Th>Renewal date</Th><Th>Edition</Th></tr></thead>
                  <tbody>
                    {d.attention.map((c) => (
                      <tr key={c.id}>
                        <Td><Link href={`/platform/companies/${c.id}`} className="font-medium text-primary-700 underline-offset-2 hover:underline">{c.name}</Link></Td>
                        <Td><CompanyStateBadge company={c} /></Td>
                        <Td>{renewalText(c)}</Td>
                        <Td>{c.edition.name}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          </div>
        )}
      </QueryState>
    </>
  );
}

type AllQuery = { data?: { total: number; companies: Company[] }; isLoading: boolean; error: unknown; refetch: () => void };

function StatusCounts({ query }: { query: AllQuery }) {
  return (
    <Card title="Companies by status">
      <QueryState query={query}>
        {(d) => {
          const counts = countByStatus(d.companies);
          return (
            <>
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {CONSOLE_STATUSES.map((k) => (
                  <li key={k}>
                    <Link href={`/platform/companies?status=${k}`} className="block rounded-md border border-gray-200 px-3 py-2 hover:bg-gray-50">
                      <Badge tone={CONSOLE_STATUS[k].tone} dot>{CONSOLE_STATUS[k].label}</Badge>
                      <span className="tabular mt-1 block text-xl font-semibold text-navy-900">{counts[k]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <CutNotice shown={d.companies.length} cap={FETCH} noun="companies" />
            </>
          );
        }}
      </QueryState>
    </Card>
  );
}

function EndingSoon({ query }: { query: AllQuery }) {
  return (
    <Card title={`Subscriptions ending in the next ${ENDING_DAYS} days`} description="Renew from the company’s page before the renewal date to avoid the grace period." padded={false}>
      <QueryState query={query} isEmpty={(d) => endingWithin(d.companies, ENDING_DAYS).length === 0} empty={<EmptyState title={`No subscription ends in the next ${ENDING_DAYS} days`} />}>
        {(d) => (
          <Table>
            <thead><tr><Th>Company</Th><Th>Status</Th><Th>Renewal date</Th><Th>Edition</Th></tr></thead>
            <tbody>
              {endingWithin(d.companies, ENDING_DAYS).map((c) => (
                <tr key={c.id}>
                  <Td><Link href={`/platform/companies/${c.id}`} className="font-medium text-primary-700 underline-offset-2 hover:underline">{c.name}</Link></Td>
                  <Td><CompanyStateBadge company={c} /></Td>
                  <Td>{renewalText(c)}</Td>
                  <Td>{c.edition.name}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryState>
    </Card>
  );
}
