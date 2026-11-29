'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { pget, ppatch, ppost, type Edition } from '@/lib/platform-api';
import { BILLING_PATHS, type Plan, type PlanInput } from '@/lib/platform-billing-api';
import {
  BILLING_TYPES,
  BILLING_TYPE_DEFAULTS,
  BILLING_TYPE_LABEL,
  fmtINR,
  fmtRateBp,
  hasErrors,
  monthlyValuePaise,
  paiseToInput,
  percentToBp,
  rupeesToPaise,
  splitText,
  validatePlan,
  type BillingType,
  type PlanForm,
} from '@/lib/platform-billing';
import { Badge, Button, Callout, Card, ConfirmButton, EmptyState, Field, InlineError, Input, Modal, PageHeader, QueryState, Select, Table, Td, Textarea, Th } from '@/components/ui';
import { NotAvailable, notAvailable, RupeeInput } from '@/components/billing/platform-billing-ui';

const blank = (editionCode = ''): PlanForm => ({
  code: '',
  name: '',
  billingType: 'ANNUAL',
  termMonths: '12',
  price: '',
  instalments: '1',
  editionCode,
  employeeLimit: '',
  supervisorLimit: '',
  gstRate: '18',
  sacCode: '',
  graceDays: '7',
  autoRenew: true,
  isActive: true,
  description: '',
});

const toForm = (p: Plan): PlanForm => ({
  code: p.code,
  name: p.name,
  billingType: p.billingType,
  termMonths: String(p.termMonths),
  price: paiseToInput(p.pricePaise),
  instalments: String(p.instalments),
  editionCode: p.editionCode,
  employeeLimit: p.employeeLimit === null ? '' : String(p.employeeLimit),
  supervisorLimit: p.supervisorLimit === null ? '' : String(p.supervisorLimit),
  gstRate: String(p.gstRateBp / 100),
  sacCode: p.sacCode ?? '',
  graceDays: String(p.graceDays),
  autoRenew: p.autoRenew,
  isActive: p.isActive,
  description: p.description ?? '',
});

const toInput = (f: PlanForm): PlanInput => ({
  code: f.code.trim(),
  name: f.name.trim(),
  description: f.description.trim() || null,
  billingType: f.billingType,
  termMonths: Number(f.termMonths),
  pricePaise: rupeesToPaise(f.price) ?? 0,
  instalments: Number(f.instalments),
  editionCode: f.editionCode,
  employeeLimit: f.employeeLimit.trim() === '' ? null : Number(f.employeeLimit),
  supervisorLimit: f.supervisorLimit.trim() === '' ? null : Number(f.supervisorLimit),
  gstRateBp: percentToBp(f.gstRate) ?? 0,
  sacCode: f.sacCode.trim() || null,
  graceDays: Number(f.graceDays),
  autoRenew: f.autoRenew,
  isActive: f.isActive,
});

