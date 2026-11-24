'use client';
/**
 * The approval workflow of a payroll month on the payroll page: the stepper (Draft → Sent for approval →
 * Approved → Processed → Paid) and the buttons each role may use in each state, with their dialogs.
 * Which button shows is decided in lib/payroll-approval.ts; the API decides in the end.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCircle2, Circle, Lock, Send, Unlock, Upload, X } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { monthLabel, nextMonth } from '@/lib/payroll';
import { historyTitle, historyTone, snapshotChanges, totalsSnapshot, workflowSteps, type Actions, type HistoryStep, type Change, type Snapshot, type Step, type Workflow } from '@/lib/payroll-approval';
import { Badge, Button, Callout, Card, ConfirmButton, cx, EmptyState, ErrorState, Field, InlineError, KeyValue, LoadingRows, Modal, Textarea } from './ui';
import { inr } from './pay-form';

const refreshAll = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['payroll'] });
  qc.invalidateQueries({ queryKey: ['approvals'] });
  qc.invalidateQueries({ queryKey: ['payroll-approvals'] });
};

// ── stepper ──

const stepIcon = (s: Step) =>
  s.status === 'done' ? <Check className="h-3.5 w-3.5" aria-hidden /> : s.status === 'rejected' ? <X className="h-3.5 w-3.5" aria-hidden /> : <Circle className={cx('h-2.5 w-2.5', s.status === 'current' && 'fill-current')} aria-hidden />;
const stepTone = {
  done: 'border-teal-600 bg-teal-600 text-white',
  current: 'border-navy-700 bg-white text-navy-700',
  upcoming: 'border-gray-300 bg-white text-gray-400',
  rejected: 'border-red-600 bg-red-600 text-white',
};
const stepWord = { done: 'done', current: 'current step', upcoming: 'not yet', rejected: 'sent back' };

/** The month's steps, vertical on a phone and in a row from small screens up. */
export function WorkflowStepper({ workflow }: { workflow: Workflow }) {
  const steps = workflowSteps(workflow);
  return (
    <ol aria-label="Payroll steps for this month" className="grid gap-3 sm:grid-cols-5 sm:gap-2">
      {steps.map((s, i) => (
        <li key={s.key} aria-current={s.status === 'current' ? 'step' : undefined} className="flex min-w-0 gap-2.5 sm:flex-col sm:gap-1.5">
          <div className="flex items-center sm:w-full">
            <span className={cx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2', stepTone[s.status])}>{stepIcon(s)}</span>
            {i < steps.length - 1 && <span className={cx('ml-2 hidden h-0.5 flex-1 rounded sm:block', s.status === 'done' ? 'bg-teal-600' : 'bg-gray-200')} aria-hidden />}
          </div>
          <div className="min-w-0 text-sm">
            <p className={cx('font-medium', s.status === 'upcoming' ? 'text-gray-500' : s.status === 'rejected' ? 'text-red-700' : 'text-gray-900')}>
              {s.label}
              <span className="sr-only"> ({stepWord[s.status]})</span>
            </p>
            {(s.by || s.at) && (
              <p className="text-xs text-gray-600">
                {s.by ?? ''}
                {s.by && s.at ? ' · ' : ''}
                {s.at ? fmtDateTime(s.at) : ''}
              </p>
            )}
            {s.detail && <p className="text-xs text-gray-500">{s.detail}</p>}
            {s.note && (
              <p className={cx('mt-0.5 break-words text-xs', s.status === 'rejected' ? 'text-red-700' : 'text-gray-700')}>
                {s.status === 'rejected' ? 'Reason: ' : 'Note: '}“{s.note}”
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── totals ──

function SnapshotTotals({ s }: { s: Snapshot }) {
  return (
    <KeyValue
      items={[
        ['Employees paid', s.employees],
        ['Gross earnings', inr(s.gross)],
        ['Deductions', inr(s.deductions)],
        ...(s.reimbursements ? ([['Reimbursements (added to net pay)', inr(s.reimbursements)]] as Array<[string, string]>) : []),
        ['Net pay', <strong key="net" className="tabular">{inr(s.net)}</strong>],
      ]}
    />
  );
}

/** Before and after for each total that moved since the request was sent. */
export function ChangesTable({ changes }: { changes: Change[] }) {
  if (!changes.length) return null;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Totals when the request was sent and now</caption>
      <thead>
        <tr className="text-left text-xs text-gray-500">
          <th scope="col" className="py-1 font-medium">Total</th>
          <th scope="col" className="py-1 text-right font-medium">When sent</th>
          <th scope="col" className="py-1 text-right font-medium">Now</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-amber-100">
        {changes.map((c) => (
          <tr key={c.label}>
            <th scope="row" className="py-1 text-left font-normal">{c.label}</th>
            <td className="py-1 text-right tabular">{c.label === 'Employees' ? c.before : inr(c.before)}</td>
            <td className="py-1 text-right tabular font-semibold">{c.label === 'Employees' ? c.after : inr(c.after)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ── the bar with the buttons ──

export function WorkflowActions({ month, workflow, actions, totals, blockedReason, unconfirmed, carried }: {
  month: string;
  workflow: Workflow;
  actions: Actions;
  /** The live register totals (what a request or a direct approval sends). */
  totals: any;
  /** Why sending / approving a draft is not possible yet (month not ended, nobody to pay, days to confirm), or null. */
  blockedReason: string | null;
  unconfirmed: boolean;
  carried: number;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<null | 'send' | 'approve' | 'reject' | 'reopen'>(null);
  const period = monthLabel(month);
  const process = useMutation({ meta: { success: 'Payroll processed: payslips published to employees' }, mutationFn: () => post(`/payroll/${month}/process`), onSuccess: () => refreshAll(qc) });
  const paid = useMutation({ meta: { success: 'Marked as paid' }, mutationFn: () => post(`/payroll/${month}/paid`), onSuccess: () => refreshAll(qc) });
  const req = workflow.request;
  const employees = req?.snapshot?.employees ?? totals?.employees ?? 0;
  const net = req?.snapshot?.net ?? totals?.netPay ?? 0;
  const draftBlocked = !!blockedReason || unconfirmed || !totals;

  return (
    <div className="flex w-full flex-col gap-1 sm:w-auto sm:items-end">
      <div className="flex flex-wrap items-start gap-2 sm:justify-end">
        {actions.send && (
          <div className="flex flex-col items-end gap-1">
            <Button variant={actions.approve ? 'secondary' : 'primary'} disabled={draftBlocked} aria-describedby={blockedReason ? 'workflow-blocked' : undefined} onClick={() => setDialog('send')}>
              <Send className="h-4 w-4" aria-hidden /> {workflow.state === 'REJECTED' ? 'Send again for approval' : workflow.state === 'PENDING_APPROVAL' ? 'Send again with the new figures' : 'Send for approval'}
            </Button>
          </div>
        )}
        {actions.approve && (
          <Button variant="primary" disabled={actions.approveDirect && draftBlocked} aria-describedby={actions.approveDirect && blockedReason ? 'workflow-blocked' : undefined} onClick={() => setDialog('approve')}>
            <Lock className="h-4 w-4" aria-hidden /> {actions.approveDirect ? 'Approve month' : 'Approve'}
          </Button>
        )}
        {actions.reject && (
          <Button onClick={() => setDialog('reject')}>
            <X className="h-4 w-4" aria-hidden /> Reject
          </Button>
        )}
        {actions.process && (
          <ConfirmButton variant="primary" loading={process.isPending} title={`Process payroll for ${period}?`} description={`Payslips will be published to employees: ${employees} payslips, net pay ${inr(Number(net))}. They see them in the app straight away.`} confirmLabel="Process payroll" onConfirm={() => process.mutate()}>
            <Upload className="h-4 w-4" aria-hidden /> Process payroll
          </ConfirmButton>
        )}
        {actions.markPaid && (
          <ConfirmButton variant="primary" loading={paid.isPending} title={`Mark ${period} as paid?`} description={`Total ${inr(Number(net))}. Record this only after the salaries have left your bank.`} confirmLabel="Mark as paid" onConfirm={() => paid.mutate()}>
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Mark as paid
          </ConfirmButton>
        )}
        {actions.reopen && (
          <Button onClick={() => setDialog('reopen')}>
            <Unlock className="h-4 w-4" aria-hidden /> Reopen
          </Button>
        )}
      </div>
      {blockedReason && (actions.send || actions.approveDirect) && <p id="workflow-blocked" className="text-xs text-gray-600 sm:text-right">{blockedReason}</p>}
      <InlineError error={process.error ?? paid.error} />

      <SendDialog open={dialog === 'send'} month={month} totals={totals} carried={carried} onClose={() => setDialog(null)} />
      <ApproveDialog open={dialog === 'approve'} month={month} workflow={workflow} totals={totals} direct={actions.approveDirect} carried={carried} onClose={() => setDialog(null)} onAskAgain={() => setDialog('reject')} />
      <RejectDialog open={dialog === 'reject'} month={month} workflow={workflow} onClose={() => setDialog(null)} />
      <ReopenDialog open={dialog === 'reopen'} month={month} onClose={() => setDialog(null)} />
    </div>
  );
}

function CarryNote({ month, carried }: { month: string; carried: number }) {
  if (!carried) return null;
  return <Callout tone="warning">{inr(carried)} of deductions above this month’s pay will be carried into {monthLabel(nextMonth(month))} when the month is approved.</Callout>;
}

function SendDialog({ open, month, totals, carried, onClose }: { open: boolean; month: string; totals: any; carried: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const snap = totalsSnapshot(totals);
  const send = useMutation({
    meta: { success: 'Sent to the owner for approval' },
    mutationFn: () => post(`/payroll/${month}/request-approval`, { note: note.trim() || undefined }),
    onSuccess: () => {
      setNote('');
      refreshAll(qc);
      onClose();
    },
    onError: () => qc.invalidateQueries({ queryKey: ['payroll', month] }),
  });
  const close = (o: boolean) => {
    if (o) return;
    send.reset();
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={close} title={`Send ${monthLabel(month)} for approval?`} description="The owner sees these totals and approves or sends the month back with a reason. Until then the month stays a draft and can still change.">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        {snap && <SnapshotTotals s={snap} />}
        <CarryNote month={month} carried={carried} />
        <Field label="Note for the owner (optional)" hint="e.g. what changed since last month">
          <Textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <InlineError error={send.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={() => close(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={send.isPending} disabled={!snap}><Send className="h-4 w-4" aria-hidden /> Send for approval</Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The owner's approval: the totals that were sent (or the live totals when approving directly) and a
 * warning when the figures moved since the request (changedSinceRequest, or a 409 CHANGED_SINCE_REQUEST).
 */
function ApproveDialog({ open, month, workflow, totals, direct, carried, onClose, onAskAgain }: { open: boolean; month: string; workflow: Workflow; totals: any; direct: boolean; carried: number; onClose: () => void; onAskAgain: () => void }) {
  const qc = useQueryClient();
  const req = workflow.request;
  const live = totalsSnapshot(totals);
  const shown = direct ? live : (req?.snapshot ?? live);
  const approve = useMutation({
    meta: { success: 'Payroll approved and locked' },
    mutationFn: () => post(`/payroll/${month}/approve`, { expectedTotalNet: direct ? live?.net : (req?.snapshot?.net ?? live?.net) }),
    onSuccess: () => {
      refreshAll(qc);
      onClose();
    },
    onError: (e) => e instanceof ApiError && (e.code === 'TOTAL_CHANGED' || e.code === 'CHANGED_SINCE_REQUEST') && qc.invalidateQueries({ queryKey: ['payroll', month] }),
  });
  const conflict = approve.error instanceof ApiError && approve.error.code === 'CHANGED_SINCE_REQUEST';
  const changed = !direct && (conflict || !!req?.changedSinceRequest);
  // The 409 may carry the request's snapshot and the current totals; otherwise the live register is compared.
  const details = conflict ? (approve.error as ApiError).details : null;
  const after: Snapshot | null = fromDetails(details, 'totalsAfter') ?? fromDetails(details, 'current');
  const changes = changed ? snapshotChanges(fromDetails(details, 'totalsBefore') ?? fromDetails(details, 'snapshot') ?? req?.snapshot, after ? asTotals(after) : totals) : [];
  const people: Array<{ employeeId: string; fullName: string; change: string; netBefore: number | null; netAfter: number | null }> = fromDetails(details, 'employees') ?? [];
  const close = (o: boolean) => {
    if (o) return;
    approve.reset();
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={close} title={`Approve payroll for ${monthLabel(month)}?`} description="Payslips are frozen and the month becomes read-only; the salary sheet and register can then be downloaded. Employees see payslips only after the payroll is processed.">
      <div className="space-y-4">
        {!direct && req && (
          <p className="text-sm text-gray-700">
            Sent by <strong>{req.by?.fullName ?? 'someone'}</strong> on {fmtDateTime(req.at)}.
            {req.note && <span className="mt-1 block break-words rounded-md bg-gray-50 px-3 py-2 text-gray-800">“{req.note}”</span>}
          </p>
        )}
        {direct && <Callout tone="info">The company has no accountant, so you approve the month directly.</Callout>}
        {shown && <SnapshotTotals s={shown} />}
        <CarryNote month={month} carried={carried} />
        {changed ? (
          <div role="alert" className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="flex items-start gap-2 font-medium"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> The figures changed since this request was sent.</p>
            {changes.length > 0 ? <ChangesTable changes={changes} /> : <p>Attendance or pay changed after the request. Ask for a new request so you approve the numbers as they are now.</p>}
            {people.length > 0 && (
              <div>
                <p className="text-xs font-medium">Employees whose pay changed</p>
                <ul className="mt-1 space-y-0.5 text-xs">
                  {people.slice(0, 8).map((e) => (
                    <li key={e.employeeId} className="flex justify-between gap-2">
                      <span className="min-w-0 truncate">{e.fullName}{e.change === 'ADDED' ? ' (added)' : e.change === 'REMOVED' ? ' (removed)' : ''}</span>
                      <span className="tabular">{e.netBefore == null ? '—' : inr(e.netBefore)} → {e.netAfter == null ? '—' : inr(e.netAfter)}</span>
                    </li>
                  ))}
                  {people.length > 8 && <li>…and {people.length - 8} more.</li>}
                </ul>
              </div>
            )}
            <p className="text-xs">The request can no longer be approved as sent. Send it back so the accountant checks and sends it again.</p>
          </div>
        ) : (
          <InlineError error={approve.error} />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={() => close(false)}>Cancel</Button>
          {changed ? (
            <Button type="button" variant="primary" onClick={() => { approve.reset(); onAskAgain(); }}>Ask for a new request</Button>
          ) : (
            <Button type="button" variant="primary" loading={approve.isPending} disabled={!shown} onClick={() => approve.mutate()}><Lock className="h-4 w-4" aria-hidden /> Approve and lock month</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

const fromDetails = (d: unknown, key: string): any => (d && typeof d === 'object' ? (d as any)[key] ?? null : null);
/** A snapshot-shaped object from the API (current totals in a 409) as register totals for snapshotChanges. */
const asTotals = (s: Snapshot) => ({ employees: s.employees, earnings: { gross: s.gross }, deductions: { total: s.deductions }, netPay: s.net, reimbursement: s.reimbursements });

function RejectDialog({ open, month, workflow, onClose }: { open: boolean; month: string; workflow: Workflow; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const changed = !!workflow.request?.changedSinceRequest;
  const reject = useMutation({
    meta: { success: 'Sent back with your reason' },
    mutationFn: () => post(`/payroll/${month}/reject`, { reason: reason.trim() }),
    onSuccess: () => {
      setReason('');
      refreshAll(qc);
      onClose();
    },
  });
  const close = (o: boolean) => {
    if (o) return;
    reject.reset();
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={close} title={`Send ${monthLabel(month)} back?`} description="The month returns to draft. The accountant sees your reason, corrects the month and sends it again.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); reject.mutate(); }}>
        <Field label="Reason (required)" hint="The accountant sees this; it is kept in the month’s history.">
          <Textarea required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={changed ? 'Figures changed after the request. Please check and send again.' : undefined} />
        </Field>
        {changed && !reason && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setReason('The figures changed after the request was sent. Please check them and send the month again.')}>Use “figures changed” as the reason</Button>
        )}
        <InlineError error={reject.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={() => close(false)}>Cancel</Button>
          <Button type="submit" variant="danger" loading={reject.isPending} disabled={reason.trim().length < 3}>Reject and send back</Button>
        </div>
      </form>
    </Modal>
  );
}

function ReopenDialog({ open, month, onClose }: { open: boolean; month: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const reopen = useMutation({
    meta: { success: 'Month reopened' },
    mutationFn: () => post(`/payroll/${month}/reopen`, { reason }),
    onSuccess: () => {
      setReason('');
      refreshAll(qc);
      onClose();
    },
  });
  return (
    <Modal open={open} onOpenChange={(o) => !o && (reopen.reset(), onClose())} title={`Reopen ${monthLabel(month)}?`} description="These payslips are kept as history and pay is recalculated from current attendance. Employees stop seeing them; the month must be sent for approval again.">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); reopen.mutate(); }}>
        <Field label="Reason (recorded in the audit log)"><Textarea required minLength={5} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <InlineError error={reopen.error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" loading={reopen.isPending}>Reopen month</Button>
        </div>
      </form>
    </Modal>
  );
}

// ── history ──

/** Every step of the month, oldest first: requests, decisions, processing, payment and reopenings. */
export function WorkflowHistory({ month }: { month: string }) {
  const history = useQuery({ queryKey: ['payroll', month, 'history', 'steps'], queryFn: () => get<{ steps: HistoryStep[] }>(`/payroll/${month}/history?view=steps`) });
  const steps = history.data?.steps ?? [];
  return (
    <Card title={`History of ${monthLabel(month)}`} description="Every step of this month, oldest first. Reopened months keep their earlier approvals." padded={false}>
      {history.error ? (
        <ErrorState error={history.error} onRetry={() => history.refetch()} />
      ) : history.isLoading ? (
        <LoadingRows rows={3} label="Loading the month’s history…" />
      ) : steps.length === 0 ? (
        <EmptyState title="Nothing yet">The month has not been sent for approval.</EmptyState>
      ) : (
        <ol className="divide-y divide-gray-100">
          {steps.map((s, i) => {
            const totals = s.snapshot ? `${s.snapshot.employees} employees · net pay ${inr(s.snapshot.net)}` : s.totalNet != null ? `${s.employees ?? 0} payslips · net pay ${inr(s.totalNet)}` : null;
            return (
              <li key={`${s.action}-${s.at}-${i}`} className="flex flex-col gap-1 px-4 py-2.5 text-sm sm:flex-row sm:items-start sm:gap-3">
                <span className="shrink-0"><Badge tone={historyTone(s.action)}>{historyTitle(s)}</Badge></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-gray-700">
                    {s.by?.fullName ?? 'Someone'} · <time dateTime={s.at}>{fmtDateTime(s.at)}</time>
                    {s.revision ? <span className="text-xs text-gray-500"> · revision {s.revision}</span> : null}
                  </span>
                  {totals && <span className="block tabular text-xs text-gray-500">{totals}</span>}
                  {s.note && <span className="block break-words text-xs text-gray-700">Note: “{s.note}”</span>}
                  {s.reason && <span className="block break-words text-xs text-gray-700">Reason: “{s.reason}”</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
