/**
 * Salary advances and loans: who acts at each step of the approval chain, where a loan stands, what payroll
 * collects each month, and the shapes the API returns (docs/LOANS.md).
 *
 * Chain: SUPERVISOR (the employee's own supervisor) → MANAGER (a manager of the employee's workplace) → ACCOUNTANT →
 * done; a level with nobody to act is skipped, and with no accountant the last step is the OWNER's. Owners may act at
 * any step.
 *
 * A loan's state is never stored: it is worked out from its terms and its live repayments (loan_repayments), so voiding
 * a payroll month's repayments (reopening the month) restores the loan, as long as nothing collected it since: reopening
 * is refused when a later month collected or closed it, or it was closed by hand (assertReopenKeepsLoans).
 */
import { one, q, type Queryable } from '../../db/pool.js';
import type { AdminAccess, AuthUser } from '../../lib/auth.js';
import { conflict } from '../../lib/errors.js';
import { employeeSite } from '../../lib/tenancy.js';
import type { LoanDue, LoanLine } from '../payroll/calc.js';
import { addMonths, nextInstalment, project, sumRupees, type LoanState, type LoanTerms, type ScheduleRow } from './schedule.js';

export type LoanType = 'ADVANCE' | 'LOAN';
export type Stage = 'SUPERVISOR' | 'MANAGER' | 'ACCOUNTANT' | 'OWNER';
export const CHAIN: readonly Stage[] = ['SUPERVISOR', 'MANAGER', 'ACCOUNTANT'];
export const MAX_INSTALMENTS: Record<LoanType, number> = { ADVANCE: 3, LOAN: 60 };
/** The steps after which a request is final: the accountant's, or the owner's when there is no accountant. */
export const isFinalStage = (s: Stage) => s === 'ACCOUNTANT' || s === 'OWNER';

const num = (v: unknown) => (v == null ? null : Number(v));

// ── the chain ──

/** Administrators who may act on an employee's request at `stage` (owners excepted: they may act at any step). */
export async function approversAt(stage: Stage, employeeId: string, orgId: string, db?: Queryable): Promise<string[]> {
  const site = `${employeeSite('$1::uuid')}`;
  const sql: Record<Stage, string> = {
    SUPERVISOR: `SELECT u.id FROM employee_profiles ep JOIN users u ON u.id = ep.supervisor_id JOIN administrator_profiles ap ON ap.user_id = u.id
                 WHERE ep.user_id = $1 AND u.org_id = $2 AND u.is_active AND ap.access = 'SUPERVISOR' AND ${site} = ANY(ap.site_ids)`,
    MANAGER: `SELECT u.id FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id
              WHERE u.org_id = $2 AND u.is_active AND u.role = 'ADMIN' AND ap.access = 'MANAGER' AND ${site} = ANY(ap.site_ids) AND $1::uuid IS NOT NULL`,
    ACCOUNTANT: `SELECT u.id FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id
                 WHERE u.org_id = $2 AND u.is_active AND u.role = 'ADMIN' AND ap.access = 'ACCOUNTANT' AND $1::uuid IS NOT NULL`,
    OWNER: `SELECT u.id FROM users u JOIN administrator_profiles ap ON ap.user_id = u.id
            WHERE u.org_id = $2 AND u.is_active AND u.role = 'ADMIN' AND ap.access = 'OWNER' AND $1::uuid IS NOT NULL`,
  };
  return (await q(`${sql[stage]} ORDER BY u.id`, [employeeId, orgId], db)).map((r) => r.id as string);
}

/** The first step from `from` on at which someone can act, and the levels skipped on the way (nobody there). */
export async function resolveStage(from: Stage, employeeId: string, orgId: string, db?: Queryable): Promise<{ stage: Stage; skipped: Stage[] }> {
  if (from === 'OWNER') return { stage: 'OWNER', skipped: [] };
  const skipped: Stage[] = [];
  for (const s of CHAIN.slice(Math.max(0, CHAIN.indexOf(from)))) {
    if ((await approversAt(s, employeeId, orgId, db)).length) return { stage: s, skipped };
    skipped.push(s);
  }
  return { stage: 'OWNER', skipped };
}

