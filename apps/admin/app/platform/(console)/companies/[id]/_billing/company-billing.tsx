'use client';
/**
 * Company detail → Billing tab: the current subscription and what a platform administrator does with it
 * (assign or change the plan with an optional discount, renew, extend, suspend/reactivate, cancel), the
 * instalment schedule, invoices and receipts (PDF), gateway and manual payments with refunds, the money
 * ledger and the billing audit trail. API: API-CONTRACT-CORE.md and API-CONTRACT-PAYMENTS.md (bl-core, bl-pay).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { pget, ppost, type Company } from '@/lib/platform-api';
import { BILLING_PATHS, isReceived, outstandingOf, pdfName, refundableOf, type AssignInput, type CompanyBilling, type GatewayPayment, type Invoice, type Subscription } from '@/lib/platform-billing-api';
import {
  BILLING_TYPE_LABEL,
  defaultFrequency,
  dueText,
  fmtINR,
  FREQUENCY_LABEL,
  frequenciesFor,
  hasErrors,
  INSTALMENT_STATUS,
  instalmentStatus,
  instalmentsFor,
  INVOICE_STATUS,
  LEDGER_KIND,
  MANUAL_METHODS,
  MANUAL_METHOD_LABEL,
  monthLabel,
  PAYMENT_STATUS,
  paiseToInput,
  REFUND_STATUS,
  rupeesToPaise,
  splitText,
  SUBSCRIPTION_STATUS,
  termEnd,
  validateDiscount,
  validateManualPayment,
  validateRefund,
  type Frequency,
  type ManualPaymentForm,
} from '@/lib/platform-billing';
import { fmtDate, fmtDateTime, todayISO } from '@/lib/format';
import { Badge, Button, Callout, Card, ConfirmButton, EmptyState, Field, InlineError, Input, KeyValue, Modal, QueryState, Select, Table, Td, Textarea, Th } from '@/components/ui';
import { BillingBadge, Money, NotAvailable, notAvailable, PlatformDownloadButton, RupeeInput, useBillingRefresh, usePlans } from '@/components/billing/platform-billing-ui';
import { CompanyStateBadge, Usage } from '@/components/platform-ui';

export function CompanyBillingTab({ company }: { company: Company }) {
  const q = useQuery({
    queryKey: ['platform', 'billing', 'company', company.id],
    queryFn: () => pget<CompanyBilling>(BILLING_PATHS.company(company.id)),
    retry: (n, e) => !notAvailable(e) && n < 2,
  });
  if (q.error && notAvailable(q.error)) return <NotAvailable what="This company's subscription, invoices and payments" />;
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="space-y-5">
            <SubscriptionCard company={company} billing={d} />
            <ScheduleCard company={company} billing={d} />
            <AuditCard billing={d} />
          </div>
          <div className="space-y-5">
            <InvoicesCard company={company} billing={d} />
            <PaymentsCard company={company} />
            <LedgerCard billing={d} />
          </div>
        </div>
      )}
    </QueryState>
  );
}

// ── Subscription ──

type Dialog = null | 'assign' | 'renew' | 'extend' | 'status' | 'cancel';

function SubscriptionCard({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const s = billing.subscription;
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const refresh = useBillingRefresh(company.id);
  const sync = useMutation({ meta: { success: 'Standing recalculated' }, mutationFn: () => ppost(BILLING_PATHS.sync(company.id)), onSuccess: refresh });
  const f = s?.figures;
  const live = s && !['CANCELLED', 'EXPIRED'].includes(s.status);
  return (
    <Card
      title="Subscription"
      actions={
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="primary" onClick={() => setDialog('assign')}>{s ? 'Change plan…' : 'Assign plan…'}</Button>
          {s && <Button size="sm" onClick={() => setDialog('renew')}>Renew…</Button>}
          {live && <Button size="sm" onClick={() => setDialog('extend')}>Extend…</Button>}
          {live && <Button size="sm" variant={s.status === 'SUSPENDED' ? 'primary' : 'danger'} onClick={() => setDialog('status')}>{s.status === 'SUSPENDED' ? 'Reactivate…' : 'Suspend…'}</Button>}
        </div>
      }
    >
      {!s || !f ? (
        <EmptyState title="No billing plan yet">Assign a plan to start invoicing. Until then the company keeps the edition and renewal date set on the Overview tab.</EmptyState>
      ) : (
        <>
          {s.status === 'PAST_DUE' && (
            <Callout tone="warning" className="mb-4">
              Overdue since {fmtDate(f.pastDueSince)}. Full access continues for {s.graceDays} grace day{s.graceDays === 1 ? '' : 's'}
              {f.readOnlyFrom ? `; from ${fmtDate(f.readOnlyFrom)} administrators can only view and export` : ''}. Employees keep recording attendance.
            </Callout>
          )}
          {f.readOnly && s.status !== 'SUSPENDED' && <Callout tone="danger" className="mb-4">Read-only for non-payment: administrators can view and export but not change anything. A payment that clears the overdue amount restores access automatically. No data is deleted.</Callout>}
          {s.status === 'SUSPENDED' && <Callout tone="danger" className="mb-4">Suspended{s.suspendedReason ? `: ${s.suspendedReason}` : ''}. Administrators can view and export but not change anything; employees keep recording attendance. Nothing is deleted.</Callout>}
          <KeyValue
            items={[
              ['Status', <BillingBadge key="s" table={SUBSCRIPTION_STATUS} code={s.status} />],
              ['Plan', <span key="p">{s.plan.name} <span className="font-mono text-xs text-gray-500">{s.plan.code}</span></span>],
              ['Starts', fmtDate(s.startsOn)],
              ['Ends', `${fmtDate(s.endsOn)}${s.autoRenew ? ' (renews)' : ''}`],
              ['Billing frequency', `${FREQUENCY_LABEL[s.billingFrequency] ?? s.billingFrequency} · ${BILLING_TYPE_LABEL[s.plan.billingType] ?? s.plan.billingType}`],
              ['Grace days', String(s.graceDays)],
              ['List price', <Money key="l" paise={f.listPricePaise} />],
              ['Discount', f.discountPaise ? <span key="d"><Money paise={f.discountPaise} />{s.discountReason && <span className="block text-xs text-gray-500">{s.discountReason}</span>}</span> : 'None'],
              ['Subscription value', <span key="c"><Money paise={f.commitmentPaise} className="font-semibold" /> <span className="text-xs text-gray-500">excl. GST</span></span>],
              ['Paid so far', <span key="pd"><Money paise={f.amountPaidPaise} /> <span className="text-xs text-gray-500">({f.instalmentsPaid} of {f.instalmentsTotal} instalments)</span></span>],
              ['Remaining', <Money key="r" paise={f.remainingPaise} />],
              ['Pending (on invoices)', <Money key="o" paise={billing.pending.outstandingPaise} className={billing.pending.outstandingPaise ? 'font-semibold text-amber-700' : ''} />],
              ['Overdue', <Money key="ov" paise={billing.pending.overduePaise} className={billing.pending.overduePaise ? 'font-semibold text-red-700' : ''} />],
              ['Next payment', f.nextPayment ? `${fmtINR(f.nextPayment.amountPaise)} on ${fmtDate(f.nextPayment.dueOn)}` : 'None'],
              ...(f.creditBalancePaise ? ([['Credit held', <Money key="cr" paise={f.creditBalancePaise} />]] as Array<[string, ReactNode]>) : []),
              ['Employees', <Usage key="e" used={company.usage.employees} limit={company.limits.employees} />],
              ['Account status', <CompanyStateBadge key="a" company={company} />],
            ]}
          />
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500">
            <span className="mr-auto">
              Bills to {billing.profile.billingName ?? company.name}
              {billing.profile.billingEmail ? ` · ${billing.profile.billingEmail}` : ' · no billing e-mail (owners get the invoices)'}
              {billing.profile.gstin ? ` · GSTIN ${billing.profile.gstin}` : ' · no GSTIN'}
              {billing.profile.stateName ? ` · ${billing.profile.stateName}` : ''}
            </span>
            {live && <Button size="sm" variant="ghost" onClick={() => setDialog('cancel')}>Cancel subscription…</Button>}
            <Button size="sm" variant="ghost" loading={sync.isPending} onClick={() => sync.mutate()} title="Normally automatic">Recalculate</Button>
          </div>
          <InlineError error={sync.error} />
        </>
      )}
      <AssignDialog open={dialog === 'assign'} onClose={close} company={company} current={s} />
      {s && <RenewDialog open={dialog === 'renew'} onClose={close} company={company} sub={s} />}
      {s && <ExtendDialog open={dialog === 'extend'} onClose={close} company={company} sub={s} />}
      {s && <StatusDialog open={dialog === 'status'} onClose={close} company={company} sub={s} />}
      {s && <CancelDialog open={dialog === 'cancel'} onClose={close} company={company} sub={s} />}
    </Card>
  );
}

/** Discount amount + reason, validated against the value; shared by assigning and renewing. */
function DiscountFields({ amount, reason, onChange, valuePaise, tried }: { amount: string; reason: string; onChange: (v: { amount: string; reason: string }) => void; valuePaise: number; tried: boolean }) {
  const e = validateDiscount({ amount: amount || '0', reason }, valuePaise);
  const p = rupeesToPaise(amount || '0') ?? 0;
  return (
    <>
      <Field label="Discount for the whole term (optional)" hint={p > 0 ? `Value after discount: ${fmtINR(valuePaise - p)}` : 'Excluding GST. Spread over the instalments.'} error={tried ? e.amount : undefined}>
        <RupeeInput value={amount} onChange={(v) => onChange({ amount: v, reason })} />
      </Field>
      <Field label={p > 0 ? 'Reason for the discount (required)' : 'Reason for the discount'} error={tried && p > 0 ? e.reason : undefined}>
        <Input value={reason} maxLength={500} disabled={p === 0} onChange={(ev) => onChange({ amount, reason: ev.target.value })} />
      </Field>
    </>
  );
}
const discountInvalid = (amount: string, reason: string, valuePaise: number) => {
  const p = rupeesToPaise(amount || '0');
  if (p === null) return true;
  return p > 0 && hasErrors(validateDiscount({ amount, reason }, valuePaise));
};

