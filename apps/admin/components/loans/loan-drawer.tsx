'use client';
/**
 * One advance or loan request: the employee and terms, the approval chain as a timeline, and what the
 * signed-in administrator may do now. At their step: approve (optionally lowering amount or instalments)
 * or reject with a reason. The final step (accountant, or the owner with no accountant) also sets the
 * interest rate, disbursement date and first deduction month, with a live schedule. After approval,
 * owners and accountants see the schedule and can skip a month, record a lump sum, close early or cancel.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { get, post } from '@/lib/api';
import { fmtDate, fmtDateTime, todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import {
  approveBody,
  canCancel,
  isFinalStage,
  monthAfter,
  monthLabel,
  rupees,
  skippableMonths,
  STAGE_LABEL,
  STATUS_TONE,
  statusText,
  timeline,
  TYPE_LABEL,
  type ApproveForm,
  type LoanDetail,
  type TimelineItem,
} from '@/lib/loans';
import { Badge, Button, Callout, Card, cx, Drawer, Field, InlineError, Input, KeyValue, Modal, QueryState, Select, Textarea } from '../ui';
import { EmiPreviewBlock, EmiTable } from './emi-table';

export function LoanDrawer({ loanId, onClose }: { loanId: string | null; onClose: () => void }) {
  return (
    <Drawer open={!!loanId} onOpenChange={(o) => !o && onClose()} title="Advance / loan request" subtitle="Terms, approval chain and repayment">
      {loanId && <LoanDetailView id={loanId} />}
    </Drawer>
  );
}

export const loanKey = (id: string) => ['loans', 'detail', id] as const;

function useLoanAction(id: string, success: string, after?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    meta: { success },
    mutationFn: ({ path, body }: { path: string; body: unknown }) => post<LoanDetail>(`/loans/${id}/${path}`, body),
    onSuccess: (d) => {
      qc.setQueryData(loanKey(id), d);
      qc.invalidateQueries({ queryKey: ['loans'] });
      after?.();
    },
  });
}

function LoanDetailView({ id }: { id: string }) {
  const q = useQuery({ queryKey: loanKey(id), queryFn: () => get<LoanDetail>(`/loans/${id}`) });
  const { canSeePay } = useMe();
  return (
    <QueryState query={q}>
      {(l) => (
        <div className="space-y-5">
          <Summary l={l} />
          <Card title="Approval chain">
            <Timeline items={timeline(l)} />
          </Card>
          {l.status === 'PENDING' && l.canAct && <Decide l={l} />}
          {l.status === 'PENDING' && !l.canAct && l.stage && <Callout tone="neutral">Waiting for the {STAGE_LABEL[l.stage].toLowerCase()}’s decision. You can follow it here.</Callout>}
          {/* Absent for supervisors and managers (payHidden): what payroll collected would show net pay. */}
          {l.schedule && l.schedule.length > 0 && (
            <Card title="Repayment schedule" description={l.status === 'ACTIVE' ? 'Paid instalments come from approved payroll months; upcoming ones assume full payment.' : undefined}>
              <EmiTable rows={l.schedule} status caption={`Repayment schedule for ${l.employee.fullName}`} />
              {l.skippedMonths.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs text-gray-600">
                  {l.skippedMonths.map((s) => (
                    <li key={s.month}>
                      {monthLabel(s.month)} skipped by {s.by.fullName}: “{s.reason}”
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {canSeePay && (l.status === 'ACTIVE' || l.status === 'PENDING') && <Controls l={l} />}
        </div>
      )}
    </QueryState>
  );
}

function Summary({ l }: { l: LoanDetail }) {
  const lowered = l.amount !== l.requestedAmount || l.instalments !== l.requestedInstalments;
  const items: Array<[string, ReactNode]> = [
    ['Employee', <span key="e"><strong>{l.employee.fullName}</strong> · {l.employee.employeeCode}{l.employee.workplaceName ? ` · ${l.employee.workplaceName}` : ''}</span>],
    ['Type', TYPE_LABEL[l.type]],
    ['Amount', <span key="a" className="tabular">{rupees(l.amount)}{lowered && l.amount !== l.requestedAmount ? <span className="text-gray-500"> (asked {rupees(l.requestedAmount)})</span> : null}</span>],
    ['Instalments', <span key="n" className="tabular">{l.instalments}{l.instalments !== l.requestedInstalments ? <span className="text-gray-500"> (asked {l.requestedInstalments})</span> : null}</span>],
  ];
  if (l.emi != null) items.push(['EMI', <span key="emi" className="tabular">{rupees(l.emi)} a month</span>]);
  if (l.type === 'LOAN' && l.approvedAt) items.push(['Interest', `${l.annualRate}% a year (reducing balance)`]);
  if (l.disbursedOn) items.push(['Paid out on', fmtDate(l.disbursedOn)]);
  if (l.firstDeductionMonth) items.push(['First deduction', monthLabel(l.firstDeductionMonth)]);
  if ((l.status === 'ACTIVE' || l.status === 'CLOSED') && l.outstanding !== undefined) {
    items.push(['Outstanding', <span key="o" className="tabular font-semibold">{rupees(l.outstanding)}</span>]);
    if (l.repaid && l.repaid.total > 0) items.push(['Repaid', <span key="r" className="tabular">{rupees(l.repaid.total)} ({rupees(l.repaid.principal)} principal + {rupees(l.repaid.interest)} interest)</span>]);
  }
  if (l.nextInstalment) items.push(['Next deduction', <span key="ni" className="tabular">{rupees(l.nextInstalment.amount)} in {monthLabel(l.nextInstalment.month)} ({l.nextInstalment.instalmentNo}/{l.nextInstalment.instalments})</span>]);
  items.push(['Requested by', `${l.requestedBy.fullName}${l.requestedBy.role === 'EMPLOYEE' ? '' : ` (${l.requestedBy.role.toLowerCase()}, on the employee’s behalf)`} · ${fmtDateTime(l.createdAt)}`]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge dot tone={STATUS_TONE[l.status]}>{statusText(l)}</Badge>
        {l.closeReason && <span className="text-xs text-gray-500">{l.closeReason === 'REPAID' ? 'Repaid in full' : l.closeReason}{(l.writtenOff ?? 0) > 0 ? ` · ${rupees(l.writtenOff)} written off` : ''}</span>}
      </div>
      <KeyValue items={items} />
      <div>
        <p className="text-xs text-gray-500">Purpose</p>
        <p className="whitespace-pre-wrap text-sm text-gray-800">{l.reason}</p>
      </div>
      {l.rejection && (
        <Callout tone="danger">
          Rejected by {l.rejection.by.fullName}{l.rejection.stage ? ` (${STAGE_LABEL[l.rejection.stage].toLowerCase()})` : ''} on {fmtDate(l.rejection.at)}: “{l.rejection.reason}”
        </Callout>
      )}
      {l.cancelReason && <Callout tone="neutral">Cancelled{l.cancelledAt ? ` on ${fmtDate(l.cancelledAt)}` : ''}: “{l.cancelReason}”</Callout>}
    </div>
  );
}

const DOT: Record<TimelineItem['tone'], string> = {
  done: 'bg-teal-500 border-teal-500',
  rejected: 'bg-red-500 border-red-500',
  skipped: 'bg-white border-gray-300 border-dashed',
  current: 'bg-amber-400 border-amber-400 ring-4 ring-amber-100',
  upcoming: 'bg-white border-gray-300',
  event: 'bg-primary-500 border-primary-500',
};

/** The chain, top to bottom. Each entry: level and decision, who, terms they set, comment, when. */
export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="relative space-y-4 border-l border-gray-200 pl-5" aria-label="Approval chain">
      {items.map((i) => (
        <li key={i.key} className="relative" aria-current={i.tone === 'current' ? 'step' : undefined}>
          <span className={cx('absolute -left-[1.6rem] top-1 h-3 w-3 rounded-full border-2', DOT[i.tone])} aria-hidden />
          <p className={cx('text-sm font-medium', i.tone === 'skipped' || i.tone === 'upcoming' ? 'text-gray-500' : i.tone === 'rejected' ? 'text-red-700' : 'text-gray-900')}>{i.title}</p>
          {(i.who || i.at) && (
            <p className="text-xs text-gray-500">
              {i.who}
              {i.who && i.at ? ' · ' : ''}
              {i.at ? fmtDateTime(i.at) : ''}
            </p>
          )}
          {i.terms && <p className="text-xs text-gray-700 tabular">{i.terms}</p>}
          {i.comment && <p className="mt-0.5 whitespace-pre-wrap text-sm text-gray-700">“{i.comment}”</p>}
        </li>
      ))}
    </ol>
  );
}

