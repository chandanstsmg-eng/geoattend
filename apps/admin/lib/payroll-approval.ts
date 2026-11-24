/**
 * The payroll approval workflow of a month (API-CONTRACT-APPR.md): its state, the steps to show, and
 * which buttons a person may use. Pure (no React, no requests), so payroll-approval.test.ts checks it.
 *
 * DRAFT → PENDING_APPROVAL → APPROVED (or REJECTED, which behaves as a draft) → PROCESSED → PAID.
 */

export type WorkflowState = 'DRAFT' | 'PENDING_APPROVAL' | 'REJECTED' | 'APPROVED' | 'PROCESSED' | 'PAID';
export type Person = { id: string; fullName: string; role?: string | null } | null;

export interface Snapshot { employees: number; gross: number; deductions: number; net: number; reimbursements: number }

export interface Workflow {
  state: WorkflowState;
  draft: boolean;
  downloadsAllowed: boolean;
  accountantRequired: boolean;
  request: null | {
    id: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REPLACED';
    by: Person;
    at: string;
    note: string | null;
    direct?: boolean;
    snapshot: Snapshot | null;
    changedSinceRequest?: boolean | null;
  };
  decision: null | { status: 'APPROVED' | 'REJECTED'; by: Person; at: string; reason: string | null };
  processed: null | { by: Person; at: string };
  paid: null | { by: Person; at: string };
  /** The last reopen, while the month is open again after one. */
  reopened?: null | { revision: number; by: Person; at: string; reason: string | null };
}

const STATES: readonly WorkflowState[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'APPROVED', 'PROCESSED', 'PAID'];

/**
 * The month's workflow from GET /payroll/:month. A server without the workflow (older API) is read from
 * its run as before: no run is a draft, an approved run is approved (and its files allowed), a paid run is paid.
 */
export function workflowOf(data: any): Workflow {
  const w = data?.workflow;
  if (w && STATES.includes(w.state)) {
    return {
      state: w.state,
      draft: w.draft ?? isDraft(w.state),
      downloadsAllowed: w.downloadsAllowed ?? !isDraft(w.state),
      accountantRequired: !!w.accountantRequired,
      request: w.request ?? null,
      decision: w.decision ?? null,
      processed: w.processed ?? null,
      paid: w.paid ?? null,
      reopened: w.reopened ?? null,
    };
  }
  const run = data?.run;
  const state: WorkflowState = !run ? 'DRAFT' : run.status === 'PAID' ? 'PAID' : 'APPROVED';
  return {
    state,
    draft: !run,
    downloadsAllowed: !!run,
    accountantRequired: false,
    request: null,
    decision: run ? { status: 'APPROVED', by: run.approved_by_name ? { id: '', fullName: run.approved_by_name } : null, at: run.approved_at, reason: null } : null,
    processed: null,
    paid: run?.status === 'PAID' ? { by: null, at: run.paid_at } : null,
  };
}

/** DRAFT, PENDING_APPROVAL and REJECTED: the numbers are live, not approved. */
export const isDraft = (s: WorkflowState) => s === 'DRAFT' || s === 'PENDING_APPROVAL' || s === 'REJECTED';

export const STATE_LABEL: Record<WorkflowState, string> = {
  DRAFT: 'Draft – not approved',
  PENDING_APPROVAL: 'Waiting for the owner',
  REJECTED: 'Sent back – draft',
  APPROVED: 'Approved',
  PROCESSED: 'Processed',
  PAID: 'Paid',
};
export const STATE_TONE: Record<WorkflowState, 'gray' | 'amber' | 'red' | 'navy' | 'blue' | 'green'> = {
  DRAFT: 'gray',
  PENDING_APPROVAL: 'amber',
  REJECTED: 'red',
  APPROVED: 'navy',
  PROCESSED: 'blue',
  PAID: 'green',
};
/** A state as the API sent it; an unknown one (a newer server) shows as sent. */
export const stateLabel = (s: string) => STATE_LABEL[s as WorkflowState] ?? s;
export const stateTone = (s: string) => STATE_TONE[s as WorkflowState] ?? 'gray';

