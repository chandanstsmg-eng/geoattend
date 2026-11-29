'use client';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import { asRole, canSeePay, type AdminRole } from './roles';

export interface Me {
  user: { id: string; fullName: string; email: string; isDemo: boolean; mustChangePassword?: boolean };
  organization: { id: string; name: string } | null;
  access: { role: AdminRole; sites: string[] | null; awayUntil: string | null } | null;
  /** What the signer may do (API-CONTRACT-CORE.md § 1); older servers send publishAnnouncements only. */
  permissions: {
    publishAnnouncements: boolean;
    attendance?: boolean;
    viewPayroll?: boolean;
    editPayroll?: boolean;
    /** Send a month for approval (owner, accountant). */
    requestPayrollApproval?: boolean;
    /** Approve or reject a month, and reopen it (owner). */
    approvePayroll?: boolean;
    /** Publish an approved month's payslips to employees (owner, accountant). */
    processPayroll?: boolean;
    markPayrollPaid?: boolean;
    viewPayIdentity?: boolean;
    editPayIdentity?: boolean;
    revealBankAccount?: boolean;
    employeesReadOnly?: boolean;
    /** Owner: team, settings, workplaces, imports. */
    manageCompany?: boolean;
  } | null;
  demoMode: boolean;
  /** The generated sample company (a *_demo database): show the sample-data banner and chip. */
  sampleData?: boolean;
  /** Optional modules switched on for this company's plan (payroll also needs the server switch). */
  features?: { payroll: boolean; announcements?: boolean; tasks?: boolean; overtime?: boolean };
  /** The company's edition and subscription; limits and usage are sent to owners only. */
  plan?: Plan;
}

export type SubscriptionState = 'ACTIVE' | 'TRIAL' | 'EXPIRING' | 'GRACE' | 'EXPIRED';
export interface Plan {
  edition: { code: string; name: string };
  subscription: {
    status: 'TRIAL' | 'ACTIVE' | 'CANCELLED';
    startsOn: string | null;
    endsOn: string | null;
    state: SubscriptionState;
    daysLeft: number | null;
    readOnly: boolean;
    /** Payment standing (billing-core, API-CONTRACT-CORE.md); absent on servers without billing. */
    billing?: { paymentPending: boolean; amountDuePaise: number; nextDueOn: string | null; pastDueSince: string | null; readOnly: boolean };
  };
  limits?: { employees: number | null; supervisors: number | null };
  usage?: { employees: number; supervisors: number; owners: number };
}

/**
 * The signer's role. No access block (older sessions) reads as owner, as before; an unknown role reads as
 * the narrowest one. Managers and accountants are never "owner": isOwner used to mean "not a supervisor".
 */
export const meRole = (me: Me | undefined): AdminRole => (me && !me.access ? 'OWNER' : asRole(me?.access?.role));

/** The signed-in administrator (shared cache with the dashboard layout). */
export function useMe() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/auth/me'), retry: false, staleTime: 5 * 60_000 });
  const role = meRole(me.data);
  return { me: me.data, role, isOwner: !!me.data && role === 'OWNER', isAccountant: role === 'ACCOUNTANT', canSeePay: !!me.data && canSeePay(role), query: me };
}
