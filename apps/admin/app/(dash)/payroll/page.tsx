'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Lock, Plus, Settings2, Trash2, Wallet } from 'lucide-react';
import { del, get, post, put } from '@/lib/api';
import { fmtDateTime, todayISO } from '@/lib/format';
import { useMe } from '@/lib/me';
import { ADJUSTMENT_KIND_OPTIONS as KINDS, ADJUSTMENT_LABEL, approvalNotYet, describeSettings, formToSettings, isCarry, monthLabel, nextMonth, settingsToForm, STATUS, type SettingsForm, type StatutorySettings } from '@/lib/payroll';
import { LinkButton, Badge, Button, Callout, Card, EmptyState, Field, InlineError, Input, Modal, PageHeader, QueryState, Select, Table, Td, Textarea, Th } from '@/components/ui';
import { ExportMenu } from '@/components/export-menu';
import { WorkflowActions, WorkflowHistory, WorkflowStepper } from '@/components/payroll-workflow';
import { downloadsBlocked, payPermissions, stateLabel, stateTone, workflowActions, workflowOf } from '@/lib/payroll-approval';
import { payrollFiles } from '@/components/payroll-reports';
import { ReportFileButtons } from '@/components/report-file-buttons';
import { bulkPayslipsUrl, reportFileName, reportsHref } from '@/lib/payroll-reports';
import { fyOf } from '@/lib/financial-year';
import { PayForm, PAY_TYPE_LABEL, inr } from '@/components/pay-form';
import { UnconfirmedDays } from '@/components/day-close';
import { PayslipDetailsForm } from '@/components/payslip-details-form';

/** A money cell: a dash for nothing, so the columns that matter stand out. */
const m = (n: number | null | undefined) => (n ? inr(n) : '—');

export default function PayrollPage() {
  const { me, query } = useMe();
  if (query.isPending) return null;
  if (!me?.features?.payroll) {
    return (
      <>
        <PageHeader title="Payroll" />
        <EmptyState title="Payroll is not part of this release">Attendance, working hours and overtime are in Reports. Payroll records already saved are kept.</EmptyState>
      </>
    );
  }
  return <Payroll />;
}

