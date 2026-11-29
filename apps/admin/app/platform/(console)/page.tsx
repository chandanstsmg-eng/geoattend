'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { pget, qs, type Company } from '@/lib/platform-api';
import { CONSOLE_STATUS, CONSOLE_STATUSES, countByStatus, endingWithin } from '@/lib/platform-status';
import { Badge, Card, CutNotice, EmptyState, LinkButton, PageHeader, QueryState, Table, Td, Th } from '@/components/ui';
import { CompanyStateBadge, renewalText } from '@/components/platform-ui';
import { KpiTile, NotAvailable, notAvailable } from '@/components/billing/platform-billing-ui';
import { BILLING_PATHS, type Dashboard } from '@/lib/platform-billing-api';
import { fmtINR, fmtINRCompact } from '@/lib/platform-billing';
import { fmtDate, fmtDateTime } from '@/lib/format';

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
      <PageHeader title="Platform overview" description="Every company on TimeSync, and the subscriptions that need attention." actions={<LinkButton href="/platform/companies/new" variant="primary"><Plus className="h-4 w-4" aria-hidden /> New company</LinkButton>} />
      <BillingKpis />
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

/**
 * Company, user and money figures from the billing API (DESIGN.md "Platform dashboard metrics"). MRR counts
 * current active and past-due subscriptions at their value ÷ term months; ARR is 12 × MRR.
 */
function BillingKpis() {
  const k = useQuery({ queryKey: ['platform', 'billing', 'overview'], queryFn: () => pget<Dashboard>(BILLING_PATHS.dashboard), retry: (n, e) => !notAvailable(e) && n < 2 });
  if (k.error && notAvailable(k.error)) return <div className="mb-5"><NotAvailable what="Revenue, payment and invoice figures" /></div>;
  const money = (p: number) => <span title={fmtINR(p, { decimals: 'always' })}>{fmtINRCompact(p)}</span>;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  return (
    <section aria-labelledby="kpi-heading" className="mb-5 space-y-3">
      <h2 id="kpi-heading" className="sr-only">Key figures</h2>
      <QueryState query={k}>
        {(d) => (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              <KpiTile label="Total companies" value={d.companies.total} hint={`${d.companies.withPlan} on a paid plan`} href="/platform/companies" />
              <KpiTile label="Active companies" value={d.companies.active} href="/platform/companies?status=ACTIVE" />
              <KpiTile label="On trial" value={d.companies.trial} href="/platform/companies?status=TRIAL" />
              <KpiTile label="Suspended" value={d.companies.suspended} hint={d.companies.readOnly ? `${d.companies.readOnly} read-only for non-payment` : undefined} tone={d.companies.suspended ? 'red' : undefined} href="/platform/companies?status=SUSPENDED" />
              <KpiTile label="Expired subscriptions" value={d.subscriptions.expired} tone={d.subscriptions.expired ? 'amber' : undefined} href="/platform/companies?status=EXPIRED" />
              <KpiTile label="Total users" value={d.users.total} />
              <KpiTile label="Active users" value={d.users.active30d} hint="Signed in within 30 days" />
              <KpiTile label="MRR" value={money(d.mrrPaise)} hint="Monthly recurring revenue, excl. GST" tone="green" />
              <KpiTile label="ARR" value={money(d.arrPaise)} hint="12 × MRR" tone="green" />
              <KpiTile label="Payments received" value={money(d.paymentsReceived.thisMonthPaise)} hint={<>This month · {fmtINRCompact(d.paymentsReceived.allTimePaise)} all time</>} />
              <KpiTile label="Outstanding" value={money(d.outstanding.amountPaise)} hint={plural(d.outstanding.invoices, 'unpaid invoice')} tone={d.outstanding.amountPaise ? 'amber' : undefined} href="/platform/billing" />
              <KpiTile label="Overdue invoices" value={d.overdue.invoices} hint={`${fmtINRCompact(d.overdue.amountPaise)} · ${plural(d.overdue.companies, 'company', 'companies')}`} tone={d.overdue.invoices ? 'red' : undefined} href="/platform/billing?view=overdue" />
              <KpiTile label="Upcoming renewals" value={d.upcomingRenewals.length} hint="Ending within 30 days" />
              <KpiTile label="Failed payments" value={d.failedPayments30d} hint="Last 30 days" tone={d.failedPayments30d ? 'red' : undefined} />
            </div>
            <p className="text-xs text-gray-500">Figures as of {fmtDateTime(d.generatedAt)}. MRR and ARR exclude GST; received, outstanding and overdue amounts include it where charged.</p>
            {d.upcomingRenewals.length > 0 && (
              <Card title="Plans renewing in the next 30 days" padded={false}>
                <Table stack={false} minWidth={480}>
                  <thead><tr><Th>Company</Th><Th>Plan</Th><Th>Ends</Th><Th>Renewal</Th></tr></thead>
                  <tbody>
                    {d.upcomingRenewals.map((r) => (
                      <tr key={r.orgId}>
                        <Td><Link href={`/platform/companies/${r.orgId}?tab=billing`} className="font-medium text-primary-700 underline-offset-2 hover:underline">{r.name}</Link></Td>
                        <Td>{r.planName}</Td>
                        <Td>{fmtDate(r.endsOn)}</Td>
                        <Td>{r.autoRenew ? <Badge tone="green">Renews automatically</Badge> : <Badge tone="amber">Renew by hand</Badge>}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </Card>
            )}
          </>
        )}
      </QueryState>
    </section>
  );
}

type AllQuery ={ data?: { total: number; companies: Company[] }; isLoading: boolean; error: unknown; refetch: () => void };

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
