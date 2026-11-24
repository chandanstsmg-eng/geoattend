/**
 * Payroll approval workflow (migration 037). Per company and month:
 *
 *   DRAFT ─request─▶ PENDING_APPROVAL ─approve─▶ APPROVED ─process─▶ PROCESSED ─paid─▶ PAID
 *                         │ reject                     ▲
 *                         ▼                            │ reopen (owner) from APPROVED / PROCESSED / PAID → DRAFT
 *                     REJECTED (behaves as DRAFT; reason kept; may be requested again)
 *
 * The state is derived, never stored: the current run (payroll_runs: approved / processed_at / paid) or, without one,
 * the latest request (payroll_approval_requests). A request keeps a snapshot of the totals and a fingerprint of the
 * calculation; approval refuses CHANGED_SINCE_REQUEST when today's calculation differs. A company without an active
 * accountant lets the owner approve without a request: the request is then recorded as made and approved by the owner.
 * Downloads of the salary list (salary sheet, register files) open from APPROVED on.
 */
import crypto from 'node:crypto';
import { DateTime } from 'luxon';
import { one, q, type Queryable } from '../../db/pool.js';
import { conflict } from '../../lib/errors.js';
import { currentRun, type MonthRow } from './payroll.service.js';

export const WORKFLOW_STATES = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'APPROVED', 'PROCESSED', 'PAID'] as const;
export type WorkflowState = (typeof WORKFLOW_STATES)[number];

const r2 = (n: number) => Math.round(n * 100) / 100;