function Decide({ l }: { l: LoanDetail }) {
  const today = todayISO();
  const final = isFinalStage(l.stage);
  const settings = useQuery({ queryKey: ['loans', 'settings'], queryFn: () => get<{ defaultAnnualRate: number }>('/loans/settings'), enabled: final && l.type === 'LOAN' });
  const [f, setF] = useState<ApproveForm>({ amount: '', instalments: '', comment: '', annualRate: '', disbursedOn: today, firstDeductionMonth: monthAfter(today) });
  const [errors, setErrors] = useState<Partial<Record<keyof ApproveForm, string>>>({});
  const [rejecting, setRejecting] = useState(false);
  const rate = f.annualRate === '' && settings.data ? String(settings.data.defaultAnnualRate) : f.annualRate;
  const form = { ...f, annualRate: l.type === 'ADVANCE' ? '0' : rate };
  const approve = useLoanAction(l.id, final ? 'Approved — the employee is told' : 'Approved and sent to the next step');
  const reject = useLoanAction(l.id, 'Rejected — the employee is told', () => setRejecting(false));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = approveBody(form, l, today);
    setErrors(r.errors);
    if (r.body) approve.mutate({ path: 'approve', body: r.body });
  };
  const amount = f.amount.trim() === '' ? l.amount : Number(f.amount);
  const n = f.instalments.trim() === '' ? l.instalments : Number(f.instalments);
  const rateNum = Number(form.annualRate);
  const preview = final && amount > 0 && amount <= l.amount && Number.isInteger(n) && n >= 1 && n <= l.instalments && Number.isFinite(rateNum) && rateNum >= 0 && rateNum <= 60 && /^\d{4}-\d{2}$/.test(f.firstDeductionMonth) ? { amount, annualRate: rateNum, instalments: n, firstMonth: f.firstDeductionMonth } : null;
  const set = (k: keyof ApproveForm) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  return (
    <Card title={final ? 'Final approval' : `Your decision (${STAGE_LABEL[l.stage!].toLowerCase()} step)`} description={final ? 'Approving sets the terms and starts the deductions from the first deduction month.' : 'Approving sends it to the next level. You may lower the amount or the number of instalments.'}>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} noValidate>
        <Field label="Amount (₹)" hint={`Asked ${rupees(l.amount)}; leave empty to keep`} error={errors.amount}>
          <Input inputMode="decimal" placeholder={String(l.amount)} value={f.amount} onChange={set('amount')} />
        </Field>
        <Field label="Instalments" hint={`Up to ${l.instalments}; leave empty to keep`} error={errors.instalments}>
          <Input inputMode="numeric" placeholder={String(l.instalments)} value={f.instalments} onChange={set('instalments')} />
        </Field>
        {final && (
          <>
            {l.type === 'LOAN' ? (
              <Field label="Interest (% a year)" hint={settings.data ? `Company default ${settings.data.defaultAnnualRate}%` : 'Reducing balance'} error={errors.annualRate}>
                <Input inputMode="decimal" value={rate} onChange={set('annualRate')} />
              </Field>
            ) : (
              <Field label="Interest">
                <Input value="None (advance)" disabled />
              </Field>
            )}
            <Field label="Disbursement date" error={errors.disbursedOn}>
              <Input type="date" value={f.disbursedOn} onChange={set('disbursedOn')} />
            </Field>
            <Field label="First deduction month" hint="Payroll month of the first instalment" error={errors.firstDeductionMonth}>
              <Input type="month" min={today.slice(0, 7)} value={f.firstDeductionMonth} onChange={set('firstDeductionMonth')} />
            </Field>
          </>
        )}
        <div className="sm:col-span-2">
          <Field label="Comment (optional)" hint="The employee and the next approvers see it" error={errors.comment}>
            <Textarea rows={2} maxLength={500} value={f.comment} onChange={set('comment')} />
          </Field>
        </div>
        {final && (
          <div className="sm:col-span-2">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Schedule with these terms</p>
            <EmiPreviewBlock input={preview} />
          </div>
        )}
        <div className="sm:col-span-2">
          <InlineError error={approve.error} />
        </div>
        <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={() => setRejecting(true)}>
            <X className="h-4 w-4" aria-hidden /> Reject
          </Button>
          <Button type="submit" variant="primary" loading={approve.isPending}>
            <Check className="h-4 w-4" aria-hidden /> {final ? 'Approve and set terms' : 'Approve'}
          </Button>
        </div>
      </form>
      <ReasonModal
        open={rejecting}
        title="Reject this request"
        description={`${l.employee.fullName} · ${TYPE_LABEL[l.type]} ${rupees(l.amount)}. The employee sees this reason in the app.`}
        confirm="Reject"
        busy={reject.isPending}
        error={reject.error}
        onClose={() => setRejecting(false)}
        onSubmit={(reason) => reject.mutate({ path: 'reject', body: { reason } })}
      />
    </Card>
  );
}

