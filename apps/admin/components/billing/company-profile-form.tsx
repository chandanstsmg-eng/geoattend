'use client';
/**
 * Billing contact details printed on invoices (buyer): name, e-mail for invoices and receipts, address,
 * state (decides CGST + SGST or IGST) and GSTIN. Owners edit; accountants see them read-only.
 * Checked here first (GSTIN format, check character and state); the API checks again.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage } from '@/lib/api';
import { GST_STATES, PROFILE_ERROR_FIELD, profilePayload, stateName, validateProfile, type BillingProfileForm, type ProfileErrors } from '@/lib/billing';
import { billingApi, billingKeys, profileToForm } from '@/lib/billing-api';
import { fmtDateTime } from '@/lib/format';
import { Button, Callout, Card, Field, Input, KeyValue, QueryState, Select, Textarea } from '@/components/ui';
import { toast } from '@/components/toast';

export function CompanyBillingProfile({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: billingKeys.profile, queryFn: billingApi.profile });
  return (
    <Card title="Billing contact" description="Printed on your invoices. Invoices, receipts and payment reminders are e-mailed to the billing e-mail.">
      <QueryState query={q}>{(p) => (canEdit ? <ProfileForm key={p?.updatedAt ?? 'new'} initial={profileToForm(p)} updatedAt={p?.updatedAt ?? null} /> : <ProfileView f={profileToForm(p)} />)}</QueryState>
    </Card>
  );
}

function ProfileView({ f }: { f: BillingProfileForm }) {
  return (
    <KeyValue
      items={[
        ['Billing name', f.billingName || '—'],
        ['Billing e-mail', f.billingEmail || '—'],
        ['Phone', f.phone || '—'],
        ['GSTIN', f.gstin || 'Not registered'],
        ['Address', <span key="a" className="whitespace-pre-line">{[f.address, f.postalCode].filter(Boolean).join(' ') || '—'}</span>],
        ['State', f.stateCode ? `${stateName(f.stateCode)} (${f.stateCode})` : '—'],
      ]}
    />
  );
}

function ProfileForm({ initial, updatedAt }: { initial: BillingProfileForm; updatedAt: string | null }) {
  const qc = useQueryClient();
  const [f, setF] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [serverErrors, setServerErrors] = useState<ProfileErrors>({});
  // The API's answer for a field (INVALID_GSTIN, UNKNOWN_STATE) shows until that field is edited.
  const errors: ProfileErrors = { ...(touched ? validateProfile(f) : {}), ...serverErrors };
  const set = <K extends keyof BillingProfileForm>(k: K) => (v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setServerErrors(({ [k]: _cleared, ...rest }) => rest);
  };
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const save = useMutation({
    mutationFn: () => billingApi.saveProfile(profilePayload(f)),
    onSuccess: (p) => {
      qc.setQueryData(billingKeys.profile, p);
      setTouched(false);
      toast('Billing contact saved');
    },
    onError: (err) => {
      const field = err instanceof ApiError ? PROFILE_ERROR_FIELD[err.code] : undefined;
      if (field) setServerErrors({ [field]: err.message });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(validateProfile(f)).length) return;
    save.mutate();
  };
  const gstinState = f.gstin.trim().length >= 2 ? f.gstin.trim().slice(0, 2) : null;
  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Billing contact details">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Billing name" required error={errors.billingName} hint="Registered business name, as on your GST certificate">
          <Input value={f.billingName} onChange={(e) => set('billingName')(e.target.value)} autoComplete="organization" maxLength={200} />
        </Field>
        <Field label="Billing e-mail" required error={errors.billingEmail} hint="Invoices, receipts and reminders go here">
          <Input type="email" value={f.billingEmail} onChange={(e) => set('billingEmail')(e.target.value)} autoComplete="email" maxLength={254} />
        </Field>
        <Field label="Phone" error={errors.phone}>
          <Input type="tel" value={f.phone} onChange={(e) => set('phone')(e.target.value)} autoComplete="tel" placeholder="e.g. 98765 43210" maxLength={20} />
        </Field>
        <Field label="GSTIN" error={errors.gstin} hint={gstinState && !errors.gstin && f.gstin.trim().length === 15 ? `Registered in ${stateName(gstinState)}` : 'Optional. Leave empty if your business is not registered for GST'}>
          <Input value={f.gstin} onChange={(e) => set('gstin')(e.target.value.toUpperCase())} maxLength={15} placeholder="e.g. 27AAPFU0939F1ZV" className="font-mono uppercase" spellCheck={false} />
        </Field>
        <Field label="Address" required error={errors.address}>
          <Textarea value={f.address} onChange={(e) => set('address')(e.target.value)} rows={3} autoComplete="street-address" maxLength={500} />
        </Field>
        <div className="grid content-start gap-4">
          <Field label="State" required error={errors.stateCode} hint="Same state as ours: CGST + SGST; another state: IGST">
            <Select value={f.stateCode} onChange={(e) => set('stateCode')(e.target.value)}>
              <option value="">Choose a state…</option>
              {GST_STATES.map(([c, n]) => (
                <option key={c} value={c}>{n} ({c})</option>
              ))}
            </Select>
          </Field>
          <Field label="PIN code" error={errors.postalCode}>
            <Input value={f.postalCode} onChange={(e) => set('postalCode')(e.target.value.replace(/\D/g, ''))} inputMode="numeric" autoComplete="postal-code" maxLength={6} />
          </Field>
        </div>
      </div>
      {save.error && !(save.error instanceof ApiError && PROFILE_ERROR_FIELD[save.error.code]) && <Callout tone="danger">{errorMessage(save.error)}</Callout>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {updatedAt && <span className="mr-auto text-xs text-gray-500">Last changed {fmtDateTime(updatedAt)}</span>}
        <span className="text-xs text-gray-500">Changes apply to invoices issued from now on; issued invoices are never edited.</span>
        <Button type="button" onClick={() => { setF(initial); setTouched(false); setServerErrors({}); }} disabled={!dirty || save.isPending}>Reset</Button>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>Save billing contact</Button>
      </div>
    </form>
  );
}
