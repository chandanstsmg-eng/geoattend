'use client';
/**
 * An employee's pay and statutory details (PF, UAN, ESI, PAN, Aadhaar last 4, payment mode, bank) for the
 * owner and the accountant. The bank account is shown as its last 4 digits; "Reveal" asks the API for the
 * full number, which records it in the audit log. Rules live in lib/pay-identity.ts.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { ApiError, get, post, put } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useMe } from '@/lib/me';
import { aadhaarToLast4, formToIdentity, identityToForm, masked, PAYMENT_MODES, type IdentityForm, type IdentityKey, type PayIdentity } from '@/lib/pay-identity';
import { Button, Callout, Card, ConfirmButton, Field, InlineError, Input, QueryState, Select } from './ui';

/** Field errors the API sent back (400 VALIDATION_FAILED, zod's flattened shape). */
function serverFieldErrors(e: unknown): Partial<Record<IdentityKey, string>> {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_FAILED') return {};
  const fe = (e.details as { fieldErrors?: Record<string, string[]> } | undefined)?.fieldErrors ?? {};
  const out: Partial<Record<IdentityKey, string>> = {};
  for (const [k, v] of Object.entries(fe)) out[(k === 'aadhaar' ? 'aadhaarLast4' : k) as IdentityKey] = v?.[0];
  return out;
}

export function PayIdentityCard({ employeeId, employeeName }: { employeeId: string; employeeName: string }) {
  const current = useQuery({ queryKey: ['pay-identity', employeeId], queryFn: () => get<PayIdentity>(`/employees/${employeeId}/pay-identity`) });
  return (
    <Card title="Pay & statutory details" description="Seen and changed only by the owner and the accountant. Supervisors and managers never see them.">
      <QueryState query={current}>{(p) => <IdentityEditor key={p.updatedAt ?? 'new'} employeeId={employeeId} employeeName={employeeName} initial={p} />}</QueryState>
    </Card>
  );
}

