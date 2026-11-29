'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { FEATURES, FEATURE_LABEL, pget, ppatch, ppost, type Edition, type PlatformSettings } from '@/lib/platform-api';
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
import { NotAvailable, notAvailable, RupeeInput, usePlans } from '@/components/billing/platform-billing-ui';

const blank = (editionCode = ''): PlanForm => ({
  code: '',
  name: '',
  billingType: 'ANNUAL',
  termMonths: '12',
  trialDays: '',
  price: '',
  instalments: '1',
  editionCode,
  features: null,
  employeeLimit: '',
  supervisorLimit: '',
  gstRate: '18',
  sacCode: '',
  graceDays: '',
  autoRenew: true,
  renewalAdvanceDays: '7',
  isActive: true,
  sortOrder: '',
  description: '',
});

const limitText = (n: number | null) => (n === null ? '' : String(n));

const toForm = (p: Plan): PlanForm => ({
  code: p.code,
  name: p.name,
  billingType: p.billingType,
  termMonths: String(p.termMonths),
  trialDays: p.trialDays === null ? '' : String(p.trialDays),
  price: paiseToInput(p.pricePaise),
  instalments: String(p.instalments),
  editionCode: p.editionCode,
  features: p.features ? { ...p.features } : null,
  employeeLimit: limitText(p.employeeLimit),
  supervisorLimit: limitText(p.supervisorLimit),
  gstRate: String(p.gstRateBp / 100),
  sacCode: p.sacCode ?? '',
  graceDays: p.graceDays === null ? '' : String(p.graceDays),
  autoRenew: p.autoRenew,
  renewalAdvanceDays: String(p.renewalAdvanceDays),
  isActive: p.isActive,
  sortOrder: String(p.sortOrder),
  description: p.description ?? '',
});

const num = (v: string) => (v.trim() === '' ? null : Number(v));

const toInput = (f: PlanForm): PlanInput => ({
  code: f.code.trim(),
  name: f.name.trim(),
  description: f.description.trim() || null,
  billingType: f.billingType,
  termMonths: Number(f.termMonths),
  trialDays: f.billingType === 'TRIAL' ? num(f.trialDays) : null,
  pricePaise: rupeesToPaise(f.price) ?? 0,
  instalments: Number(f.instalments),
  editionCode: f.editionCode,
  features: f.features,
  employeeLimit: num(f.employeeLimit),
  supervisorLimit: num(f.supervisorLimit),
  gstRateBp: percentToBp(f.gstRate) ?? 0,
  sacCode: f.sacCode.trim() || null,
  graceDays: num(f.graceDays),
  autoRenew: f.autoRenew,
  renewalAdvanceDays: Number(f.renewalAdvanceDays || 0),
  isActive: f.isActive,
  sortOrder: Number(f.sortOrder || 0),
});

