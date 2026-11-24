'use client';
/**
 * Advances & loans. "Waiting for me": requests at the signer's step of the approval chain (supervisor →
 * manager → accountant). "All": everything in their scope, filtered by status, type and employee. A row
 * opens the request drawer (?id= opens one directly, e.g. from a notification or the accountant dashboard).
 */
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { get, qs } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { useMe } from '@/lib/me';
import { rupees, STATUS_LABEL, STATUS_TONE, statusText, TYPE_LABEL, type Loan, type LoanStatus } from '@/lib/loans';
import { useEmployees } from '@/components/filters';
import { Badge, Button, Card, EmptyState, PageHeader, Pagination, QueryState, rowKeys, rowLink, Select, Table, Tabs, Td, Th, Toolbar } from '@/components/ui';
import { LoanDrawer } from '@/components/loans/loan-drawer';
import { NewLoanModal } from '@/components/loans/new-loan';

type View = 'mine' | 'all';
const LIMIT = 50;
const STATUSES: LoanStatus[] = ['PENDING', 'ACTIVE', 'CLOSED', 'REJECTED', 'WITHDRAWN', 'CANCELLED'];

export default function LoansPage() {
  const { me, query, role } = useMe();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [view, setView] = useState<View>('mine');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [offset, setOffset] = useState(0);
  const [creating, setCreating] = useState(false);
  const openId = params.get('id');
  const open = (id: string | null) => router.replace(id ? `${path}?id=${id}` : path, { scroll: false });
  const enabled = !!me?.features?.payroll;
  const employees = useEmployees();

  const filters = view === 'mine' ? { atMyStep: true } : { status, type, employeeId };
  const list = useQuery({ queryKey: ['loans', 'list', view, filters, offset], queryFn: () => get<{ items: Loan[]; total: number }>(`/loans${qs({ ...filters, limit: LIMIT, offset })}`), enabled });
  const waiting = useQuery({ queryKey: ['loans', 'list', 'mine', { atMyStep: true }, 0], queryFn: () => get<{ items: Loan[]; total: number }>(`/loans${qs({ atMyStep: true, limit: LIMIT, offset: 0 })}`), enabled });
  useEffect(() => setOffset(0), [view, status, type, employeeId]);

  if (query.isPending) return null;
  if (!enabled) {
    return (
      <>
        <PageHeader title="Advances & loans" />
        <EmptyState title="Payroll is not part of this release">Advances and loans are recovered through payroll, so they appear when payroll is switched on for the company.</EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Advances & loans"
        description={
          role === 'ACCOUNTANT' || role === 'OWNER'
            ? 'Requests pass the employee’s supervisor and the site manager before your final approval, where you set the interest and the first deduction month. Instalments are deducted on payslips.'
            : 'Employees request advances and loans in the app. Approve or reject the ones at your step; the accountant gives the final approval.'
        }
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden /> New request
          </Button>
        }
      />
      <Card padded={false}>
        <div className="px-4 pt-3">
          <Tabs
            label="Requests"
            value={view}
            onChange={setView}
            tabs={[
              { value: 'mine', label: 'Waiting for me', count: waiting.data?.total, alert: true },
              { value: 'all', label: 'All' },
            ]}
          />
        </div>
        {view === 'all' && (
          <Toolbar className="px-4 pb-3">
            <Select aria-label="Status" className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any status</option>
              {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </Select>
            <Select aria-label="Type" className="w-auto" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">Advances and loans</option>
              <option value="ADVANCE">{TYPE_LABEL.ADVANCE}</option>
              <option value="LOAN">{TYPE_LABEL.LOAN}</option>
            </Select>
            <Select aria-label="Employee" className="w-auto min-w-44" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">All employees</option>
              {employees.data?.map((e) => <option key={e.id} value={e.id}>{e.full_name} ({e.employee_code})</option>)}
            </Select>
          </Toolbar>
        )}
        <QueryState
          query={list}
          isEmpty={(d) => d.items.length === 0}
          empty={<EmptyState title={view === 'mine' ? 'Nothing waiting for you' : 'No requests match'}>{view === 'mine' ? 'Requests at your step of the approval chain appear here.' : 'Employees request advances and loans from the TimeSync app.'}</EmptyState>}
        >
          {(d) => (
            <>
              <Table>
                <thead>
                  <tr>
                    <Th>Employee</Th>
                    <Th>Type</Th>
                    <Th className="text-right">Amount</Th>
                    <Th>Repayment</Th>
                    <Th>Status</Th>
                    <Th>Requested</Th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((l) => (
                    <tr key={l.id} tabIndex={0} className={rowLink} onClick={() => open(l.id)} onKeyDown={rowKeys(() => open(l.id))} aria-label={`${l.employee.fullName}, ${TYPE_LABEL[l.type]} ${rupees(l.amount)}, ${statusText(l)}. Open`}>
                      <Td>
                        <div className="font-medium text-gray-900">{l.employee.fullName}</div>
                        <div className="text-xs text-gray-500">{l.employee.employeeCode}{l.employee.workplaceName ? ` · ${l.employee.workplaceName}` : ''}</div>
                      </Td>
                      <Td>{TYPE_LABEL[l.type]}</Td>
                      <Td className="text-right tabular">
                        {rupees(l.amount)}
                        {l.amount !== l.requestedAmount && <div className="text-xs text-gray-500">asked {rupees(l.requestedAmount)}</div>}
                      </Td>
                      <Td className="tabular">
                        {l.instalments} × {l.emi != null ? rupees(l.emi) : '…'}
                        {l.status === 'ACTIVE' && l.outstanding !== undefined && <div className="text-xs text-gray-500">{rupees(l.outstanding)} outstanding</div>}
                      </Td>
                      <Td>
                        <Badge dot tone={STATUS_TONE[l.status]}>{statusText(l)}</Badge>
                        {l.canAct && <div className="mt-1 text-xs font-medium text-amber-800">Your step</div>}
                      </Td>
                      <Td className="whitespace-nowrap">{fmtDate(l.createdAt)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <div className="px-4 py-3">
                <Pagination offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} noun="request" />
              </div>
            </>
          )}
        </QueryState>
      </Card>
      <LoanDrawer loanId={openId} onClose={() => open(null)} />
      <NewLoanModal open={creating} onClose={() => setCreating(false)} onCreated={(id) => open(id)} />
    </>
  );
}
