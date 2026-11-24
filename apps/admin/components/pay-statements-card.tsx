'use client';
/**
 * One employee's statements for a financial year, in the employee drawer (owner and accountant): YTD pay,
 * PF and IT statements as PDF, with a link to the Payroll reports page for Excel / CSV.
 */
import { useState } from 'react';
import Link from 'next/link';
import { todayISO } from '@/lib/format';
import { fyLabel, fyOf, fyOptions } from '@/lib/financial-year';
import { itUrl, pfUrl, reportFileName, REPORTS, reportsHref, ytdUrl, type ReportKey } from '@/lib/payroll-reports';
import { Card, Field, Select } from './ui';
import { ReportFileButtons } from './report-file-buttons';

const ITEMS: Array<{ key: Extract<ReportKey, 'ytd' | 'pf' | 'it'>; url: typeof ytdUrl }> = [
  { key: 'ytd', url: ytdUrl },
  { key: 'pf', url: pfUrl },
  { key: 'it', url: itUrl },
];

export function PayStatementsCard({ employeeId, employeeName, employeeCode }: { employeeId: string; employeeName: string; employeeCode?: string | null }) {
  const current = fyOf(todayISO());
  const [fy, setFy] = useState(current);
  return (
    <Card title="Pay statements" description="From approved and paid months only.">
      <div className="space-y-3">
        <Field label="Financial year" hint={`Apr ${fy.slice(0, 4)} – Mar ${Number(fy.slice(0, 4)) + 1}`}>
          <Select value={fy} onChange={(e) => setFy(e.target.value)}>
            {fyOptions(current, 6).map((f) => <option key={f} value={f}>{fyLabel(f, true)}</option>)}
          </Select>
        </Field>
        <ul className="divide-y divide-gray-100">
          {ITEMS.map(({ key, url }) => (
            <li key={key} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <Link href={reportsHref(key, { fy, employeeId })} className="text-sm font-medium text-primary-700 hover:underline">
                {REPORTS[key].title}
              </Link>
              <ReportFileButtons what={`${REPORTS[key].title}, ${employeeName}, ${fyLabel(fy, true)}`} files={[{ kind: 'pdf', url: url(fy, employeeId, 'pdf'), name: `${reportFileName(key, fy, employeeCode)}.pdf` }]} />
            </li>
          ))}
        </ul>
        <p className="text-caption text-gray-500">Excel and CSV: open a statement’s name for the Payroll reports page.</p>
      </div>
    </Card>
  );
}
