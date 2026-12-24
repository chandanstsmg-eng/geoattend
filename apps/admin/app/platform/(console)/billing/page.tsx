'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { pget, ppost } from '@/lib/platform-api';
import { BILLING_PATHS, outstandingOf, pdfName, type Invoice, type Reconciliation } from '@/lib/platform-billing-api';
import { addDays, daysBetween, fmtINR, RECON_KIND } from '@/lib/platform-billing';
import { fmtDate, todayISO } from '@/lib/format';
import { Button, Callout, Card, EmptyState, Field, InlineError, Input, PageHeader, QueryState, Table, Tabs, Td, Th, Toolbar } from '@/components/ui';
import { BillingBadge, Money, NotAvailable, notAvailable, PlatformDownloadButton, useBillingRefresh } from '@/components/billing/platform-billing-ui';

type View = 'outstanding' | 'overdue' | 'reconciliation';
const VIEWS: View[] = ['outstanding', 'overdue', 'reconciliation'];

export default function BillingReportsPage() {
  const [view, setView] = useState<View>('outstanding');
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('view');
    if (v && (VIEWS as string[]).includes(v)) setView(v as View);
  }, []);
  const pick = (v: View) => {
    setView(v);
    const u = new URL(window.location.href);
    u.searchParams.set('view', v);
    window.history.replaceState(null, '', u);
  };
  const qc = useQueryClient();
  const run = useMutation({ meta: { success: 'Billing job ran: invoices, reminders and standing are up to date' }, mutationFn: () => ppost(BILLING_PATHS.runJob), onSuccess: () => qc.invalidateQueries({ queryKey: ['platform', 'billing'] }) });
  return (
    <>
      <PageHeader
        title="Billing"
        description="Unpaid and overdue invoices across every company, and a check of payments against the gateway."
        actions={<Button onClick={() => run.mutate()} loading={run.isPending} title="It also runs every hour on its own">Run billing job now</Button>}
      />
      <InlineError error={run.error} />
      <Tabs label="Billing reports" value={view} onChange={pick} tabs={[{ value: 'outstanding', label: 'Outstanding' }, { value: 'overdue', label: 'Overdue' }, { value: 'reconciliation', label: 'Reconciliation' }]} className="mb-5" />
      {view === 'reconciliation' ? <ReconciliationView /> : <InvoicesReport status={view} />}
    </>
  );
}