export type StepStatus = 'done' | 'current' | 'upcoming' | 'rejected';
export interface Step {
  key: 'draft' | 'sent' | 'approved' | 'processed' | 'paid';
  label: string;
  status: StepStatus;
  by?: string | null;
  at?: string | null;
  /** The request note, or the rejection reason. */
  note?: string | null;
  /** A short extra line, e.g. "Approved directly (no accountant)". */
  detail?: string | null;
}

const RANK: Record<WorkflowState, number> = { DRAFT: 0, REJECTED: 0, PENDING_APPROVAL: 1, APPROVED: 2, PROCESSED: 3, PAID: 4 };

/** The five steps of the stepper: Draft → Sent for approval → Approved → Processed → Paid. */
export function workflowSteps(w: Workflow): Step[] {
  const r = RANK[w.state];
  const at = (i: number): StepStatus => (r > i ? 'done' : r === i ? 'current' : 'upcoming');
  const req = w.request;
  const direct = !!req?.direct;
  const rejected = w.state === 'REJECTED' && w.decision?.status === 'REJECTED';

  const sent: Step = { key: 'sent', label: 'Sent for approval', status: at(1) };
  if (rejected) {
    Object.assign(sent, { status: 'rejected', label: 'Sent back by the owner', by: w.decision!.by?.fullName ?? null, at: w.decision!.at, note: w.decision!.reason, detail: req ? `Asked by ${req.by?.fullName ?? 'someone'}` : null });
  } else if (req && req.status !== 'REPLACED' && r >= 1) {
    Object.assign(sent, { by: req.by?.fullName ?? null, at: req.at, note: req.note, detail: direct ? 'Approved directly by the owner (no accountant)' : null });
    if (direct) sent.label = 'Approved without a request';
  }

  const decision = w.decision?.status === 'APPROVED' ? w.decision : null;
  return [
    { key: 'draft', label: 'Draft', status: r === 0 ? 'current' : 'done', detail: r === 0 ? 'Numbers follow attendance' : null },
    sent,
    { key: 'approved', label: 'Approved', status: at(2), by: r >= 2 ? (decision?.by?.fullName ?? null) : null, at: r >= 2 ? (decision?.at ?? null) : null },
    { key: 'processed', label: 'Processed', status: at(3), by: w.processed?.by?.fullName ?? null, at: w.processed?.at ?? null, detail: r >= 3 ? 'Payslips published to employees' : null },
    { key: 'paid', label: 'Paid', status: r >= 4 ? 'done' : 'upcoming', by: w.paid?.by?.fullName ?? null, at: w.paid?.at ?? null },
  ];
}

export interface PayPermissions { requestApproval: boolean; process: boolean; approvePayroll: boolean; markPayrollPaid: boolean }

/** Permissions from /auth/me (requestPayrollApproval, processPayroll, approvePayroll, markPayrollPaid); missing flags fall back to editPayroll, then owner-only. */
export function payPermissions(p: any, isOwner: boolean): PayPermissions {
  const edit = p?.editPayroll ?? p?.viewPayroll ?? isOwner;
  return {
    requestApproval: p?.requestPayrollApproval ?? edit,
    process: p?.processPayroll ?? edit,
    approvePayroll: p?.approvePayroll ?? isOwner,
    markPayrollPaid: p?.markPayrollPaid ?? isOwner,
  };
}

export interface Actions {
  /** Accountant (or owner): send the month for approval with a note. */
  send: boolean;
  /** Owner: approve (a pending request, or directly when the company has no accountant). */
  approve: boolean;
  /** Approving now would be direct (no request): the company has no accountant. */
  approveDirect: boolean;
  reject: boolean;
  process: boolean;
  markPaid: boolean;
  reopen: boolean;
}

