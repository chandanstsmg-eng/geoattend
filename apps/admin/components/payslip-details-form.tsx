'use client';
/**
 * The company details printed on payslips (owner and accountant): legal name, registered address, PF
 * establishment code, ESI employer code, TAN, company PAN, and whether employees' bank details appear.
 * GET/PUT /payroll/payslip-details; rules in lib/pay-identity.ts.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, put } from '@/lib/api';
import { companyToForm, formToCompany, type CompanyForm, type CompanyPayslip } from '@/lib/pay-identity';
import { Button, Field, InlineError, Input, QueryState, Textarea } from './ui';

export function PayslipDetailsForm({ onDone }: { onDone: () => void }) {
  const current = useQuery({ queryKey: ['payroll', 'payslip-details'], queryFn: () => get<CompanyPayslip>('/payroll/payslip-details') });
  return <QueryState query={current}>{(c) => <Editor initial={c} onDone={onDone} />}</QueryState>;
}

function Editor({ initial, onDone }: { initial: CompanyPayslip; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<CompanyForm>(() => companyToForm(initial));
  const [errors, setErrors] = useState<Partial<Record<keyof CompanyForm, string>>>({});
  const save = useMutation({
    meta: { success: 'Payslip details saved' },
    mutationFn: (v: CompanyPayslip) => put('/payroll/payslip-details', v),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payroll', 'payslip-details'] });
      qc.invalidateQueries({ queryKey: ['payslip'] });
      onDone();
    },
    onError: (e) => {
      const fe = e instanceof ApiError && e.code === 'VALIDATION_FAILED' ? ((e.details as { fieldErrors?: Record<string, string[]> })?.fieldErrors ?? {}) : {};
      setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, v?.[0]])));
    },
  });
  const set = (k: Exclude<keyof CompanyForm, 'showBankOnPayslip'>) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const r = formToCompany(f);
    setErrors(r.errors);
    if (r.value) save.mutate(r.value);
  };
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} noValidate>
      <div className="sm:col-span-2">
        <Field label="Legal name" hint="As registered. Empty: the company name is used." error={errors.legalName}>
          <Input value={f.legalName} onChange={set('legalName')} maxLength={200} autoComplete="organization" />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Registered address" error={errors.registeredAddress}>
          <Textarea rows={3} value={f.registeredAddress} onChange={set('registeredAddress')} maxLength={500} />
        </Field>
      </div>
      <Field label="PF establishment code" hint="e.g. MHBAN0012345 or MHBAN0012345000. Slashes and spaces are removed." error={errors.pfEstablishmentCode}>
        <Input value={f.pfEstablishmentCode} onChange={set('pfEstablishmentCode')} className="uppercase" autoComplete="off" spellCheck={false} maxLength={24} />
      </Field>
      <Field label="ESI employer code" hint="17 digits." error={errors.esiEmployerCode}>
        <Input value={f.esiEmployerCode} onChange={set('esiEmployerCode')} inputMode="numeric" autoComplete="off" maxLength={21} />
      </Field>
      <Field label="TAN" hint="e.g. MUMA12345B." error={errors.tan}>
        <Input value={f.tan} onChange={set('tan')} className="uppercase" autoComplete="off" spellCheck={false} maxLength={12} />
      </Field>
      <Field label="Company PAN" hint="e.g. ABCDE1234F." error={errors.companyPan}>
        <Input value={f.companyPan} onChange={set('companyPan')} className="uppercase" autoComplete="off" spellCheck={false} maxLength={12} />
      </Field>
      <label className="flex items-start gap-2 text-sm text-gray-700 sm:col-span-2">
        <input type="checkbox" className="mt-0.5" checked={f.showBankOnPayslip} onChange={(e) => setF({ ...f, showBankOnPayslip: e.target.checked })} />
        <span>Show bank details on payslips <span className="block text-xs text-gray-500">Bank name, IFSC and the account number masked to its last 4 digits.</span></span>
      </label>
      <p className="text-xs text-gray-500 sm:col-span-2">Payslips show the details saved here when they are opened or downloaded, including payslips of approved months.</p>
      <div className="sm:col-span-2">
        {Object.keys(errors).length > 0 ? <InlineError error={new Error('Some values need correcting. See the fields above.')} /> : <InlineError error={save.error} />}
      </div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" loading={save.isPending}>Save payslip details</Button>
      </div>
    </form>
  );
}
