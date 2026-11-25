'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, put } from '@/lib/api';
import { parseAmount } from '@/lib/payroll';
import { Button, Field, InlineError, Input, Select } from './ui';

export const inr = (n: number | null | undefined) =>
  n == null ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n);

export const PAY_TYPE_LABEL = { MONTHLY: 'per month', DAILY: 'per day', HOURLY: 'per hour' } as const;

const EMPTY = { payType: 'MONTHLY', amount: '', otMultiplier: '1', hoursPerDay: '8', pfOptOut: false, esiOptOut: false, ptOptOut: false, tdsManual: false, tdsMonthly: '', basicMonthly: '' };

/**
 * How an employee is paid: monthly salary, daily wage or hourly rate, plus overtime rate, and their
 * statutory choices: whether PF, ESI and professional tax apply, TDS (automatic or a manual monthly amount) and an
 * optional separate basic for PF.
 */
export function PayForm({ employeeId, onSaved }: { employeeId: string; onSaved?: () => void }) {
  const qc = useQueryClient();
  const current = useQuery({ queryKey: ['pay', employeeId], queryFn: () => get(`/payroll/pay/${employeeId}`) });
  // Which deductions the company has on, so each opt-out says whether it matters today.
  const company = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get('/payroll/settings') });
  const [f, setF] = useState(EMPTY);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const p = current.data;
    if (p)
      setF({
        payType: p.pay_type, amount: String(p.amount), otMultiplier: String(p.ot_multiplier), hoursPerDay: String(p.hours_per_day),
        pfOptOut: !!p.pf_opt_out, esiOptOut: !!p.esi_opt_out, ptOptOut: !!p.pt_opt_out, tdsManual: !!p.tds_manual,
        tdsMonthly: p.tds_monthly ? String(p.tds_monthly) : '', basicMonthly: p.basic_monthly != null ? String(p.basic_monthly) : '',
      });
  }, [current.data]);
  const monthly = f.payType === 'MONTHLY';
  const save = useMutation({ meta: { success: 'Pay saved' },
    mutationFn: (body: Record<string, unknown>) => put(`/payroll/pay/${employeeId}`, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pay', employeeId] });
      qc.invalidateQueries({ queryKey: ['payroll'] });
      onSaved?.();
    },
  });
  const submit = () => {
    const tds = parseAmount(f.tdsMonthly);
    const basic = f.basicMonthly.trim() === '' ? null : parseAmount(f.basicMonthly);
    if (tds === null) return setProblem('TDS: enter an amount of 0 or more.');
    if (monthly && f.basicMonthly.trim() !== '' && basic === null) return setProblem('Basic for PF: enter an amount of 0 or more, or leave it empty.');
    if (monthly && basic != null && basic > Number(f.amount)) return setProblem('The basic for PF cannot be more than the monthly salary.');
    setProblem(null);
    save.mutate({
      payType: f.payType, amount: Number(f.amount), otMultiplier: Number(f.otMultiplier), hoursPerDay: Number(f.hoursPerDay),
      pfOptOut: f.pfOptOut, esiOptOut: f.esiOptOut, ptOptOut: f.ptOptOut, tdsMonthly: tds, tdsManual: f.tdsManual,
      ...(monthly ? { basicMonthly: basic } : {}),
    });
  };
  const c = company.data;
  const off = (on: boolean | undefined) => (c && !on ? ' (off for the company at the moment)' : '');
  const autoTds = c?.tdsMode === 'AUTO';
  const showTdsAmount = !autoTds || f.tdsManual;
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <Field label="Paid">
        <Select value={f.payType} onChange={(e) => setF({ ...f, payType: e.target.value })}>
          <option value="MONTHLY">Monthly salary</option>
          <option value="DAILY">Daily wage</option>
          <option value="HOURLY">Hourly rate</option>
        </Select>
      </Field>
      <Field label={`Amount (₹ ${PAY_TYPE_LABEL[f.payType as keyof typeof PAY_TYPE_LABEL]})`}>
        <Input type="number" required min={0} step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
      </Field>
      <Field label="Overtime rate" hint="1 = normal hourly rate, 2 = double.">
        <Select value={f.otMultiplier} onChange={(e) => setF({ ...f, otMultiplier: e.target.value })}>
          {['0', '1', '1.5', '2'].map((m) => <option key={m} value={m}>{m === '0' ? 'No overtime pay' : `${m}× hourly rate`}</option>)}
        </Select>
      </Field>
      <Field label="Working hours per day" hint="Used to work out the hourly rate for overtime.">
        <Input type="number" min={1} max={24} step="0.5" value={f.hoursPerDay} onChange={(e) => setF({ ...f, hoursPerDay: e.target.value })} />
      </Field>

      <fieldset className="mt-1 space-y-2 sm:col-span-2">
        <legend className="mb-1.5 text-body-sm font-medium text-gray-700">Statutory deductions</legend>
        <p className="text-xs text-gray-500">Rates are set for the whole company under Payroll › Deduction settings. Untick to leave this employee out.</p>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" className="mt-0.5" checked={!f.pfOptOut} onChange={(e) => setF({ ...f, pfOptOut: !e.target.checked })} />
          <span>PF applies (provident fund, {c ? `${c.pfEmployeeRate}% of PF wages${c.pfApplyWageCeiling ? `, wages capped at ₹${Number(c.pfWageCeiling).toLocaleString('en-IN')}` : ''}` : 'employee share'}){off(c?.pfEnabled)}</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" className="mt-0.5" checked={!f.esiOptOut} onChange={(e) => setF({ ...f, esiOptOut: !e.target.checked })} />
          <span>ESI applies{off(c?.esiEnabled)}</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" className="mt-0.5" checked={!f.ptOptOut} onChange={(e) => setF({ ...f, ptOptOut: !e.target.checked })} />
          <span>PT applies (professional tax{c && c.ptGrossThreshold > 0 ? `, when the month’s gross is above ₹${Number(c.ptGrossThreshold).toLocaleString('en-IN')}` : ''}){off(c?.ptEnabled)}</span>
        </label>
      </fieldset>
      {autoTds && (
        <Field label="TDS (income tax)" hint="Automatic: worked out each month under the new regime (none when taxable income is up to ₹12 lakh a year).">
          <Select value={f.tdsManual ? 'MANUAL' : 'AUTO'} onChange={(e) => setF({ ...f, tdsManual: e.target.value === 'MANUAL' })}>
            <option value="AUTO">Automatic</option>
            <option value="MANUAL">Manual amount</option>
          </Select>
        </Field>
      )}
      {showTdsAmount && (
        <Field label="TDS per month (₹)" hint={autoTds ? 'Deducted instead of the automatic TDS. Empty or 0 = none.' : 'Income tax to deduct each month, as worked out by you or your accountant. Empty or 0 = none.'}>
          <Input type="number" min={0} step="any" inputMode="decimal" value={f.tdsMonthly} onChange={(e) => setF({ ...f, tdsMonthly: e.target.value })} />
        </Field>
      )}
      {monthly && (
        <Field label="Basic for PF (₹ per month, optional)" hint="Empty: PF uses the company’s basic share of the salary.">
          <Input type="number" min={0} step="any" inputMode="decimal" value={f.basicMonthly} onChange={(e) => setF({ ...f, basicMonthly: e.target.value })} />
        </Field>
      )}

      <div className="sm:col-span-2"><InlineError error={problem ? new Error(problem) : save.error} /></div>
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button type="submit" variant="primary" loading={save.isPending}>Save pay</Button>
        {save.isSuccess && <span className="text-xs text-teal-700">Saved</span>}
      </div>
    </form>
  );
}