function Payroll() {
  // Only the owner approves or reopens a month; the accountant prepares it (pay, adjustments, settings) and may mark it paid.
  const { me, isOwner } = useMe();
  const perms = payPermissions(me?.permissions, isOwner);
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  // Opened from Approvals, the Overview or the accountant dashboard on a given month (?month=YYYY-MM).
  useEffect(() => {
    const m = new URLSearchParams(window.location.search).get('month');
    if (m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m)) setMonth(m);
  }, []);
  const [payFor, setPayFor] = useState<any | null>(null);
  const [adjustFor, setAdjustFor] = useState<any | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The month view (attendance, adjustments, pay setup) and the register (earnings, deductions, totals).
  const data = useQuery({ queryKey: ['payroll', month], queryFn: () => get(`/payroll/${month}`) });
  const register = useQuery({ queryKey: ['payroll', month, 'register'], queryFn: () => get(`/payroll/${month}/register`) });
  const run = data.data?.run;
  const rows: any[] = data.data?.rows ?? [];
  const byId = new Map(rows.map((r) => [r.employee.id, r]));
  const reg = register.data;
  const totals = reg?.totals;
  const missing: any[] = reg?.withoutPaySetup ?? [];
  const payable = reg?.rows.length ?? 0;
  // The server refuses approval while working days are unconfirmed; mirror that here.
  // Day confirmation is attendance work: the accountant (no attendance permission) is refused it, and only the owner approves.
  const seesDays = me?.permissions?.attendance ?? isOwner;
  const unconfirmed = useQuery({ queryKey: ['unconfirmed', month], queryFn: () => get(`/insights/unconfirmed?month=${month}`), enabled: !run && seesDays });
  const openDays: string[] = (unconfirmed.data as any)?.days ?? [];
  const period = monthLabel(month);
  // The server approves only a month that has ended in the company's time zone; it tells us which.
  const notYet = approvalNotYet(month, data.data?.approval);
  const workflow = workflowOf(data.data);
  const actions = workflowActions(workflow, perms);
  const blocked = downloadsBlocked(workflow);
  // Why a draft cannot be sent or approved yet; the server refuses the same.
  const blockedReason = !totals ? null : !payable ? 'Nobody to pay this month yet.' : notYet ? notYet.replace('You can approve', 'You can send or approve') : openDays.length ? `${openDays.length} day${openDays.length === 1 ? '' : 's'} still to confirm in Daily close.` : null;
  const carried = totals?.carryForwardToNextMonth ?? 0;
  const carriedPeople = reg?.rows.filter((r: any) => r.carryForwardToNextMonth > 0).length ?? 0;

  return (
    <>
      <PageHeader
        title="Payroll"
        eyebrow={<Badge tone="orange" title="Check payslips against your own records before paying">Beta</Badge>}
        description="Pay is worked out from attendance: present days, paid and unpaid leave, holidays, absences, hours and overtime, less advances and any deductions you have turned on. Send a month for approval when it is ready; the owner approves it, then process it to publish payslips."
        actions={
          <>
            <Input type="month" aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-auto" />
            <Button onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4" aria-hidden /> Deduction settings</Button>
            <Button onClick={() => setDetailsOpen(true)}><FileText className="h-4 w-4" aria-hidden /> Payslip details</Button>
            <ExportMenu
              label="Export"
              heading={period}
              reports={payrollFiles(month, !!run)}
              blocked={data.data ? blocked : 'Loading…'}
            />
          </>
        }
      />

      <section aria-label={`Payroll status for ${period}`} className="mb-6 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex flex-wrap items-start gap-3">
          <Wallet className="mt-1 h-5 w-5 text-primary-700" aria-hidden />
          <div className="mr-auto min-w-0">
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold tabular text-gray-900">{inr(run ? Number(run.total_net) : (totals?.netPay ?? 0))}</span>
              <Badge tone={stateTone(workflow.state)}>{stateLabel(workflow.state)}</Badge>
            </p>
            <p className="text-xs text-gray-600">
              {run ? `${run.employees} payslips · frozen at approval` : `${payable} employees · draft — numbers update as attendance changes`}
            </p>
          </div>
          <WorkflowActions month={month} workflow={workflow} actions={actions} totals={totals} blockedReason={blockedReason} unconfirmed={unconfirmed.isLoading} carried={carried} />
        </div>
        <div className="mt-4 border-t border-gray-100 pt-4">
          <WorkflowStepper workflow={workflow} />
        </div>
        {(workflow.state === 'DRAFT' || workflow.state === 'REJECTED') && perms.approvePayroll && workflow.accountantRequired && (
          <p className="mt-4 text-xs text-gray-600">Your accountant sends the month for approval when it is ready; you then approve it here or from Approvals. You can also send it yourself.</p>
        )}
        {workflow.state === 'DRAFT' && !perms.approvePayroll && !workflow.reopened && (
          <p className="mt-4 text-xs text-gray-600">Draft – not approved. When the month is ready, send it to the owner for approval.</p>
        )}
        {workflow.state === 'PENDING_APPROVAL' && !perms.approvePayroll && (
          <Callout tone="info" className="mt-4">Waiting for the owner to approve. You can still correct the month; the owner is told if the figures changed after you sent it.</Callout>
        )}
        {workflow.state === 'PENDING_APPROVAL' && perms.approvePayroll && workflow.request?.changedSinceRequest && (
          <Callout tone="warning" className="mt-4">The figures changed after this request was sent. Open Approve to see what moved, or reject it to ask for a new request.</Callout>
        )}
        {workflow.state === 'REJECTED' && workflow.decision?.reason && (
          <Callout tone="warning" className="mt-4">
            Sent back by {workflow.decision.by?.fullName ?? 'the owner'}: “{workflow.decision.reason}”. Correct the month and send it again.
          </Callout>
        )}
        {workflow.state === 'DRAFT' && workflow.reopened && (
          <p className="mt-4 text-xs text-gray-600">Reopened {fmtDateTime(workflow.reopened.at)}{workflow.reopened.by ? ` by ${workflow.reopened.by.fullName}` : ''}{workflow.reopened.reason ? `: “${workflow.reopened.reason}”` : ''}. Send it for approval again when it is ready.</p>
        )}
        {workflow.state === 'APPROVED' && (
          <p className="mt-4 text-xs text-gray-600">Approved and locked. Employees see their payslips after the payroll is processed.</p>
        )}
        {run && (
          <div className="mt-4 flex w-full flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
            <span className="text-sm font-medium text-gray-700">Download all payslips</span>
            <ReportFileButtons
              what={`All payslips, ${period}`}
              files={[
                { kind: 'pdf', label: 'One PDF', url: bulkPayslipsUrl(month, 'pdf'), name: `${reportFileName('payslips', month)}.pdf` },
                { kind: 'zip', label: 'ZIP, a PDF each', url: bulkPayslipsUrl(month, 'zip'), name: `${reportFileName('payslips', month)}.zip` },
              ]}
            />
            <LinkButton size="sm" variant="ghost" className="sm:ml-auto" href={reportsHref('ytd', { fy: fyOf(month) })}>YTD, PF and IT statements</LinkButton>
          </div>
        )}
      </section>
      {!run && seesDays && <UnconfirmedDays month={month} />}
      {!run && missing.length > 0 && (
        <p className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {missing.length} employee{missing.length === 1 ? ' has' : 's have'} no salary set and will not be paid. Use “Set pay” below.
        </p>
      )}
      {!run && carried > 0 && (
        <Callout tone="warning" className="mb-4">
          {carriedPeople} employee{carriedPeople === 1 ? ' has' : 's have'} deductions above this month’s pay. {inr(carried)} will be carried forward into {monthLabel(nextMonth(month))} when you approve.
        </Callout>
      )}

      <Card padded={false}>
        <QueryState query={register} isEmpty={(d: any) => d.rows.length === 0 && d.withoutPaySetup.length === 0} empty={<EmptyState title="Nobody to pay this month">Add employees and assign them to shifts, or set their pay.</EmptyState>}>
          {(d: any) => (
            <Table stack={false} minWidth={1780}>
              <thead>
                <tr>
                  <Th className="sticky left-0 z-[1]">Employee</Th>
                  <Th>Pay</Th>
                  <Th className="text-right">Days paid</Th>
                  <Th className="text-right">Hours · OT</Th>
                  <Th className="text-right">Basic</Th>
                  <Th className="text-right">Loss of pay</Th>
                  <Th className="text-right">Overtime</Th>
                  <Th className="text-right">Bonus + allowance</Th>
                  <Th className="text-right">Gross</Th>
                  <Th className="text-right">Advances + other</Th>
                  <Th className="text-right">Carried forward</Th>
                  <Th className="text-right">PF</Th>
                  <Th className="text-right">ESI</Th>
                  <Th className="text-right">Prof. tax</Th>
                  <Th className="text-right">TDS</Th>
                  <Th className="text-right">Deductions</Th>
                  <Th className="text-right">Reimburse­ment</Th>
                  <Th className="text-right">Net pay</Th>
                  <Th>Status</Th>
                  <Th label="Actions" />
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r: any) => {
                  const row = byId.get(r.employeeId);
                  const s = STATUS[r.status as keyof typeof STATUS] ?? STATUS.DRAFT;
                  return (
                    <tr key={r.employeeId}>
                      <Td className="sticky left-0 z-[1] bg-white">
                        <span className="font-medium">{r.fullName}</span> <span className="text-xs text-gray-500">{r.employeeCode}</span>
                        {row && (
                          <div className="text-caption text-gray-500">
                            {row.attendance.present} present · leave {row.attendance.paidLeave || 0}/{row.attendance.unpaidLeave || 0} · <span className={row.attendance.absent ? 'font-semibold text-red-700' : ''}>{row.attendance.absent} absent</span>
                          </div>
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-xs">{inr(r.rate)} {PAY_TYPE_LABEL[r.payType as keyof typeof PAY_TYPE_LABEL]}</Td>
                      <Td className="text-right tabular">
                        {r.daysPayable ?? '—'}
                        {r.lossOfPayDays > 0 && <div className="text-caption text-red-700">{r.lossOfPayDays} unpaid</div>}
                      </Td>
                      <Td className="whitespace-nowrap text-right tabular">{r.hoursWorked.toFixed(1)} · {Number(r.overtimeHours).toFixed(1)}</Td>
                      <Td className="text-right tabular">{inr(r.earnings.basic)}</Td>
                      <Td className="text-right tabular text-red-700">{r.earnings.lossOfPay ? `−${inr(r.earnings.lossOfPay)}` : '—'}</Td>
                      <Td className="text-right tabular">{m(r.earnings.overtime)}</Td>
                      <Td className="text-right tabular">{m(r.earnings.bonus + r.earnings.allowance)}</Td>
                      <Td className="text-right tabular font-medium">{inr(r.earnings.gross)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.advance + r.deductions.other)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.carriedForward)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.pf)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.esi)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.professionalTax)}</Td>
                      <Td className="text-right tabular">{m(r.deductions.tds)}</Td>
                      <Td className="text-right tabular font-medium">{m(r.deductions.total)}</Td>
                      <Td className="text-right tabular">{m(r.reimbursement)}</Td>
                      <Td className="text-right tabular font-semibold text-gray-900">
                        {inr(r.netPay)}
                        {r.carryForwardToNextMonth > 0 && <div className="whitespace-nowrap text-caption font-normal text-amber-700">{inr(r.carryForwardToNextMonth)} to next month</div>}
                      </Td>
                      <Td><Badge tone={s.tone}>{s.label}</Badge></Td>
                      <Td>
                        <div className="flex justify-end gap-1">
                          {r.payslipId ? (
                            <LinkButton href={`/payroll/payslip/${r.payslipId}`} size="sm">Payslip</LinkButton>
                          ) : row ? (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => setPayFor(row)}>Set pay</Button>
                              <Button size="sm" variant="ghost" onClick={() => setAdjustFor(row)}><Plus className="h-3.5 w-3.5" aria-hidden /> Adjust</Button>
                            </>
                          ) : null}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
                {d.withoutPaySetup.map((p: any) => {
                  const row = byId.get(p.employeeId);
                  return (
                    <tr key={p.employeeId}>
                      <Td className="sticky left-0 z-[1] bg-white">
                        <span className="font-medium">{p.fullName}</span> <span className="text-xs text-gray-500">{p.employeeCode}</span>
                      </Td>
                      <Td><Badge tone="amber">not set</Badge></Td>
                      <Td colSpan={17} className="text-xs text-gray-500">Not paid until a salary is set.</Td>
                      <Td>
                        <div className="flex justify-end">{row && <Button size="sm" variant="ghost" onClick={() => setPayFor(row)}>Set pay</Button>}</div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
              {d.rows.length > 0 && (
                <tfoot>
                  <tr className="bg-gray-50 font-semibold text-gray-900">
                    <Td className="sticky left-0 z-[1] bg-gray-50">Total · {d.totals.employees}</Td>
                    <Td />
                    <Td />
                    <Td />
                    <Td className="text-right tabular">{inr(d.totals.earnings.basic)}</Td>
                    <Td className="text-right tabular text-red-700">{d.totals.earnings.lossOfPay ? `−${inr(d.totals.earnings.lossOfPay)}` : '—'}</Td>
                    <Td className="text-right tabular">{m(d.totals.earnings.overtime)}</Td>
                    <Td className="text-right tabular">{m(d.totals.earnings.bonus + d.totals.earnings.allowance)}</Td>
                    <Td className="text-right tabular">{inr(d.totals.earnings.gross)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.advance + d.totals.deductions.other)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.carriedForward)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.pf)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.esi)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.professionalTax)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.tds)}</Td>
                    <Td className="text-right tabular">{m(d.totals.deductions.total)}</Td>
                    <Td className="text-right tabular">{m(d.totals.reimbursement)}</Td>
                    <Td className="text-right tabular">
                      {inr(d.totals.netPay)}
                      {d.totals.carryForwardToNextMonth > 0 && <div className="whitespace-nowrap text-caption font-normal text-amber-700">{inr(d.totals.carryForwardToNextMonth)} to next month</div>}
                    </Td>
                    <Td />
                    <Td />
                  </tr>
                </tfoot>
              )}
            </Table>
          )}
        </QueryState>
      </Card>
      <p className="mt-3 text-xs text-gray-500">
        Monthly salary: one day’s pay (salary ÷ days in the month) is cut for each absent or unpaid-leave day; weekly offs, holidays and paid leave are paid. Daily wage: paid per day present plus paid leave. Overtime: hourly equivalent × overtime rate.
        PF, ESI and professional tax are deducted only when turned on in Deduction settings (professional tax only when the month’s gross is above its threshold); TDS is worked out automatically or is the monthly amount set per employee, as chosen there. Each payslip shows how its deductions were calculated. Deductions above a month’s pay are carried into the next month at approval.
      </p>

      <div className="mt-6"><WorkflowHistory month={month} /></div>

      <Modal open={!!payFor} onOpenChange={(o) => !o && setPayFor(null)} title={`Pay for ${payFor?.employee.fullName ?? ''}`}>
        {payFor && <PayForm employeeId={payFor.employee.id} onSaved={() => setPayFor(null)} />}
      </Modal>
      <AdjustModal row={adjustFor} month={month} onClose={() => setAdjustFor(null)} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <Modal open={detailsOpen} onOpenChange={setDetailsOpen} wide title="Payslip details" description="Company details printed on every payslip: legal name, address and statutory registration numbers.">
        {detailsOpen && <PayslipDetailsForm onDone={() => setDetailsOpen(false)} />}
      </Modal>
    </>
  );
}

