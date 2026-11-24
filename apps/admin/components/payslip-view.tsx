import { payslipLines, type Line } from '@/lib/payroll';
import { inr, PAY_TYPE_LABEL } from './pay-form';

const monthName = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

/**
 * A printable payslip from the snapshot frozen when the month was approved. `slip.lines`: the API's
 * earnings and deductions lines (rebuilt here from the snapshot when missing). Statutory deductions (PF, ESI,
 * professional tax, TDS) and amounts carried forward from last month are lines of their own; payslips
 * frozen before those existed simply have none.
 */
export function PayslipView({ slip }: { slip: any }) {
  const { employee: e, pay, attendance: a, result: r, adjustments = [] } = slip;
  // The company's payslip details and the employee's statutory numbers (API-CONTRACT-CORE.md § 3), when sent.
  const co = slip.payslipDetails?.company ?? null;
  const id = slip.payslipDetails?.employee ?? null;
  const companyCodes = co ? ([['PF code', co.pfEstablishmentCode], ['ESI code', co.esiEmployerCode], ['TAN', co.tan], ['PAN', co.companyPan]] as Array<[string, string | null]>).filter(([, v]) => v) : [];
  const employeeIds = id
    ? ([['PF number', id.pfNumber], ['UAN', id.uan], ['ESI number', id.esiNumber], ['PAN', id.pan], ['Bank', [id.bankName, id.bankIfsc, id.bankAccountMasked].filter(Boolean).join(' · ') || null]] as Array<[string, string | null]>).filter(([, v]) => v)
    : [];
  const lines = payslipLines(r, adjustments, `${inr(pay.amount)} ${PAY_TYPE_LABEL[pay.payType as keyof typeof PAY_TYPE_LABEL]}`, slip.lines);
  const columns: Array<[string, Line[], number]> = [
    ['Earnings', lines.earnings, lines.totalEarnings],
    ['Deductions', lines.deductions, lines.totalDeductions],
  ];
  const statutory = [r.pf, r.esi, r.professionalTax, r.tds].some((v) => Number(v) > 0);

  return (
    <article className="mx-auto max-w-2xl rounded-lg border border-gray-200 bg-white p-6 text-sm text-gray-800 shadow-sm print:border-0 print:shadow-none sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-gray-200 pb-4">
        <div>
          <h1 className="text-lg font-bold text-gray-900">{co?.legalName || slip.companyName}</h1>
          {co?.registeredAddress && <p className="whitespace-pre-line text-xs text-gray-600">{co.registeredAddress}</p>}
          {companyCodes.length > 0 && <p className="text-xs text-gray-500">{companyCodes.map(([l, v]) => `${l} ${v}`).join(' · ')}</p>}
          <p className="text-gray-600">Payslip for {monthName(slip.month)}</p>
        </div>
        <p className="text-right text-xs text-gray-500">
          {slip.status === 'PAID' ? 'Paid' : 'Approved'}
          {slip.approvedAt ? ` · ${slip.approvedAt}` : ''}
        </p>
      </header>

      <section className="grid gap-x-6 gap-y-1 border-b border-gray-200 py-4 sm:grid-cols-2">
        <p><span className="text-gray-500">Employee:</span> <strong>{e.fullName}</strong></p>
        <p><span className="text-gray-500">Employee ID:</span> {e.employeeCode}</p>
        {e.designation && <p><span className="text-gray-500">Designation:</span> {e.designation}</p>}
        {e.department && <p><span className="text-gray-500">Department:</span> {e.department}</p>}
        {employeeIds.map(([l, v]) => <p key={l}><span className="text-gray-500">{l}:</span> <span className="tabular">{v}</span></p>)}
      </section>

      <section className="grid grid-cols-3 gap-2 border-b border-gray-200 py-4 text-center sm:grid-cols-6">
        {[
          ['Days in month', a.daysInMonth],
          ['Present', a.present],
          ['Paid leave', a.paidLeave],
          ['Unpaid leave', a.unpaidLeave],
          ['Holidays', a.holidays],
          ['Absent', a.absent],
        ].map(([l, v]) => (
          <div key={l as string}>
            <p className="text-lg font-semibold tabular text-gray-900">{v as number}</p>
            <p className="text-caption text-gray-500">{l}</p>
          </div>
        ))}
      </section>

      <section className="grid gap-6 py-4 sm:grid-cols-2">
        {columns.map(([title, list, total]) => (
          <div key={title}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{title}</h2>
            <table className="w-full">
              <tbody>
                {list.length === 0 && <tr><td className="py-1 text-gray-500">None</td></tr>}
                {list.map((l) => (
                  <tr key={l.key}><td className="py-1 pr-2">{l.label}</td><td className="py-1 text-right tabular">{inr(l.amount)}</td></tr>
                ))}
                <tr className="border-t border-gray-200 font-semibold"><td className="py-1">Total</td><td className="py-1 text-right tabular">{inr(total)}</td></tr>
              </tbody>
            </table>
          </div>
        ))}
      </section>

      {lines.reimbursements.length > 0 && (
        <section className="border-t border-gray-200 py-4">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Reimbursements <span className="normal-case tracking-normal">(not taxed, added to net pay)</span></h2>
          <table className="w-full sm:w-1/2">
            <tbody>
              {lines.reimbursements.map((l) => (
                <tr key={l.key}><td className="py-1 pr-2">{l.label}</td><td className="py-1 text-right tabular">{inr(l.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <footer className="flex items-center justify-between rounded-md bg-navy-50 px-4 py-3">
        <span className="font-semibold text-gray-900">Net pay</span>
        <span className="text-xl font-bold tabular text-gray-900">{inr(r.net)}</span>
      </footer>
      {r.carryForward > 0 && <p className="mt-2 text-xs text-amber-700">{inr(r.carryForward)} of the deductions could not be recovered from this month’s pay and is carried forward to next month.</p>}
      {statutory && <p className="mt-2 text-caption text-gray-500">PF, ESI, professional tax and TDS are the employee’s share, deducted as set up by the employer. This payslip is not a statutory return or challan.</p>}
      <p className="mt-4 text-caption text-gray-500">Hours worked {(a.workedMinutes / 60).toFixed(1)} · overtime {(a.overtimeMinutes / 60).toFixed(1)} h · late {a.late ?? 0} · computer-generated from GeoAttend attendance records.</p>
    </article>
  );
}
