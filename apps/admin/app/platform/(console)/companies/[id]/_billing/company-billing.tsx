'use client';
/**
 * Company detail → Billing tab: the current subscription and everything a platform administrator does with
 * it (assign or change the plan, discount, extend, suspend/reactivate), the instalment schedule, invoices,
 * payments, a manual bank transfer and refunds. All amounts are paise from the API; nothing is priced here.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { pget, ppost, pput, type Company } from '@/lib/platform-api';
import { BILLING_PATHS, outstandingOf, type CompanyBilling, type Invoice, type Payment, type Plan, type Subscription } from '@/lib/platform-billing-api';
import {
  addDays,
  termEnd,
  BILLING_TYPE_LABEL,
  dueText,
  fmtINR,
  hasErrors,
  INSTALMENT_STATUS,
  instalmentStatus,
  INVOICE_STATUS,
  monthLabel,
  PAYMENT_STATUS,
  paiseToInput,
  rupeesToPaise,
  scheduleTotals,
  splitText,
  SUBSCRIPTION_STATUS,
  validateDiscount,
  validateManualPayment,
  validateRefund,
} from '@/lib/platform-billing';
import { fmtDate, fmtDateTime, todayISO } from '@/lib/format';
import { Badge, Button, Callout, Card, EmptyState, Field, InlineError, Input, KeyValue, Modal, QueryState, Select, Table, Td, Textarea, Th } from '@/components/ui';
import { BillingBadge, Money, NotAvailable, notAvailable, PlatformDownloadButton, RupeeInput, useBillingRefresh } from '@/components/billing/platform-billing-ui';
import { CompanyStateBadge, Usage } from '@/components/platform-ui';

export function CompanyBillingTab({ company }: { company: Company }) {
  const q = useQuery({
    queryKey: ['platform', 'billing', 'company', company.id],
    queryFn: () => pget<CompanyBilling>(BILLING_PATHS.companyBilling(company.id)),
    retry: (n, e) => !notAvailable(e) && n < 2,
  });
  if (q.error && notAvailable(q.error)) return <NotAvailable what="This company's subscription, invoices and payments" />;
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="space-y-5">
            <SubscriptionSummary company={company} billing={d} />
            <ScheduleCard billing={d} />
          </div>
          <div className="space-y-5">
            <InvoicesCard company={company} billing={d} />
            <PaymentsCard company={company} billing={d} />
          </div>
        </div>
      )}
    </QueryState>
  );
}

// ── Subscription ──

function SubscriptionSummary({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const s = billing.subscription;
  const [dialog, setDialog] = useState<null | 'plan' | 'discount' | 'extend' | 'status'>(null);
  const close = () => setDialog(null);
  return (
    <Card
      title="Subscription"
      actions={
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => setDialog('plan')}>{s ? 'Change plan…' : 'Assign plan…'}</Button>
          {s && <Button size="sm" onClick={() => setDialog('extend')}>Extend…</Button>}
          {s && <Button size="sm" onClick={() => setDialog('discount')}>Discount…</Button>}
          {s && <Button size="sm" variant={s.status === 'SUSPENDED' ? 'primary' : 'danger'} onClick={() => setDialog('status')}>{s.status === 'SUSPENDED' ? 'Reactivate…' : 'Suspend…'}</Button>}
        </div>
      }
    >
      {!s ? (
        <EmptyState title="No billing subscription yet">Assign a plan to start invoicing. Until then the company keeps its edition and renewal date as set on the Overview tab.</EmptyState>
      ) : (
        <>
          {s.status === 'PAST_DUE' && <Callout tone="warning" className="mb-4">An instalment is overdue. Full access continues for {s.graceDays} grace day{s.graceDays === 1 ? '' : 's'} after the due date; then administrators can only view and export. Employees keep recording attendance.</Callout>}
          {s.status === 'SUSPENDED' && <Callout tone="danger" className="mb-4">Suspended for non-payment: administrators can view and export but not change anything. A payment that clears the overdue amount restores access automatically. No data is deleted.</Callout>}
          <KeyValue
            items={[
              ['Status', <BillingBadge key="s" table={SUBSCRIPTION_STATUS} code={s.status} />],
              ['Plan', s.plan ? `${s.plan.name} (${s.plan.code})` : '—'],
              ['Starts', fmtDate(s.startsOn)],
              ['Ends', s.endsOn ? fmtDate(s.endsOn) : 'No end date'],
              ['Billing frequency', BILLING_TYPE_LABEL[s.billingFrequency as keyof typeof BILLING_TYPE_LABEL] ?? s.billingFrequency],
              ['Subscription value', <Money key="c" paise={s.commitmentPaise} />],
              ['Discount', s.discountPaise ? <span key="d"><Money paise={s.discountPaise} />{s.discountReason && <span className="block text-xs text-gray-500">{s.discountReason}</span>}</span> : 'None'],
              ['Grace days', String(s.graceDays)],
              ['Employee limit', <Usage key="e" used={company.usage.employees} limit={s.employeeLimit} />],
              ['Pending amount', <Money key="p" paise={billing.pendingPaise} className={billing.pendingPaise ? 'font-semibold text-amber-700' : ''} />],
              ['Overdue', <Money key="o" paise={billing.overduePaise ?? 0} className={billing.overduePaise ? 'font-semibold text-red-700' : ''} />],
              ['Account status', <CompanyStateBadge key="a" company={company} />],
            ]}
          />
          {billing.profile && (
            <p className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-500">
              Bills to {billing.profile.billingName ?? company.name}
              {billing.profile.billingEmail ? ` · ${billing.profile.billingEmail}` : ' · no billing e-mail (invoices go to the owners)'}
              {billing.profile.gstin ? ` · GSTIN ${billing.profile.gstin}` : ' · no GSTIN (B2C invoice)'}
            </p>
          )}
        </>
      )}
      <PlanDialog open={dialog === 'plan'} onClose={close} company={company} current={s} />
      {s && <DiscountDialog open={dialog === 'discount'} onClose={close} company={company} sub={s} />}
      {s && <ExtendDialog open={dialog === 'extend'} onClose={close} company={company} sub={s} />}
      {s && <StatusDialog open={dialog === 'status'} onClose={close} company={company} sub={s} />}
    </Card>
  );
}

function PlanDialog({ open, onClose, company, current }: { open: boolean; onClose: () => void; company: Company; current: Subscription | null }) {
  const refresh = useBillingRefresh(company.id);
  const plans = useQuery({ queryKey: ['platform', 'billing', 'plans'], queryFn: () => pget<{ plans: Plan[] } | Plan[]>(BILLING_PATHS.plans).then((r) => (Array.isArray(r) ? r : r.plans)), enabled: open });
  const today = todayISO();
  const [f, setF] = useState({ planId: '', startsOn: today, endsOn: '', employeeLimit: '', graceDays: '', reason: '' });
  useEffect(() => {
    if (open) setF({ planId: current?.planId ?? '', startsOn: current ? today : company.subscription.startsOn ?? today, endsOn: '', employeeLimit: '', graceDays: '', reason: '' });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const plan = plans.data?.find((p) => p.id === f.planId);
  const endsOn = f.endsOn || (plan && f.startsOn ? termEnd(f.startsOn, plan.termMonths) : '');
  const save = useMutation({
    meta: { success: current ? 'Plan changed' : 'Plan assigned' },
    mutationFn: () =>
      pput(BILLING_PATHS.companySubscription(company.id), {
        planId: f.planId,
        startsOn: f.startsOn,
        endsOn: endsOn || null,
        employeeLimit: f.employeeLimit.trim() === '' ? undefined : Number(f.employeeLimit),
        graceDays: f.graceDays.trim() === '' ? undefined : Number(f.graceDays),
        reason: f.reason.trim() || undefined,
      }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={current ? `Change ${company.name}'s plan` : `Assign a plan to ${company.name}`} description="Sets the edition, limits and instalment schedule from the plan. Issued invoices are never changed; unpaid future instalments of the old plan are cancelled and replaced." wide>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="sm:col-span-2">
          <Field label="Plan">
            <Select required value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })} disabled={!plans.data}>
              <option value="">Choose a plan…</option>
              {plans.data?.filter((p) => p.isActive || p.id === current?.planId).map((p) => (
                <option key={p.id} value={p.id}>{p.name} — {fmtINR(p.pricePaise)} for {p.termMonths} month{p.termMonths === 1 ? '' : 's'} ({splitText(p.pricePaise, p.instalments)})</option>
              ))}
            </Select>
          </Field>
          {plans.data?.length === 0 && <Callout tone="warning" className="mt-2">No plans yet. Create one under Plans first.</Callout>}
        </div>
        <Field label="Starts on"><Input type="date" required value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></Field>
        <Field label="Ends on" hint={plan && !f.endsOn ? `From the plan's ${plan.termMonths}-month term.` : 'The last day covered.'}><Input type="date" value={endsOn} min={f.startsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></Field>
        <Field label="Billing frequency"><Input readOnly value={plan ? BILLING_TYPE_LABEL[plan.billingType] : '—'} /></Field>
        <Field label="Employee limit" hint={plan ? `Blank: the plan's (${plan.employeeLimit ?? 'no limit'}).` : 'Blank: the plan’s.'}><Input type="number" min={0} value={f.employeeLimit} onChange={(e) => setF({ ...f, employeeLimit: e.target.value })} /></Field>
        <Field label="Grace days" hint={plan ? `Blank: the plan's (${plan.graceDays}).` : 'Blank: the plan’s.'}><Input type="number" min={0} max={90} value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></Field>
        <Field label="Reason (optional)"><Input value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        {plan && company.usage.employees > (f.employeeLimit.trim() ? Number(f.employeeLimit) : plan.employeeLimit ?? Infinity) && (
          <div className="sm:col-span-2"><Callout tone="warning">{company.name} has {company.usage.employees} active employees, more than this limit. Nobody is deactivated, but no more can be added.</Callout></div>
        )}
        <div className="sm:col-span-2"><InlineError error={save.error ?? plans.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!f.planId}>{current ? 'Change plan' : 'Assign plan'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function DiscountDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const [f, setF] = useState({ amount: '', reason: '' });
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setF({ amount: paiseToInput(sub.discountPaise), reason: sub.discountReason ?? '' });
      setStep('edit');
      setTried(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = validateDiscount(f, sub.commitmentPaise);
  const p = rupeesToPaise(f.amount) ?? 0;
  const save = useMutation({
    meta: { success: 'Discount saved' },
    mutationFn: () => pput(BILLING_PATHS.companyDiscount(company.id), { discountPaise: p, reason: f.reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={step === 'confirm' ? 'Confirm the discount' : `Discount for ${company.name}`} description="Applied to invoices issued from now on, spread over the unpaid instalments. Invoices already issued are not changed (use a credit note for those).">
      {step === 'edit' ? (
        <form
          noValidate
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (!hasErrors(errors)) setStep('confirm');
          }}
        >
          <KeyValue items={[['Subscription value', fmtINR(sub.commitmentPaise)], ['Current discount', sub.discountPaise ? fmtINR(sub.discountPaise) : 'None']]} />
          <Field label="Discount for the whole term" hint="0 removes the discount." error={tried ? errors.amount : undefined}><RupeeInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label="Reason (required)" hint="Shown in the audit log." error={tried ? errors.reason : undefined}><Textarea value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary">Review…</Button>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <KeyValue
            items={[
              ['Subscription value', fmtINR(sub.commitmentPaise)],
              ['Discount', fmtINR(p)],
              ['Value after discount', fmtINR(sub.commitmentPaise - p)],
              ['Reason', f.reason.trim()],
            ]}
            cols={1}
          />
          <Callout tone="warning">This changes what {company.name} is invoiced. It is recorded in the platform audit log under your name.</Callout>
          <InlineError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setStep('edit')}>Back</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Apply discount</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ExtendDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const [endsOn, setEndsOn] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) {
      setEndsOn(sub.endsOn ? addDays(sub.endsOn, 30) : '');
      setReason('');
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    meta: { success: 'Subscription extended' },
    mutationFn: () => ppost(BILLING_PATHS.companyExtend(company.id), { endsOn, reason: reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={`Extend ${company.name}'s subscription`} description="Moves the end date later without charging for it (for example a goodwill extension). To charge for more time, change or renew the plan instead.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <KeyValue items={[['Current end', sub.endsOn ? fmtDate(sub.endsOn) : 'No end date'], ['New end', endsOn ? fmtDate(endsOn) : '—']]} />
        <Field label="New end date" hint="The last day covered."><Input type="date" required min={sub.endsOn ?? todayISO()} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
        <Field label="Reason (required)"><Textarea required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!endsOn || reason.trim().length < 3}>Extend</Button>
        </div>
      </form>
    </Modal>
  );
}

function StatusDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const suspending = sub.status !== 'SUSPENDED';
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [open]);
  const save = useMutation({
    meta: { success: suspending ? 'Subscription suspended' : 'Subscription reactivated' },
    mutationFn: () => ppost(BILLING_PATHS.companySubscriptionStatus(company.id), { status: suspending ? 'SUSPENDED' : 'ACTIVE', reason: reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={suspending ? `Suspend ${company.name}'s subscription?` : `Reactivate ${company.name}'s subscription?`}
      description={suspending ? 'Administrators keep viewing and exporting but cannot change anything; employees keep recording attendance. Nothing is deleted. (To block sign-in completely, suspend the company on the Overview tab.)' : 'Full access returns now, even if an amount is still overdue.'}
    >
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Reason (required)" hint="Recorded in the platform audit log and the company's audit log."><Textarea required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant={suspending ? 'danger' : 'primary'} loading={save.isPending} disabled={reason.trim().length < 3}>{suspending ? 'Suspend subscription' : 'Reactivate subscription'}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ── Schedule, invoices, payments ──

function ScheduleCard({ billing }: { billing: CompanyBilling }) {
  const today = todayISO();
  const t = scheduleTotals(billing.instalments, today);
  return (
    <Card title="Instalment schedule" description={billing.instalments.length ? `${fmtINR(t.paidPaise)} paid of ${fmtINR(t.totalPaise)} · ${fmtINR(t.pendingPaise)} to pay${t.overduePaise ? ` · ${fmtINR(t.overduePaise)} overdue` : ''}` : undefined} padded={false}>
      {billing.instalments.length === 0 ? (
        <EmptyState title="No instalments">They are created when a plan is assigned.</EmptyState>
      ) : (
        <Table stack={false} minWidth={520}>
          <thead><tr><Th>Month</Th><Th className="text-right">Amount</Th><Th>Status</Th><Th>Due</Th><Th>Invoice</Th></tr></thead>
          <tbody>
            {billing.instalments.map((i) => {
              const st = instalmentStatus(i, today);
              return (
                <tr key={i.id}>
                  <Td><span className="font-medium text-gray-900">{monthLabel(i.dueOn)}</span><span className="block text-xs text-gray-500">#{i.seq}</span></Td>
                  <Td className="text-right"><Money paise={i.amountPaise} />{i.paidPaise > 0 && i.paidPaise < i.amountPaise && <span className="block text-xs text-gray-500">{fmtINR(i.paidPaise)} paid</span>}</Td>
                  <Td><BillingBadge table={INSTALMENT_STATUS} code={st} /></Td>
                  <Td>{fmtDate(i.dueOn)}{!['PAID', 'WAIVED', 'CANCELLED'].includes(st) && <span className={`block text-xs ${st === 'OVERDUE' ? 'text-red-700' : 'text-gray-500'}`}>{dueText(i.dueOn, today)}</span>}</Td>
                  <Td>{i.invoiceNumber ?? (i.invoiceId ? 'Issued' : '—')}</Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function InvoicesCard({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const [paying, setPaying] = useState(false);
  const unpaid = billing.invoices.filter((i) => i.kind === 'TAX_INVOICE' && outstandingOf(i) > 0);
  return (
    <Card title="Invoices" padded={false} actions={<Button size="sm" variant="primary" onClick={() => setPaying(true)} disabled={unpaid.length === 0} title={unpaid.length === 0 ? 'No unpaid invoice' : undefined}>Record bank transfer…</Button>}>
      {billing.invoices.length === 0 ? (
        <EmptyState title="No invoices yet" />
      ) : (
        <Table stack={false} minWidth={640}>
          <thead><tr><Th>Number</Th><Th>Issued</Th><Th className="text-right">Total</Th><Th className="text-right">Outstanding</Th><Th>Status</Th><Th label="PDF" /></tr></thead>
          <tbody>
            {billing.invoices.map((i) => (
              <tr key={i.id}>
                <Td><span className="font-mono text-xs font-medium text-gray-900">{i.number}</span>{i.kind === 'CREDIT_NOTE' && <Badge tone="purple" className="ml-1">Credit note</Badge>}{i.periodFrom && <span className="block text-xs text-gray-500">{fmtDate(i.periodFrom)} – {fmtDate(i.periodTo)}</span>}</Td>
                <Td>{fmtDate(i.issueDate)}{i.dueDate && <span className="block text-xs text-gray-500">Due {fmtDate(i.dueDate)}</span>}</Td>
                <Td className="text-right"><Money paise={i.kind === 'CREDIT_NOTE' ? -i.totalPaise : i.totalPaise} />{(i.cgstPaise || i.sgstPaise || i.igstPaise) ? <span className="block text-xs text-gray-500">incl. GST {fmtINR(i.cgstPaise + i.sgstPaise + i.igstPaise)}</span> : null}</Td>
                <Td className="text-right"><Money paise={i.kind === 'CREDIT_NOTE' ? 0 : outstandingOf(i)} /></Td>
                <Td><BillingBadge table={INVOICE_STATUS} code={i.status} /></Td>
                <Td className="text-right"><PlatformDownloadButton path={BILLING_PATHS.invoicePdf(i.id)} name={`${i.number.replace(/[\\/]/g, '-')}.pdf`} label={`Download invoice ${i.number} as PDF`}>PDF</PlatformDownloadButton></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <ManualPaymentDialog open={paying} onClose={() => setPaying(false)} company={company} invoices={unpaid} />
    </Card>
  );
}

function ManualPaymentDialog({ open, onClose, company, invoices }: { open: boolean; onClose: () => void; company: Company; invoices: Invoice[] }) {
  const refresh = useBillingRefresh(company.id);
  const today = todayISO();
  const [f, setF] = useState({ invoiceId: '', amount: '', reference: '', paidOn: today, note: '' });
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      const first = invoices[0];
      setF({ invoiceId: first?.id ?? '', amount: first ? paiseToInput(outstandingOf(first)) : '', reference: '', paidOn: today, note: '' });
      setTried(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const inv = invoices.find((i) => i.id === f.invoiceId);
  const errors = validateManualPayment(f, inv ? outstandingOf(inv) : null, today);
  const save = useMutation({
    meta: { success: 'Bank transfer recorded' },
    mutationFn: () => ppost(BILLING_PATHS.manualPayment, { orgId: company.id, invoiceId: f.invoiceId, amountPaise: rupeesToPaise(f.amount), reference: f.reference.trim(), paidOn: f.paidOn, note: f.note.trim() || undefined }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Record a bank transfer" description="Only for money that has arrived in the bank account. The invoice, instalment and subscription are updated, a receipt is issued and e-mailed, and access is restored if nothing else is overdue.">
      <form
        noValidate
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!hasErrors(errors)) save.mutate();
        }}
      >
        <Field label="Invoice" error={tried ? errors.invoiceId : undefined}>
          <Select value={f.invoiceId} onChange={(e) => { const i = invoices.find((x) => x.id === e.target.value); setF({ ...f, invoiceId: e.target.value, amount: i ? paiseToInput(outstandingOf(i)) : f.amount }); }}>
            {invoices.map((i) => <option key={i.id} value={i.id}>{i.number} — {fmtINR(outstandingOf(i))} outstanding</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Amount received" error={tried ? errors.amount : undefined}><RupeeInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label="Received on" error={tried ? errors.paidOn : undefined}><Input type="date" max={today} value={f.paidOn} onChange={(e) => setF({ ...f, paidOn: e.target.value })} /></Field>
        </div>
        <Field label="Bank reference (UTR)" error={tried ? errors.reference : undefined}><Input className="font-mono" value={f.reference} maxLength={64} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Note (optional)"><Input value={f.note} maxLength={300} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Record payment</Button>
        </div>
      </form>
    </Modal>
  );
}

const refundable = (p: Payment) => Math.max(0, p.amountPaise - (p.refundedPaise ?? 0));
const isReceived = (p: Payment) => ['CAPTURED', 'SUCCEEDED', 'PAID', 'PARTIALLY_REFUNDED'].includes(p.status);

function PaymentsCard({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const received = useMemo(() => billing.payments.filter(isReceived).reduce((a, p) => a + p.amountPaise - (p.refundedPaise ?? 0), 0), [billing.payments]);
  return (
    <Card title="Payments" description={billing.payments.length ? `${fmtINR(received)} received (after refunds)` : undefined} padded={false}>
      {billing.payments.length === 0 ? (
        <EmptyState title="No payments yet" />
      ) : (
        <Table stack={false} minWidth={640}>
          <thead><tr><Th>Date</Th><Th>Invoice</Th><Th>Method</Th><Th className="text-right">Amount</Th><Th>Status</Th><Th label="Actions" /></tr></thead>
          <tbody>
            {billing.payments.map((p) => (
              <tr key={p.id}>
                <Td>{fmtDateTime(p.paidAt ?? p.createdAt)}</Td>
                <Td className="font-mono text-xs">{p.invoiceNumber ?? '—'}</Td>
                <Td>{methodText(p)}{p.reference && <span className="block break-all font-mono text-xs text-gray-500">{p.reference}</span>}{p.failureReason && <span className="block text-xs text-red-700">{p.failureReason}</span>}</Td>
                <Td className="text-right"><Money paise={p.amountPaise} />{p.refundedPaise ? <span className="block text-xs text-purple-700">−{fmtINR(p.refundedPaise)} refunded</span> : null}</Td>
                <Td><BillingBadge table={PAYMENT_STATUS} code={p.status} /></Td>
                <Td className="text-right">{isReceived(p) && refundable(p) > 0 && <Button size="sm" onClick={() => setRefunding(p)}>Refund…</Button>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <RefundDialog payment={refunding} onClose={() => setRefunding(null)} company={company} />
    </Card>
  );
}

function methodText(p: Payment): ReactNode {
  const provider = p.provider === 'MANUAL' ? 'Bank transfer' : p.provider === 'MOCK' ? 'Test gateway' : p.provider.charAt(0) + p.provider.slice(1).toLowerCase();
  const method = p.method && p.method.toLowerCase() !== 'manual' ? ` · ${p.method.toUpperCase() === p.method ? p.method.toLowerCase() : p.method}` : '';
  return `${provider}${method}`;
}

function RefundDialog({ payment, onClose, company }: { payment: Payment | null; onClose: () => void; company: Company }) {
  const refresh = useBillingRefresh(company.id);
  const [f, setF] = useState({ amount: '', reason: '' });
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (payment) {
      setF({ amount: paiseToInput(refundable(payment)), reason: '' });
      setStep('edit');
      setTried(false);
    }
  }, [payment]);
  const max = payment ? refundable(payment) : 0;
  const errors = validateRefund(f, max);
  const save = useMutation({
    meta: { success: 'Refund started' },
    mutationFn: () => ppost(BILLING_PATHS.refund(payment!.id), { amountPaise: rupeesToPaise(f.amount), reason: f.reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={!!payment} onOpenChange={(o) => !o && onClose()} title={step === 'confirm' ? 'Confirm the refund' : 'Refund a payment'} description={payment?.provider === 'MANUAL' ? 'A bank transfer is refunded outside TimeSync: send the money back, then record it here. A credit note is issued.' : 'The gateway returns the money to the payer. A credit note is issued and the company is e-mailed when the gateway confirms.'}>
      {payment && step === 'edit' && (
        <form noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!hasErrors(errors)) setStep('confirm'); }}>
          <KeyValue items={[['Payment', `${fmtINR(payment.amountPaise)} · ${fmtDate((payment.paidAt ?? payment.createdAt).slice(0, 10))}`], ['Can be refunded', fmtINR(max)]]} />
          <Field label="Amount to refund" error={tried ? errors.amount : undefined}><RupeeInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
          <Field label="Reason (required)" error={tried ? errors.reason : undefined}><Textarea value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary">Review…</Button>
          </div>
        </form>
      )}
      {payment && step === 'confirm' && (
        <div className="space-y-3">
          <Callout tone="warning">Refund {fmtINR(rupeesToPaise(f.amount))} to {company.name}? This cannot be undone. The unpaid balance of invoice {payment.invoiceNumber ?? ''} goes up by the same amount.</Callout>
          <InlineError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setStep('edit')}>Back</Button>
            <Button variant="danger" loading={save.isPending} onClick={() => save.mutate()}>Refund {fmtINR(rupeesToPaise(f.amount))}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