/** A discount always gets a second look before it is applied: it changes what the company is invoiced. */
function DiscountConfirm({ company, valuePaise, amount, reason, onBack, onConfirm, loading, error, confirmLabel }: { company: Company; valuePaise: number; amount: string; reason: string; onBack: () => void; onConfirm: () => void; loading: boolean; error: unknown; confirmLabel: string }) {
  const p = rupeesToPaise(amount) ?? 0;
  return (
    <div className="space-y-3">
      <KeyValue cols={1} items={[['Value before discount', fmtINR(valuePaise)], ['Discount', fmtINR(p)], ['Value after discount', fmtINR(valuePaise - p)], ['Reason', reason.trim()]]} />
      <Callout tone="warning">This lowers what {company.name} is invoiced for this term. It is recorded in the platform audit log under your name.</Callout>
      <InlineError error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onBack}>Back</Button>
        <Button variant="primary" loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </div>
  );
}

function AssignDialog({ open, onClose, company, current }: { open: boolean; onClose: () => void; company: Company; current: Subscription | null }) {
  const refresh = useBillingRefresh(company.id);
  const plans = usePlans(open);
  const today = todayISO();
  const init = () => ({ planId: current?.plan.id ?? '', startsOn: today, frequency: '' as Frequency | '', graceDays: '', amount: '', discountReason: '', applyPlanEntitlements: true, reason: '' });
  const [f, setF] = useState(init);
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setF(init());
      setStep('edit');
      setTried(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const plan = plans.data?.find((p) => p.id === f.planId);
  const freqs = plan ? frequenciesFor(plan.termMonths) : [];
  const frequency: Frequency | '' = f.frequency || (plan ? defaultFrequency(plan.termMonths, plan.instalments) : '');
  const discount = rupeesToPaise(f.amount || '0') ?? 0;
  const save = useMutation({
    meta: { success: current ? 'Plan changed' : 'Plan assigned' },
    mutationFn: () => {
      const body: AssignInput = {
        planId: f.planId,
        startsOn: f.startsOn,
        billingFrequency: frequency || undefined,
        graceDays: f.graceDays.trim() === '' ? undefined : Number(f.graceDays),
        applyPlanEntitlements: f.applyPlanEntitlements,
        replaceCurrent: current ? true : undefined,
        reason: f.reason.trim() || undefined,
        ...(discount > 0 ? { discountPaise: discount, discountReason: f.discountReason.trim() } : {}),
      };
      return ppost(BILLING_PATHS.assign(company.id), body);
    },
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const invalid = !plan || !f.startsOn || discountInvalid(f.amount, f.discountReason, plan.pricePaise);
  const n = plan && frequency ? instalmentsFor(plan.termMonths, frequency) : null;
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={step === 'confirm' ? 'Confirm the discount' : current ? `Change ${company.name}'s plan` : `Assign a plan to ${company.name}`} description={step === 'confirm' ? undefined : current ? 'Replaces the current subscription. Invoices already issued stay as they are; its future instalments that are not invoiced yet are cancelled.' : 'Creates the subscription and its instalment schedule. The first invoice is issued ahead of its due date.'} wide>
      {step === 'confirm' && plan ? (
        <DiscountConfirm company={company} valuePaise={plan.pricePaise} amount={f.amount} reason={f.discountReason} onBack={() => setStep('edit')} onConfirm={() => save.mutate()} loading={save.isPending} error={save.error} confirmLabel={current ? 'Change plan with discount' : 'Assign plan with discount'} />
      ) : (
        <form
          noValidate
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (invalid) return;
            if (discount > 0) setStep('confirm');
            else save.mutate();
          }}
        >
          <div className="sm:col-span-2">
            <Field label="Plan" error={tried && !plan ? 'Choose a plan.' : undefined}>
              <Select value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value, frequency: '' })} disabled={!plans.data}>
                <option value="">Choose a plan…</option>
                {plans.data?.filter((p) => p.isActive).map((p) => (
                  <option key={p.id} value={p.id}>{p.name} — {fmtINR(p.pricePaise)} for {p.termMonths} month{p.termMonths === 1 ? '' : 's'} ({splitText(p.pricePaise, p.instalments)})</option>
                ))}
              </Select>
            </Field>
            {plans.data && plans.data.filter((p) => p.isActive).length === 0 && <Callout tone="warning" className="mt-2">No plan is offered. Create one under Plans first.</Callout>}
          </div>
          <Field label="Starts on"><Input type="date" required value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></Field>
          <Field label="Ends on" hint="From the plan's term."><Input readOnly value={plan && f.startsOn ? fmtDate(termEnd(f.startsOn, plan.termMonths)) : '—'} /></Field>
          <Field label="Billing frequency" hint={plan && n !== null ? `${n} instalment${n === 1 ? '' : 's'} over the term` : undefined}>
            <Select value={frequency} disabled={!plan} onChange={(e) => setF({ ...f, frequency: e.target.value as Frequency })}>
              {!plan && <option value="">—</option>}
              {freqs.filter((x) => x !== 'CUSTOM').map((x) => <option key={x} value={x}>{FREQUENCY_LABEL[x]}</option>)}
            </Select>
          </Field>
          <Field label="Grace days" hint={plan ? `Blank: the plan's${plan.graceDays !== null ? ` (${plan.graceDays})` : ' (platform default)'}.` : 'Blank: the plan’s.'}><Input type="number" min={0} max={90} value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></Field>
          {plan && <DiscountFields amount={f.amount} reason={f.discountReason} onChange={(v) => setF({ ...f, amount: v.amount, discountReason: v.reason })} valuePaise={plan.pricePaise} tried={tried} />}
          <div className="sm:col-span-2">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={f.applyPlanEntitlements} onChange={(e) => setF({ ...f, applyPlanEntitlements: e.target.checked })} />
              <span>Give the company the plan's edition, modules and limits{plan ? ` (${plan.editionCode}, ${plan.employeeLimit === null ? 'no employee limit' : `${plan.employeeLimit} employees`})` : ''}<span className="block text-xs text-gray-500">Untick to keep its current edition and limits (set on the Overview tab).</span></span>
            </label>
          </div>
          {plan && f.applyPlanEntitlements && plan.employeeLimit !== null && company.usage.employees > plan.employeeLimit && (
            <div className="sm:col-span-2"><Callout tone="warning">{company.name} has {company.usage.employees} active employees, more than this plan's {plan.employeeLimit}. Nobody is deactivated, but no more can be added.</Callout></div>
          )}
          <div className="sm:col-span-2"><Field label="Note for the audit log (optional)"><Input value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div>
          <div className="sm:col-span-2"><InlineError error={save.error ?? plans.error} /></div>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={save.isPending}>{discount > 0 ? 'Review…' : current ? 'Change plan' : 'Assign plan'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function RenewDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const plans = usePlans(open);
  const [f, setF] = useState({ planId: '', amount: '', discountReason: '', reason: '' });
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setF({ planId: sub.plan.id, amount: '', discountReason: '', reason: '' });
      setStep('edit');
      setTried(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const plan = plans.data?.find((p) => p.id === f.planId);
  const discount = rupeesToPaise(f.amount || '0') ?? 0;
  const save = useMutation({
    meta: { success: 'Subscription renewed' },
    mutationFn: () => ppost(BILLING_PATHS.renew(company.id), { planId: f.planId !== sub.plan.id ? f.planId : undefined, reason: f.reason.trim() || undefined, ...(discount > 0 ? { discountPaise: discount, discountReason: f.discountReason.trim() } : {}) }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const value = plan?.pricePaise ?? sub.figures.listPricePaise;
  const invalid = !f.planId || discountInvalid(f.amount, f.discountReason, value);
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={step === 'confirm' ? 'Confirm the discount' : `Renew ${company.name}`} description={step === 'confirm' ? undefined : `A new term starts the day after ${fmtDate(sub.endsOn)}, with its own instalments. The current term is not changed.`}>
      {step === 'confirm' ? (
        <DiscountConfirm company={company} valuePaise={value} amount={f.amount} reason={f.discountReason} onBack={() => setStep('edit')} onConfirm={() => save.mutate()} loading={save.isPending} error={save.error} confirmLabel="Renew with discount" />
      ) : (
        <form noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); setTried(true); if (invalid) return; if (discount > 0) setStep('confirm'); else save.mutate(); }}>
          <Field label="Plan for the new term">
            <Select value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })} disabled={!plans.data}>
              {plans.data?.filter((p) => p.isActive || p.id === sub.plan.id).map((p) => <option key={p.id} value={p.id}>{p.name} — {fmtINR(p.pricePaise)}{p.id === sub.plan.id ? ' (current)' : ''}</option>)}
            </Select>
          </Field>
          <DiscountFields amount={f.amount} reason={f.discountReason} onChange={(v) => setF({ ...f, amount: v.amount, discountReason: v.reason })} valuePaise={value} tried={tried} />
          <Field label="Note for the audit log (optional)"><Input value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <InlineError error={save.error ?? plans.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={save.isPending}>{discount > 0 ? 'Review…' : 'Renew'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ExtendDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const [mode, setMode] = useState<'days' | 'date'>('days');
  const [days, setDays] = useState('30');
  const [endsOn, setEndsOn] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) {
      setMode('days');
      setDays('30');
      setEndsOn('');
      setReason('');
    }
  }, [open]);
  const save = useMutation({
    meta: { success: 'Subscription extended' },
    mutationFn: () => ppost(BILLING_PATHS.extend(company.id), mode === 'days' ? { days: Number(days), reason: reason.trim() } : { endsOn, reason: reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const ok = reason.trim().length >= 3 && (mode === 'days' ? Number(days) >= 1 : endsOn > sub.endsOn);
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={`Extend ${company.name}'s subscription`} description="Moves the end date later without charging for it (for example a goodwill extension). To charge for more time, renew instead.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) save.mutate(); }}>
        <KeyValue items={[['Current end', fmtDate(sub.endsOn)], ['Extend by', mode === 'days' ? `${days || 0} days` : endsOn ? `until ${fmtDate(endsOn)}` : '—']]} />
        <Field label="Extend">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'days' | 'date')}>
            <option value="days">By a number of days</option>
            <option value="date">Until a date</option>
          </Select>
        </Field>
        {mode === 'days' ? (
          <Field label="Days"><Input type="number" min={1} max={366} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        ) : (
          <Field label="New end date" hint="The last day covered."><Input type="date" min={sub.endsOn} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
        )}
        <Field label="Reason (required)"><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!ok}>Extend</Button>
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
    mutationFn: () => ppost(suspending ? BILLING_PATHS.suspend(company.id) : BILLING_PATHS.reactivate(company.id), { reason: reason.trim() }),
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
      description={suspending ? 'The company becomes read-only: administrators keep viewing and exporting but cannot change anything; employees keep recording attendance. Nothing is deleted. (To block sign-in altogether, suspend the company on the Overview tab.)' : 'Full access returns now, even if an amount is still overdue.'}
    >
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Reason (required)" hint="Recorded in the platform audit log and the company's audit log."><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant={suspending ? 'danger' : 'primary'} loading={save.isPending} disabled={reason.trim().length < 3}>{suspending ? 'Suspend subscription' : 'Reactivate subscription'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function CancelDialog({ open, onClose, company, sub }: { open: boolean; onClose: () => void; company: Company; sub: Subscription }) {
  const refresh = useBillingRefresh(company.id);
  const [reason, setReason] = useState('');
  const [endsOn, setEndsOn] = useState('');
  useEffect(() => {
    setReason('');
    setEndsOn('');
  }, [open]);
  const save = useMutation({
    meta: { success: 'Subscription cancelled' },
    mutationFn: () => ppost(BILLING_PATHS.cancel(company.id), { reason: reason.trim(), endsOn: endsOn || undefined }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={`Cancel ${company.name}'s subscription?`} description="Future instalments that are not invoiced yet are cancelled. Issued invoices stay due (void or refund them separately). It does not renew.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Ends on (optional)" hint={`Blank: runs to ${fmtDate(sub.endsOn)}.`}><Input type="date" max={sub.endsOn} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
        <Field label="Reason (required)"><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Keep it</Button>
          <Button type="submit" variant="danger" loading={save.isPending} disabled={reason.trim().length < 3}>Cancel subscription</Button>
        </div>
      </form>
    </Modal>
  );
}

// ── Schedule ──

function ScheduleCard({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const today = todayISO();
  const refresh = useBillingRefresh(company.id);
  const [waiving, setWaiving] = useState<string | null>(null);
  const issue = useMutation({ meta: { success: 'Invoice issued' }, mutationFn: (instalmentId: string) => ppost(BILLING_PATHS.instalmentInvoice(company.id, instalmentId)), onSuccess: refresh });
  const f = billing.subscription?.figures;
  const sent = (id: string) => billing.reminders.filter((r) => r.instalmentId === id);
  return (
    <Card title="Instalment schedule" description={f ? `${fmtINR(f.amountPaidPaise)} paid of ${fmtINR(f.commitmentPaise)} (excl. GST) · ${fmtINR(f.remainingPaise)} remaining` : undefined} padded={false}>
      {billing.schedule.length === 0 ? (
        <EmptyState title="No instalments">They are created when a plan is assigned.</EmptyState>
      ) : (
        <Table stack={false} minWidth={600}>
          <thead><tr><Th>Month</Th><Th className="text-right">Amount</Th><Th>Status</Th><Th>Invoice</Th><Th label="Actions" /></tr></thead>
          <tbody>
            {billing.schedule.map((i) => {
              const st = instalmentStatus({ ...i, paidPaise: i.paidPaise + i.creditedPaise }, today);
              const open = !['PAID', 'WAIVED', 'CANCELLED'].includes(st);
              const r = sent(i.id);
              return (
                <tr key={i.id}>
                  <Td className="whitespace-nowrap"><span className="font-medium text-gray-900">{monthLabel(i.periodFrom || i.dueOn)}</span><span className="block text-xs text-gray-500">#{i.seq} · due {fmtDate(i.dueOn)}</span></Td>
                  <Td className="text-right"><Money paise={i.amountPaise} />{i.paidPaise > 0 && i.paidPaise < i.amountPaise && <span className="block text-xs text-gray-500">{fmtINR(i.paidPaise)} paid</span>}</Td>
                  <Td>
                    <BillingBadge table={INSTALMENT_STATUS} code={st} title={i.waivedReason ?? undefined} />
                    {open && <span className={`block whitespace-nowrap text-xs ${st === 'OVERDUE' ? 'text-red-700' : 'text-gray-500'}`}>{dueText(i.dueOn, today)}</span>}
                    {r.length > 0 && <span className="block text-xs text-gray-500" title={r.map((x) => `${x.offsetDays > 0 ? '+' : ''}${x.offsetDays} d: ${fmtDateTime(x.sentAt)}`).join('\n')}>{r.length} reminder{r.length === 1 ? '' : 's'} sent</span>}
                  </Td>
                  <Td>{i.invoiceNumber ? <span className="font-mono text-xs">{i.invoiceNumber}</span> : '—'}{i.invoiceOutstandingPaise ? <span className="block text-xs text-amber-700">{fmtINR(i.invoiceOutstandingPaise)} unpaid</span> : null}</Td>
                  <Td className="whitespace-nowrap text-right">
                    {!i.invoiceId && open && (
                      <>
                        <ConfirmButton size="sm" title={`Issue the invoice for instalment #${i.seq} now?`} description={`An invoice for ${fmtINR(i.amountPaise)}${billing.subscription?.plan.gstRateBp ? ' plus GST (if the seller GSTIN is set)' : ''} is issued and e-mailed to the company. Invoices cannot be edited afterwards.`} confirmLabel="Issue invoice" loading={issue.isPending && issue.variables === i.id} onConfirm={() => issue.mutate(i.id)}>
                          Invoice now
                        </ConfirmButton>{' '}
                        <Button size="sm" variant="ghost" onClick={() => setWaiving(i.id)}>Waive…</Button>
                      </>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {issue.error ? <div className="px-4 py-3"><InlineError error={issue.error} /></div> : null}
      <WaiveDialog company={company} instalment={billing.schedule.find((x) => x.id === waiving) ?? null} onClose={() => setWaiving(null)} />
    </Card>
  );
}

function WaiveDialog({ company, instalment, onClose }: { company: Company; instalment: CompanyBilling['schedule'][number] | null; onClose: () => void }) {
  const refresh = useBillingRefresh(company.id);
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [instalment]);
  const save = useMutation({
    meta: { success: 'Instalment waived' },
    mutationFn: () => ppost(BILLING_PATHS.instalmentWaive(company.id, instalment!.id), { reason: reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={!!instalment} onOpenChange={(o) => !o && onClose()} title={instalment ? `Waive instalment #${instalment.seq}?` : 'Waive'} description={instalment ? `${fmtINR(instalment.amountPaise)} due ${fmtDate(instalment.dueOn)} will not be invoiced or chased. The subscription value goes down by the same amount.` : undefined}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Reason (required)"><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={save.isPending} disabled={reason.trim().length < 3}>Waive instalment</Button>
        </div>
      </form>
    </Modal>
  );
}

// ── Invoices and receipts ──

function InvoicesCard({ company, billing }: { company: Company; billing: CompanyBilling }) {
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState<Invoice | null>(null);
  const unpaid = billing.invoices.filter((i) => outstandingOf(i) > 0);
  return (
    <Card title="Invoices" padded={false} actions={<Button size="sm" variant="primary" onClick={() => setPaying(true)} disabled={unpaid.length === 0} title={unpaid.length === 0 ? 'No unpaid invoice' : undefined}>Record bank transfer…</Button>}>
      {billing.invoices.length === 0 ? (
        <EmptyState title="No invoices yet" />
      ) : (
        <Table stack={false} minWidth={680}>
          <thead><tr><Th>Number</Th><Th>Issued</Th><Th className="text-right">Total</Th><Th className="text-right">Outstanding</Th><Th>Status</Th><Th label="Actions" /></tr></thead>
          <tbody>
            {billing.invoices.map((i) => (
              <tr key={i.id}>
                <Td>
                  <span className="font-mono text-xs font-medium text-gray-900">{i.number}</span>
                  <span className="block text-xs text-gray-500">{i.title}{i.relatedInvoiceNumber ? ` for ${i.relatedInvoiceNumber}` : ''}{i.periodFrom ? ` · ${fmtDate(i.periodFrom)} – ${fmtDate(i.periodTo)}` : ''}</span>
                </Td>
                <Td>{fmtDate(i.issueDate)}{i.dueDate && <span className="block text-xs text-gray-500">Due {fmtDate(i.dueDate)}</span>}</Td>
                <Td className="text-right">
                  <Money paise={i.kind === 'CREDIT_NOTE' ? -i.totalPaise : i.totalPaise} />
                  <span className="block text-xs text-gray-500">{i.supplyType === 'NO_GST' ? 'No GST' : `incl. ${i.supplyType === 'INTER_STATE' ? 'IGST' : 'CGST + SGST'} ${fmtINR(i.cgstPaise + i.sgstPaise + i.igstPaise)}`}</span>
                </Td>
                <Td className="text-right"><Money paise={outstandingOf(i)} className={i.overdue ? 'font-semibold text-red-700' : ''} /></Td>
                <Td>{i.kind === 'CREDIT_NOTE' ? <Badge tone="purple">Credit note</Badge> : <BillingBadge table={INVOICE_STATUS} code={i.status} />}{i.overdue && <Badge tone="red" className="ml-1">Overdue</Badge>}{i.voidReason && <span className="block text-xs text-gray-500">{i.voidReason}</span>}</Td>
                <Td className="whitespace-nowrap text-right">
                  <PlatformDownloadButton path={BILLING_PATHS.invoicePdf(i.id)} name={pdfName(i.number)} label={`Download ${i.title.toLowerCase()} ${i.number} as PDF`}>PDF</PlatformDownloadButton>
                  {i.kind === 'TAX_INVOICE' && i.status === 'ISSUED' && i.paidPaise === 0 && <> <Button size="sm" variant="ghost" onClick={() => setVoiding(i)}>Void…</Button></>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {billing.receipts.length > 0 && (
        <div className="border-t border-gray-200">
          <p className="px-4 pt-3 text-sm font-semibold text-gray-900">Receipts</p>
          <Table stack={false} minWidth={560}>
            <thead><tr><Th>Receipt</Th><Th>Invoice</Th><Th>Paid</Th><Th className="text-right">Amount</Th><Th label="PDF" /></tr></thead>
            <tbody>
              {billing.receipts.map((r) => (
                <tr key={r.id}>
                  <Td className="font-mono text-xs">{r.number}</Td>
                  <Td className="font-mono text-xs">{r.invoiceNumber}</Td>
                  <Td>{fmtDateTime(r.paidAt)}<span className="block text-xs text-gray-500">{r.method}{r.reference ? ` · ${r.reference}` : ''}</span></Td>
                  <Td className="text-right"><Money paise={r.amountPaise} />{r.creditPaise ? <span className="block text-xs text-gray-500">{fmtINR(r.creditPaise)} held as credit</span> : null}</Td>
                  <Td className="text-right"><PlatformDownloadButton path={BILLING_PATHS.receiptPdf(r.id)} name={pdfName(r.number)} label={`Download receipt ${r.number} as PDF`}>PDF</PlatformDownloadButton></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <ManualPaymentDialog open={paying} onClose={() => setPaying(false)} company={company} invoices={unpaid} />
      <VoidDialog company={company} invoice={voiding} onClose={() => setVoiding(null)} />
    </Card>
  );
}

function VoidDialog({ company, invoice, onClose }: { company: Company; invoice: Invoice | null; onClose: () => void }) {
  const refresh = useBillingRefresh(company.id);
  const [reason, setReason] = useState('');
  const [reissue, setReissue] = useState(true);
  useEffect(() => {
    setReason('');
    setReissue(true);
  }, [invoice]);
  const save = useMutation({
    meta: { success: 'Invoice voided; credit note issued' },
    mutationFn: () => ppost(BILLING_PATHS.voidInvoice(company.id, invoice!.id), { reason: reason.trim(), reissue }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={!!invoice} onOpenChange={(o) => !o && onClose()} title={invoice ? `Void invoice ${invoice.number}?` : 'Void'} description="Issued invoices are never edited: voiding issues a credit note for its full value. Only unpaid invoices can be voided (refund a paid one instead).">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={reissue} onChange={(e) => setReissue(e.target.checked)} />
          <span>Invoice the instalment again<span className="block text-xs text-gray-500">For example after the company's GSTIN or address was corrected.</span></span>
        </label>
        <Field label="Reason (required)" hint="Printed on the credit note."><Textarea minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={save.isPending} disabled={reason.trim().length < 3}>Void and issue credit note</Button>
        </div>
      </form>
    </Modal>
  );
}

function ManualPaymentDialog({ open, onClose, company, invoices }: { open: boolean; onClose: () => void; company: Company; invoices: Invoice[] }) {
  const refresh = useBillingRefresh(company.id);
  const today = todayISO();
  const init = (): ManualPaymentForm => ({ invoiceId: invoices[0]?.id ?? '', method: 'bank_transfer', amount: invoices[0] ? paiseToInput(outstandingOf(invoices[0])) : '', reference: '', receivedOn: today, proofNote: '' });
  const [f, setF] = useState<ManualPaymentForm>(init);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setF(init());
      setTried(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const inv = invoices.find((i) => i.id === f.invoiceId);
  const errors = validateManualPayment(f, inv ? outstandingOf(inv) : null, today);
  const save = useMutation({
    meta: { success: 'Payment recorded' },
    mutationFn: () => ppost(BILLING_PATHS.manualPayment, { invoiceId: f.invoiceId, amountPaise: rupeesToPaise(f.amount), reference: f.reference.trim(), receivedOn: f.receivedOn, proofNote: f.proofNote.trim(), method: f.method }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Record a payment received outside the gateway" description="Only for money that has reached the bank account. The invoice, instalment and subscription are updated, a receipt is issued and e-mailed, and access is restored if nothing else is overdue." wide>
      <form noValidate className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!hasErrors(errors)) save.mutate(); }}>
        <div className="sm:col-span-2">
          <Field label="Invoice" error={tried ? errors.invoiceId : undefined}>
            <Select value={f.invoiceId} onChange={(e) => { const i = invoices.find((x) => x.id === e.target.value); setF({ ...f, invoiceId: e.target.value, amount: i ? paiseToInput(outstandingOf(i)) : f.amount }); }}>
              {invoices.map((i) => <option key={i.id} value={i.id}>{i.number} — {fmtINR(outstandingOf(i))} outstanding{i.overdue ? ' (overdue)' : ''}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="How it was paid">
          <Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as ManualPaymentForm['method'] })}>
            {MANUAL_METHODS.map((m) => <option key={m} value={m}>{MANUAL_METHOD_LABEL[m]}</option>)}
          </Select>
        </Field>
        <Field label="Amount received" hint="Including GST, as on the invoice." error={tried ? errors.amount : undefined}><RupeeInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label={f.method === 'cheque' ? 'Cheque number' : 'Bank reference (UTR)'} error={tried ? errors.reference : undefined}><Input className="font-mono" value={f.reference} maxLength={64} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Received on" error={tried ? errors.receivedOn : undefined}><Input type="date" max={today} value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="How you checked it (required)" error={tried ? errors.proofNote : undefined}><Input value={f.proofNote} maxLength={300} placeholder="HDFC current account statement, 28 Nov, line 14" onChange={(e) => setF({ ...f, proofNote: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><InlineError error={save.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Record payment</Button>
        </div>
      </form>
    </Modal>
  );
}

// ── Payments, ledger, audit ──

function PaymentsCard({ company }: { company: Company }) {
  const q = useQuery({
    queryKey: ['platform', 'billing', 'payments', company.id],
    queryFn: () => pget<{ items: GatewayPayment[]; total: number }>(BILLING_PATHS.payments({ orgId: company.id, limit: 100 })),
    retry: (n, e) => !notAvailable(e) && n < 2,
  });
  const [refunding, setRefunding] = useState<GatewayPayment | null>(null);
  return (
    <Card title="Payments" description="Gateway payments (including failed attempts) and payments recorded by hand." padded={false}>
      {q.error && notAvailable(q.error) ? (
        <div className="p-4"><NotAvailable what="Payments" /></div>
      ) : (
        <QueryState query={q} isEmpty={(d) => d.items.length === 0} empty={<EmptyState title="No payments yet" />}>
          {(d) => (
            <Table stack={false} minWidth={680}>
              <thead><tr><Th>Date</Th><Th>Invoice</Th><Th>Method</Th><Th className="text-right">Amount</Th><Th>Status</Th><Th label="Actions" /></tr></thead>
              <tbody>
                {d.items.map((p) => (
                  <tr key={p.id}>
                    <Td>{fmtDateTime(p.verifiedAt ?? p.createdAt)}</Td>
                    <Td className="font-mono text-xs">{p.invoiceNumber ?? '—'}</Td>
                    <Td>
                      {p.gateway === 'MANUAL' ? 'Recorded by hand' : p.gateway === 'MOCK' ? 'Test gateway' : 'Razorpay'}
                      {p.method ? ` · ${p.method.replace(/_/g, ' ')}` : ''}
                      {(p.instrument || p.gatewayPaymentId || p.manual?.reference) && <span className="block break-all font-mono text-xs text-gray-500">{p.instrument ?? p.manual?.reference ?? p.gatewayPaymentId}</span>}
                      {p.errorDescription && <span className="block text-xs text-red-700">{p.errorDescription}</span>}
                    </Td>
                    <Td className="text-right">
                      <Money paise={p.amountPaise} />
                      {p.refunds.map((r) => <span key={r.id} className="block text-xs"><BillingBadge table={REFUND_STATUS} code={r.status} title={r.reason ?? undefined} /> {fmtINR(r.amountPaise)}</span>)}
                    </Td>
                    <Td><BillingBadge table={PAYMENT_STATUS} code={p.status} /></Td>
                    <Td className="text-right">{isReceived(p) && refundableOf(p) > 0 && <Button size="sm" onClick={() => setRefunding(p)}>Refund…</Button>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryState>
      )}
      <RefundDialog payment={refunding} onClose={() => setRefunding(null)} company={company} />
    </Card>
  );
}

function RefundDialog({ payment, onClose, company }: { payment: GatewayPayment | null; onClose: () => void; company: Company }) {
  const refresh = useBillingRefresh(company.id);
  const [f, setF] = useState({ amount: '', reason: '' });
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (payment) {
      setF({ amount: paiseToInput(refundableOf(payment)), reason: '' });
      setStep('edit');
      setTried(false);
    }
  }, [payment]);
  const max = payment ? refundableOf(payment) : 0;
  const errors = validateRefund(f, max);
  const amount = rupeesToPaise(f.amount) ?? 0;
  const save = useMutation({
    meta: { success: 'Refund started' },
    mutationFn: () => ppost(BILLING_PATHS.refund(payment!.id), { amountPaise: amount, reason: f.reason.trim() }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  const manual = payment?.gateway === 'MANUAL';
  return (
    <Modal open={!!payment} onOpenChange={(o) => !o && onClose()} title={step === 'confirm' ? 'Confirm the refund' : 'Refund a payment'} description={manual ? 'A payment recorded by hand is refunded outside iamin365: send the money back first, then record the refund here. A credit note is issued.' : 'The gateway returns the money to the payer. A credit note is issued and the company is e-mailed once the gateway confirms.'}>
      {payment && step === 'edit' && (
        <form noValidate className="space-y-3" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!hasErrors(errors)) setStep('confirm'); }}>
          <KeyValue items={[['Payment', `${fmtINR(payment.amountPaise)} · ${fmtDate((payment.verifiedAt ?? payment.createdAt).slice(0, 10))}`], ['Can be refunded', fmtINR(max)]]} />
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
          <Callout tone="warning">Refund {fmtINR(amount)} to {company.name}? This cannot be undone. Invoice {payment.invoiceNumber ?? ''} becomes unpaid by the same amount (less any credit the company holds).</Callout>
          <InlineError error={save.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setStep('edit')}>Back</Button>
            <Button variant="danger" loading={save.isPending} onClick={() => save.mutate()}>Refund {fmtINR(amount)}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function LedgerCard({ billing }: { billing: CompanyBilling }) {
  return (
    <Card title="Money history" description="Every payment, credit and refund applied to this company's invoices, newest first." padded={false}>
      {billing.ledger.length === 0 ? (
        <EmptyState title="Nothing yet" />
      ) : (
        <Table stack={false} minWidth={520}>
          <thead><tr><Th>When</Th><Th>What</Th><Th>Invoice</Th><Th className="text-right">Amount</Th></tr></thead>
          <tbody>
            {billing.ledger.map((l) => (
              <tr key={l.id}>
                <Td>{fmtDateTime(l.occurredAt)}</Td>
                <Td><BillingBadge table={LEDGER_KIND} code={l.kind} />{(l.reference || l.reason) && <span className="block break-all text-xs text-gray-500">{[l.method, l.reference, l.reason].filter(Boolean).join(' · ')}</span>}</Td>
                <Td className="font-mono text-xs">{l.invoiceNumber ?? '—'}</Td>
                <Td className="text-right"><Money paise={l.kind === 'REFUND' || l.kind === 'REFUND_CREDIT' ? -Math.abs(l.amountPaise) : l.amountPaise} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

const BILLING_ACTION: Record<string, string> = {
  'platform.billing.assign': 'Plan assigned',
  'platform.billing.renew': 'Renewed',
  'platform.billing.extend': 'Extended',
  'platform.billing.suspend': 'Suspended',
  'platform.billing.reactivate': 'Reactivated',
  'platform.billing.cancel': 'Cancelled',
  'platform.billing.waive': 'Instalment waived',
  'platform.billing.void': 'Invoice voided',
  'platform.payments.manual': 'Payment recorded by hand',
  'platform.payments.refund': 'Refund',
};
const actionText = (a: string) => BILLING_ACTION[a] ?? a.replace(/^platform\.(billing|payments)\./, '').replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());

function AuditCard({ billing }: { billing: CompanyBilling }) {
  return (
    <Card title="Billing audit trail" description="Billing changes by platform administrators, newest first." padded={false}>
      {billing.audit.length === 0 ? (
        <EmptyState title="No billing changes yet" />
      ) : (
        <ul className="divide-y divide-gray-100">
          {billing.audit.map((a, n) => (
            <li key={`${a.createdAt}-${n}`} className="px-4 py-2.5 text-sm">
              <p className="font-medium text-gray-900">{actionText(a.action)}</p>
              <p className="text-xs text-gray-500">{fmtDateTime(a.createdAt)} · {a.adminName ?? 'System'}</p>
              {a.reason && <p className="mt-0.5 text-xs text-gray-700">Reason: {a.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
