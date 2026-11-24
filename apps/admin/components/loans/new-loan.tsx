'use client';
/**
 * "New request on behalf of an employee": for a worker who asked in person. The request starts above the
 * raiser's own level (a supervisor's goes to the manager, a manager's or owner's to the accountant). The
 * schedule preview uses the company's default rate when the signer may read it, otherwise 0%.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '@/lib/api';
import { useMe } from '@/lib/me';
import { MAX_INSTALMENTS, requestErrors, TYPE_LABEL, type LoanDetail, type LoanType } from '@/lib/loans';
import { Button, Field, InlineError, Input, Modal, Select, Tabs, Textarea } from '../ui';
import { EmiPreviewBlock } from './emi-table';

const EMPTY = { employeeId: '', type: 'ADVANCE' as LoanType, amount: '', instalments: '1', reason: '' };

export function NewLoanModal({ open, onClose, employeeId, onCreated }: { open: boolean; onClose: () => void; employeeId?: string; onCreated?: (id: string) => void }) {
  const qc = useQueryClient();
  const { canSeePay } = useMe();
  const employees = useQuery({ queryKey: ['employees', '', '', 'active'], queryFn: () => get<any[]>('/employees?status=active'), enabled: open && !employeeId });
  const settings = useQuery({ queryKey: ['loans', 'settings'], queryFn: () => get<{ defaultAnnualRate: number }>('/loans/settings'), enabled: open && canSeePay });
  const [f, setF] = useState({ ...EMPTY, employeeId: employeeId ?? '' });
  const [tried, setTried] = useState(false);
  const errors = requestErrors(f);
  const save = useMutation({
    meta: { success: 'Request sent for approval' },
    mutationFn: () => post<LoanDetail>('/loans', { employeeId: f.employeeId, type: f.type, amount: Number(f.amount), instalments: Number(f.instalments), reason: f.reason.trim() }),
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['loans'] });
      close();
      onCreated?.(d.id);
    },
  });
  const close = () => {
    setF({ ...EMPTY, employeeId: employeeId ?? '' });
    setTried(false);
    save.reset();
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (f.employeeId && Object.keys(errors).length === 0) save.mutate();
  };
  const rate = f.type === 'LOAN' ? (settings.data?.defaultAnnualRate ?? 0) : 0;
  const preview = !errors.amount && !errors.instalments ? { amount: Number(f.amount), annualRate: rate, instalments: Number(f.instalments) } : null;
  const show = (k: keyof typeof errors) => (tried ? errors[k] : undefined);

  return (
    <Modal wide open={open} onOpenChange={(o) => !o && close()} title="New advance or loan request" description="On behalf of an employee. It goes through the approval chain above your level; the employee sees it in the app.">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} noValidate>
        {!employeeId && (
          <div className="sm:col-span-2">
            <Field label="Employee" required error={tried && !f.employeeId ? 'Choose the employee' : undefined}>
              <Select value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}>
                <option value="">Choose…</option>
                {employees.data?.map((e) => <option key={e.id} value={e.id}>{e.full_name} ({e.employee_code})</option>)}
              </Select>
            </Field>
          </div>
        )}
        <div className="sm:col-span-2">
          <Field label="Type">
            <Tabs
              variant="segmented"
              label="Type"
              value={f.type}
              onChange={(type) => setF({ ...f, type, instalments: String(Math.min(Number(f.instalments) || 1, MAX_INSTALMENTS[type])) })}
              tabs={[
                { value: 'ADVANCE', label: `${TYPE_LABEL.ADVANCE} (no interest)` },
                { value: 'LOAN', label: TYPE_LABEL.LOAN },
              ]}
            />
          </Field>
        </div>
        <Field label="Amount (₹)" required error={show('amount')}>
          <Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </Field>
        <Field label="Instalments" required hint={`1 to ${MAX_INSTALMENTS[f.type]} months`} error={show('instalments')}>
          <Input type="number" min={1} max={MAX_INSTALMENTS[f.type]} step={1} value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value })} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Purpose" required hint="3 to 500 characters; every approver sees it" error={show('reason')}>
            <Textarea rows={2} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Estimated schedule</p>
          <EmiPreviewBlock
            input={preview}
            note={f.type === 'ADVANCE' ? 'An advance has no interest.' : canSeePay ? `At the company’s default rate (${rate}% a year); the final rate is set at the accountant’s approval.` : 'Shown at 0%. Interest, if any, is set by the accountant at the final approval.'}
          />
        </div>
        <div className="sm:col-span-2"><InlineError error={save.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Send for approval</Button>
        </div>
      </form>
    </Modal>
  );
}