/** The step after `stage` (the accountant's is the last). */
export const stageAfter = (stage: Stage): Stage => (stage === 'SUPERVISOR' ? 'MANAGER' : 'ACCOUNTANT');

/**
 * Where a request raised by an administrator starts: above the raiser's own level. Nobody approves a request they
 * raised, so an accountant's request goes to the owner for the final approval (the accountant's step is skipped).
 */
export const startFor = (access: AdminAccess | undefined): Stage =>
  access === 'SUPERVISOR' ? 'MANAGER' : access === 'ACCOUNTANT' ? 'OWNER' : access ? 'ACCOUNTANT' : 'SUPERVISOR';

/**
 * Separation of duties: whoever raised a request never approves it, and nobody approves two steps of one request.
 * Owners, the top authority, are exempt (an owner approving a request they raised is recorded as such).
 */
export const SELF_APPROVAL = {
  raised: 'You raised this request, so someone else approves it.',
  approvedEarlier: 'You approved an earlier step of this request, so someone else approves this one.',
};
export const raisedBy = (user: Pick<AuthUser, 'id' | 'access'>, l: { requested_by: string }) => user.access !== 'OWNER' && l.requested_by === user.id;

/** A loan row with what deciding who may act needs: the employee's workplace and supervisor. */
export const LOAN_FROM = `loans l JOIN users e ON e.id = l.employee_id JOIN employee_profiles ep ON ep.user_id = l.employee_id`;
export const LOAN_SITE = employeeSite('l.employee_id');

/** Whether this administrator may approve or reject the request now (never one they raised, owners excepted). */
export function canAct(user: Pick<AuthUser, 'id' | 'access' | 'sites'>, l: { status: string; stage: Stage | null; site_id: string | null; supervisor_id: string | null; requested_by?: string }) {
  if (l.status !== 'PENDING' || !l.stage) return false;
  if (user.access === 'OWNER') return true;
  if (l.requested_by === user.id) return false;
  const atSite = !!l.site_id && !!user.sites?.includes(l.site_id);
  if (l.stage === 'SUPERVISOR') return user.access === 'SUPERVISOR' && l.supervisor_id === user.id && atSite;
  if (l.stage === 'MANAGER') return user.access === 'MANAGER' && atSite;
  if (l.stage === 'ACCOUNTANT') return user.access === 'ACCOUNTANT';
  return false;
}

/**
 * SQL: the loans an administrator may see (with `l`, `ep` from LOAN_FROM). $me = their id, $access = their role,
 * $sites = their sites (null for owners and accountants). Every stage is visible within the caller's scope: owners and
 * accountants the whole company, managers everyone at their sites, supervisors their own team at their sites. Acting
 * is decided apart (canAct: each at their own step; owners at any). `atMyStep`: only those the caller can act on now
 * (not the ones they raised).
 */
export function visibleLoansSql(me: string, access: string, sites: string, atMyStep: boolean) {
  const atStep = `(l.status = 'PENDING' AND (
      ${access}::text = 'OWNER'
      OR (l.requested_by <> ${me}::uuid AND (
        (${access}::text = 'ACCOUNTANT' AND l.stage = 'ACCOUNTANT')
        OR (${access}::text = 'MANAGER' AND l.stage = 'MANAGER')
        OR (${access}::text = 'SUPERVISOR' AND l.stage = 'SUPERVISOR' AND ep.supervisor_id = ${me}::uuid)))))`;
  const inSites = `(${sites}::uuid[] IS NULL OR ${LOAN_SITE} = ANY(${sites}::uuid[]))`;
  const team = `(${access}::text <> 'SUPERVISOR' OR ep.supervisor_id = ${me}::uuid)`;
  return `${inSites} AND ${team}${atMyStep ? ` AND ${atStep}` : ''}`;
}

// ── where a loan stands ──

