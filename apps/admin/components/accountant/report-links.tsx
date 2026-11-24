'use client';
/** Straight to each payroll report for the current financial year (app/(dash)/payroll/reports). */
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { fyLabel, fyOf } from '@/lib/financial-year';
import { prevMonth } from '@/lib/payroll';
import { REPORT_KEYS, REPORTS, reportsHref } from '@/lib/payroll-reports';
import { Card } from '../ui';

export function ReportLinks({ month }: { month: string }) {
  const fy = fyOf(month);
  return (
    <Card title="Reports" description={`${fyLabel(fy)} · approved and paid months`}>
      <ul className="-my-1 divide-y divide-gray-100">
        {REPORT_KEYS.map((k) => (
          <li key={k}>
            <Link
              href={reportsHref(k, k === 'payslips' ? { month: prevMonth(month) } : k === 'reimbursements' ? {} : { fy })}
              className="flex min-h-11 items-center justify-between gap-2 rounded-md px-1 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 hover:text-primary-700"
            >
              {REPORTS[k].title}
              <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