export default function PlansPage() {
  const plans = usePlans();
  const settings = useQuery({ queryKey: ['platform', 'settings'], queryFn: () => pget<PlatformSettings>('/settings') });
  const defaultGrace = settings.data?.subscriptions.graceDays;
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  return (
    <>
      <PageHeader
        title="Plans"
        description="What companies pay: the price for the term (excluding GST), how it is split into instalments, the edition and limits it gives, and grace days. Prices are set here only; nothing is built in."
        actions={<Button variant="primary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" aria-hidden /> New plan</Button>}
      />
      {plans.error && notAvailable(plans.error) ? (
        <NotAvailable what="Plans" />
      ) : (
        <Card padded={false} title="All plans" actions={<label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated plans</label>}>
          <QueryState query={plans} isEmpty={(d) => d.length === 0} empty={<EmptyState title="No plans yet" action={<Button variant="primary" onClick={() => setEditing('new')}>Create the first plan</Button>}>A plan sets a price, term and edition. Companies are then given a plan from their Billing tab.</EmptyState>}>
            {(d) => {
              const rows = d.filter((p) => showInactive || p.isActive).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
              return rows.length === 0 ? (
                <EmptyState title="Every plan is deactivated">Tick “Show deactivated plans” to see them.</EmptyState>
              ) : (
                <Table minWidth={1000}>
                  <thead>
                    <tr><Th>Plan</Th><Th>Billing</Th><Th className="text-right">Price for the term</Th><Th>Instalments</Th><Th className="text-right">Per month</Th><Th>Edition and limits</Th><Th>GST</Th><Th>Grace</Th><Th>Status</Th><Th label="Actions" /></tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr key={p.id}>
                        <Td><span className="font-medium text-gray-900">{p.name}</span><span className="block font-mono text-xs text-gray-500">{p.code}</span></Td>
                        <Td>
                          {BILLING_TYPE_LABEL[p.billingType] ?? p.billingType}
                          <span className="block text-xs text-gray-500">{p.billingType === 'TRIAL' && p.trialDays ? `${p.trialDays} days` : `${p.termMonths} month${p.termMonths === 1 ? '' : 's'}`}{p.autoRenew ? ' · renews' : ''}</span>
                        </Td>
                        <Td className="tabular text-right">{fmtINR(p.pricePaise)}</Td>
                        <Td>{splitText(p.pricePaise, p.instalments)}</Td>
                        <Td className="tabular text-right">{fmtINR(monthlyValuePaise(p.pricePaise, p.termMonths))}</Td>
                        <Td>
                          {p.editionCode}
                          {p.features && <Badge tone="purple" className="ml-1">Own modules</Badge>}
                          <span className="block text-xs text-gray-500">{p.employeeLimit === null ? 'No employee limit' : `${p.employeeLimit} employees`}{p.supervisorLimit !== null ? ` · ${p.supervisorLimit} supervisors` : ''}</span>
                        </Td>
                        <Td>{fmtRateBp(p.gstRateBp)}<span className="block text-xs text-gray-500">{p.sacCode ? `SAC ${p.sacCode}` : 'SAC not set'}</span></Td>
                        <Td>{p.graceDays === null ? <span title="The platform default from Settings">{defaultGrace ?? '…'} days (default)</span> : `${p.graceDays} days`}</Td>
                        <Td>{p.isActive ? <Badge tone="green" dot>Offered</Badge> : <Badge tone="gray" dot>Deactivated</Badge>}<span className="block text-xs text-gray-500">{p.subscriptions} compan{p.subscriptions === 1 ? 'y' : 'ies'}</span></Td>
                        <Td className="whitespace-nowrap text-right"><Button size="sm" onClick={() => setEditing(p)}>Edit</Button> <ActiveToggle plan={p} /></Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              );
            }}
          </QueryState>
        </Card>
      )}
      <PlanDialog plan={editing} onClose={() => setEditing(null)} defaultGrace={defaultGrace} />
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
    <ConfirmButton size="sm" danger title={`Deactivate ${plan.name}?`} description={`It can no longer be given to a company. ${plan.subscriptions ? `The ${plan.subscriptions} compan${plan.subscriptions === 1 ? 'y' : 'ies'} already on it keep it, at its price, until their term ends.` : 'No company is on it.'}`} confirmLabel="Deactivate plan" loading={m.isPending} onConfirm={() => m.mutate()}>
      Deactivate
    </ConfirmButton>
  ) : (
    <Button size="sm" loading={m.isPending} onClick={() => m.mutate()}>Offer again</Button>
  );
}

