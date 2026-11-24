/**
 * Payroll is a server switch (PAYROLL_ENABLED, on in the client release) plus a per-company module
 * (the company's edition, lib/company.ts FEATURE_BY_BASE). With the switch off every payroll route answers
 * PAYROLL_DISABLED. These checks run on the server; the interface only follows them.
 */
import { config } from '../../config.js';
import { one, type Queryable } from '../../db/pool.js';
import type { AuthUser } from '../../lib/auth.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';

export function assertPayrollEnabled() {
  if (!config.payrollEnabled) throw new HttpError(403, 'PAYROLL_DISABLED', 'Payroll is switched off on this server. Attendance, hours and overtime reports are unaffected.');
}

/**
 * An employee's own pay information (/me/payslips, /me/reports, /me/loans): the server switch, and payroll in the
 * company's plan. Employee routes are not gated by the plan (lib/http.ts), so each checks it here; `what` is the
 * resource the 404 names.
 */
export function assertOwnPayroll(user: Pick<AuthUser, 'company'>, what: string) {
  assertPayrollEnabled();
  if (!user.company?.features.payroll) throw notFound(what);
}

/** Namespace of the advisory locks that serialise approving a month against changes to it. */
const PAYROLL_MONTH_LOCK = 727_034;

/**
 * Locks a company's payroll month for the rest of the transaction `db`.
 * Approval takes it exclusively; anything that changes what the month pays (attendance, leave, overtime,
 * adjustments) takes it shared before checking that the month is open. So an approval waits for changes
 * already under way to commit, computes from the committed data, and changes that start meanwhile wait
 * and then find the month locked. Without a transaction client the lock would end at once, so callers pass one.
 */
export async function lockPayrollMonth(orgId: string, month: string, db: Queryable, mode: 'shared' | 'exclusive') {
  const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await one(`SELECT ${fn}($1, hashtext($2))`, [PAYROLL_MONTH_LOCK, `${orgId}:${month}`], db);
}

/** While payroll is on, a month with a current approved run is frozen: attendance behind its payslips cannot change. */
export async function assertPayrollMonthOpen(orgId: string, date: string, db?: Queryable) {
  if (!config.payrollEnabled) return;
  const month = String(date).slice(0, 7);
  if (db) await lockPayrollMonth(orgId, month, db, 'shared');
  const run = await one(`SELECT 1 FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL`, [orgId, month], db);
  if (run) throw conflict('MONTH_LOCKED', `Payroll for ${month} is already approved. Reopen it to make changes.`);
}
