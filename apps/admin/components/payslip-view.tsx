import { payslipLines, type Line } from '@/lib/payroll';
import { amountInWords } from '@/lib/amount-words';
import { fyLabel, fyOf } from '@/lib/financial-year';
import { ytdByLine, type YtdFigures } from '@/lib/payroll-reports';
import { fmtDate } from '@/lib/format';
import { inr } from './pay-form';

const monthName = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const lastDay = (m: string) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();

/** Details the payslip JSON may not carry, looked up by the page (employee record, pay identity, YTD statement). */
export interface PayslipExtras {
  workplaceName?: string | null;
  joinedOn?: string | null;
  aadhaarLast4?: string | null;
  ytd?: YtdFigures | null;
}

const H2 = ({ children }: { children: string }) => <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">{children}</h2>;

function Facts({ items }: { items: Array<[string, string | number | null | undefined]> }) {
  const shown = items.filter(([, v]) => v !== null && v !== undefined && v !== '');
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 min-[420px]:grid-cols-2">
      {shown.map(([l, v]) => (
        <div key={l} className="flex min-w-0 gap-1.5">
          <dt className="shrink-0 text-gray-500">{l}:</dt>
          <dd className="min-w-0 break-words tabular">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A payslip on screen in the same structure as its PDF (API-CONTRACT-REP.md § 1): company block, employee
 * block with statutory numbers, pay period and days, earnings | deductions with this month and FY to date,
 * reimbursements, totals, net pay in words and the year to date. Figures come from the snapshot frozen when
 * the month was approved; `slip.lines` are the API's lines (rebuilt from the snapshot when missing).
 */
export function PayslipView({ slip, extras = {} }: { slip: any; extras?: PayslipExtras }) {
  const { employee: e, attendance: a, result: r, adjustments = [] } = slip;
  // The company's payslip details and the employee's statutory numbers (API-CONTRACT-CORE.md § 3), when sent.
  const co = slip.payslipDetails?.company ?? null;
  const id = slip.payslipDetails?.employee ?? null;
  const aadhaar = id?.aadhaarLast4 ?? extras.aadhaarLast4 ?? null;
  const bank = id && (id.paymentMode ?? 'BANK') === 'BANK' ? [id.bankName, id.bankIfsc && `IFSC ${id.bankIfsc}`, id.bankAccountMasked && `A/c ${id.bankAccountMasked}`].filter(Boolean).join(' · ') : '';
  // The salary rate is not printed on a payslip (client requirement): the earnings show what was paid.
  const lines = payslipLines(r, adjustments, undefined, slip.lines);
  // How each statutory deduction was worked out (API `basis`, payroll.service.ts statutoryBasis); absent from older APIs.
  const basis: Array<{ code: string; label: string; applied: boolean; amount: number; text: string }> = Array.isArray(slip.basis) ? slip.basis : [];
  const ytd = extras.ytd ?? null;
  const fy = fyOf(slip.month);
  const columns: Array<{ title: string; list: Line[]; ytd: Array<number | null>; totalLabel: string; total: number; totalYtd: number | null }> = [
    { title: 'Earnings', list: lines.earnings, ytd: ytdByLine(lines.earnings, ytd?.earnings), totalLabel: 'Gross earnings', total: lines.totalEarnings, totalYtd: ytd?.gross ?? null },
    { title: 'Deductions', list: lines.deductions, ytd: ytdByLine(lines.deductions, ytd?.deductions), totalLabel: 'Total deductions', total: lines.totalDeductions, totalYtd: ytd?.totalDeductions ?? null },
  ];
  const statutory = [r.pf, r.esi, r.professionalTax, r.tds].some((v) => Number(v) > 0);
  const paidDays = typeof r.payableDays === 'number' ? r.payableDays : null;
  const lopDays = Number(r.lossOfPayDays ?? 0);

  return (
    <article className="mx-auto max-w-3xl rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-800 shadow-sm print:border-0 print:shadow-none sm:p-8" aria-label={`Payslip for ${monthName(slip.month)}`}>
      {/* Company */}
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-gray-800 pb-4">
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-gray-900">{co?.legalName || slip.companyName}</h1>
          {co?.registeredAddress && <p className="whitespace-pre-line text-xs text-gray-600">{co.registeredAddress}</p>}
          {co && (
            <div className="mt-1 text-xs text-gray-600">
              <Facts items={[['PF establishment code', co.pfEstablishmentCode], ['ESI employer code', co.esiEmployerCode], ['TAN', co.tan], ['PAN', co.companyPan]]} />
            </div>
          )}
        </div>
        <div className="text-right">
          <p className="font-semibold text-gray-900">Payslip for {monthName(slip.month)}</p>
          <p className="text-xs text-gray-500">
            {slip.status === 'PAID' ? 'Paid' : 'Approved'}
            {slip.status === 'PAID' && slip.paidAt ? ` · ${slip.paidAt}` : slip.approvedAt ? ` · ${slip.approvedAt}` : ''}
          </p>
        </div>
      </header>

      {/* Employee */}
      <section className="border-b border-gray-200 py-4" aria-labelledby="slip-employee">
        <h2 id="slip-employee" className="sr-only">Employee</h2>
        <Facts
          items={[
            ['Employee', e.fullName],
            ['Employee ID', e.employeeCode],
            ['Designation', e.designation],
            ['Department', e.department],
            ['Workplace', extras.workplaceName],
            ['Date of joining', extras.joinedOn ? fmtDate(extras.joinedOn) : null],
            ['PF number', id?.pfNumber],
            ['UAN', id?.uan],
            ['ESI number', id?.esiNumber],
            ['PAN', id?.pan],
            ['Aadhaar', aadhaar ? `XXXX XXXX ${aadhaar}` : null],
            ['Bank', bank || null],
          ]}
        />
      </section>

      {/* Period and days */}
      <section className="grid grid-cols-2 gap-2 border-b border-gray-200 py-4 text-center min-[420px]:grid-cols-4" aria-label="Pay period and days">
        {[
          ['Pay period', `1–${lastDay(slip.month)} ${monthName(slip.month)}`],
          ['Days in month', a.daysInMonth],
          ['Paid days', paidDays ?? '—'],
          ['LOP days', lopDays],
        ].map(([l, v]) => (
          <div key={l as string}>
            <p className={`${l === 'Pay period' ? 'text-sm' : 'text-lg'} font-semibold tabular text-gray-900`}>{v as string | number}</p>
            <p className="text-caption text-gray-500">{l}</p>
          </div>
        ))}
      </section>
      <p className="border-b border-gray-200 py-2 text-center text-caption text-gray-500">
        Present {a.present} · paid leave {a.paidLeave} · unpaid leave {a.unpaidLeave} · holidays {a.holidays} · absent {a.absent}
      </p>

      {/* Earnings | Deductions */}
      <section className="grid gap-6 py-4 md:grid-cols-2">
        {columns.map((c) => (
          <div key={c.title} className="min-w-0">
            <H2>{c.title}</H2>
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-200 text-caption text-gray-500">
                  <th scope="col" className="py-1 text-left font-medium">Item</th>
                  <th scope="col" className="py-1 text-right font-medium">This month</th>
                  {ytd && <th scope="col" className="py-1 pl-2 text-right font-medium">YTD</th>}
                </tr>
              </thead>
              <tbody>
                {c.list.length === 0 && <tr><td colSpan={ytd ? 3 : 2} className="py-1 text-gray-500">None</td></tr>}
                {c.list.map((l, i) => (
                  <tr key={l.key}>
                    <td className="py-1 pr-2">{l.label}</td>
                    <td className="py-1 text-right tabular">{inr(l.amount)}</td>
                    {ytd && <td className="py-1 pl-2 text-right tabular text-gray-600">{c.ytd[i] === null ? '' : inr(c.ytd[i])}</td>}
                  </tr>
                ))}
                <tr className="border-t border-gray-200 font-semibold">
                  <td className="py-1">{c.totalLabel}</td>
                  <td className="py-1 text-right tabular">{inr(c.total)}</td>
                  {ytd && <td className="py-1 pl-2 text-right tabular">{c.totalYtd === null ? '' : inr(c.totalYtd)}</td>}
                </tr>
              </tbody>
            </table>
          </div>
        ))}
      </section>

      {basis.length > 0 && (
        <section className="border-t border-gray-200 py-3" aria-labelledby="slip-basis">
          <h2 id="slip-basis" className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">How deductions were calculated</h2>
          <dl className="space-y-1 text-xs">
            {basis.map((b) => (
              <div key={b.code} className="grid gap-x-3 min-[420px]:grid-cols-[9rem_1fr]">
                <dt className={`font-medium ${b.applied ? 'text-gray-900' : 'text-gray-500'}`}>{b.label}</dt>
                <dd className={`tabular ${b.applied ? 'text-gray-800' : 'text-gray-500'}`}>{b.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {lines.reimbursements.length > 0 && (
        <section className="border-t border-gray-200 py-4">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Reimbursements <span className="normal-case tracking-normal">(not taxed, added to net pay)</span></h2>
          <table className="w-full md:w-1/2">
            <tbody>
              {lines.reimbursements.map((l) => (
                <tr key={l.key}><td className="py-1 pr-2">{l.label}</td><td className="py-1 text-right tabular">{inr(l.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Totals and net pay */}
      <section className="border-t border-gray-200 py-3" aria-label="Totals">
        <dl className="grid grid-cols-1 gap-1 min-[420px]:grid-cols-3">
          {[
            ['Gross earnings', lines.totalEarnings],
            ['Total deductions', lines.totalDeductions],
            ['Reimbursements', lines.totalReimbursements],
          ].map(([l, v]) => (
            <div key={l as string} className="flex justify-between gap-2 min-[420px]:block">
              <dt className="text-caption text-gray-500">{l}</dt>
              <dd className="font-semibold tabular">{inr(v as number)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <footer className="rounded-md bg-navy-50 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-gray-900">Net pay</span>
          <span className="text-xl font-bold tabular text-gray-900">{inr(r.net)}</span>
        </div>
        <p className="mt-1 text-xs text-gray-700"><span className="sr-only">In words: </span>{amountInWords(r.net)}</p>
      </footer>
      {r.carryForward > 0 && <p className="mt-2 text-xs text-amber-700">{inr(r.carryForward)} of the deductions could not be recovered from this month’s pay and is carried forward to next month.</p>}

      {ytd && (
        <section className="mt-4 rounded-md border border-gray-200 px-4 py-3" aria-labelledby="slip-ytd">
          <h2 id="slip-ytd" className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Year to date · {fyLabel(fy)}</h2>
          <dl className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-4">
            {[
              ['Gross', ytd.gross],
              ['Deductions', ytd.totalDeductions],
              ['Reimbursements', ytd.reimbursements],
              ['Net pay', ytd.netPay],
            ].map(([l, v]) => (
              <div key={l as string}>
                <dt className="text-caption text-gray-500">{l}</dt>
                <dd className="font-semibold tabular">{inr(v as number)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-caption text-gray-500">Approved and paid months of the financial year up to {monthName(slip.month)}.</p>
        </section>
      )}

      {statutory && <p className="mt-3 text-caption text-gray-500">PF, ESI, professional tax and TDS are the employee’s share, deducted as set up by the employer. This payslip is not a statutory return or challan.</p>}
      <p className="mt-3 text-caption text-gray-500">Hours worked {(a.workedMinutes / 60).toFixed(1)} · overtime {(a.overtimeMinutes / 60).toFixed(1)} h · late {a.late ?? 0}.</p>
      <p className="mt-1 text-caption text-gray-500">This is a computer-generated payslip and does not require a signature.</p>
    </article>
  );
}