function PlanDialog({ plan, onClose, defaultGrace }: { plan: Plan | 'new' | null; onClose: () => void; defaultGrace?: number }) {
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
  const existing = plan && plan !== 'new' ? plan : null;
  const errors = validatePlan(f);
  const show = (k: keyof PlanForm) => (tried ? errors[k] : undefined);
  const save = useMutation({
    meta: { success: existing ? 'Plan saved' : 'Plan created' },
    mutationFn: () => {
      const body = toInput(f);
      if (!existing) return ppost(BILLING_PATHS.plans, body);
      const { code: _code, ...rest } = body; // the code is fixed once created
      return ppatch(BILLING_PATHS.plan(existing.id), rest);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['platform', 'billing', 'plans'] });
      onClose();
    },
  });
  const edition = editions.data?.find((x) => x.code === f.editionCode);
  const pickType = (t: BillingType) => {
    const d = BILLING_TYPE_DEFAULTS[t];
    setF({ ...f, billingType: t, ...(d ? { termMonths: String(d.termMonths), instalments: String(d.instalments) } : {}), ...(t === 'TRIAL' ? { price: '0', trialDays: f.trialDays || '14' } : {}) });
  };
  const pickEdition = (code: string) => {
    const e = editions.data?.find((x) => x.code === code);
    setF({ ...f, editionCode: code, ...(e ? { employeeLimit: limitText(e.limits.employees), supervisorLimit: limitText(e.limits.supervisors), features: f.features ? { ...e.features } : null } : {}) });
  };
  const price = rupeesToPaise(f.price);
  const n = Number(f.instalments);
  return (
    <Modal open={!!plan} onOpenChange={(o) => !o && onClose()} title={existing ? `Edit ${existing.name}` : 'New plan'} description="A change applies to companies given this plan from now on. Companies already on it keep the terms they were given (their subscription keeps a copy)." wide>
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
        <Field label="Code" hint={existing ? 'Fixed once created.' : 'Capital letters, digits and _.'} error={show('code')}><Input className="font-mono uppercase" value={f.code} maxLength={40} disabled={!!existing} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
        <Field label="Billing type" error={show('billingType')}>
          <Select value={f.billingType} onChange={(e) => pickType(e.target.value as BillingType)}>
            {BILLING_TYPES.map((t) => <option key={t} value={t}>{BILLING_TYPE_LABEL[t]}</option>)}
          </Select>
        </Field>
        {f.billingType === 'TRIAL' ? (
          <Field label="Trial length (days)" error={show('trialDays')}><Input type="number" min={1} max={365} value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: e.target.value })} /></Field>
        ) : (
          <Field label="Term (months)" error={show('termMonths')}><Input type="number" min={1} max={120} value={f.termMonths} onChange={(e) => setF({ ...f, termMonths: e.target.value })} /></Field>
        )}
        <Field label="Price for the whole term" hint="Excluding GST." error={show('price')}><RupeeInput value={f.price} onChange={(v) => setF({ ...f, price: v })} disabled={f.billingType === 'TRIAL'} /></Field>
        <Field label="Instalments" hint={price !== null && Number.isInteger(n) && n > 0 ? splitText(price, n) : undefined} error={show('instalments')}><Input type="number" min={0} max={120} value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value })} /></Field>
        <Field label="Edition" error={show('editionCode')}>
          <Select value={f.editionCode} onChange={(e) => pickEdition(e.target.value)} disabled={!editions.data}>
            <option value="">Choose…</option>
            {editions.data?.map((e) => <option key={e.code} value={e.code}>{e.name}{e.isActive ? '' : ' (no longer offered)'}</option>)}
          </Select>
        </Field>
        <Field label="Grace days after a missed due date" hint={`Full access continues this long, then the company becomes read-only. Blank: the platform default${defaultGrace !== undefined ? ` (${defaultGrace} days)` : ''}.`} error={show('graceDays')}><Input type="number" min={0} max={90} value={f.graceDays} onChange={(e) => setF({ ...f, graceDays: e.target.value })} /></Field>
        <Field label="Employee limit" hint="Blank: no limit." error={show('employeeLimit')}><Input type="number" min={0} value={f.employeeLimit} onChange={(e) => setF({ ...f, employeeLimit: e.target.value })} /></Field>
        <Field label="Supervisor limit" hint="Blank: no limit." error={show('supervisorLimit')}><Input type="number" min={0} value={f.supervisorLimit} onChange={(e) => setF({ ...f, supervisorLimit: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label="Optional modules" hint="By default the edition's modules. Tick “Own modules” to give this plan different ones.">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={!!f.features} onChange={(e) => setF({ ...f, features: e.target.checked ? { ...(edition?.features ?? { announcements: false, tasks: false, overtime: false, payroll: false }) } : null })} /> Own modules
              </label>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {FEATURES.map((k) => {
                  const on = f.features ? f.features[k] : !!edition?.features[k];
                  return (
                    <label key={k} className={`flex min-h-8 items-center gap-2 text-sm ${f.features ? '' : 'text-gray-500'}`}>
                      <input type="checkbox" className="h-4 w-4" checked={on} disabled={!f.features} onChange={(e) => setF({ ...f, features: { ...f.features!, [k]: e.target.checked } })} /> {FEATURE_LABEL[k]}
                    </label>
                  );
                })}
              </div>
            </div>
          </Field>
        </div>
        <Field label="GST rate (%)" hint="Charged only once the seller GSTIN is set in Settings." error={show('gstRate')}><Input inputMode="decimal" value={f.gstRate} onChange={(e) => setF({ ...f, gstRate: e.target.value })} /></Field>
        <Field label="SAC code" hint="Leave blank until your accountant confirms it; it is never guessed." error={show('sacCode')}><Input inputMode="numeric" value={f.sacCode} maxLength={8} onChange={(e) => setF({ ...f, sacCode: e.target.value })} /></Field>
        <Field label="Renewal invoice (days before the end)" error={show('renewalAdvanceDays')}><Input type="number" min={0} max={90} value={f.renewalAdvanceDays} onChange={(e) => setF({ ...f, renewalAdvanceDays: e.target.value })} disabled={!f.autoRenew} /></Field>
        <Field label="Order in lists" hint="Lower first. Blank: 0." error={show('sortOrder')}><Input type="number" min={0} value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <Field label="Description (optional)"><Textarea value={f.description} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.autoRenew} onChange={(e) => setF({ ...f, autoRenew: e.target.checked })} /> Renews automatically at the end of the term</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Offered (can be given to companies)</label>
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