export function workflowActions(w: Workflow, p: PayPermissions): Actions {
  const open = w.state === 'DRAFT' || w.state === 'REJECTED';
  const pending = w.state === 'PENDING_APPROVAL';
  const approveDirect = p.approvePayroll && open && !w.accountantRequired;
  // A pending request whose figures changed may be sent again: the new request replaces it (API: request-approval).
  const stale = pending && !!w.request?.changedSinceRequest;
  return {
    send: p.requestApproval && (open || stale),
    approve: p.approvePayroll && (pending || approveDirect),
    approveDirect,
    reject: p.approvePayroll && pending,
    process: p.process && w.state === 'APPROVED',
    markPaid: p.markPayrollPaid && w.state === 'PROCESSED',
    reopen: p.approvePayroll && (w.state === 'APPROVED' || w.state === 'PROCESSED' || w.state === 'PAID'),
  };
}

/** Why the salary list files cannot be downloaded yet, or null when they can. */
export function downloadsBlocked(w: Workflow): string | null {
  if (w.downloadsAllowed) return null;
  return w.state === 'PENDING_APPROVAL' ? 'Available after the owner approves this month (waiting for the owner).' : 'Available after the owner approves this month.';
}

/** One line of the totals sent, before and after, for the "figures changed" warning. */
export interface Change { label: string; before: number; after: number }

/** The snapshot of the request against the current totals of the register: the lines that differ. */
export function snapshotChanges(snap: Snapshot | null | undefined, totals: any): Change[] {
  if (!snap || !totals) return [];
  const now: Snapshot = {
    employees: Number(totals.employees ?? 0),
    gross: Number(totals.earnings?.gross ?? 0),
    deductions: Number(totals.deductions?.total ?? 0),
    net: Number(totals.netPay ?? 0),
    reimbursements: Number(totals.reimbursement ?? 0),
  };
  const labels: Array<[keyof Snapshot, string]> = [['employees', 'Employees'], ['gross', 'Gross'], ['deductions', 'Deductions'], ['reimbursements', 'Reimbursements'], ['net', 'Net pay']];
  return labels.filter(([k]) => Math.abs(Number(snap[k] ?? 0) - now[k]) >= 0.005).map(([k, label]) => ({ label, before: Number(snap[k] ?? 0), after: now[k] }));
}

/** The totals sent with a request, from the register totals (what the request will freeze for the owner). */
export const totalsSnapshot = (totals: any): Snapshot | null =>
  totals ? { employees: Number(totals.employees ?? 0), gross: Number(totals.earnings?.gross ?? 0), deductions: Number(totals.deductions?.total ?? 0), net: Number(totals.netPay ?? 0), reimbursements: Number(totals.reimbursement ?? 0) } : null;

// ── history (GET /payroll/:month/history?view=steps) ──

export interface HistoryStep {
  action: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'REQUEST_REPLACED' | 'PROCESSED' | 'PAID' | 'REOPENED' | string;
  at: string;
  by: Person;
  revision?: number;
  note?: string | null;
  reason?: string | null;
  snapshot?: Snapshot;
  direct?: boolean;
  totalNet?: number;
  employees?: number;
}

const ACTION_TEXT: Record<string, string> = {
  REQUESTED: 'Sent for approval',
  APPROVED: 'Approved',
  REJECTED: 'Sent back',
  REQUEST_REPLACED: 'Request replaced',
  PROCESSED: 'Processed: payslips published',
  PAID: 'Marked as paid',
  REOPENED: 'Reopened',
};

/** The title of a history step ("Approved directly", "Sent back"…); unknown actions show as sent. */
export function historyTitle(s: HistoryStep): string {
  if (s.action === 'APPROVED' && s.direct) return 'Approved directly (no accountant)';
  return ACTION_TEXT[s.action] ?? s.action;
}

export const historyTone = (a: string): 'gray' | 'amber' | 'red' | 'navy' | 'blue' | 'green' =>
  a === 'REJECTED' || a === 'REOPENED' ? 'red' : a === 'REQUESTED' ? 'amber' : a === 'APPROVED' ? 'navy' : a === 'PROCESSED' ? 'blue' : a === 'PAID' ? 'green' : 'gray';