export interface LoanRow {
  id: string;
  org_id: string;
  employee_id: string;
  type: LoanType;
  status: string;
  stage: Stage | null;
  amount: number;
  instalments: number;
  annual_rate: number;
  emi: number | null;
  first_deduction_month: string | null;
  written_off: number;
  requested_by: string;
  [k: string]: any;
}

export const LOAN_COLUMNS = `l.*, l.amount::float AS amount, l.requested_amount::float AS requested_amount, l.annual_rate::float AS annual_rate, l.emi::float AS emi,
  l.written_off::float AS written_off, to_char(l.disbursed_on, 'YYYY-MM-DD') AS disbursed_on`;

const termsOf = (l: LoanRow): LoanTerms => ({ amount: l.amount, annualRate: l.annual_rate, instalments: l.instalments, emi: l.emi ?? 0 });

interface RepaymentRow {
  id: string;
  source: 'PAYROLL' | 'MANUAL';
  month: string | null;
  paid_on: string | null;
  instalment_no: number | null;
  due: number;
  amount: number;
  principal: number;
  interest: number;
  interest_capitalized: number;
  deferred: number;
  note: string | null;
  created_at: string;
}

/** Live repayments. `processedOnly`: payroll ones only from processed months (the employee's view, as their payslips). */
const repaymentsOf = (loanIds: string[], db?: Queryable, exceptMonth: string | null = null, processedOnly = false) =>
  q<RepaymentRow & { loan_id: string }>(
    `SELECT id, loan_id, source, month, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, instalment_no, due::float AS due, amount::float AS amount, principal::float AS principal,
            interest::float AS interest, interest_capitalized::float AS interest_capitalized, deferred::float AS deferred, note, created_at
     FROM loan_repayments lr WHERE loan_id = ANY($1::uuid[]) AND voided_at IS NULL AND NOT (source = 'PAYROLL' AND month IS NOT DISTINCT FROM $2::text)
       AND (NOT $3::boolean OR source <> 'PAYROLL' OR EXISTS (SELECT 1 FROM payroll_runs r WHERE r.id = lr.run_id AND r.processed_at IS NOT NULL))
     ORDER BY created_at, id`,
    [loanIds, exceptMonth, processedOnly],
    db,
  );

/** The loan's state from its repayments (each lowers the balance; uncovered interest raises it). */
export function stateFrom(l: LoanRow, repayments: RepaymentRow[]): LoanState {
  const payroll = repayments.filter((r) => r.source === 'PAYROLL');
  return {
    balance: sumRupees([l.amount, ...repayments.map((r) => -r.principal), ...repayments.map((r) => r.interest_capitalized)]),
    slotsUsed: payroll.length,
    shortfalls: payroll.filter((r) => r.deferred > 0).length,
  };
}

/** The latest month the company has approved (current runs), or null; `processedOnly`: the latest processed one. */
const lastApprovedMonth = async (orgId: string, db?: Queryable, processedOnly = false) =>
  ((await one(`SELECT max(month) AS m FROM payroll_runs WHERE org_id = $1 AND superseded_at IS NULL AND ($2::boolean IS FALSE OR processed_at IS NOT NULL)`, [orgId, processedOnly], db))?.m as string | null) ??
  null;

/**
 * The employee's view (viewer null) shows only processed months, as their payslips (/me/earnings): a month approved
 * but not yet processed collected nothing yet as far as they can see, so its repayments are left out (they show as
 * upcoming instalments) and a loan it paid off is still ACTIVE, without its CLOSED step.
 */
async function unpublishedRuns(orgId: string, db?: Queryable) {
  const runs = await q(`SELECT id, month FROM payroll_runs WHERE org_id = $1 AND superseded_at IS NULL AND processed_at IS NULL`, [orgId], db);
  return { ids: new Set(runs.map((r) => r.id as string)), months: new Set(runs.map((r) => r.month as string)) };
}
const asEmployeeSees = (l: LoanRow, unpublished: { ids: Set<string> }): LoanRow =>
  l.status === 'CLOSED' && l.closed_by_run && unpublished.ids.has(l.closed_by_run) ? { ...l, status: 'ACTIVE', closed_at: null, close_reason: null, closed_by_run: null } : l;

