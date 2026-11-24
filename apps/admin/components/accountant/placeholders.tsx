'use client';
/**
 * Placeholders for features later in this release. Each is its own small export with no props, so the
 * stage that builds it replaces just that component (same name) without touching the dashboard page.
 */
import { Badge, Card } from '../ui';

function ComingSoon({ title, children }: { title: string; children: string }) {
  return (
    <Card title={title} actions={<Badge tone="gray">Coming in this release</Badge>}>
      <p className="text-sm text-gray-600">{children}</p>
    </Card>
  );
}

/** PLACEHOLDER — replaced by the payroll approval requests list (the accountant asks, the owner approves). */
export function PayrollApprovalRequests() {
  return <ComingSoon title="Payroll approval requests">Payroll approval requests — coming in this release. You will send a month to the owner for approval and follow the answer here.</ComingSoon>;
}

/** Built: the advance and loan requests waiting for the accountant, and what is outstanding. */
export { AdvanceLoanRequests } from './loan-requests';