/** JSON with object keys sorted, so equal data always gives equal text. */
function stable(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`;
}
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export interface Snapshot { employees: number; gross: number; deductions: number; net: number; reimbursements: number }
export interface SnapshotLine { employeeId: string; fullName: string; net: number; hash: string }

/**
 * Totals, per-employee lines and the fingerprint of a month's live calculation (rows with a pay setup, as approval
 * freezes them). The fingerprint covers what decides pay: pay setup, attendance totals, adjustments (with notes, which
 * print on payslips), the statutory settings and opt-outs, and the result. Names and departments are left out.
 */
export function payrollFingerprint(rows: MonthRow[]) {
  const paid = rows.filter((r) => r.result).sort((a, b) => (a.employee.id < b.employee.id ? -1 : 1));
  const lines: SnapshotLine[] = paid.map((r) => ({
    employeeId: r.employee.id,
    fullName: r.employee.fullName,
    net: r.result!.net,
    hash: sha256(stable({
      employeeId: r.employee.id,
      pay: r.pay,
      attendance: r.attendance,
      adjustments: r.adjustments.map((a: any) => ({ id: a.id, kind: a.kind, amount: Number(a.amount), source: a.source, note: a.note ?? null })),
      statutorySettings: r.statutorySettings,
      employeeStatutory: r.employeeStatutory,
      result: r.result,
    })),
  }));
  const sum = (pick: (r: MonthRow) => number) => r2(paid.reduce((n, r) => n + pick(r), 0));
  const snapshot: Snapshot = {
    employees: paid.length,
    gross: sum((r) => r.result!.gross),
    deductions: sum((r) => r.result!.deductions),
    net: sum((r) => r.result!.net),
    reimbursements: sum((r) => r.result!.reimbursement ?? 0),
  };
  return { snapshot, lines, fingerprint: sha256(lines.map((l) => `${l.employeeId}:${l.hash}`).join('\n')) };
}
export type Fingerprint = ReturnType<typeof payrollFingerprint>;

/** What changed between a request and now: totals before / after and the employees whose pay differs. */
export function changesSince(request: { snapshot: Snapshot; lines: SnapshotLine[] }, now: Fingerprint) {
  const before = new Map(request.lines.map((l) => [l.employeeId, l]));
  const after = new Map(now.lines.map((l) => [l.employeeId, l]));
  const employees: Array<{ employeeId: string; fullName: string; change: 'ADDED' | 'REMOVED' | 'CHANGED'; netBefore: number | null; netAfter: number | null }> = [];
  for (const [id, a] of after) {
    const b = before.get(id);
    if (!b) employees.push({ employeeId: id, fullName: a.fullName, change: 'ADDED', netBefore: null, netAfter: a.net });
    else if (b.hash !== a.hash) employees.push({ employeeId: id, fullName: a.fullName, change: 'CHANGED', netBefore: b.net, netAfter: a.net });
  }
  for (const [id, b] of before) if (!after.has(id)) employees.push({ employeeId: id, fullName: b.fullName, change: 'REMOVED', netBefore: b.net, netAfter: null });
  employees.sort((x, y) => x.fullName.localeCompare(y.fullName));
  return { totalsBefore: request.snapshot, totalsAfter: now.snapshot, employees };
}

/** Whether the company has an active accountant (then the owner approves only a request). */
export async function hasActiveAccountant(orgId: string, db?: Queryable) {
  return !!(await one(
    `SELECT 1 FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id WHERE u.org_id = $1 AND u.role = 'ADMIN' AND u.is_active AND ap.access = 'ACCOUNTANT' LIMIT 1`,
    [orgId],
    db,
  ));
}

const REQUEST_SELECT = `
  SELECT r.id, r.month, r.status, r.requested_at, r.note, r.snapshot, r.lines, r.fingerprint, r.direct, r.decided_at, r.decision_reason, r.run_id, r.replaced_by,
         r.requested_by, rb.full_name AS requested_by_name, rap.access AS requested_by_role, r.decided_by, db.full_name AS decided_by_name
  FROM payroll_approval_requests r
  JOIN users rb ON rb.id = r.requested_by LEFT JOIN administrator_profiles rap ON rap.user_id = r.requested_by
  LEFT JOIN users db ON db.id = r.decided_by`;

/** The month's request waiting for a decision, locked for the transaction `db`. */
export async function pendingRequest(orgId: string, month: string, db: Queryable) {
  return one(`SELECT * FROM payroll_approval_requests WHERE org_id = $1 AND month = $2 AND status = 'PENDING' FOR UPDATE`, [orgId, month], db);
}

const person = (id: string | null, name: string | null) => (id ? { id, fullName: name ?? '' } : null);

/**
 * The workflow of a month. `fingerprintNow`: today's calculation, to say whether a pending request is out of date
 * (`changedSinceRequest`; null when not given or nothing is pending).
 */
export async function monthWorkflow(orgId: string, month: string, db?: Queryable, fingerprintNow?: Fingerprint, accountantRequired?: boolean) {
  const run = await currentRun(orgId, month, db);
  const latest = await one(`${REQUEST_SELECT} WHERE r.org_id = $1 AND r.month = $2 ORDER BY (r.status = 'PENDING') DESC, r.requested_at DESC, r.id DESC LIMIT 1`, [orgId, month], db);
  const names = run
    ? await one(`SELECT (SELECT full_name FROM users WHERE id = $1) AS processed, (SELECT full_name FROM users WHERE id = $2) AS paid`, [run.processed_by ?? null, run.paid_by ?? null], db)
    : null;
  // A request belongs to this round unless it approved a run that was reopened since.
  const req = latest && (latest.status === 'PENDING' || latest.status === 'REJECTED' || (latest.status === 'APPROVED' && run && latest.run_id === run.id)) ? latest : null;
  let state: WorkflowState = 'DRAFT';
  if (run) state = run.status === 'PAID' ? 'PAID' : run.processed_at ? 'PROCESSED' : 'APPROVED';
  else if (req?.status === 'PENDING') state = 'PENDING_APPROVAL';
  else if (req?.status === 'REJECTED') state = 'REJECTED';
  const reopened = !run
    ? await one(
        `SELECT r.revision, r.superseded_at, r.supersede_reason, r.superseded_by, u.full_name FROM payroll_runs r LEFT JOIN users u ON u.id = r.superseded_by
         WHERE r.org_id = $1 AND r.month = $2 AND r.superseded_at IS NOT NULL ORDER BY r.revision DESC LIMIT 1`,
        [orgId, month],
        db,
      )
    : null;
  return {
    state,
    draft: !run,
    downloadsAllowed: !!run,
    accountantRequired: accountantRequired ?? (await hasActiveAccountant(orgId, db)),
    request: req
      ? {
          id: req.id as string,
          status: req.status as 'PENDING' | 'APPROVED' | 'REJECTED',
          by: { ...person(req.requested_by, req.requested_by_name)!, role: (req.requested_by_role ?? null) as string | null },
          at: req.requested_at,
          note: req.note as string | null,
          direct: req.direct as boolean,
          snapshot: req.snapshot as Snapshot,
          changedSinceRequest: req.status === 'PENDING' && fingerprintNow ? fingerprintNow.fingerprint !== req.fingerprint : null,
        }
      : null,
    decision: req && req.status !== 'PENDING' ? { status: req.status as 'APPROVED' | 'REJECTED', by: person(req.decided_by, req.decided_by_name), at: req.decided_at, reason: req.decision_reason as string | null } : null,
    processed: run?.processed_at ? { by: person(run.processed_by, names?.processed), at: run.processed_at } : null,
    paid: run?.paid_at ? { by: person(run.paid_by, names?.paid), at: run.paid_at } : null,
    // The last reopen, while the month is open again after one.
    reopened: reopened
      ? { revision: reopened.revision as number, by: person(reopened.superseded_by, reopened.full_name), at: reopened.superseded_at, reason: reopened.supersede_reason as string | null }
      : null,
  };
}
export type Workflow = Awaited<ReturnType<typeof monthWorkflow>>;

/** Refuses a download of the month's salary list until it is approved (APPROVED, PROCESSED or PAID). */
export async function assertMonthApproved(orgId: string, month: string) {
  const run = await currentRun(orgId, month);
  if (!run) {
    const pending = await one(`SELECT 1 FROM payroll_approval_requests WHERE org_id = $1 AND month = $2 AND status = 'PENDING'`, [orgId, month]);
    throw conflict('NOT_APPROVED', `The salary list for ${month} can be downloaded once the owner has approved the month. Until then the payroll page shows it as a draft.`, { state: pending ? 'PENDING_APPROVAL' : 'DRAFT' });
  }
}

/** The months before and including `month`, newest first. */
export function monthsUpTo(month: string, count: number) {
  const first = DateTime.fromISO(`${month}-01`, { zone: 'utc' });
  return Array.from({ length: count }, (_, i) => first.minus({ months: i }).toFormat('yyyy-MM'));
}

/**
 * Every step of a month, oldest first: requests and their outcome, approvals, processing, payment and reopenings.
 * Runs approved before the workflow existed appear with their approval only (processed at approval: migration 037).
 */
export async function historySteps(orgId: string, month: string) {
  const requests = await q(`${REQUEST_SELECT} WHERE r.org_id = $1 AND r.month = $2 ORDER BY r.requested_at, r.id`, [orgId, month]);
  const runs = await q(
    `SELECT r.id, r.revision, r.status, r.total_net::float AS total_net, r.employees, r.approved_at, r.approved_by, a.full_name AS approved_by_name,
            r.processed_at, r.processed_by, pr.full_name AS processed_by_name, r.paid_at, r.paid_by, pa.full_name AS paid_by_name,
            r.superseded_at, r.superseded_by, s.full_name AS superseded_by_name, r.supersede_reason
     FROM payroll_runs r LEFT JOIN users a ON a.id = r.approved_by LEFT JOIN users pr ON pr.id = r.processed_by LEFT JOIN users pa ON pa.id = r.paid_by LEFT JOIN users s ON s.id = r.superseded_by
     WHERE r.org_id = $1 AND r.month = $2 ORDER BY r.revision`,
    [orgId, month],
  );
  type Step = { action: string; at: string; by: { id: string; fullName: string } | null; requestId?: string; runId?: string; revision?: number; note?: string | null; reason?: string | null; snapshot?: Snapshot; direct?: boolean; totalNet?: number; employees?: number; order: number };
  const steps: Step[] = [];
  const approvedByRequest = new Set<string>();
  const revisionOf = new Map(runs.map((r) => [r.id, r.revision as number]));
  for (const r of requests) {
    if (!r.direct) steps.push({ action: 'REQUESTED', at: r.requested_at, by: person(r.requested_by, r.requested_by_name), requestId: r.id, note: r.note, snapshot: r.snapshot, order: 0 });
    if (r.status === 'APPROVED') {
      approvedByRequest.add(r.run_id);
      steps.push({ action: 'APPROVED', at: r.decided_at, by: person(r.decided_by, r.decided_by_name), requestId: r.id, runId: r.run_id, revision: revisionOf.get(r.run_id), direct: r.direct, snapshot: r.snapshot, order: 1 });
    } else if (r.status === 'REJECTED') steps.push({ action: 'REJECTED', at: r.decided_at, by: person(r.decided_by, r.decided_by_name), requestId: r.id, reason: r.decision_reason, order: 1 });
    else if (r.status === 'REPLACED') steps.push({ action: 'REQUEST_REPLACED', at: r.decided_at, by: person(r.decided_by, r.decided_by_name), requestId: r.id, reason: 'The calculation changed and the month was sent for approval again.', order: -1 });
  }
  for (const r of runs) {
    if (!approvedByRequest.has(r.id)) steps.push({ action: 'APPROVED', at: r.approved_at, by: person(r.approved_by, r.approved_by_name), runId: r.id, revision: r.revision, totalNet: r.total_net, employees: r.employees, order: 1 });
    else {
      const s = steps.find((x) => x.action === 'APPROVED' && x.runId === r.id)!;
      Object.assign(s, { totalNet: r.total_net, employees: r.employees });
    }
    if (r.processed_at) steps.push({ action: 'PROCESSED', at: r.processed_at, by: person(r.processed_by, r.processed_by_name), runId: r.id, revision: r.revision, order: 2 });
    if (r.paid_at) steps.push({ action: 'PAID', at: r.paid_at, by: person(r.paid_by, r.paid_by_name), runId: r.id, revision: r.revision, order: 3 });
    if (r.superseded_at) steps.push({ action: 'REOPENED', at: r.superseded_at, by: person(r.superseded_by, r.superseded_by_name), runId: r.id, revision: r.revision, reason: r.supersede_reason, order: 4 });
  }
  steps.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || a.order - b.order);
  return steps.map(({ order: _o, ...s }) => s);
}