/** The company's statutory deductions (owner and accountant, like the whole payroll page). */
function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} wide title="Deduction settings" description="PF, ESI and professional tax deducted from pay. These are configurable deductions worked into payslips, not filed returns: TimeSync does not file PF, ESI or professional tax returns or produce challans.">
      {open && <SettingsBody onClose={onClose} />}
    </Modal>
  );
}

function SettingsBody({ onClose }: { onClose: () => void }) {
  const current = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get('/payroll/settings') });
  return <QueryState query={current}>{(s: StatutorySettings) => <SettingsEditor initial={s} onClose={onClose} />}</QueryState>;
}

function SettingsEditor({ initial, onClose }: { initial: StatutorySettings; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<SettingsForm>(() => settingsToForm(initial));
  const [errors, setErrors] = useState<ReturnType<typeof formToSettings>['errors']>({});
  const [pending, setPending] = useState<StatutorySettings | null>(null);
  const save = useMutation({ meta: { success: 'Deduction settings saved' },
    mutationFn: (v: StatutorySettings) => put('/payroll/settings', v),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['payroll'] });
      onClose();
    },
  });
  const set = (patch: Partial<SettingsForm>) => setF({ ...f, ...patch });
  const check = (e: React.FormEvent) => {
    e.preventDefault();
    const r = formToSettings(f);
    setErrors(r.errors);
    if (r.value) setPending(r.value);
  };
  const num = (k: keyof typeof errors, label: string, hint: string, disabled: boolean, step = 'any') => (
    <Field label={label} hint={hint} error={errors[k]}>
      <Input type="number" inputMode="decimal" min={0} step={step} value={f[k]} disabled={disabled} onChange={(e) => set({ [k]: e.target.value } as Partial<SettingsForm>)} />
    </Field>
  );

  if (pending) {
    const on = describeSettings(pending);
    return (
      <div className="space-y-4">
        <p className="text-sm font-medium text-gray-900">Save these deduction settings?</p>
        {on.length ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-gray-700">{on.map((l) => <li key={l}>{l}</li>)}</ul>
        ) : (
          <p className="text-sm text-gray-700">PF, ESI and professional tax all off; TDS typed per employee.</p>
        )}
        <Callout tone="info">Applies to every month not yet approved, including the current draft. Approved months keep their payslips; reopen a month to recalculate it.</Callout>
        <InlineError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => setPending(null)}>Back</Button>
          <Button type="button" variant="primary" loading={save.isPending} onClick={() => save.mutate(pending)}>Save settings</Button>
        </div>
      </div>
    );
  }

  return (
    <form className="space-y-5" onSubmit={check} noValidate>
      <fieldset className="space-y-3">
        <legend className="float-left mb-2 w-full text-sm font-semibold text-gray-900">Provident fund (PF)</legend>
        <label className="clear-both flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={f.pfEnabled} onChange={(e) => set({ pfEnabled: e.target.checked })} /> PF applies (deduct the employee’s PF share)
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          {num('pfEmployeeRate', 'Employee rate (%)', 'Of PF wages. Usually 12.', !f.pfEnabled)}
          {num('pfBasicSharePercent', 'Basic share (%)', 'Part of earned pay counted as PF wages, unless an employee has a separate basic.', !f.pfEnabled)}
          {num('pfWageCeiling', 'Wage ceiling (₹ a month)', 'PF wages above this are not counted.', !f.pfEnabled || !f.pfApplyWageCeiling)}
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={f.pfApplyWageCeiling} disabled={!f.pfEnabled} onChange={(e) => set({ pfApplyWageCeiling: e.target.checked })} /> Cap PF wages at the wage ceiling
        </label>
      </fieldset>

      <fieldset className="space-y-3 border-t border-gray-100 pt-4">
        <legend className="float-left mb-2 w-full text-sm font-semibold text-gray-900">ESI</legend>
        <label className="clear-both flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={f.esiEnabled} onChange={(e) => set({ esiEnabled: e.target.checked })} /> Deduct the employee’s ESI share
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          {num('esiEmployeeRate', 'Employee rate (%)', 'Of gross pay. Usually 0.75.', !f.esiEnabled)}
          {num('esiGrossThreshold', 'Gross up to (₹ a month)', 'No ESI in a month when gross is above this.', !f.esiEnabled)}
        </div>
      </fieldset>

      <fieldset className="space-y-3 border-t border-gray-100 pt-4">
        <legend className="float-left mb-2 w-full text-sm font-semibold text-gray-900">Professional tax</legend>
        <label className="clear-both flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={f.ptEnabled} onChange={(e) => set({ ptEnabled: e.target.checked })} /> Deduct professional tax
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          {num('ptMonthlyAmount', 'Amount (₹ a month)', 'The same for everyone; state slabs are not applied.', !f.ptEnabled)}
          {num('ptGrossThreshold', 'Only when gross is above (₹ a month)', 'PT is deducted when the month’s gross earnings are above this. 0 = everyone with earnings.', !f.ptEnabled)}
        </div>
      </fieldset>

      <fieldset className="space-y-3 border-t border-gray-100 pt-4">
        <legend className="float-left mb-2 w-full text-sm font-semibold text-gray-900">Income tax (TDS)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="TDS" hint={f.tdsMode === 'AUTO' ? 'Worked out each month under the new tax regime.' : 'The monthly amount typed for each employee under Set pay.'}>
            <Select value={f.tdsMode} onChange={(e) => set({ tdsMode: e.target.value as SettingsForm['tdsMode'] })}>
              <option value="AUTO">Automatic – new regime</option>
              <option value="MANUAL">Manual amount per employee</option>
            </Select>
          </Field>
          {num('tdsStandardDeduction', 'Standard deduction (₹ a year)', 'Taken off the projected salary before tax. ₹75,000 under the new regime.', f.tdsMode !== 'AUTO')}
        </div>
        {f.tdsMode === 'AUTO' && (
          <p className="text-xs text-gray-500">
            Each month: projected taxable income = salary already paid in approved months of the financial year (April–March) + this month’s gross × months left − standard deduction.
            Up to ₹12,00,000 there is no tax (section 87A rebate). Above it: 5% from ₹4 L, 10% from ₹8 L, 15% from ₹12 L, 20% from ₹16 L, 25% from ₹20 L, 30% above ₹24 L, with marginal relief just above ₹12 L, plus 4% cess.
            This month’s TDS = (the year’s tax − TDS already deducted) ÷ months left. Reimbursements are never taxed. An employee can be given a manual TDS amount instead under Set pay.
          </p>
        )}
      </fieldset>

      <p className="text-xs text-gray-500">Any employee can be left out of PF, ESI or professional tax under Set pay. Changes apply to months not yet approved; approved payslips keep their figures.</p>
      {Object.keys(errors).length > 0 && <InlineError error={new Error('Some values need correcting. See the fields above.')} />}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary">Review and save</Button>
      </div>
    </form>
  );
}

