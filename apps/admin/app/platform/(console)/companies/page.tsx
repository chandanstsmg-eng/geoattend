'use client';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { pget, qs, type Company, type Edition } from '@/lib/platform-api';
import { CONSOLE_STATUS, CONSOLE_STATUSES, sortCompanies, statusFilterQuery, type CompanySortKey, type ConsoleStatus } from '@/lib/platform-status';
import { useDebounced } from '@/lib/use-debounced';
import { fmtDate } from '@/lib/format';
import { Card, CutNotice, EmptyState, LinkButton, PageHeader, Pagination, QueryState, rowKeys, rowLink, SearchInput, Select, SortTh, Table, Td, Th, Toolbar, type SortDir } from '@/components/ui';
import { CompanyStateBadge, Usage, renewalText } from '@/components/platform-ui';

const PAGE = 50;
/** The API's largest page: the list is sorted here, so it is fetched whole up to this many companies. */
const FETCH = 500;

export default function CompaniesPage() {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<ConsoleStatus | ''>('');
  const [edition, setEdition] = useState('');
  const [sort, setSort] = useState<{ key: CompanySortKey; dir: SortDir }>({ key: 'name', dir: 'asc' });
  const [offset, setOffset] = useState(0);
  // A link such as /platform/companies?status=EXPIRED (from the overview) opens the list filtered.
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('status');
    if (v && (CONSOLE_STATUSES as string[]).includes(v)) setStatus(v as ConsoleStatus);
  }, []);
  const s = useDebounced(search, 300);
  const editions = useQuery({ queryKey: ['platform', 'editions'], queryFn: () => pget<Edition[]>('/editions') });
  const list = useQuery({
    queryKey: ['platform', 'companies', s, status, edition],
    queryFn: () => pget<{ total: number; companies: Company[] }>(`/companies${qs({ search: s, ...statusFilterQuery(status), edition, limit: FETCH, offset: 0 })}`),
    placeholderData: (prev) => prev,
  });
  const sorted = useMemo(() => (list.data ? sortCompanies(list.data.companies, sort) : []), [list.data, sort]);
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setOffset(0);
  };
  return (
    <>
      <PageHeader title="Companies" description="Status, edition, people in use against the plan’s limits, and renewal dates." actions={<LinkButton href="/platform/companies/new" variant="primary"><Plus className="h-4 w-4" aria-hidden /> New company</LinkButton>} />
      <Card padded={false}>
        <div className="border-b border-gray-200 p-3">
          <Toolbar>
            <SearchInput placeholder="Name, legal name or owner e-mail" value={search} onChange={(e) => reset(setSearch)(e.target.value)} aria-label="Search companies" className="w-full sm:w-72" />
            <Select value={status} onChange={(e) => reset(setStatus)(e.target.value as ConsoleStatus | '')} aria-label="Status" className="w-auto">
              <option value="">Any status</option>
              {CONSOLE_STATUSES.map((k) => <option key={k} value={k}>{CONSOLE_STATUS[k].label}</option>)}
            </Select>
            <Select value={edition} onChange={(e) => reset(setEdition)(e.target.value)} aria-label="Edition" className="w-auto">
              <option value="">Any edition</option>
              {editions.data?.map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
            </Select>
            <Select
              value={`${sort.key}:${sort.dir}`}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(':') as [CompanySortKey, SortDir];
                reset(setSort)({ key, dir });
              }}
              aria-label="Sort by"
              className="w-auto sm:hidden"
            >
              <option value="name:asc">Name A–Z</option>
              <option value="name:desc">Name Z–A</option>
              <option value="endsOn:asc">Renewal date, soonest first</option>
              <option value="endsOn:desc">Renewal date, latest first</option>
            </Select>
          </Toolbar>
        </div>
        <QueryState query={list} isEmpty={(d) => d.companies.length === 0} empty={<EmptyState title="No companies match">Try another search or status.</EmptyState>}>
          {(d) => (
            <>
              <Table minWidth={900}>
                <thead>
                  <tr>
                    <SortTh k="name" sort={sort} onSort={reset(setSort)}>Company</SortTh>
                    <Th>Status</Th>
                    <Th>Edition</Th>
                    <Th>Employees</Th>
                    <Th>Supervisors</Th>
                    <SortTh k="endsOn" sort={sort} onSort={reset(setSort)}>Subscription ends</SortTh>
                    <Th>Created</Th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.slice(offset, offset + PAGE).map((c) => {
                    const open = () => router.push(`/platform/companies/${c.id}`);
                    return (
                      <tr key={c.id} className={rowLink} tabIndex={0} onClick={open} onKeyDown={rowKeys(open)} aria-label={`Open ${c.name}`}>
                        <Td><span className="font-medium text-gray-900">{c.name}</span>{c.registration.legalName && <span className="block text-xs text-gray-500">{c.registration.legalName}</span>}</Td>
                        <Td><CompanyStateBadge company={c} /></Td>
                        <Td>{c.edition.name}</Td>
                        <Td><Usage used={c.usage.employees} limit={c.limits.employees} /></Td>
                        <Td><Usage used={c.usage.supervisors} limit={c.limits.supervisors} /></Td>
                        <Td>{renewalText(c)}</Td>
                        <Td>{fmtDate(c.createdAt)}</Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
              <Pagination offset={offset} limit={PAGE} total={sorted.length} onChange={setOffset} noun="company" plural="companies" />
              <CutNotice shown={d.companies.length} cap={FETCH} noun="companies" />
            </>
          )}
        </QueryState>
      </Card>
    </>
  );
}