export default function PlansPage() {
  const plans = useQuery({ queryKey: ['platform', 'billing', 'plans'], queryFn: () => pget<{ plans: Plan[] } | Plan[]>(BILLING_PATHS.plans).then((r) => (Array.isArray(r) ? r : r.plans)), retry: (n, e) => !notAvailable(e) && n < 2 });
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  return (
    <>
      <PageHeader
        title="Plans"
        description="What companies pay: price for the term, how it is split into instalments, the edition and limits it gives, GST and grace days. Prices are set here only; nothing is built in."
        actions={<Button variant="primary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" aria-hidden /> New plan</Button>}
      />
      {plans.error && notAvailable(plans.error) ? (
        <NotAvailable what="Plans" />
      ) : (
        <Card padded={false} actions={<label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated plans</label>} title="All plans">
          <QueryState query={plans} isEmpty={(d) => d.length === 0} empty={<EmptyState title="No plans yet" action={<Button variant="primary" onClick={() => setEditing('new')}>Create the first plan</Button>}>A plan sets a price, term and edition. Companies are then assigned a plan from their Billing tab.</EmptyState>}>
            {(d) => (
              <Table minWidth={960}>
                <thead>
                  <tr><Th>Plan</Th><Th>Billing</Th><Th className="text-right">Price for the term</Th><Th>Instalments</Th><Th className="text-right">Per month</Th><Th>Edition and limits</Th><Th>GST</Th><Th>Grace</Th><Th>Status</Th><Th label="Actions" /></tr>
                </thead>
                <tbody>
                  {d.filter((p) => showInactive || p.isActive).map((p) => (
                    <tr key={p.id}>
                      <Td><span className="font-medium text-gray-900">{p.name}</span><span className="block font-mono text-xs text-gray-500">{p.code}</span></Td>
                      <Td>{BILLING_TYPE_LABEL[p.billingType] ?? p.billingType}<span className="block text-xs text-gray-500">{p.termMonths} month{p.termMonths === 1 ? '' : 's'}{p.autoRenew ? ' · renews' : ''}</span></Td>
                      <Td className="tabular text-right">{fmtINR(p.pricePaise)}</Td>
                      <Td>{splitText(p.pricePaise, p.instalments)}</Td>
                      <Td className="tabular text-right">{fmtINR(monthlyValuePaise(p.pricePaise, p.termMonths))}</Td>
                      <Td>{p.editionCode}<span className="block text-xs text-gray-500">{p.employeeLimit ?? 'No'} employee limit{p.supervisorLimit !== null ? ` · ${p.supervisorLimit} supervisors` : ''}</span></Td>
                      <Td>{fmtRateBp(p.gstRateBp)}{p.sacCode ? <span className="block text-xs text-gray-500">SAC {p.sacCode}</span> : <span className="block text-xs text-gray-500">SAC not set</span>}</Td>
                      <Td>{p.graceDays} days</Td>
                      <Td>{p.isActive ? <Badge tone="green" dot>Offered</Badge> : <Badge tone="gray" dot>Deactivated</Badge>}{p.subscriptions !== undefined && <span className="block text-xs text-gray-500">{p.subscriptions} compan{p.subscriptions === 1 ? 'y' : 'ies'}</span>}</Td>
                      <Td className="whitespace-nowrap text-right">
                        <Button size="sm" onClick={() => setEditing(p)}>Edit</Button> <ActiveToggle plan={p} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </QueryState>
        </Card>
      )}
      <PlanDialog plan={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function ActiveToggle({ plan }: { plan: Plan }) {
  const qc = useQueryClient();
  const m = useMutation({
    meta: { success: plan.isActive ? `${plan.name} deactivated` : `${plan.name} offered again` },
    mutationFn: () => ppatch(BILLING_PATHS.plan(plan.id), { isActive: !plan.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform', 'billing', 'plans'] }),
  });
  return plan.isActive ? (
    <ConfirmButton size="sm" danger title={`Deactivate ${plan.name}?`} description="It can no longer be assigned to a company. Companies already on it keep it, at its price, until their term ends." confirmLabel="Deactivate plan" loading={m.isPending} onConfirm={() => m.mutate()}>
      Deactivate
    </ConfirmButton>
  ) : (
    <Button size="sm" loading={m.isPending} onClick={() => m.mutate()}>Offer again</Button>
  );
}

function PlanDialog({ plan, onClose }: { plan: Plan | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient();
  const editions = useQuery({ queryKey: ['platform', 'editions'], queryFn: () => pget<Edition[]>('/editions'), enabled: !!plan });
  const [f, setF] = useState<PlanForm>(blank());
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!plan) return;
    setTried(false);
    setF(plan === 'new' ? blank(editions.data?.find((e) => e.isActive)?.code ?? '') : toForm(plan));
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (plan === 'new' && !f.editionCode && editions.data?.length) setF((x) => ({ ...x, editionCode: editions.data!.find((e) => e.isActive)?.code ?? '' }));
  }, [editions.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = validatePlan(f);
  const show = (k: keyof PlanForm) => (tried ? errors[k] : undefined);
  const save = useMutation({
    meta: { success: plan === 'new' ? 'Plan created' : 'Plan saved' },
    mutationFn: () => (plan === 'new' ? ppost(BILLING_PATHS.plans, toInput(f)) : ppatch(BILLING_PATHS.plan((plan as Plan).id), toInput(f))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['platform', 'billing', 'plans'] });
      onClose();
    },
  });
  const pickType = (t: BillingType) => {
    const d = BILLING_TYPE_DEFAULTS[t];
    setF({ ...f, billingType: t, ...(d ? { termMonths: String(d.termMonths), instalments: String(d.instalments) } : {}), ...(t === 'TRIAL' ? { price: '0' } : {}) });
  };
  const pickEdition = (code: string) => {
    const e = editions.data?.find((x) => x.code === code);
    setF({ ...f, editionCode: code, ...(e ? { employeeLimit: e.limits.employees === null ? '' : String(e.limits.employees), supervisorLimit: e.limits.supervisors === null ? '' : String(e.limits.supervisors) } : {}) });
  };
  const price = rupeesToPaise(f.price);
  const n = Number(f.instalments);
  const existing = plan && plan !== 'new' ? plan : null;
  return (
    <Modal open={!!plan} onOpenChange={(o) => !o && onClose()} title={existing ? `Edit ${existing.name}` : 'New plan'} description="Changing a plan applies to companies assigned it from now on. Companies already on it keep the price they signed up for (their subscription keeps a copy)." wide>
      <form
        noValidate
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!hasErrors(errors)) save.mutate();
        }}
      >
        <Field label="Name" error={show('name')}><Input value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Code" hint="Fixed once companies use it." error={show('code')}><Input className="font-mono uppercase" value={f.code} maxLength={40} disabled={!!existing?.subscriptions} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
        <Field label="Billing type" error={show('billingType')}>
          <Select value={f.billingType} onChange={(e) => pickType(e.target.value as BillingType)}>
            {BILLING_TYPES.map((t) => <option key={t} value={t}>{BILLING_TYPE_LABEL[t]}</option>)}
          </Select>
        </Field>
        <Field label="Term (months)" error={show('termMonths')}><Input type="number" min={1} max={120} value={f.termMonths} onChange={(e) => setF({ ...f, termMonths: e.target.value })} /></Field>
        <Field label="Price for the whole term" hint="Before GST." error={show('price')}><RupeeInput value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
        <Field label="Instalments" hint={price !== null && Number.isInteger(n) ? splitText(price, n) : undefined} error={show('instalments')}><Input type="number" min={0} max={120} value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value })} /></Field>
        <Field label="Edition" error={show('editionCode')}>
          <Select value={f.editionCode} onChange={(e) => pickEdition(e.target.value)} disabled={!editions.data}>
            <option value="">Choose…</option>
            {editions.data?.map((e) => <option key={e.code} value={e.code}>{e.name}{e.isActive ? '' : ' (no longer offered)'}</option>)}
          </Select>
        </Field>
        <Field label="Grace days after a missed due date" hint="Full access continues this long; then the company becomes read-only." error={show('graceDays')}><Input type="number" min={0} max={90} value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></Field>
        <Field label="Employee limit" hint="Blank: no limit." error={show('employeeLimit')}><Input type="number" min={0} value={f.employeeLimit} onChange={(e) => setF({ ...f, employeeLimit: e.target.value })} /></Field>
        <Field label="Supervisor limit" hint="Blank: no limit." error={show('supervisorLimit')}><Input type="number" min={0} value={f.supervisorLimit} onChange={(e) => setF({ ...f, supervisorLimit: e.target.value })} /></Field>
        <Field label="GST rate (%)" hint="Charged only once the seller GSTIN is set in Settings." error={show('gstRate')}><Input inputMode="decimal" value={f.gstRate} onChange={(e) => setF({ ...f, gstRate: e.target.value })} /></Field>
        <Field label="SAC code" hint="Leave blank until your accountant confirms it; it is never guessed." error={show('sacCode')}><Input inputMode="numeric" value={f.sacCode} maxLength={8} onChange={(e) => setF({ ...f, sacCode: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label="Description (optional)"><Textarea value={f.description} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.autoRenew} onChange={(e) => setF({ ...f, autoRenew: e.target.checked })} /> Renews automatically at the end of the term</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Offered (can be assigned)</label>
        {tried && hasErrors(errors) && <div className="sm:col-span-2"><Callout tone="warning">Check the fields marked above.</Callout></div>}
        <div className="sm:col-span-2"><InlineError error={save.error ?? editions.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{existing ? 'Save plan' : 'Create plan'}</Button>
        </div>
      </form>
    </Modal>
  );
}