function AdjustModal({ row, month, onClose }: { row: any | null; month: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ kind: 'ADVANCE', amount: '', note: '' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['payroll'] });
  const add = useMutation({ meta: { success: 'Adjustment added' },
    mutationFn: () => post('/payroll/adjustments', { employeeId: row.employee.id, month, kind: f.kind, amount: Number(f.amount), note: f.note || undefined }),
    onSuccess: () => {
      setF({ kind: f.kind, amount: '', note: '' });
      refresh();
      onClose();
    },
  });
  const remove = useMutation({ meta: { success: 'Adjustment removed', toastError: true }, mutationFn: (id: string) => del(`/payroll/adjustments/${id}`), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal open={!!row} onOpenChange={(o) => !o && onClose()} title={`Adjust ${month} — ${row?.employee.fullName ?? ''}`} description="Advances given during the month are taken back from this month’s pay. Reimbursements are paid with the salary: added to net pay, not taxed and not counted for PF, ESI or professional tax.">
      {row?.adjustments?.length > 0 && (
        <ul className="mb-4 divide-y divide-gray-100 rounded-md border border-gray-200 text-sm">
          {row.adjustments.map((a: any) =>
            isCarry(a) ? (
              <li key={a.id} className="flex items-center gap-2 px-3 py-2">
                <span className="flex-1">
                  Carried forward <span className="text-xs text-gray-500">· {a.note ?? `from ${a.carried_from_month}`}</span>
                  <span className="block text-caption text-gray-500">Added automatically when {a.carried_from_month ? monthLabel(a.carried_from_month) : 'last month'} was approved. Reopen that month to change it.</span>
                </span>
                <span className="tabular">{inr(a.amount)}</span>
                <Lock className="mx-2.5 h-4 w-4 text-gray-400" aria-label="Cannot be removed here" />
              </li>
            ) : (
              <li key={a.id} className="flex items-center gap-2 px-3 py-2">
                <span className="flex-1">{KINDS[a.kind as keyof typeof KINDS] ?? ADJUSTMENT_LABEL[a.kind as keyof typeof ADJUSTMENT_LABEL]} {a.note ? <span className="text-xs text-gray-500">· {a.note}</span> : null}</span>
                <span className="tabular">{inr(a.amount)}</span>
                <Button size="sm" variant="ghost" aria-label="Remove" loading={remove.isPending && remove.variables === a.id} onClick={() => remove.mutate(a.id)}><Trash2 className="h-4 w-4" aria-hidden /></Button>
              </li>
            ),
          )}
        </ul>
      )}
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <Field label="Type">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Amount (₹)"><Input type="number" required min={1} step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Note (optional)"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Diwali advance" /></Field></div>
        <div className="sm:col-span-2"><InlineError error={add.error ?? remove.error} /></div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={add.isPending}>Add</Button>
        </div>
      </form>
    </Modal>
  );
}