/**
 * The first month that can still collect: the first deduction month, after the last month that collected, and after
 * the company's latest approved month (a month approved without collecting, e.g. the employee was not paid, is past).
 */
function nextCollectMonth(l: LoanRow, repayments: RepaymentRow[], lastApproved: string | null) {
  const months = [l.first_deduction_month!];
  const lastPaid = repayments.filter((r) => r.source === 'PAYROLL').map((r) => r.month!).sort().at(-1);
  if (lastPaid) months.push(addMonths(lastPaid));
  if (lastApproved) months.push(addMonths(lastApproved));
  return months.sort().at(-1)!;
}

// ── payroll ──

/**
 * The instalment each ACTIVE loan asks of `month`, per employee, oldest approval first. Loans whose first deduction
 * month is later, or that skip this month, ask nothing. What other months collected is taken from live repayments
 * (this month's own, if any, are ignored: they would be its result).
 */
export async function loanDuesForMonth(orgId: string, month: string, db?: Queryable, employeeId?: string): Promise<Map<string, LoanDue[]>> {
  const loans = await q<LoanRow>(
    `SELECT ${LOAN_COLUMNS} FROM loans l
     WHERE l.org_id = $1 AND l.status = 'ACTIVE' AND l.first_deduction_month <= $2 AND ($3::uuid IS NULL OR l.employee_id = $3)
       AND NOT EXISTS (SELECT 1 FROM loan_skips s WHERE s.loan_id = l.id AND s.month = $2)
     ORDER BY l.approved_at, l.id`,
    [orgId, month, employeeId ?? null],
    db,
  );
  const out = new Map<string, LoanDue[]>();
  if (!loans.length) return out;
  const reps = await repaymentsOf(loans.map((l) => l.id), db, month);
  for (const l of loans) {
    const due = nextInstalment(termsOf(l), stateFrom(l, reps.filter((r) => r.loan_id === l.id)));
    if (!due) continue;
    const list = out.get(l.employee_id) ?? [];
    list.push({ loanId: l.id, type: l.type, instalmentNo: due.instalmentNo, instalments: due.instalments, principal: due.principal, interest: due.interest, amount: due.amount });
    out.set(l.employee_id, list);
  }
  return out;
}

/**
 * Approving a payroll month: one repayment per loan line of every payslip (also a fully deferred one, which records
 * the shortfall), and loans paid off by it are closed. `rows`: the computed rows being frozen.
 */
