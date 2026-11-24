'use client';
/** The payroll month in progress: its status and register totals (gross, deductions, net, employees). */
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { approvalNotYet, monthLabel, STATUS } from '@/lib/payroll';
import { Kpi, StatStrip, StatStripSkeleton } from '../charts';
import { Badge, Card, ErrorState } from '../ui';
import { inr } from '../pay-form';

export function MonthStatus({ month }: { month: string }) {
  const data = useQuery({ queryKey: ['payroll', month], queryFn: () => get<any>(`/payroll/${month}`) });
  const register = useQuery({ queryKey: ['payroll', month, 'register'], queryFn: () => get<any>(`/payroll/${month}/register`) });
  const run = data.data?.run;
  const t = register.data?.totals;
  const s = STATUS[(run?.status ?? 'DRAFT') as keyof typeof STATUS] ?? STATUS.DRAFT;
  const notYet = approvalNotYet(month, data.data?.approval);
  const unpaid = register.data?.withoutPaySetup?.length ?? 0;
  const statutory = t ? [t.deductions.pf ? `PF ${inr(t.deductions.pf)}` : '', t.deductions.esi ? `ESI ${inr(t.deductions.esi)}` : ''].filter(Boolean).join(' · ') : '';
  return (
    <Card
      title={`Payroll · ${monthLabel(month)}`}
      actions={<Badge tone={s.tone}>{s.label}</Badge>}
      description={
        run
          ? run.status === 'PAID'
            ? `Paid ${fmtDateTime(run.paid_at)}.`
            : `Approved ${fmtDateTime(run.approved_at)}${run.approved_by_name ? ` by ${run.approved_by_name}` : ''}. Payslips are frozen.`
          : `Draft: numbers follow attendance until the owner approves.${notYet ? ` ${notYet}` : ''}`
      }
    >
      {register.error ? (
        <ErrorState error={register.error} onRetry={() => register.refetch()} />
      ) : !t ? (
        <StatStripSkeleton label="Month totals" count={4} />
      ) : (
        <StatStrip label="Month totals" count={4}>
          <Kpi label="Gross" value={inr(t.earnings.gross)} />
          <Kpi label="Deductions" value={inr(t.deductions.total)} sub={statutory || undefined} />
          <Kpi label="Net pay" value={inr(t.netPay)} />
          <Kpi label="Employees" value={t.employees} tone={unpaid ? 'warn' : undefined} sub={unpaid ? `${unpaid} without a salary set` : 'all with a salary set'} href={unpaid ? '/payroll' : undefined} />
        </StatStrip>
      )}
    </Card>
  );
}
