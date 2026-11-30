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
import { BillingBadge, Money, notAvailable } from '@/components/billing/platform-billing-ui';
import { BILLING_PATHS, BILLING_STATES, BILLING_STATE_LABEL, type BillingState, type CompanyBillingRow } from '@/lib/platform-billing-api';
import { SUBSCRIPTION_STATUS, fmtINR } from '@/lib/platform-billing';

const PAGE = 50;
/** The API's largest page: the list is sorted here, so it is fetched whole up to this many companies. */
const FETCH = 500;

export default function CompaniesPage() {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<ConsoleStatus | ''>('');
  const [edition, setEdition] = useState('');
  const [billingState, setBillingState] = useState<BillingState | ''>('');
  const [sort, setSort] = useState<{ key: CompanySortKey; dir: SortDir }>({ key: 'name', dir: 'asc' });
  const [offset, setOffset] = useState(0);
  // A link such as /platform/companies?status=EXPIRED (from the overview) opens the list filtered.
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('status');
    if (v && (CONSOLE_STATUSES as string[]).includes(v)) setStatus(v as ConsoleStatus);
    const b = new URLSearchParams(window.location.search).get('billing');
    if (b && (BILLING_STATES as readonly string[]).includes(b)) setBillingState(b as BillingState);
    // ?edition=CODE (from the overview's editions chart); the API validates the code.
    const ed = new URLSearchParams(window.location.search).get('edition');
    if (ed && /^[A-Za-z0-9_-]{1,40}$/.test(ed)) setEdition(ed);
  }, []);
  const s = useDebounced(search, 300);
  const editions = useQuery({ queryKey: ['platform', 'editions'], queryFn: () => pget<Edition[]>('/editions') });
  const list = useQuery({
    queryKey: ['platform', 'companies', s, status, edition],
    queryFn: () => pget<{ total: number; companies: Company[] }>(`/companies${qs({ search: s, ...statusFilterQuery(status), edition, limit: FETCH, offset: 0 })}`),
    placeholderData: (prev) => prev,
  });
  // Billing standing per company (plan, outstanding, overdue). The billing filter keeps only the companies it returns.
  const billing = useQuery({
    queryKey: ['platform', 'billing', 'companies', billingState],
    queryFn: () => pget<{ total: number; companies: CompanyBillingRow[] }>(BILLING_PATHS.companies({ state: billingState, limit: FETCH })),
    retry: (n, e) => !notAvailable(e) && n < 2,
    placeholderData: (prev) => prev,
  });
  const byId = useMemo(() => new Map((billing.data?.companies ?? []).map((b) => [b.id, b])), [billing.data]);
  const sorted = useMemo(() => {
    if (!list.data) return [];
    const rows = billingState && billing.data ? list.data.companies.filter((c) => byId.has(c.id)) : list.data.companies;
    return sortCompanies(rows, sort);
  }, [list.data, sort, billingState, billing.data, byId]);
  const hasBilling = !!billing.data;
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
            {!(billing.error && notAvailable(billing.error)) && (
              <Select value={billingState} onChange={(e) => reset(setBillingState)(e.target.value as BillingState | '')} aria-label="Billing" className="w-auto">
                <option value="">Any billing</option>
                {BILLING_STATES.map((k) => <option key={k} value={k}>{BILLING_STATE_LABEL[k]}</option>)}
              </Select>
            )}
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
              <Table minWidth={hasBilling ? 1180 : 900}>
                <thead>
                  <tr>
                    <SortTh k="name" sort={sort} onSort={reset(setSort)}>Company</SortTh>
                    <Th>Status</Th>
                    <Th>Edition</Th>
                    <Th>Employees</Th>
                    <Th>Supervisors</Th>
                    <SortTh k="endsOn" sort={sort} onSort={reset(setSort)}>Subscription ends</SortTh>
                    {hasBilling && <Th>Plan and billing</Th>}
                    {hasBilling && <Th className="text-right">Outstanding</Th>}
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
                        {hasBilling && <BillingCells row={byId.get(c.id)} />}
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

function BillingCells({ row }: { row?: CompanyBillingRow }) {
  if (!row) return (<><Td>—</Td><Td>—</Td></>);
  return (
    <>
      <Td>
        {row.plan ? <span className="block">{row.plan.name}</span> : <span className="text-gray-500">No plan</span>}
        {row.subscriptionStatus && <BillingBadge table={SUBSCRIPTION_STATUS} code={row.subscriptionStatus} />}
        {row.readOnly && <span className="block text-xs text-red-700">Read-only (unpaid)</span>}
        {row.nextDueOn && !row.overduePaise && <span className="block text-xs text-gray-500">Next due {fmtDate(row.nextDueOn)}</span>}
      </Td>
      <Td className="text-right">
        <Money paise={row.outstandingPaise} />
        {row.overduePaise > 0 && <span className="block text-xs font-semibold text-red-700">{fmtINR(row.overduePaise)} overdue{row.pastDueSince ? ` since ${fmtDate(row.pastDueSince)}` : ''}</span>}
      </Td>
    </>
  );
}