function IdentityEditor({ employeeId, employeeName, initial }: { employeeId: string; employeeName: string; initial: PayIdentity }) {
  const qc = useQueryClient();
  const { me, canSeePay } = useMe();
  const canEdit = me?.permissions?.editPayIdentity ?? canSeePay;
  const canReveal = me?.permissions?.revealBankAccount ?? canSeePay;
  const [f, setF] = useState<IdentityForm>(() => identityToForm(initial));
  const [errors, setErrors] = useState<Partial<Record<IdentityKey, string>>>({});
  const [aadhaarNote, setAadhaarNote] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  const [replacing, setReplacing] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  // A revealed number is hidden again after a minute, and never kept once the drawer closes.
  useEffect(() => {
    if (!revealed) return;
    const t = setTimeout(() => setRevealed(null), 60_000);
    return () => clearTimeout(t);
  }, [revealed]);

  const save = useMutation({
    meta: { success: 'Pay details saved' },
    mutationFn: (body: Record<string, string | null>) => put<PayIdentity>(`/employees/${employeeId}/pay-identity`, body),
    onSuccess: (r) => {
      setNotices((r?.notices ?? []).map((n) => n.message));
      setReplacing(false);
      setRevealed(null);
      qc.invalidateQueries({ queryKey: ['pay-identity', employeeId] });
      qc.invalidateQueries({ queryKey: ['pay-identity', 'status'] }); // the accountant dashboard's missing-details card
    },
    onError: (e) => setErrors(serverFieldErrors(e)),
  });
  const reveal = useMutation({
    meta: { toastError: true },
    mutationFn: () => post<{ bankAccountNumber: string | null }>(`/employees/${employeeId}/pay-identity/reveal`, { reason: 'Viewed in the employee drawer' }),
    onSuccess: (r) => setRevealed(r.bankAccountNumber ?? ''),
  });

  const set = (k: IdentityKey) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setNotices([]);
    const r = formToIdentity(f);
    setErrors(r.errors);
    if (r.value) save.mutate(r.value);
  };
  // A full Aadhaar typed or pasted becomes its last 4 at once, in the browser; the full number is never sent.
  const onAadhaar = (raw: string) => {
    const a = aadhaarToLast4(raw);
    setAadhaarNote(a.truncated);
    setF({ ...f, aadhaarLast4: a.value });
  };
  const text = (k: IdentityKey, label: string, opts: { hint?: string; placeholder?: string; inputMode?: 'numeric' | 'text'; upper?: boolean; maxLength?: number } = {}) => (
    <Field label={label} hint={opts.hint} error={errors[k]}>
      <Input
        value={f[k]}
        onChange={set(k)}
        placeholder={opts.placeholder}
        inputMode={opts.inputMode}
        maxLength={opts.maxLength}
        autoComplete="off"
        spellCheck={false}
        className={opts.upper ? 'uppercase' : undefined}
      />
    </Field>
  );
  const accountShown = initial.bankAccountMasked ?? masked(initial.bankAccountLast4);

  return (
    <form className="space-y-5" onSubmit={submit} noValidate>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={!canEdit}>
        <legend className="mb-2 text-sm font-semibold text-gray-900">Statutory numbers</legend>
        {text('pfNumber', 'PF number', { placeholder: 'e.g. MH/BAN/0012345/000/0001234', upper: true, maxLength: 40 })}
        {text('uan', 'UAN', { hint: '12 digits.', inputMode: 'numeric', maxLength: 16 })}
        {text('esiNumber', 'ESI number', { hint: '10 or 17 digits.', inputMode: 'numeric', maxLength: 21 })}
        {text('pan', 'PAN', { placeholder: 'ABCDE1234F', upper: true, maxLength: 12 })}
        <Field label="Aadhaar (last 4 digits)" hint="Only the last 4 digits are kept. A full number typed here is cut to its last 4 before saving." error={errors.aadhaarLast4}>
          <Input value={f.aadhaarLast4} onChange={(e) => onAadhaar(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="1234" maxLength={14} />
        </Field>
        {aadhaarNote && (
          <p role="status" className="self-end text-xs text-amber-800 sm:pb-6">Only the last 4 digits were kept. The full Aadhaar number is not stored or sent.</p>
        )}
      </fieldset>

      <fieldset className="grid gap-3 border-t border-gray-100 pt-4 sm:grid-cols-2" disabled={!canEdit}>
        <legend className="float-left mb-2 w-full text-sm font-semibold text-gray-900">Payment</legend>
        <Field label="Payment mode" error={errors.paymentMode}>
          <Select value={f.paymentMode || 'BANK'} onChange={set('paymentMode')}>
            {PAYMENT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </Select>
        </Field>
        {text('bankAccountHolder', 'Account holder name', { maxLength: 200 })}
        {text('bankName', 'Bank name', { maxLength: 200 })}
        {text('bankBranch', 'Branch', { maxLength: 200 })}
        {text('bankIfsc', 'IFSC', { placeholder: 'SBIN0001234', upper: true, maxLength: 13 })}

        <div className="sm:col-span-2">
          <p className="mb-1.5 text-body-sm font-medium text-gray-700" id={`acct-${employeeId}`}>Bank account number</p>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby={`acct-${employeeId}`}>
            <span className="tabular rounded-md bg-gray-50 px-3 py-1.5 font-mono text-sm text-gray-900" aria-live="polite">
              {revealed !== null ? (revealed || 'not stored') : initial.hasBankAccount || initial.bankAccountLast4 ? accountShown : 'Not added'}
            </span>
            {canReveal && (initial.hasBankAccount || initial.bankAccountLast4) && (revealed !== null ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setRevealed(null)}><EyeOff className="h-4 w-4" aria-hidden /> Hide</Button>
            ) : (
              <ConfirmButton
                type="button"
                size="sm"
                variant="ghost"
                loading={reveal.isPending}
                title={`Show ${employeeName}’s full account number?`}
                description="Each reveal is recorded in the audit log with your name. The number hides again after a minute."
                confirmLabel="Reveal"
                onConfirm={() => reveal.mutate()}
              >
                <Eye className="h-4 w-4" aria-hidden /> Reveal
              </ConfirmButton>
            ))}
            {canEdit && !replacing && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setReplacing(true)}>{initial.hasBankAccount || initial.bankAccountLast4 ? 'Replace' : 'Add'}</Button>
            )}
          </div>
          {replacing && (
            <div className="mt-2 max-w-sm">
              <Field label="New account number" hint="6 to 18 digits. Stored encrypted; afterwards only the last 4 digits are shown." error={errors.bankAccountNumber}>
                <Input value={f.bankAccountNumber} onChange={set('bankAccountNumber')} inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={24} />
              </Field>
              <Button type="button" size="sm" variant="ghost" className="mt-1" onClick={() => { setReplacing(false); setF({ ...f, bankAccountNumber: '' }); }}>Keep the current number</Button>
            </div>
          )}
        </div>
      </fieldset>

      {notices.length > 0 && <Callout tone="info">{notices.join(' ')}</Callout>}
      {Object.keys(errors).length > 0 && <InlineError error={new Error('Some values need correcting. See the fields above.')} />}
      {!Object.keys(errors).length && <InlineError error={save.error} />}
      <div className="flex flex-wrap items-center gap-2">
        {canEdit && <Button type="submit" variant="primary" loading={save.isPending}>Save pay details</Button>}
        {initial.updatedAt && <span className="text-xs text-gray-500">Last changed {fmtDateTime(initial.updatedAt)}{initial.updatedBy ? ` by ${initial.updatedBy.fullName}` : ''}</span>}
      </div>
    </form>
  );
}