function InvoicesReport({ status }: { status: 'outstanding' | 'overdue' }) {
  const q = useQuery({ queryKey: ['platform', 'billing', 'invoices', status], queryFn: () => pget<{ items: Invoice[] }>(BILLING_PATHS.invoices({ status, format: 'json' })), retry: (n, e) => !notAvailable(e) && n < 2 });
  const today = todayISO();
  const total = useMemo(() => (q.data?.items ?? []).reduce((a, i) => a + outstandingOf(i), 0), [q.data]);
  if (q.error && notAvailable(q.error)) return <NotAvailable what="The invoice reports" />;
  const label = status === 'overdue' ? 'Overdue invoices' : 'Outstanding invoices';
  const file = `${status}-invoices-${today}`;
  return (
    <Card
      title={label}
      description={q.data ? `${q.data.items.length} invoice${q.data.items.length === 1 ? '' : 's'} · ${fmtINR(total)} unpaid (including GST)` : undefined}
      padded={false}
      actions={
        <div className="flex flex-wrap gap-2">
          <PlatformDownloadButton path={BILLING_PATHS.invoices({ status, format: 'csv' })} name={`${file}.csv`} label={`Download ${label.toLowerCase()} as CSV`}>CSV</PlatformDownloadButton>
          <PlatformDownloadButton path={BILLING_PATHS.invoices({ status, format: 'xlsx' })} name={`${file}.xlsx`} label={`Download ${label.toLowerCase()} as Excel`}>Excel</PlatformDownloadButton>
          <PlatformDownloadButton path={BILLING_PATHS.invoices({ status, format: 'pdf' })} name={`${file}.pdf`} label={`Download ${label.toLowerCase()} as PDF`}>PDF</PlatformDownloadButton>
        </div>
      }
    >
      <QueryState query={q} isEmpty={(d) => d.items.length === 0} empty={<EmptyState title={status === 'overdue' ? 'Nothing is overdue' : 'Every invoice is paid'} />}>
        {(d) => (
          <Table minWidth={860}>
            <thead><tr><Th>Company</Th><Th>Invoice</Th><Th>Issued</Th><Th>Due</Th><Th className="text-right">Total</Th><Th className="text-right">Outstanding</Th><Th label="PDF" /></tr></thead>
            <tbody>
              {d.items.map((i) => {
                const late = i.dueDate && i.dueDate < today ? daysBetween(i.dueDate, today) : 0;
                const name = i.company ?? i.orgName ?? i.companyName ?? i.buyer?.name ?? '—';
                return (
                  <tr key={i.id}>
                    <Td>{i.orgId ? <Link href={`/platform/companies/${i.orgId}?tab=billing`} className="font-medium text-primary-700 underline-offset-2 hover:underline">{name}</Link> : name}</Td>
                    <Td className="font-mono text-xs">{i.number}</Td>
                    <Td>{fmtDate(i.issueDate)}</Td>
                    <Td>{fmtDate(i.dueDate)}{late > 0 && <span className="block text-xs font-semibold text-red-700">{late} day{late === 1 ? '' : 's'} overdue</span>}</Td>
                    <Td className="text-right"><Money paise={i.totalPaise} /></Td>
                    <Td className="text-right"><Money paise={outstandingOf(i)} className={i.overdue ? 'font-semibold text-red-700' : ''} /></Td>
                    <Td className="text-right"><PlatformDownloadButton path={BILLING_PATHS.invoicePdf(i.id)} name={pdfName(i.number)} label={`Download invoice ${i.number} as PDF`}>PDF</PlatformDownloadButton></Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryState>
    </Card>
  );
}

function ReconciliationView() {
  const today = todayISO();
  const [range, setRange] = useState({ from: addDays(today, -30), to: today });
  const [asked, setAsked] = useState(range);
  const span = daysBetween(range.from, range.to);
  const bad = span < 0 || span > 30;
  const q = useQuery({ queryKey: ['platform', 'billing', 'reconciliation', asked.from, asked.to], queryFn: () => pget<Reconciliation>(BILLING_PATHS.reconciliation(asked)), retry: (n, e) => !notAvailable(e) && n < 2 });
  const refresh = useBillingRefresh();
  const sync = useMutation({ meta: { success: 'Payment fetched from the gateway and applied' }, mutationFn: (gatewayPaymentId: string) => ppost(BILLING_PATHS.syncPayment, { gatewayPaymentId }), onSuccess: () => { refresh(); q.refetch(); } });
  if (q.error && notAvailable(q.error)) return <NotAvailable what="Payment reconciliation" />;
  return (
    <Card title="Payments against the gateway" description="Compares the payments iamin365 recorded with what the gateway reports, up to 31 days at a time." padded={false}>
      <div className="border-b border-gray-200 p-3">
        <form onSubmit={(e) => { e.preventDefault(); if (!bad) setAsked(range); }}>
          <Toolbar>
            <Field label="From"><Input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={range.to} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
            <Button type="submit" variant="primary" disabled={bad} className="self-end">Check</Button>
          </Toolbar>
          {bad && <p className="mt-2 text-xs text-red-700">Choose up to 31 days, the start before the end.</p>}
        </form>
      </div>
      <QueryState query={q}>
        {(d) => (
          <>
            <p className="px-4 py-3 text-sm text-gray-700">
              {fmtDate(d.from)} – {fmtDate(d.to)} · gateway {d.gateway} · {d.checked.ours} payment{d.checked.ours === 1 ? '' : 's'} in iamin365, {d.checked.gateway} at the gateway.
            </p>
            {d.mismatches.length === 0 ? (
              <div className="px-4 pb-4"><Callout tone="success">Everything matches.</Callout></div>
            ) : (
              <Table minWidth={800}>
                <thead><tr><Th>Problem</Th><Th>Gateway payment</Th><Th className="text-right">iamin365</Th><Th className="text-right">Gateway</Th><Th label="Actions" /></tr></thead>
                <tbody>
                  {d.mismatches.map((m) => (
                    <tr key={`${m.kind}-${m.gatewayPaymentId}`}>
                      <Td><BillingBadge table={RECON_KIND} code={m.kind} />{m.orgId && <Link href={`/platform/companies/${m.orgId}?tab=billing`} className="mt-0.5 block text-xs text-primary-700 underline-offset-2 hover:underline">Open company</Link>}</Td>
                      <Td className="break-all font-mono text-xs">{m.gatewayPaymentId}{m.theirs?.orderId && <span className="block text-gray-500">{m.theirs.orderId}</span>}</Td>
                      <Td className="text-right">{m.ours ? <><Money paise={m.ours.amountPaise} /><span className="block text-xs text-gray-500">{m.ours.status}</span></> : '—'}</Td>
                      <Td className="text-right">{m.theirs ? <><Money paise={m.theirs.amountPaise} /><span className="block text-xs text-gray-500">{m.theirs.status}</span></> : '—'}</Td>
                      <Td className="text-right">{(m.kind === 'MISSING_LOCALLY' || m.kind === 'NOT_APPLIED') && <Button size="sm" loading={sync.isPending && sync.variables === m.gatewayPaymentId} onClick={() => sync.mutate(m.gatewayPaymentId)}>Fetch and apply</Button>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {sync.error ? <div className="px-4 pb-3"><InlineError error={sync.error} /></div> : null}
          </>
        )}
      </QueryState>
    </Card>
  );
}
