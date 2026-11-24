'use client';
/** Straight to the month's files and payslips. */
import { ReceiptText, Users, Wallet } from 'lucide-react';
import { Card, LinkButton } from '../ui';
import { ExportMenu } from '../export-menu';
import { payrollFiles } from '../payroll-reports';

/** `blocked`: why the month's files cannot be downloaded yet (not approved), or null. */
export function QuickLinks({ month, blocked }: { month: string; blocked: string | null }) {
  const [salary, register] = payrollFiles(month, !blocked);
  const heading = month;
  return (
    <Card title="Quick links">
      <div className="grid gap-2">
        <ExportMenu className="w-full" label="Payroll register" heading={heading} reports={[register!]} blocked={blocked} />
        <ExportMenu className="w-full" label="Salary sheet" heading={heading} reports={[salary!]} blocked={blocked} />
        {blocked && <p className="text-xs text-gray-600">{blocked}</p>}
        <LinkButton className="w-full" href="/reports"><ReceiptText className="h-4 w-4" aria-hidden /> Payslips</LinkButton>
        <LinkButton className="w-full" href="/payroll"><Wallet className="h-4 w-4" aria-hidden /> Open payroll</LinkButton>
        <LinkButton className="w-full" href="/employees"><Users className="h-4 w-4" aria-hidden /> Employees’ pay details</LinkButton>
      </div>
    </Card>
  );
}