export async function postPayrollRepayments(runId: string, month: string, orgId: string, userId: string, rows: Array<{ result: { loans?: LoanLine[] } | null }>, db: Queryable) {
  const lines = rows.flatMap((r) => r.result?.loans ?? []);
  for (const l of lines) {
    await q(
      `INSERT INTO loan_repayments (org_id, loan_id, source, month, run_id, instalment_no, due, amount, principal, interest, interest_capitalized, deferred, created_by)
       VALUES ($1,$2,'PAYROLL',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [orgId, l.loanId, month, runId, l.instalmentNo, l.due, l.amount, l.principal, l.interest, l.interestCapitalized, l.deferred, userId],
      db,
    );
  }
  if (!lines.length) return { posted: 0, closed: 0 };
  const ids = [...new Set(lines.map((l) => l.loanId))];
  const loans = await q<LoanRow>(`SELECT ${LOAN_COLUMNS} FROM loans l WHERE l.id = ANY($1::uuid[])`, [ids], db);
  const reps = await repaymentsOf(ids, db);
  let closed = 0;
  for (const l of loans) {
    if (stateFrom(l, reps.filter((r) => r.loan_id === l.id)).balance > 0) continue;
    await q(`UPDATE loans SET status = 'CLOSED', closed_at = now(), close_reason = 'REPAID', closed_by_run = $2, updated_at = now() WHERE id = $1 AND status = 'ACTIVE'`, [l.id, runId], db);
    await q(`INSERT INTO loan_steps (org_id, loan_id, action, month, comment) VALUES ($1, $2, 'CLOSED', $3, 'Repaid in full')`, [orgId, l.id, month], db);
    closed++;
  }
  return { posted: lines.length, closed };
}

const loanName = (r: { type: string; employee_name: string }) => `${r.employee_name}'s ${r.type === 'ADVANCE' ? 'salary advance' : 'loan'}`;

/**
 * Before reopening a payroll month (run `runId`): refused when a loan it collected has moved on since, because voiding
 * this month's instalment and computing the month again would lose it.
 *  - LATER_MONTH_COLLECTED: a later approved month collected the loan too, or closed it. Reopen the later months first,
 *    latest first.
 *  - LOAN_CLOSED_SINCE: the loan was closed by hand since (early close, or a lump sum that paid it off). Reopening payroll
 *    cannot undo that, so the month stays approved.
 */
export async function assertReopenKeepsLoans(runId: string, month: string, db: Queryable) {
  const later = await q(
    `SELECT DISTINCT l.id AS loan_id, l.type, e.full_name AS employee_name, lr.month
     FROM loan_repayments mine JOIN loans l ON l.id = mine.loan_id JOIN users e ON e.id = l.employee_id
     JOIN loan_repayments lr ON lr.loan_id = l.id AND lr.voided_at IS NULL AND lr.source = 'PAYROLL' AND lr.month > $2 AND lr.run_id <> $1
     JOIN payroll_runs r ON r.id = lr.run_id AND r.superseded_at IS NULL
     WHERE mine.run_id = $1 AND mine.voided_at IS NULL
     UNION
     SELECT DISTINCT l.id, l.type, e.full_name, r.month
     FROM loan_repayments mine JOIN loans l ON l.id = mine.loan_id JOIN users e ON e.id = l.employee_id
     JOIN payroll_runs r ON r.id = l.closed_by_run AND r.superseded_at IS NULL AND r.month > $2
     WHERE mine.run_id = $1 AND mine.voided_at IS NULL AND l.status = 'CLOSED' AND l.closed_by_run <> $1
     ORDER BY month DESC, employee_name, loan_id`,
    [runId, month],
    db,
  );
  if (later.length) {
    const months = [...new Set(later.map((r) => r.month as string))];
    throw conflict(
      'LATER_MONTH_COLLECTED',
      `Advances or loans collected in ${month} were collected again in ${months.join(', ')} (${[...new Set(later.map(loanName))].join(', ')}). Reopen ${months.length > 1 ? 'those months first, latest first' : `${months[0]} first`}.`,
      { months, loans: later.map((r) => ({ loanId: r.loan_id, employeeName: r.employee_name, type: r.type, month: r.month })) },
    );
  }
  const closed = await q(
    `SELECT DISTINCT l.id AS loan_id, l.type, e.full_name AS employee_name, l.closed_at, l.close_reason
     FROM loan_repayments mine JOIN loans l ON l.id = mine.loan_id JOIN users e ON e.id = l.employee_id
     WHERE mine.run_id = $1 AND mine.voided_at IS NULL AND l.status = 'CLOSED' AND l.closed_by_run IS NULL
     ORDER BY employee_name, loan_id`,
    [runId],
    db,
  );
  if (closed.length) {
    throw conflict(
      'LOAN_CLOSED_SINCE',
      `${closed.map(loanName).join(', ')} ${closed.length > 1 ? 'were' : 'was'} closed by hand (early close or a lump-sum repayment) after ${month} collected ${closed.length > 1 ? 'them' : 'it'}. Reopening ${month} would lose that instalment, so it stays approved: make the correction in an open month instead.`,
      { loans: closed.map((r) => ({ loanId: r.loan_id, employeeName: r.employee_name, type: r.type, closedAt: r.closed_at, closeReason: r.close_reason })) },
    );
  }
}

/**
 * Reopening a payroll month: its repayments are voided (kept) and loans it closed are active again, as is any loan that
 * payroll had closed and that owes something again once these repayments are voided.
 */
export async function voidPayrollRepayments(runId: string, month: string, orgId: string, userId: string, reason: string, db: Queryable) {
  const voided = await q(
    `UPDATE loan_repayments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE run_id = $1 AND voided_at IS NULL RETURNING loan_id`,
    [runId, userId, `${month} reopened: ${reason}`.slice(0, 600)],
    db,
  );
  const touched = [...new Set(voided.map((v) => v.loan_id as string))];
  const closedByPayroll = touched.length
    ? await q<LoanRow>(`SELECT ${LOAN_COLUMNS} FROM loans l WHERE l.id = ANY($1::uuid[]) AND l.status = 'CLOSED' AND l.closed_by_run IS NOT NULL`, [touched], db)
    : [];
  const reps = closedByPayroll.length ? await repaymentsOf(closedByPayroll.map((l) => l.id), db) : [];
  const owing = closedByPayroll.filter((l) => stateFrom(l, reps.filter((r) => r.loan_id === l.id)).balance > 0).map((l) => l.id);
  const reopened = await q(
    `UPDATE loans SET status = 'ACTIVE', closed_at = NULL, close_reason = NULL, closed_by_run = NULL, updated_at = now()
     WHERE status = 'CLOSED' AND (closed_by_run = $1 OR (id = ANY($2::uuid[]) AND closed_by_run IS NOT NULL)) RETURNING id`,
    [runId, owing],
    db,
  );
  for (const l of reopened) {
    await q(`INSERT INTO loan_steps (org_id, loan_id, action, actor_id, month, comment) VALUES ($1, $2, 'REOPENED', $3, $4, $5)`, [orgId, l.id, userId, month, `Payroll for ${month} reopened`], db);
  }
  return { voided: voided.length, reopened: reopened.length };
}

// ── what the API returns ──

const person = (id: string | null, name: string | null) => (id ? { id, fullName: name ?? '' } : null);

/** Select list for loans with the names and figures the screens show. */
const SUMMARY_SELECT = `SELECT ${LOAN_COLUMNS}, ${LOAN_SITE} AS site_id, ep.supervisor_id, e.full_name AS employee_name, ep.employee_code,
    (SELECT w.name FROM workplaces w WHERE w.id = ${LOAN_SITE}) AS workplace_name,
    rb.full_name AS requested_by_name, rb.role AS requested_by_user_role, (SELECT ap.access FROM administrator_profiles ap WHERE ap.user_id = rb.id) AS requested_by_access,
    ab.full_name AS approved_by_name, xb.full_name AS rejected_by_name
  FROM ${LOAN_FROM} JOIN users rb ON rb.id = l.requested_by LEFT JOIN users ab ON ab.id = l.approved_by LEFT JOIN users xb ON xb.id = l.rejected_by`;

export async function loadLoans(where: string, params: unknown[], tail = '', db?: Queryable) {
  return q<LoanRow>(`${SUMMARY_SELECT} WHERE ${where} ${tail}`, params, db);
}

/**
 * Whether the viewer may see what was collected: owners, accountants and the employee (viewer null). Supervisors and
 * managers have no pay access, and a partly collected instalment would show a worker's take-home pay, so they get the
 * terms (amounts, instalments, EMI), the status and the timeline, not the collection figures (`payHidden`).
 */
export const seesPay = (viewer: Pick<AuthUser, 'access'> | null) => !viewer || viewer.access === 'OWNER' || viewer.access === 'ACCOUNTANT';

/** Loan summaries (list items), with the figures worked out from their repayments. */
export async function summaries(rows: LoanRow[], viewer: Pick<AuthUser, 'id' | 'access' | 'sites'> | null, orgId: string, db?: Queryable) {
  if (!rows.length) return [];
  const own = !viewer; // the employee's view: processed months only
  if (own) {
    const unpublished = await unpublishedRuns(orgId, db);
    rows = rows.map((l) => asEmployeeSees(l, unpublished));
  }
  const reps = await repaymentsOf(rows.map((l) => l.id), db, null, own);
  const skips = await q(`SELECT loan_id, month FROM loan_skips WHERE loan_id = ANY($1::uuid[])`, [rows.map((l) => l.id)], db);
  const lastApproved = await lastApprovedMonth(orgId, db, own);
  return rows.map((l) => summary(l, reps.filter((r) => r.loan_id === l.id), new Set(skips.filter((s) => s.loan_id === l.id).map((s) => s.month)), lastApproved, viewer));
}

function summary(l: LoanRow, reps: RepaymentRow[], skipped: Set<string>, lastApproved: string | null, viewer: Pick<AuthUser, 'id' | 'access' | 'sites'> | null) {
  const repaying = l.status === 'ACTIVE' || l.status === 'CLOSED';
  const state = repaying ? stateFrom(l, reps) : null;
  let next: { month: string; instalmentNo: number; instalments: number; amount: number } | null = null;
  if (l.status === 'ACTIVE' && state) {
    const row = project(termsOf(l), state, nextCollectMonth(l, reps, lastApproved), skipped, 120).find((r) => r.status === 'DUE');
    if (row) next = { month: row.month, instalmentNo: row.instalmentNo!, instalments: nextInstalment(termsOf(l), state)!.instalments, amount: row.emi };
  }
  return {
    id: l.id,
    type: l.type,
    status: l.status,
    stage: l.stage,
    employee: { id: l.employee_id, fullName: l.employee_name, employeeCode: l.employee_code ?? null, workplaceName: l.workplace_name ?? null },
    requestedAmount: l.requested_amount,
    requestedInstalments: l.requested_instalments,
    amount: l.amount,
    instalments: l.instalments,
    annualRate: l.annual_rate,
    emi: l.emi,
    reason: l.reason,
    requestedBy: { id: l.requested_by, fullName: l.requested_by_name, role: l.requested_by_user_role === 'EMPLOYEE' ? 'EMPLOYEE' : (l.requested_by_access ?? 'OWNER') },
    disbursedOn: l.disbursed_on ?? null,
    firstDeductionMonth: l.first_deduction_month,
    approvedAt: l.approved_at ?? null,
    approvedBy: person(l.approved_by, l.approved_by_name),
    rejection: l.rejected_at ? { reason: l.rejection_reason, stage: l.rejected_stage, by: person(l.rejected_by, l.rejected_by_name), at: l.rejected_at } : null,
    closedAt: l.closed_at ?? null,
    closeReason: l.close_reason ?? null,
    cancelledAt: l.cancelled_at ?? null,
    cancelReason: l.cancel_reason ?? null,
    ...(seesPay(viewer)
      ? {
          writtenOff: l.written_off,
          outstanding: l.status === 'CLOSED' ? 0 : state ? Math.max(0, state.balance) : l.amount,
          repaid: {
            principal: sumRupees(reps.map((r) => r.principal)),
            interest: sumRupees(reps.map((r) => r.interest)),
            total: sumRupees(reps.map((r) => r.amount)),
          },
          nextInstalment: next,
        }
      : { payHidden: true as const }),
    canAct: viewer ? canAct(viewer, l as any) : false,
    createdAt: l.created_at,
    updatedAt: l.updated_at,
  };
}

/** The schedule: months that collected (PAID / PARTIAL), skipped months, then the projection of what is still owed. */
function scheduleOf(l: LoanRow, reps: RepaymentRow[], skips: Array<{ month: string }>, lastApproved: string | null): ScheduleRow[] {
  if (l.status !== 'ACTIVE' && l.status !== 'CLOSED') return [];
  const rows: ScheduleRow[] = [];
  let balance = l.amount;
  for (const r of reps) {
    const opening = balance;
    balance = sumRupees([balance, -r.principal, r.interest_capitalized]);
    if (r.source !== 'PAYROLL') continue;
    rows.push({
      instalmentNo: r.instalment_no, month: r.month!, status: r.deferred > 0 ? 'PARTIAL' : 'PAID', openingBalance: opening,
      principal: r.principal, interest: r.interest, emi: r.due, paid: r.amount, deferred: r.deferred, closingBalance: balance,
    });
  }
  const skipped = new Set(skips.map((s) => s.month));
  if (l.status === 'ACTIVE') {
    const start = nextCollectMonth(l, reps, lastApproved);
    for (const s of [...skipped].filter((m) => m < start && m >= l.first_deduction_month!).sort()) {
      rows.push({ instalmentNo: null, month: s, status: 'SKIPPED', openingBalance: 0, principal: 0, interest: 0, emi: 0, paid: null, deferred: 0, closingBalance: 0 });
    }
    rows.push(...project(termsOf(l), stateFrom(l, reps), start, skipped));
  }
  return rows.sort((a, b) => (a.month === b.month ? 0 : a.month < b.month ? -1 : 1));
}

/** A loan with its timeline, schedule, repayments and skipped months. */
export async function loanDetail(id: string, viewer: Pick<AuthUser, 'id' | 'access' | 'sites'> | null, orgId: string, db?: Queryable) {
  const [found] = await loadLoans('l.id = $1', [id], '', db);
  if (!found) return null;
  const own = !viewer; // the employee's view: processed months only
  const unpublished = own ? await unpublishedRuns(orgId, db) : null;
  const l = unpublished ? asEmployeeSees(found, unpublished) : found;
  const reps = await repaymentsOf([id], db, null, own);
  const skips = await q(
    `SELECT s.month, s.reason, s.created_at, s.created_by, u.full_name FROM loan_skips s LEFT JOIN users u ON u.id = s.created_by WHERE s.loan_id = $1 ORDER BY s.month`,
    [id],
    db,
  );
  const steps = (
    await q(
      `SELECT st.id, st.stage, st.action, st.actor_id, st.actor_role, st.amount::float AS amount, st.instalments, st.annual_rate::float AS annual_rate, st.month, st.comment, st.created_at, u.full_name
       FROM loan_steps st LEFT JOIN users u ON u.id = st.actor_id WHERE st.loan_id = $1 ORDER BY st.created_at, st.id`,
      [id],
      db,
    )
  ).filter((s) => !(unpublished && s.action === 'CLOSED' && !s.actor_id && unpublished.months.has(s.month))); // closed by a month not yet published
  const lastApproved = await lastApprovedMonth(orgId, db, own);
  const pay = seesPay(viewer);
  return {
    ...summary(l, reps, new Set(skips.map((s) => s.month)), lastApproved, viewer),
    steps: steps.map((s) => ({
      id: s.id, stage: s.stage, action: s.action, actor: s.actor_id ? { id: s.actor_id, fullName: s.full_name, role: s.actor_role } : null,
      // Repayments and write-offs are collection figures too.
      amount: !pay && (s.action === 'REPAYMENT' || s.action === 'CLOSED') ? null : num(s.amount),
      instalments: s.instalments ?? null, annualRate: num(s.annual_rate), month: s.month ?? null, comment: s.comment ?? null, at: s.created_at,
    })),
    ...(pay
      ? {
          schedule: scheduleOf(l, reps, skips, lastApproved),
          repayments: reps.map((r) => ({
            id: r.id, source: r.source, month: r.month, paidOn: r.paid_on, instalmentNo: r.instalment_no, due: r.due, amount: r.amount, principal: r.principal,
            interest: r.interest, deferred: r.deferred, note: r.note, at: r.created_at,
          })),
        }
      : {}),
    skippedMonths: skips.map((s) => ({ month: s.month, reason: s.reason, by: person(s.created_by, s.full_name), at: s.created_at })),
  };
}
export type LoanDetail = NonNullable<Awaited<ReturnType<typeof loanDetail>>>;

/** Outstanding balance now (for lump sums and closing). */
export async function outstandingOf(l: LoanRow, db?: Queryable) {
  return Math.max(0, stateFrom(l, await repaymentsOf([l.id], db)).balance);
}

/** Whether anything was ever collected (live repayments). */
export async function hasRepayments(loanId: string, db?: Queryable) {
  return !!(await one(`SELECT 1 FROM loan_repayments WHERE loan_id = $1 AND voided_at IS NULL LIMIT 1`, [loanId], db));
}
