import { FileSpreadsheet, FileText, FileDown } from 'lucide-react';
import type { Copy, Lang } from '@/lib/i18n';

// Illustrations built in HTML (not screenshots). The payslip is the worked example from the payroll tests
// (apps/api payroll-calc.test.ts): ₹20,000/month, 30-day month, 2 days loss of pay, 4 h overtime at 1.5×,
// ₹1,000 bonus, ₹2,000 advance, ₹500 TDS, PF/ESI/PT on with their defaults. Shown in whole rupees.

const inr = (n: number, _lang?: Lang) => '₹' + n.toLocaleString('en-IN');

export function PayslipCard({ s, lang }: { s: Copy['payroll']['slip']; lang: Lang }) {
  const earnings: [string, number][] = [
    [s.base, 18667],
    [s.overtime, 500],
    [s.bonus, 1000],
  ];
  const deductions: [string, number][] = [
    [s.pf, 1120],
    [s.esi, 151],
    [s.pt, 200],
    [s.tds, 500],
    [s.advance, 2000],
  ];
  const Row = ({ label, n, minus }: { label: string; n: number; minus?: boolean }) => (
    <div className="flex justify-between gap-4 py-1.5">
      <dt className="text-gray-600">{label}</dt>
      <dd className="tabular-nums text-navy-900">
        {minus ? '− ' : ''}
        {inr(n, lang)}
      </dd>
    </div>
  );
  return (
    <figure className="mx-auto w-full max-w-md">
      <div className="rounded-xl bg-white p-5 text-sm shadow-[0_24px_60px_-24px_rgb(4_33_47/0.35)] ring-1 ring-navy-900/10 sm:p-6">
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 pb-4">
          <div>
            <p className="text-base font-bold text-navy-900">{s.title}</p>
            <p className="text-xs text-gray-500">{s.period}</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md bg-navy-50 px-2 py-1 text-xs font-semibold text-navy-800">
            <FileDown className="h-3.5 w-3.5" aria-hidden /> PDF
          </span>
        </div>
        <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-gray-500">{s.earnings}</p>
        <dl className="mt-1">
          {earnings.map(([l, n]) => (
            <Row key={l} label={l} n={n} />
          ))}
          <div className="flex justify-between gap-4 border-t border-gray-100 py-1.5 font-semibold">
            <dt className="text-navy-900">{s.gross}</dt>
            <dd className="tabular-nums text-navy-900">{inr(20167, lang)}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-gray-500">{s.deductions}</p>
        <dl className="mt-1">
          {deductions.map(([l, n]) => (
            <Row key={l} label={l} n={n} minus />
          ))}
        </dl>
        <div className="mt-3 flex items-center justify-between rounded-lg bg-navy-800 px-4 py-3 text-white">
          <span className="font-semibold">{s.net}</span>
          <span className="text-xl font-bold tabular-nums">{inr(16196, lang)}</span>
        </div>
      </div>
      <figcaption className="mt-3 text-xs text-gray-500">{s.note}</figcaption>
    </figure>
  );
}

export function ReportCard({ c, example }: { c: Copy['reports']['card']; example: string }) {
  return (
    <figure className="mx-auto w-full max-w-md">
      <div className="overflow-hidden rounded-xl bg-white text-sm shadow-[0_24px_60px_-24px_rgb(4_33_47/0.35)] ring-1 ring-navy-900/10">
        <div className="border-b border-gray-100 p-4 sm:p-5">
          <p className="font-bold text-navy-900">{c.title}</p>
          <div className="mt-3 flex flex-wrap gap-1.5" aria-hidden>
            {c.tabs.map((t, i) => (
              <span key={t} className={`rounded-full px-2.5 py-1 text-xs font-medium ${i === 0 ? 'bg-navy-800 text-white' : 'bg-canvas text-gray-700'}`}>
                {t}
              </span>
            ))}
          </div>
        </div>
        <table className="w-full text-left">
          <thead className="bg-canvas text-xs text-gray-600">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium sm:px-5">
                {c.cols[0]}
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                {c.cols[1]}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium sm:px-5">
                {c.cols[2]}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {c.rows.map(([name, type, days, hours]) => (
              <tr key={name}>
                <td className="px-4 py-2.5 sm:px-5">
                  <span className="font-medium text-navy-900">{name}</span>
                  <span className={`ml-2 rounded px-1.5 py-0.5 text-[11px] font-medium ${type === c.tabs[2] ? 'bg-accent-50 text-accent-700' : 'bg-navy-50 text-navy-700'}`}>{type}</span>
                </td>
                <td className="px-2 py-2.5 text-right tabular-nums text-gray-700">{days}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-gray-700 sm:px-5">{hours}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 bg-canvas/60 px-4 py-3 sm:px-5" aria-hidden>
          <span className="mr-auto text-xs font-medium text-gray-600">{c.download}</span>
          {[
            ['PDF', FileText],
            ['Excel', FileSpreadsheet],
            ['CSV', FileDown],
          ].map(([label, Icon]) => {
            const I = Icon as typeof FileText;
            return (
              <span key={label as string} className="inline-flex items-center gap-1 rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-navy-800 ring-1 ring-gray-200">
                <I className="h-3.5 w-3.5" /> {label as string}
              </span>
            );
          })}
        </div>
      </div>
      <figcaption className="mt-3 text-xs text-gray-500">{example}</figcaption>
    </figure>
  );
}
