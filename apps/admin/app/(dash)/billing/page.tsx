'use client';
/**
 * Company billing (owner; the accountant sees everything read-only). The subscription and what it is
 * worth, what has been paid and what is outstanding, the instalment schedule, invoices (PDF), receipts
 * (PDF), payment history, how to pay by bank transfer, and the billing contact printed on invoices.
 * "Pay now" opens Razorpay Checkout for an invoice's outstanding balance (components/billing/company-checkout.tsx).
 * ?invoice=<id> (the pay link in reminder e-mails) highlights that invoice.
 */
import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { CreditCard, FileText, Landmark, Loader2, Receipt as ReceiptIcon } from 'lucide-react';
import { fmtDate, fmtDateTime, todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import {
  checkoutMessage,
  formatPaise,
  frequencyLabel,
  instalmentLabel,
  INVOICE_TONE,
  invoiceLabel,
  isPayable,
  methodLabel,
  monthOf,
  paymentStatusLabel,
  paymentStatusTone,
  SCHEDULE_TONE,
  subscriptionLabel,
  subscriptionTone,
  type CheckoutState,
} from '@/lib/billing';
import { billingApi, billingKeys, useBillingSummary, type Invoice, type Subscription } from '@/lib/billing-api';
import { Kpi, StatStrip, StatStripSkeleton } from '@/components/charts';
import { useDownload } from '@/components/export-menu';
import { Badge, Button, Callout, Card, cx, EmptyState, ErrorState, KeyValue, PageHeader, QueryState, Table, Td, Th } from '@/components/ui';
import { CompanyBillingProfile } from '@/components/billing/company-profile-form';
import { useCompanyCheckout } from '@/components/billing/company-checkout';

export default function BillingPage() {
  const { me, role, query: meQuery } = useMe();
  const isOwner = role === 'OWNER';
  const seesBilling = isOwner || role === 'ACCOUNTANT';
  const params = useSearchParams();
  const focusInvoice = params.get('invoice');
  const summary = useBillingSummary(seesBilling);
  const invoices = useQuery({ queryKey: billingKeys.invoices, queryFn: billingApi.invoices, enabled: seesBilling });
  const checkout = useCompanyCheckout();
  const today = todayISO();

  useEffect(() => {
    if (!focusInvoice || !invoices.data) return;
    document.getElementById(`invoice-${focusInvoice}`)?.scrollIntoView({ block: 'center' });
  }, [focusInvoice, invoices.data]);

  if (meQuery.isPending || !me) return null;
  const sub = summary.data?.subscription ?? null;
  const payable = (invoices.data?.items ?? []).filter(isPayable).sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const pay = (inv: Invoice) => checkout.pay({ id: inv.id, number: inv.number });

  return (
    <>
      <PageHeader
        title="Billing"
        description={isOwner ? 'Your TimeSync subscription, invoices and payments.' : 'Your company’s TimeSync subscription, invoices and payments. Only the owner can pay or change the billing contact.'}
      />
      <div className="space-y-5">
        <CheckoutNotice state={checkout.state} onDismiss={checkout.reset} />
        {summary.error ? (
          <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
        ) : summary.isLoading ? (
          <StatStripSkeleton label="Billing summary" count={4} />
        ) : !sub ? (
          <EmptyState title="No subscription on record" icon={<CreditCard className="h-6 w-6" />}>
            Your company does not have a paid TimeSync subscription yet. When one is set up, its invoices and payment schedule appear here.
            {summary.data?.support?.email ? ` Questions: ${summary.data.support.email}.` : ''}
          </EmptyState>
        ) : (
          <>
            <Figures sub={sub} />
            <SubscriptionCard sub={sub} />
          </>
        )}

        {payable.length > 0 && (
          <Card
            title="To pay now"
            description={isOwner ? 'Pay by card, UPI or net banking through Razorpay, or by bank transfer using the details below.' : 'The owner can pay these from this page.'}
          >
            <ul className="divide-y divide-gray-100">
              {payable.map((inv) => {
                const lbl = invoiceLabel(inv, today);
                const busyHere = checkout.busy && 'invoiceId' in checkout.state && checkout.state.invoiceId === inv.id;
                return (
                  <li key={inv.id} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0', focusInvoice === inv.id && 'rounded-md bg-primary-50 px-2')}>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-gray-900">
                        {inv.title} {inv.number} <Badge dot tone={INVOICE_TONE[lbl]}>{lbl}</Badge>
                      </div>
                      <div className="text-xs text-gray-500">
                        {inv.periodFrom && inv.periodTo ? `For ${fmtDate(inv.periodFrom)} – ${fmtDate(inv.periodTo)} · ` : ''}
                        {inv.dueDate ? `${lbl === 'Overdue' ? 'Was due' : 'Due'} ${fmtDate(inv.dueDate)}` : 'Due on receipt'}
                        {inv.paidPaise > 0 ? ` · ${formatPaise(inv.paidPaise)} of ${formatPaise(inv.totalPaise)} paid` : ''}
                      </div>
                    </div>
                    <div className="tabular text-lg font-semibold text-navy-900" aria-label={`Outstanding ${formatPaise(inv.outstandingPaise)}`}>{formatPaise(inv.outstandingPaise)}</div>
                    {isOwner && (
                      <Button variant="primary" onClick={() => pay(inv)} disabled={checkout.busy} aria-label={`Pay ${formatPaise(inv.outstandingPaise)} for invoice ${inv.number}`}>
                        {busyHere ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CreditCard className="h-4 w-4" aria-hidden />}
                        {busyHere && checkout.state.s === 'verifying' ? 'Verifying payment…' : busyHere ? 'Paying…' : 'Pay now'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        {sub && <Schedule />}
        <Invoices query={invoices} focus={focusInvoice} today={today} isOwner={isOwner} busy={checkout.busy} onPay={pay} />
        <div className="grid gap-5 xl:grid-cols-2">
          <Receipts />
          <PaymentHistory />
        </div>
        <PaymentInstructions instructions={summary.data?.paymentInstructions ?? null} bank={summary.data?.bankDetails ?? null} support={summary.data?.support ?? null} />
        <CompanyBillingProfile canEdit={isOwner} />
      </div>
      {checkout.mockWindow}
    </>
  );
}

function CheckoutNotice({ state, onDismiss }: { state: CheckoutState; onDismiss: () => void }) {
  const m = checkoutMessage(state);
  if (!m) return null;
  const final = state.s === 'paid' || state.s === 'pending' || state.s === 'cancelled' || state.s === 'failed' || state.s === 'error';
  return (
    <div role={state.s === 'failed' || state.s === 'error' ? 'alert' : 'status'} aria-live="polite" data-testid="checkout-state" data-state={state.s}>
      <Callout tone={m.tone} action={final ? <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button> : undefined}>
        <span className="flex items-center gap-2">
          {!final && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />}
          {m.text}
        </span>
      </Callout>
    </div>
  );
}

function Figures({ sub }: { sub: Subscription }) {
  const f = sub.figures;
  const next = f.nextPayment;
  return (
    <StatStrip label="Billing summary" count={4}>
      <Kpi label="Total value" value={formatPaise(f.commitmentPaise)} sub={f.discountPaise > 0 ? `after ${formatPaise(f.discountPaise)} discount · excl. GST` : 'excl. GST'} />
      <Kpi label="Amount paid" value={formatPaise(f.amountPaidPaise)} sub={`${f.instalmentsPaid} of ${f.instalmentsTotal} instalment${f.instalmentsTotal === 1 ? '' : 's'} · ${formatPaise(f.remainingPaise)} remaining`} tone={f.instalmentsTotal > 0 && f.instalmentsPaid === f.instalmentsTotal ? 'good' : undefined} />
      <Kpi
        label="Outstanding"
        value={formatPaise(f.outstandingPaise)}
        sub={f.overduePaise > 0 ? `${formatPaise(f.overduePaise)} overdue${f.pastDueSince ? ` since ${fmtDate(f.pastDueSince)}` : ''}` : f.creditBalancePaise > 0 ? `${formatPaise(f.creditBalancePaise)} credit held` : 'on issued invoices, incl. GST'}
        tone={f.overduePaise > 0 ? 'bad' : f.outstandingPaise > 0 ? 'warn' : undefined}
      />
      <Kpi label="Next payment" value={next ? formatPaise(next.outstandingPaise || next.amountPaise) : '—'} sub={next ? `due ${fmtDate(next.dueOn)}${next.invoiceNumber ? ` · ${next.invoiceNumber}` : ' · invoice not issued yet'}` : 'nothing scheduled'} />
    </StatStrip>
  );
}

function SubscriptionCard({ sub }: { sub: Subscription }) {
  const f = sub.figures;
  return (
    <Card title="Subscription" actions={<Badge dot tone={subscriptionTone(sub.status)}>{subscriptionLabel(sub.status)}</Badge>}>
      {(f.readOnly || sub.status === 'SUSPENDED') && (
        <Callout tone="danger" className="mb-4">
          {sub.suspendedReason ? `${sub.suspendedReason}. ` : ''}The dashboard is view only: you can see and export everything and employees keep recording attendance, but changes are paused until the overdue amount is paid.
        </Callout>
      )}
      {!f.readOnly && f.readOnlyFrom && f.overduePaise > 0 && (
        <Callout tone="warning" className="mb-4">
          {formatPaise(f.overduePaise)} is overdue. If it is still unpaid on {fmtDate(f.readOnlyFrom)}, the dashboard becomes view only until it is paid.
        </Callout>
      )}
      <KeyValue
        items={[
          ['Plan', `${sub.plan.name} (${sub.plan.code})`],
          ['Billing frequency', frequencyLabel(sub.billingFrequency) + (sub.plan.billingType === 'ANNUAL_MONTHLY_INSTALMENTS' ? ' — annual commitment' : '')],
          ['Starts', fmtDate(sub.startsOn)],
          ['Ends', `${fmtDate(sub.endsOn)}${sub.autoRenew ? ' (renews automatically)' : ''}`],
          ['Annual commitment', sub.plan.termMonths >= 12 ? `${formatPaise(f.commitmentPaise)} over ${sub.plan.termMonths} months` : `— (${sub.plan.termMonths}-month term)`],
          ['Total value', `${formatPaise(f.commitmentPaise)} excl. GST${sub.plan.gstRateBp ? ` (GST ${sub.plan.gstRateBp / 100}% added on invoices when applicable)` : ''}`],
          ['Amount paid', formatPaise(f.amountPaidPaise)],
          ['Outstanding', `${formatPaise(f.outstandingPaise)}${f.overduePaise > 0 ? ` (${formatPaise(f.overduePaise)} overdue)` : ''}`],
          ['Next payment', f.nextPayment ? `${formatPaise(f.nextPayment.outstandingPaise || f.nextPayment.amountPaise)} on ${fmtDate(f.nextPayment.dueOn)}` : '—'],
          ['Grace period', `${sub.graceDays} day${sub.graceDays === 1 ? '' : 's'} after a due date`],
          ...(sub.discountPaise > 0 ? ([['Discount', `${formatPaise(sub.discountPaise)}${sub.discountReason ? ` — ${sub.discountReason}` : ''}`]] as Array<[string, string]>) : []),
        ]}
      />
    </Card>
  );
}

function Schedule() {
  const q = useQuery({ queryKey: billingKeys.schedule, queryFn: billingApi.schedule });
  const today = todayISO();
  return (
    <Card title="Instalment schedule" description="Amounts exclude GST; the invoice for an instalment shows the GST added." padded={false}>
      <QueryState query={q} isEmpty={(d) => d.instalments.length === 0} empty={<div className="p-4"><EmptyState title="No instalments">This subscription has no payment schedule.</EmptyState></div>}>
        {(d) => (
          <Table minWidth={560}>
            <thead>
              <tr>
                <Th>Month</Th>
                <Th className="text-right">Amount</Th>
                <Th>Status</Th>
                <Th>Due</Th>
                <Th>Invoice</Th>
              </tr>
            </thead>
            <tbody>
              {d.instalments.map((i) => {
                const lbl = instalmentLabel(i, today);
                return (
                  <tr key={i.id} className={lbl === 'Overdue' ? 'bg-red-50/60' : undefined} data-status={lbl}>
                    <Td className="font-medium text-gray-900">
                      {monthOf(i.periodFrom ?? i.dueOn)} <span className="text-xs font-normal text-gray-500">#{i.seq}</span>
                    </Td>
                    <Td className="tabular text-right">
                      {formatPaise(i.amountPaise)}
                      {i.paidPaise > 0 && i.paidPaise < i.amountPaise && <div className="text-xs text-gray-500">{formatPaise(i.paidPaise)} paid</div>}
                    </Td>
                    <Td>
                      <Badge dot tone={SCHEDULE_TONE[lbl]}>{lbl}</Badge>
                      {i.waivedReason && <div className="text-xs text-gray-500">{i.waivedReason}</div>}
                    </Td>
                    <Td className="whitespace-nowrap">{fmtDate(i.dueOn)}</Td>
                    <Td className="whitespace-nowrap">{i.invoiceNumber ?? <span className="text-gray-500">not issued yet</span>}</Td>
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

function Invoices({ query, focus, today, isOwner, busy, onPay }: { query: UseQueryResult<{ total: number; items: Invoice[] }>; focus: string | null; today: string; isOwner: boolean; busy: boolean; onPay: (inv: Invoice) => void }) {
  const dl = useDownload();
  return (
    <Card title="Invoices" description="Tax invoices and credit notes. Overdue invoices are highlighted." padded={false}>
      <QueryState query={query} isEmpty={(d) => d.items.length === 0} empty={<div className="p-4"><EmptyState title="No invoices yet">Invoices are issued shortly before each instalment is due.</EmptyState></div>}>
        {(d) => (
          <Table minWidth={760}>
            <thead>
              <tr>
                <Th>Number</Th>
                <Th>Issued</Th>
                <Th>Due</Th>
                <Th className="text-right">Total</Th>
                <Th className="text-right">Outstanding</Th>
                <Th>Status</Th>
                <Th label="Actions" />
              </tr>
            </thead>
            <tbody>
              {d.items.map((inv) => {
                const lbl = invoiceLabel(inv, today);
                const overdue = lbl === 'Overdue';
                return (
                  <tr key={inv.id} id={`invoice-${inv.id}`} data-status={lbl} className={cx(overdue && 'bg-red-50/70', focus === inv.id && 'outline outline-2 -outline-offset-2 outline-primary-400')}>
                    <Td>
                      <div className="font-medium text-gray-900">{inv.number}</div>
                      <div className="text-xs text-gray-500">
                        {inv.title}
                        {inv.relatedInvoiceNumber ? ` for ${inv.relatedInvoiceNumber}` : ''}
                        {inv.periodFrom && inv.periodTo ? ` · ${fmtDate(inv.periodFrom)} – ${fmtDate(inv.periodTo)}` : ''}
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap">{fmtDate(inv.issueDate)}</Td>
                    <Td className={cx('whitespace-nowrap', overdue && 'font-semibold text-red-700')}>{fmtDate(inv.dueDate)}</Td>
                    <Td className="tabular text-right">
                      {formatPaise(inv.kind === 'CREDIT_NOTE' ? -inv.totalPaise : inv.totalPaise)}
                      {inv.cgstPaise + inv.sgstPaise + inv.igstPaise > 0 && (
                        <div className="text-xs text-gray-500">{inv.igstPaise > 0 ? `IGST ${formatPaise(inv.igstPaise)}` : `CGST ${formatPaise(inv.cgstPaise)} + SGST ${formatPaise(inv.sgstPaise)}`}</div>
                      )}
                    </Td>
                    <Td className={cx('tabular text-right', overdue && 'font-semibold text-red-700')}>{inv.kind === 'CREDIT_NOTE' ? '—' : formatPaise(inv.outstandingPaise)}</Td>
                    <Td>
                      <Badge dot tone={INVOICE_TONE[lbl]}>{lbl}</Badge>
                      {inv.lastPayment && <div className="text-xs text-gray-500">paid {fmtDate(inv.lastPayment.paidAt)}</div>}
                    </Td>
                    <Td className="whitespace-nowrap text-right">
                      <span className="inline-flex gap-2">
                        <Button size="sm" onClick={() => dl.run({ url: billingApi.invoicePdfUrl(inv.id), name: `${inv.number.replace(/[^\w-]+/g, '-')}.pdf`, what: `${inv.title} ${inv.number}`, format: 'pdf' })} disabled={!!dl.busy} aria-label={`Download ${inv.title} ${inv.number} (PDF)`}>
                          <FileText className="h-4 w-4" aria-hidden /> PDF
                        </Button>
                        {isOwner && isPayable(inv) && (
                          <Button size="sm" variant="primary" onClick={() => onPay(inv)} disabled={busy} aria-label={`Pay ${formatPaise(inv.outstandingPaise)} for invoice ${inv.number}`}>
                            Pay now
                          </Button>
                        )}
                      </span>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryState>
      {dl.dialog}
    </Card>
  );
}

function Receipts() {
  const q = useQuery({ queryKey: billingKeys.receipts, queryFn: billingApi.receipts });
  const dl = useDownload();
  return (
    <Card title="Receipts" description="One for every payment received." padded={false}>
      <QueryState query={q} isEmpty={(d) => d.length === 0} empty={<div className="p-4"><EmptyState title="No receipts yet" icon={<ReceiptIcon className="h-6 w-6" />}>A receipt is issued as soon as a payment is confirmed.</EmptyState></div>}>
        {(items) => (
          <Table minWidth={520}>
            <thead>
              <tr>
                <Th>Receipt</Th>
                <Th>Paid</Th>
                <Th className="text-right">Amount</Th>
                <Th label="Download" />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <div className="font-medium text-gray-900">{r.number}</div>
                    <div className="text-xs text-gray-500">for {r.invoiceNumber} · {methodLabel(r.method)}</div>
                  </Td>
                  <Td className="whitespace-nowrap">{fmtDate(r.paidAt)}</Td>
                  <Td className="tabular text-right">
                    {formatPaise(r.amountPaise)}
                    {r.creditPaise > 0 && <div className="text-xs text-gray-500">{formatPaise(r.creditPaise)} held as credit</div>}
                  </Td>
                  <Td className="text-right">
                    <Button size="sm" onClick={() => dl.run({ url: billingApi.receiptPdfUrl(r.id), name: `${r.number.replace(/[^\w-]+/g, '-')}.pdf`, what: `Receipt ${r.number}`, format: 'pdf' })} disabled={!!dl.busy} aria-label={`Download receipt ${r.number} (PDF)`}>
                      <FileText className="h-4 w-4" aria-hidden /> PDF
                    </Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryState>
      {dl.dialog}
    </Card>
  );
}

function PaymentHistory() {
  const q = useQuery({ queryKey: billingKeys.payments, queryFn: billingApi.payments });
  return (
    <Card title="Payment history" description="Every payment attempt, including failed ones." padded={false}>
      <QueryState query={q} isEmpty={(d) => d.length === 0} empty={<div className="p-4"><EmptyState title="No payments yet" /></div>}>
        {(rows) => (
          <Table minWidth={520}>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Invoice</Th>
                <Th className="text-right">Amount</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <Td className="whitespace-nowrap">{fmtDateTime(p.when)}</Td>
                  <Td>
                    <div>{p.invoiceNumber ?? '—'}</div>
                    <div className="text-xs text-gray-500">{[methodLabel(p.method), p.instrument, p.reference].filter((x) => x && x !== '—').join(' · ')}</div>
                  </Td>
                  <Td className="tabular text-right">
                    {formatPaise(p.amountPaise)}
                    {p.refundedPaise > 0 && <div className="text-xs text-gray-500">{formatPaise(p.refundedPaise)} refunded</div>}
                  </Td>
                  <Td>
                    <Badge dot tone={paymentStatusTone(p.status)}>{paymentStatusLabel(p.status)}</Badge>
                    {p.note && <div className="max-w-56 text-xs text-gray-500">{p.note}</div>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryState>
    </Card>
  );
}

function PaymentInstructions({ instructions, bank, support }: { instructions: string | null; bank: string | null; support: { email: string | null; phone: string | null } | null }) {
  return (
    <Card title="Pay by bank transfer" actions={<Landmark className="h-5 w-5 text-gray-400" aria-hidden />}>
      {instructions || bank ? (
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          {bank && (
            <div>
              <h3 className="mb-1 text-caption font-semibold uppercase tracking-wider text-gray-500">Bank details</h3>
              <p className="whitespace-pre-line font-mono text-gray-900" data-testid="bank-details">{bank}</p>
            </div>
          )}
          {instructions && (
            <div>
              <h3 className="mb-1 text-caption font-semibold uppercase tracking-wider text-gray-500">Instructions</h3>
              <p className="whitespace-pre-line text-gray-700">{instructions}</p>
            </div>
          )}
          <p className="text-xs text-gray-500 sm:col-span-2">Quote the invoice number as the payment reference. A bank transfer shows here once TimeSync has recorded it, usually within one working day.</p>
        </div>
      ) : (
        <p className="text-sm text-gray-600">Bank transfer details have not been published yet. Pay online with “Pay now”, or contact TimeSync support{support?.email ? ` at ${support.email}` : ''}.</p>
      )}
      {(support?.email || support?.phone) && (
        <p className="mt-3 border-t border-gray-100 pt-3 text-xs text-gray-500">
          Billing questions: {[support.email, support.phone].filter(Boolean).join(' · ')}
        </p>
      )}
    </Card>
  );
}