/** A reason of 3–500 characters, then the action. */
function ReasonModal({ open, title, description, confirm, busy, error, onClose, onSubmit, children }: { open: boolean; title: string; description: string; confirm: string; busy: boolean; error: unknown; onClose: () => void; onSubmit: (reason: string) => void; children?: ReactNode }) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={title} description={description}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(reason.trim());
        }}
      >
        {children}
        <Field label="Reason" required>
          <Textarea required minLength={3} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <InlineError error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={busy} disabled={reason.trim().length < 3}>{confirm}</Button>
        </div>
      </form>
    </Modal>
  );
}

type Dialog = null | 'skip' | 'repay' | 'close' | 'cancel';

/** Owner and accountant controls on an approved loan (and cancelling a pending one). */
/** Owners and accountants only (canSeePay), who always get the collection figures. */
function Controls({ l: detail }: { l: LoanDetail }) {
  const l = { ...detail, schedule: detail.schedule ?? [], outstanding: detail.outstanding ?? 0 };
  const today = todayISO();
  const [open, setOpen] = useState<Dialog>(null);
  const close = () => setOpen(null);
  const act = useLoanAction(l.id, 'Saved', close);
  const months = skippableMonths(l.schedule, today);
  const [month, setMonth] = useState('');
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [note, setNote] = useState('');
  const pick = month || months[0] || '';
  const unskippable = l.skippedMonths.filter((s) => s.month >= today.slice(0, 7));
  const amountNum = Number(amount);
  const amountOk = amount.trim() !== '' && Number.isFinite(amountNum) && amountNum > 0 && amountNum <= l.outstanding;
  // Closing: empty means the whole outstanding amount (the API's default); 0 writes everything off.
  const closeAmount = amount.trim() === '' ? null : Number.isFinite(amountNum) && amountNum >= 0 && amountNum <= l.outstanding ? amountNum : null;
  const reset = (d: Dialog) => {
    act.reset();
    setAmount(d === 'close' ? String(l.outstanding) : '');
    setNote('');
    setPaidOn(today);
    setOpen(d);
  };

  return (
    <Card title="Accountant actions">
      <div className="flex flex-wrap gap-2">
        {l.status === 'ACTIVE' && (
          <>
            <Button onClick={() => reset('skip')} disabled={months.length === 0} title={months.length === 0 ? 'No open upcoming month to skip' : undefined}>Skip a month</Button>
            <Button onClick={() => reset('repay')}>Record repayment</Button>
            <Button onClick={() => reset('close')}>Close early</Button>
          </>
        )}
        {canCancel(l) && <Button variant="ghost" className="text-red-700" onClick={() => reset('cancel')}>Cancel {l.status === 'PENDING' ? 'request' : 'loan'}</Button>}
      </div>
      {unskippable.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {unskippable.map((s) => (
            <li key={s.month} className="flex items-center gap-2">
              <span>{monthLabel(s.month)} is skipped</span>
              <Button size="sm" variant="ghost" loading={act.isPending && (act.variables?.body as any)?.month === s.month} onClick={() => act.mutate({ path: 'unskip', body: { month: s.month } })} aria-label={`Put ${monthLabel(s.month)} back into the schedule`}>
                Undo
              </Button>
            </li>
          ))}
        </ul>
      )}
      {open === null && <InlineError error={act.error} />}

      <ReasonModal open={open === 'skip'} title="Skip a month" description="Nothing is deducted that month and no interest is charged for it; later instalments move one month on." confirm="Skip month" busy={act.isPending} error={act.error} onClose={close} onSubmit={(reason) => act.mutate({ path: 'skip', body: { month: pick, reason } })}>
        <Field label="Month">
          <Select value={pick} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </Select>
        </Field>
      </ReasonModal>

      <Modal open={open === 'repay'} onOpenChange={(o) => !o && close()} title="Record a lump-sum repayment" description={`Paid outside payroll, all towards principal (outstanding ${rupees(l.outstanding)}). The EMI stays the same, so the schedule gets shorter; paying everything closes the loan.`}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (amountOk) act.mutate({ path: 'repayment', body: { amount: amountNum, paidOn, ...(note.trim() ? { note: note.trim() } : {}) } });
          }}
        >
          <Field label="Amount (₹)" required error={amount && !amountOk ? `Above 0 and at most ${rupees(l.outstanding)}` : undefined}>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Paid on"><Input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
          <Field label="Note (optional)"><Input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <InlineError error={act.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" loading={act.isPending} disabled={!amountOk}>Record repayment</Button>
          </div>
        </form>
      </Modal>

      <ReasonModal open={open === 'close'} title="Close the loan early" description={`The amount received is recorded as a final repayment; anything left of ${rupees(l.outstanding)} is written off.`} confirm="Close loan" busy={act.isPending} error={act.error} onClose={close} onSubmit={(reason) => (amount.trim() === '' || closeAmount !== null) && act.mutate({ path: 'close', body: { reason, paidOn, ...(closeAmount !== null ? { amount: closeAmount } : {}) } })}>
        <Field label="Amount received now (₹)" error={amount.trim() !== '' && closeAmount === null ? `From 0 to ${rupees(l.outstanding)}` : undefined} hint={amountOk && amountNum < l.outstanding ? `${rupees(Math.round((l.outstanding - amountNum) * 100) / 100)} will be written off` : 'The full outstanding amount closes it as repaid'}>
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Paid on"><Input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
      </ReasonModal>

      <ReasonModal open={open === 'cancel'} title={l.status === 'PENDING' ? 'Cancel this request' : 'Cancel this loan'} description="Possible only before anything has been deducted. The employee is told." confirm="Cancel it" busy={act.isPending} error={act.error} onClose={close} onSubmit={(reason) => act.mutate({ path: 'cancel', body: { reason } })} />
    </Card>
  );
}
