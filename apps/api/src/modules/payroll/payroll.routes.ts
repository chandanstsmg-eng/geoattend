/**
 * Payroll. Pay is calculated from the monthly attendance summary (present days, paid / unpaid leave,
 * holidays, absences, hours, overtime), each employee's pay setup, the month's adjustments and the
 * company's optional statutory deductions (calc.ts). Until a month is approved the numbers are live;
 * approving freezes a payslip per employee, locks the month and posts any shortfall into the next month.
 * Reopening (with a reason) supersedes that run: it and its payslips stay as history, the carries it
 * posted are voided, and the next approval is a new revision.
 * Off unless PAYROLL_ENABLED=true (guard.ts). While off, every route answers PAYROLL_DISABLED, reads included:
 * frozen payslips and run history hold salaries, so they stay closed too (kept in the database, unchanged).
 * Bank transfer files are deliberately not produced.
 * Owners and accountants (PAY_ADMINS) use every route except approving, rejecting and reopening a month, which stay with the owner.
 *
 * Approval workflow (approval.ts, migration 037): an accountant or owner sends the month for approval
 * (request-approval: totals and a fingerprint of the calculation are kept), an owner approves or rejects it, then
 * the approved month is processed (payslips published to employees) and marked paid. The salary sheet and the
 * register files can be downloaded only from approval on (409 NOT_APPROVED before); the screens show the draft.
 */
import { Router } from 'express';
import { z } from 'zod';
import { one, onClient, q, tx } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { idParams, mount, PAY_ADMINS, route } from '../../lib/http.js';
import { heavyExport } from '../../lib/busy.js';
import { toCsv } from '../../lib/csv.js';
import { audit } from '../../lib/audit.js';
import { assertInOrg } from '../../lib/tenancy.js';
import { getSettings } from '../settings/settings.service.js';
import { defaultDate } from '../reports/reports.routes.js';
import { unconfirmedDays } from '../reports/insights.routes.js';
import { assertPayrollEnabled, assertPayrollMonthOpen, lockPayrollMonth } from './guard.js';
import { exportFormat, exportLimiter, sendReportFile } from '../reports/report-files.js';
import { salarySheet, sendPayslipPdf, sendRegisterFile } from './payroll-files.js';
import { assertReopenKeepsLoans, postPayrollRepayments, voidPayrollRepayments } from '../loans/loans.service.js';
import { buildRegister, carryNote, computeMonth, currentRun, getPayrollSettings, getPayslipDetails, nextMonth, payslipDetailsFor, payslipLines, savePayrollSettings, savePayslipDetails, statutoryBasis } from './payroll.service.js';
import { assertMonthApproved, changesSince, hasActiveAccountant, historySteps, monthsUpTo, monthWorkflow, payrollFingerprint, pendingRequest, WORKFLOW_STATES } from './approval.js';
import { notify } from '../notifications/notify.js';
import { Outbox } from '../notifications/live-hub.js';
import { DateTime } from 'luxon';


export { computeMonth } from './payroll.service.js';

const monthParam = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM') });
/** REIMBURSEMENT: expenses paid back with salary, added to net pay only (not gross, so not PF / ESI / PT / TDS wages). */
const ADJ_KINDS = ['ADVANCE', 'BONUS', 'ALLOWANCE', 'DEDUCTION', 'REIMBURSEMENT'] as const;
const money = z.number().min(0).max(10_000_000);
const percent = z.number().min(0).max(100);

const runFor = (orgId: string, month: string) => currentRun(orgId, month);
/** Blank → null (clears); otherwise trimmed. */
const optionalText = (max: number) => z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v), z.string().max(max).nullable()).optional();
/** Upper-cased with `strip` removed, then checked; blank → null. */
const optionalCode = (strip: RegExp, re: RegExp, message: string) =>
  z.preprocess((v) => (typeof v === 'string' ? (v.replace(strip, '') === '' ? null : v.replace(strip, '').toUpperCase()) : v), z.string().regex(re, message).nullable()).optional();

/**
 * Whether a month has ended in the company's time zone: the one rule for approval, also shown on the payroll page
 * so the button is not offered before the server would accept it. `today` is the company's date (YYYY-MM-DD).
 */
export const monthEnded = (month: string, today: string) => month < today.slice(0, 7);
async function approvalWindow(orgId: string, month: string) {
  const today = await defaultDate(orgId);
  return { ended: monthEnded(month, today), today, approvableFrom: `${nextMonth(month)}-01` };
}

const monthText = (month: string) => DateTime.fromISO(`${month}-01`).toFormat('LLLL yyyy');
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const rupees = (n: number) => `₹${inr.format(n)}`;

/** Live rows of a month with the checks approval makes, under the month lock held by `db`. */
async function approvableRows(orgId: string, month: string, db: any) {
  if (await one('SELECT 1 FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL', [orgId, month], db)) throw conflict('MONTH_LOCKED', 'This month is already approved.');
  // Pay is computed from attendance, so every working day must be confirmed first.
  // On the transaction's own connection: no other connection is taken while the lock is held.
  const open = await onClient(db, () => unconfirmedDays(orgId, month));
  if (open.length) throw conflict('DAYS_UNCONFIRMED', `${open.length} day${open.length > 1 ? 's' : ''} of ${month} still need confirming in Daily close before payroll can be approved.`, { days: open });
  // Loans being repaid are locked too, so a lump sum or a skip cannot change an instalment between computing it and
  // posting it (approval) or snapshotting it (a request for approval).
  await q(`SELECT id FROM loans WHERE org_id = $1 AND status = 'ACTIVE' ORDER BY id FOR UPDATE`, [orgId], db);
  const rows = (await computeMonth(orgId, month, undefined, db)).filter((r) => r.result);
  if (!rows.length) throw badRequest('NOTHING_TO_PAY', 'Set the salary of at least one employee first.');
  return rows;
}

async function assertMonthEnded(orgId: string, month: string, what: string) {
  // An unfinished month would freeze full pay before its later absences happen.
  if (!monthEnded(month, await defaultDate(orgId))) throw conflict('MONTH_NOT_ENDED', `A month can be ${what} only after it has ended.`);
}

const payColumns = `pay_type, amount::float AS amount, ot_multiplier::float AS ot_multiplier, hours_per_day::float AS hours_per_day,
  pf_opt_out, esi_opt_out, pt_opt_out, tds_monthly::float AS tds_monthly, tds_manual, basic_monthly::float AS basic_monthly, updated_at`;

const payslipSelect = `
  SELECT p.*, r.status AS run_status, r.approved_at, r.paid_at, r.superseded_at, o.name AS company_name, o.phone AS company_phone
  FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN organizations o ON o.id = r.org_id`;

export const payrollRouter = Router();
mount(payrollRouter, '/api/v1/payroll', 'payroll', [
  // ── company statutory settings ──
  route({
    method: 'get',
    path: '/settings',
    summary: 'Statutory deduction settings (PF, ESI, Professional Tax and its gross threshold, TDS mode); a new company starts with PF and PT on and TDS automatic',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    handler: async ({ user }) => {
      assertPayrollEnabled();
      return getPayrollSettings(user.orgId);
    },
  }),
  route({
    method: 'put',
    path: '/settings',
    summary: 'Change the statutory deduction settings (applies to months not yet approved; fields left out keep their value)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    body: z.object({
      pfEnabled: z.boolean().optional(),
      pfEmployeeRate: percent.optional(),
      pfApplyWageCeiling: z.boolean().optional(),
      pfWageCeiling: money.optional(),
      pfBasicSharePercent: z.number().gt(0).max(100).optional(),
      esiEnabled: z.boolean().optional(),
      esiEmployeeRate: percent.optional(),
      esiGrossThreshold: money.optional(),
      ptEnabled: z.boolean().optional(),
      ptMonthlyAmount: z.number().min(0).max(100_000).optional(),
      /** PT only when the month's gross is above this (₹); 0 = everyone with earnings. */
      ptGrossThreshold: money.optional(),
      /** AUTO: income tax worked out under the new regime (tax.ts); MANUAL: the monthly TDS typed per employee. */
      tdsMode: z.enum(['AUTO', 'MANUAL']).optional(),
      /** Standard deduction taken off the projected annual salary in AUTO mode (₹ a year). */
      tdsStandardDeduction: z.number().min(0).max(1_000_000).optional(),
    }),
    handler: async ({ body, user, req }) => {
      assertPayrollEnabled();
      return tx(async (db) => {
        await q(`SELECT pg_advisory_xact_lock(727035, hashtext($1))`, [user.orgId], db); // two saves at once cannot lose a field
        const { updatedAt: _u, ...before } = await getPayrollSettings(user.orgId, db);
        const merged = { ...before, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
        const after = await savePayrollSettings(user.orgId, merged, user.id, db);
        const { updatedAt: _a, ...saved } = after;
        await audit({ actor: user, action: 'payroll.settings', resourceType: 'organization', resourceId: user.orgId, before, after: saved, req }, db);
        return after;
      });
    },
  }),

  // ── company details printed on payslips ──
  route({
    method: 'get',
    path: '/payslip-details',
    summary: 'Company details printed on payslips (legal name, address, PF / ESI codes, TAN, PAN, whether bank details show)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    handler: async ({ user }) => {
      assertPayrollEnabled();
      return getPayslipDetails(user.orgId);
    },
  }),
  route({
    method: 'put',
    path: '/payslip-details',
    summary: 'Change the company details printed on payslips (fields left out keep their value, null clears; audited)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    body: z.object({
      legalName: optionalText(200),
      registeredAddress: optionalText(500),
      /** EPFO establishment code, e.g. MHBAN0012345 or MHBAN0012345000 (spaces and slashes ignored). */
      pfEstablishmentCode: optionalCode(/[\s/-]+/g, /^[A-Z]{5}[0-9]{7}([0-9]{3})?$/, 'A PF establishment code looks like MHBAN0012345 (optionally with a 3-digit extension)'),
      esiEmployerCode: optionalCode(/[\s-]+/g, /^[0-9]{17}$/, 'An ESI employer code has 17 digits'),
      tan: optionalCode(/\s+/g, /^[A-Z]{4}[0-9]{5}[A-Z]$/, 'A TAN looks like BLRA12345B'),
      companyPan: optionalCode(/\s+/g, /^[A-Z]{5}[0-9]{4}[A-Z]$/, 'A PAN looks like ABCDE1234F'),
      showBankOnPayslip: z.boolean().optional(),
    }),
    handler: async ({ body, user, req }) => {
      assertPayrollEnabled();
      return tx(async (db) => {
        await q(`SELECT pg_advisory_xact_lock(727035, hashtext($1))`, [user.orgId], db); // the same lock as the statutory settings
        const { updatedAt: _u, ...before } = await getPayslipDetails(user.orgId, db);
        const merged = { ...before, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
        const after = await savePayslipDetails(user.orgId, merged, user.id, db);
        const { updatedAt: _a, ...saved } = after;
        await audit({ actor: user, action: 'payroll.payslip_details', resourceType: 'organization', resourceId: user.orgId, before, after: saved, req }, db);
        return after;
      });
    },
  }),

  // ── pay setup ──
  route({
    method: 'get',
    path: '/pay/:id',
    summary: "An employee's pay setup (null if not set)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'employee',
    handler: async ({ params }) => {
      assertPayrollEnabled();
      return one(`SELECT ${payColumns} FROM employee_pay WHERE employee_id = $1`, [params.id]);
    },
  }),
  route({
    method: 'put',
    path: '/pay/:id',
    summary: 'Set how an employee is paid, their statutory opt-outs and monthly TDS (tdsManual: in automatic TDS mode, deduct tdsMonthly instead)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'employee',
    body: z.object({
      payType: z.enum(['MONTHLY', 'DAILY', 'HOURLY']),
      amount: money,
      /** Omitted: the company's overtime rate (Settings › Workforce). */
      otMultiplier: z.number().min(0).max(5).optional(),
      hoursPerDay: z.number().min(1).max(24).default(8),
      // Omitted: kept as they are (new setups: not opted out, no TDS, no separate basic).
      pfOptOut: z.boolean().optional(),
      esiOptOut: z.boolean().optional(),
      ptOptOut: z.boolean().optional(),
      tdsMonthly: money.optional(),
      /** In the company's automatic TDS mode: deduct tdsMonthly instead of the computed TDS. Ignored in manual mode. */
      tdsManual: z.boolean().optional(),
      /** Separate monthly basic for PF wages (monthly salaries only); null clears it. */
      basicMonthly: money.nullable().optional(),
    }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      if (body.basicMonthly != null && body.payType !== 'MONTHLY') throw badRequest('BASIC_MONTHLY_ONLY', 'A separate basic applies to monthly salaries only.');
      const otMultiplier = body.otMultiplier ?? (await getSettings(user.orgId)).workforce.overtimeMultiplier;
      const before = await one('SELECT * FROM employee_pay WHERE employee_id = $1', [params.id]);
      const keep = <T>(v: T | undefined, column: string, fallback: T) => (v !== undefined ? v : before ? before[column] : fallback);
      // Switching away from a monthly salary drops a separate basic, which only a monthly salary can have.
      const basic = body.payType !== 'MONTHLY' ? null : keep(body.basicMonthly, 'basic_monthly', null);
      // The basic that will be saved (sent now or kept from before) against the new salary.
      if (basic != null && Number(basic) > body.amount) throw badRequest('BASIC_ABOVE_SALARY', 'The basic cannot be more than the monthly salary.');
      await q(
        `INSERT INTO employee_pay (employee_id, pay_type, amount, ot_multiplier, hours_per_day, updated_by, pf_opt_out, esi_opt_out, pt_opt_out, tds_monthly, basic_monthly, tds_manual)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (employee_id) DO UPDATE SET pay_type = EXCLUDED.pay_type, amount = EXCLUDED.amount, ot_multiplier = EXCLUDED.ot_multiplier,
           hours_per_day = EXCLUDED.hours_per_day, updated_by = EXCLUDED.updated_by, pf_opt_out = EXCLUDED.pf_opt_out, esi_opt_out = EXCLUDED.esi_opt_out,
           pt_opt_out = EXCLUDED.pt_opt_out, tds_monthly = EXCLUDED.tds_monthly, basic_monthly = EXCLUDED.basic_monthly, tds_manual = EXCLUDED.tds_manual, updated_at = now()`,
        [params.id, body.payType, body.amount, otMultiplier, body.hoursPerDay, user.id, keep(body.pfOptOut, 'pf_opt_out', false), keep(body.esiOptOut, 'esi_opt_out', false), keep(body.ptOptOut, 'pt_opt_out', false), keep(body.tdsMonthly, 'tds_monthly', 0), basic, keep(body.tdsManual, 'tds_manual', false)],
      );
      await audit({ actor: user, action: 'payroll.set_pay', resourceType: 'user', resourceId: params.id, before, after: body, req });
      return one(`SELECT ${payColumns} FROM employee_pay WHERE employee_id = $1`, [params.id]);
    },
  }),

  // ── adjustments ──
  route({
    method: 'post',
    path: '/adjustments',
    summary: 'Add an advance, bonus, allowance, deduction or reimbursement for a month',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    body: z.object({ employeeId: z.guid(), month: monthParam.shape.month, kind: z.enum(ADJ_KINDS), amount: z.number().positive().max(10_000_000), note: z.string().trim().max(300).optional() }),
    handler: async ({ body, user, req, res }) => {
      assertPayrollEnabled();
      await assertInOrg('employee', body.employeeId, user.orgId);
      const row = await tx(async (db) => {
        await assertPayrollMonthOpen(user.orgId, `${body.month}-01`, db); // waits for an approval under way
        const row = await one(
          `INSERT INTO pay_adjustments (employee_id, month, kind, amount, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, employee_id, month, kind, amount::float AS amount, note, created_at, source`,
          [body.employeeId, body.month, body.kind, body.amount, body.note || null, user.id],
          db,
        );
        await audit({ actor: user, action: 'payroll.adjustment', resourceType: 'pay_adjustment', resourceId: row.id, after: body, req }, db);
        return row;
      });
      res.status(201);
      return row;
    },
  }),
  route({
    method: 'delete',
    path: '/adjustments/:id',
    summary: 'Remove an adjustment (only while the month is open; carried-forward amounts go when their source month is reopened)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'adjustment',
    handler: async ({ params, user, req }) => {
      assertPayrollEnabled();
      await tx(async (db) => {
        const a = await one('SELECT * FROM pay_adjustments WHERE id = $1', [params.id], db);
        if (!a || a.voided_at) throw notFound('Adjustment');
        if (a.source === 'CARRY_FORWARD') throw conflict('CARRIED_FORWARD', `This amount was carried forward from ${a.carried_from_month}. Reopen ${a.carried_from_month} to change it.`);
        await assertPayrollMonthOpen(user.orgId, `${a.month}-01`, db);
        await q('DELETE FROM pay_adjustments WHERE id = $1', [params.id], db);
        await audit({ actor: user, action: 'payroll.adjustment_delete', resourceType: 'pay_adjustment', resourceId: params.id, before: a, req }, db);
      });
    },
  }),

  // ── payslips ──
  route({
    method: 'get',
    path: '/payslips/:id',
    summary: 'One payslip (frozen at approval) with its lines and `basis` (how each statutory deduction was worked out); format=pdf: the payslip as an A4 PDF',
    access: 'admin',
    afterAuth: [exportLimiter],
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'payslip',
    query: z.object({ format: z.enum(['json', 'pdf']).default('json') }),
    handler: async ({ params, query, user, req, res }) => {
      // Salary details stay closed while payroll is off, frozen payslips included (Phase I review).
      assertPayrollEnabled();
      const slip = await one(`${payslipSelect} WHERE p.id = $1`, [params.id]);
      const payslipDetails = slip ? await payslipDetailsFor(user.orgId, slip.employee_id) : null;
      if (slip && query.format === 'pdf') {
        return sendPayslipPdf({ user, req, res }, { id: slip.id, month: slip.month, status: slip.run_status, paidAt: slip.paid_at, superseded: !!slip.superseded_at, companyName: slip.company_name, data: slip.data, details: payslipDetails });
      }
      return slip && { ...slip, lines: payslipLines(slip.data), basis: statutoryBasis(slip.data), payslipDetails };
    },
  }),

  // ── approvals inbox (before /:month, which would take the word as a month) ──
  route({
    method: 'get',
    path: '/approvals',
    summary: "Months and their approval state, newest first: the owner's inbox (status=PENDING) and the accountant's overview",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: z.object({
      /** PENDING = PENDING_APPROVAL. ALL (default): every month listed. */
      status: z.enum(['ALL', 'PENDING', ...WORKFLOW_STATES]).default('ALL'),
      /** How many months back from the current one to list (months with a request waiting are always listed). */
      months: z.coerce.number().int().min(1).max(36).default(12),
    }),
    handler: async ({ query, user }) => {
      assertPayrollEnabled();
      const today = await defaultDate(user.orgId);
      const recent = monthsUpTo(today.slice(0, 7), query.months);
      const waiting = (await q(`SELECT month FROM payroll_approval_requests WHERE org_id = $1 AND status = 'PENDING'`, [user.orgId])).map((r) => r.month as string);
      const months = [...new Set([...recent, ...waiting])].sort().reverse();
      const accountantRequired = await hasActiveAccountant(user.orgId);
      const want = query.status === 'PENDING' ? 'PENDING_APPROVAL' : query.status;
      const items = [];
      for (const month of months) {
        const workflow = await monthWorkflow(user.orgId, month, undefined, undefined, accountantRequired);
        if (want !== 'ALL' && workflow.state !== want) continue;
        const run = await currentRun(user.orgId, month);
        items.push({
          month,
          monthEnded: monthEnded(month, today),
          workflow,
          run: run ? { id: run.id, revision: run.revision, status: run.status, totalNet: run.total_net, employees: run.employees, approvedAt: run.approved_at, approvedBy: run.approved_by_name ?? null } : null,
        });
      }
      return { items, pendingCount: waiting.length, accountantRequired };
    },
  }),

  // ── month ──
  route({
    method: 'get',
    path: '/:month',
    summary: 'Payroll for a month: frozen payslips if approved, otherwise live numbers (a draft); with its approval workflow',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    handler: async ({ params, user }) => {
      // Checked before the frozen payslips too: they hold every employee's salary.
      assertPayrollEnabled();
      const run = await runFor(user.orgId, params.month);
      if (run) {
        const slips = await q(`SELECT id, employee_id, net_amount::float AS net_amount, data FROM payslips WHERE run_id = $1 ORDER BY data->'employee'->>'fullName'`, [run.id]);
        return { month: params.month, run, approval: await approvalWindow(user.orgId, params.month), workflow: await monthWorkflow(user.orgId, params.month), rows: slips.map((s) => ({ ...s.data, payslipId: s.id, lines: payslipLines(s.data), basis: statutoryBasis(s.data) })) };
      }
      const rows = await computeMonth(user.orgId, params.month);
      const workflow = await monthWorkflow(user.orgId, params.month, undefined, payrollFingerprint(rows));
      return { month: params.month, run: null, approval: await approvalWindow(user.orgId, params.month), workflow, rows: rows.map((r) => ({ ...r, lines: r.result ? payslipLines(r) : null, basis: statutoryBasis(r) })) };
    },
  }),
  route({
    method: 'get',
    path: '/:month/register',
    summary: 'Payroll register: one row per paid employee (earnings, deductions, net pay) with totals; format=xlsx|pdf: as a file, only once the month is approved (409 NOT_APPROVED before; the JSON draft stays available)',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    query: z.object({ format: z.enum(['json', 'xlsx', 'pdf']).default('json') }),
    handler: async ({ params, query, user, req, res }) => {
      assertPayrollEnabled();
      if (query.format !== 'json') await assertMonthApproved(user.orgId, params.month);
      const register = await buildRegister(user.orgId, params.month);
      if (query.format === 'json') return { ...register, draft: !register.run };
      await sendRegisterFile({ user, req, res }, query.format, register);
    },
  }),
  route({
    method: 'post',
    path: '/:month/request-approval',
    summary: 'Send the month for approval: keeps its totals and a fingerprint of the calculation, and tells the owners',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    body: z.object({ note: optionalText(500) }),
    handler: async ({ params, body, user, req, res }) => {
      assertPayrollEnabled();
      await assertMonthEnded(user.orgId, params.month, 'sent for approval');
      const outbox = new Outbox();
      const workflow = await tx(async (db) => {
        // The same lock and checks as approval, so what is snapshotted is what an approval now would freeze.
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive');
        const rows = await approvableRows(user.orgId, params.month, db);
        const fp = payrollFingerprint(rows);
        const pending = await pendingRequest(user.orgId, params.month, db);
        if (pending && pending.fingerprint === fp.fingerprint) {
          throw conflict('ALREADY_PENDING', 'This month is already waiting for approval.', { requestId: pending.id, requestedAt: pending.requested_at });
        }
        // A request whose calculation changed since is replaced by this one (kept in the history).
        if (pending) await q(`UPDATE payroll_approval_requests SET status = 'REPLACED', decided_by = $2, decided_at = now() WHERE id = $1`, [pending.id, user.id], db);
        const row = await one(
          `INSERT INTO payroll_approval_requests (org_id, month, requested_by, note, snapshot, lines, fingerprint) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [user.orgId, params.month, user.id, body.note ?? null, JSON.stringify(fp.snapshot), JSON.stringify(fp.lines), fp.fingerprint],
          db,
        );
        if (pending) await q(`UPDATE payroll_approval_requests SET replaced_by = $2 WHERE id = $1`, [pending.id, row.id], db);
        await audit({ actor: user, action: 'payroll.request_approval', resourceType: 'payroll_approval_request', resourceId: row.id, after: { month: params.month, ...fp.snapshot, note: body.note ?? null, replaced: pending?.id ?? null }, req }, db);
        // To every owner (an unaddressed payroll notification reaches owners only: it has no workplace).
        await notify(db, outbox, {
          type: 'PAYROLL_APPROVAL_REQUESTED',
          severity: 'INFO',
          orgId: user.orgId,
          body: `${user.fullName} sent ${monthText(params.month)} payroll for approval: ${fp.snapshot.employees} employee${fp.snapshot.employees === 1 ? '' : 's'}, net pay ${rupees(fp.snapshot.net)}.${body.note ? ` Note: "${body.note}"` : ''}`,
          data: { month: params.month, requestId: row.id },
          dedupeKey: `payroll-request:${row.id}`,
        });
        return monthWorkflow(user.orgId, params.month, db, fp);
      });
      outbox.flush();
      res.status(201);
      return workflow;
    },
  }),
  route({
    method: 'post',
    path: '/:month/approve',
    summary: 'Approve the month (owner): needs a request waiting unless the company has no active accountant; freezes a payslip per employee, locks the month and carries any shortfall into the next month',
    access: 'admin',
    ownerOnly: true,
    params: monthParam,
    /** expectedTotalNet: the total the owner confirmed; refused with TOTAL_CHANGED if pay changed meanwhile. */
    body: z.object({ expectedTotalNet: z.number().min(0).optional() }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await assertMonthEnded(user.orgId, params.month, 'approved');
      const org = await one('SELECT name FROM organizations WHERE id = $1', [user.orgId]);
      const outbox = new Outbox();
      const result = await tx(async (db) => {
        // Exclusive month lock first: changes already under way (attendance, leave, overtime, adjustments)
        // commit before it is granted, and new ones wait, so what is computed below is what gets frozen.
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive');
        const rows = await approvableRows(user.orgId, params.month, db);
        const total = rows.reduce((n, r) => n + r.result!.net, 0);
        const fp = payrollFingerprint(rows);
        const pending = await pendingRequest(user.orgId, params.month, db);
        if (!pending && (await hasActiveAccountant(user.orgId, db))) {
          throw conflict('NO_PENDING_REQUEST', 'This month has not been sent for approval. Your accountant (or you) sends it for approval first.');
        }
        if (pending && pending.fingerprint !== fp.fingerprint) {
          throw conflict('CHANGED_SINCE_REQUEST', 'Pay changed after this month was sent for approval. Check the new totals and send it for approval again.', { requestId: pending.id, ...changesSince(pending, fp) });
        }
        if (body.expectedTotalNet !== undefined && Math.abs(body.expectedTotalNet - total) >= 0.5) {
          throw conflict('TOTAL_CHANGED', 'Pay changed since you reviewed it. Check the new totals and approve again.', { expectedTotalNet: body.expectedTotalNet, totalNet: total });
        }

        // Shortfalls go into the next month, which must still be open (and stay so until this commits).
        const carries = rows.filter((r) => r.result!.carryForward > 0);
        const next = nextMonth(params.month);
        if (carries.length) {
          await lockPayrollMonth(user.orgId, next, db, 'exclusive'); // always this month, then the next: no lock cycle
          if (await one('SELECT 1 FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL', [user.orgId, next], db)) {
            throw conflict('NEXT_MONTH_APPROVED', `${carries.length} employee${carries.length > 1 ? 's have' : ' has'} deductions above this month's pay, to be carried into ${next}, which is already approved. Reopen ${next} first.`, { nextMonth: next });
          }
        }

        const { revision } = (await one('SELECT COALESCE(max(revision), 0) + 1 AS revision FROM payroll_runs WHERE org_id = $1 AND month = $2', [user.orgId, params.month], db))!;
        const run = await one(
          `INSERT INTO payroll_runs (org_id, month, status, total_net, employees, approved_by, revision) VALUES ($1,$2,'APPROVED',$3,$4,$5,$6) RETURNING *`,
          [user.orgId, params.month, total, rows.length, user.id, revision],
          db,
        );
        for (const r of rows) {
          await q(`INSERT INTO payslips (run_id, employee_id, month, net_amount, data) VALUES ($1,$2,$3,$4,$5)`, [run.id, r.employee.id, params.month, r.result!.net, JSON.stringify({ ...r, companyName: org.name, month: params.month })], db);
        }
        for (const r of carries) {
          // The unique index on live carries makes a second posting from this month impossible.
          await q(
            `INSERT INTO pay_adjustments (employee_id, month, kind, amount, note, created_by, source, carried_from_month, carried_from_run) VALUES ($1,$2,'DEDUCTION',$3,$4,$5,'CARRY_FORWARD',$6,$7)`,
            [r.employee.id, next, r.result!.carryForward, carryNote(params.month), user.id, params.month, run.id],
            db,
          );
        }
        // The request is decided; without one (no active accountant) it is recorded as made and approved by the owner.
        const requestId: string = pending
          ? (await one(`UPDATE payroll_approval_requests SET status = 'APPROVED', decided_by = $2, decided_at = now(), run_id = $3 WHERE id = $1 RETURNING id`, [pending.id, user.id, run.id], db))!.id
          : (
              await one(
                `INSERT INTO payroll_approval_requests (org_id, month, status, requested_by, snapshot, lines, fingerprint, direct, decided_by, decided_at, run_id)
                 VALUES ($1,$2,'APPROVED',$3,$4,$5,$6,true,$3,now(),$7) RETURNING id`,
                [user.orgId, params.month, user.id, JSON.stringify(fp.snapshot), JSON.stringify(fp.lines), fp.fingerprint, run.id],
                db,
              )
            )!.id;
        // Loan and advance instalments collected this month become repayments (voided again if the month is reopened).
        const loans = await postPayrollRepayments(run.id, params.month, user.orgId, user.id, rows, db);
        const carried = carries.reduce((n, r) => n + r.result!.carryForward, 0);
        await audit({ actor: user, action: 'payroll.approve', resourceType: 'payroll_run', resourceId: run.id, after: { month: params.month, employees: rows.length, totalNet: total, carriedForward: carried, carriedTo: carries.length ? next : null, requestId, direct: !pending, ...(loans.posted ? { loanRepayments: loans.posted, loansClosed: loans.closed } : {}) }, req }, db);
        if (pending && pending.requested_by !== user.id) {
          await notify(db, outbox, {
            type: 'PAYROLL_APPROVED',
            severity: 'INFO',
            orgId: user.orgId,
            recipientId: pending.requested_by,
            body: `${user.fullName} approved ${monthText(params.month)} payroll (net pay ${rupees(total)}). It can now be processed and the salary list downloaded.`,
            data: { month: params.month, requestId, runId: run.id },
            dedupeKey: `payroll-approved:${requestId}`,
          });
        }
        return { ...run, workflow: await monthWorkflow(user.orgId, params.month, db) };
      });
      outbox.flush();
      return result;
    },
  }),
  route({
    method: 'post',
    path: '/:month/reject',
    summary: 'Send a month waiting for approval back (owner; reason required): it returns to draft and the requester is told',
    access: 'admin',
    ownerOnly: true,
    params: monthParam,
    body: z.object({ reason: z.string().trim().min(3).max(500) }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      const outbox = new Outbox();
      const workflow = await tx(async (db) => {
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive'); // not at the same time as an approval
        const pending = await pendingRequest(user.orgId, params.month, db);
        if (!pending) throw conflict('NO_PENDING_REQUEST', 'This month is not waiting for approval.');
        await q(`UPDATE payroll_approval_requests SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_reason = $3 WHERE id = $1`, [pending.id, user.id, body.reason], db);
        await audit({ actor: user, action: 'payroll.reject', resourceType: 'payroll_approval_request', resourceId: pending.id, before: { month: params.month, ...pending.snapshot }, reason: body.reason, req }, db);
        if (pending.requested_by !== user.id) {
          await notify(db, outbox, {
            type: 'PAYROLL_REJECTED',
            severity: 'WARNING',
            orgId: user.orgId,
            recipientId: pending.requested_by,
            body: `${user.fullName} sent ${monthText(params.month)} payroll back: "${body.reason}"`,
            data: { month: params.month, requestId: pending.id },
            dedupeKey: `payroll-rejected:${pending.id}`,
          });
        }
        return monthWorkflow(user.orgId, params.month, db);
      });
      outbox.flush();
      return workflow;
    },
  }),
  route({
    method: 'post',
    path: '/:month/process',
    summary: 'Process an approved month: publishes the payslips to employees (idempotent)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    handler: async ({ params, user, req }) => {
      assertPayrollEnabled();
      const outbox = new Outbox();
      const out = await tx(async (db) => {
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive'); // not while it is being reopened
        const run = await currentRun(user.orgId, params.month, db);
        if (!run) throw conflict('NOT_APPROVED', 'This month is not approved (or was reopened). It can be processed once the owner approves it.');
        if (run.processed_at) return { alreadyProcessed: true, workflow: await monthWorkflow(user.orgId, params.month, db) };
        await q(`UPDATE payroll_runs SET processed_at = now(), processed_by = $2 WHERE id = $1`, [run.id, user.id], db);
        const slips = await q(`SELECT id, employee_id FROM payslips WHERE run_id = $1`, [run.id], db);
        for (const s of slips) {
          await notify(db, outbox, {
            type: 'PAYSLIP_PUBLISHED',
            severity: 'INFO',
            audience: 'EMPLOYEE',
            employeeId: s.employee_id,
            body: `Your payslip for ${monthText(params.month)} is ready.`,
            data: { month: params.month, payslipId: s.id },
            dedupeKey: `payslip-published:${s.id}`,
          });
        }
        await audit({ actor: user, action: 'payroll.process', resourceType: 'payroll_run', resourceId: run.id, after: { month: params.month, revision: run.revision, payslips: slips.length }, req }, db);
        return { alreadyProcessed: false, workflow: await monthWorkflow(user.orgId, params.month, db) };
      });
      outbox.flush();
      return out;
    },
  }),
  route({
    method: 'post',
    path: '/:month/paid',
    summary: 'Mark a processed month as paid',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    handler: async ({ params, user, req }) => {
      assertPayrollEnabled();
      // Under the month lock (as approve and reopen), so a reopen cannot slip in between the check and the update;
      // only the current run (not superseded) that is APPROVED and processed is marked.
      return tx(async (db) => {
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive');
        const run = await currentRun(user.orgId, params.month, db);
        if (!run) throw conflict('NOT_APPROVED', 'This month is not approved (or was reopened). Approve it before marking it paid.');
        if (run.status === 'PAID') throw conflict('ALREADY_PAID', 'This month is already marked as paid.');
        if (!run.processed_at) throw conflict('NOT_PROCESSED', 'Process this month (publish the payslips) before marking it paid.');
        const marked = await one(`UPDATE payroll_runs SET status = 'PAID', paid_at = now(), paid_by = $2 WHERE id = $1 AND superseded_at IS NULL AND status = 'APPROVED' RETURNING id`, [run.id, user.id], db);
        if (!marked) throw conflict('NOT_APPROVED', 'This month is not approved (or was reopened). Approve it before marking it paid.');
        await audit({ actor: user, action: 'payroll.paid', resourceType: 'payroll_run', resourceId: run.id, req }, db);
        return currentRun(user.orgId, params.month, db);
      });
    },
  }),
  route({
    method: 'post',
    path: '/:month/reopen',
    summary: 'Unlock an approved month: the run and its payslips stay as history, its carried-forward amounts and loan instalments are voided (reason required). Refused while a loan it collected was collected or closed by a later month (LATER_MONTH_COLLECTED: reopen those first, latest first) or closed by hand (LOAN_CLOSED_SINCE)',
    access: 'admin',
    ownerOnly: true,
    params: monthParam,
    body: z.object({ reason: z.string().trim().min(5).max(500) }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await tx(async (db) => {
        await lockPayrollMonth(user.orgId, params.month, db, 'exclusive');
        const run = await one(
          `UPDATE payroll_runs SET superseded_at = now(), superseded_by = $3, supersede_reason = $4 WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL RETURNING *`,
          [user.orgId, params.month, user.id, body.reason],
          db,
        );
        if (!run) throw notFound('Approved payroll');
        // The shortfalls this run carried forward are voided (kept, not deleted); approving again posts them anew.
        const next = nextMonth(params.month);
        const carries = await q(`SELECT id FROM pay_adjustments WHERE carried_from_run = $1 AND voided_at IS NULL`, [run.id], db);
        if (carries.length) {
          await lockPayrollMonth(user.orgId, next, db, 'exclusive');
          if (await one('SELECT 1 FROM payroll_runs WHERE org_id = $1 AND month = $2 AND superseded_at IS NULL', [user.orgId, next], db)) {
            throw conflict('NEXT_MONTH_APPROVED', `This month carried deductions into ${next}, which is already approved. Reopen ${next} first.`, { nextMonth: next });
          }
          await q(`UPDATE pay_adjustments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE carried_from_run = $1 AND voided_at IS NULL`, [run.id, user.id, `${params.month} reopened: ${body.reason}`], db);
        }
        // The loan instalments it collected are voided too: the loans stand as before the approval. Refused when a loan
        // moved on since (collected or closed by a later month, or closed by hand): the reopened month would lose it.
        await assertReopenKeepsLoans(run.id, params.month, db);
        const loans = await voidPayrollRepayments(run.id, params.month, user.orgId, user.id, body.reason, db);
        await audit({ actor: user, action: 'payroll.reopen', resourceType: 'payroll_run', resourceId: run.id, before: { status: run.status, totalNet: run.total_net, revision: run.revision, carriesVoided: carries.length, ...(loans.voided ? { loanRepaymentsVoided: loans.voided, loansReopened: loans.reopened } : {}) }, reason: body.reason, req }, db);
      });
      return { ok: true };
    },
  }),
  route({
    method: 'get',
    path: '/:month/history',
    summary: 'Every revision of a month, newest first, including superseded runs; view=steps: every workflow step (request, approve / reject, process, paid, reopen), oldest first',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: monthParam,
    query: z.object({ view: z.enum(['runs', 'steps']).default('runs') }),
    handler: async ({ params, query, user }) => {
      assertPayrollEnabled(); // totals and who approved them are payroll information too
      if (query.view === 'steps') {
        return { month: params.month, workflow: await monthWorkflow(user.orgId, params.month), steps: await historySteps(user.orgId, params.month) };
      }
      return q(
        `SELECT r.id, r.revision, r.status, r.total_net::float AS total_net, r.employees, r.approved_at, r.paid_at, r.superseded_at, r.supersede_reason,
                a.full_name AS approved_by_name, s.full_name AS superseded_by_name, r.processed_at, pr.full_name AS processed_by_name, pa.full_name AS paid_by_name,
                (SELECT q.id FROM payroll_approval_requests q WHERE q.run_id = r.id) AS request_id
         FROM payroll_runs r LEFT JOIN users a ON a.id = r.approved_by LEFT JOIN users s ON s.id = r.superseded_by
           LEFT JOIN users pr ON pr.id = r.processed_by LEFT JOIN users pa ON pa.id = r.paid_by
         WHERE r.org_id = $1 AND r.month = $2 ORDER BY r.revision DESC`,
        [user.orgId, params.month],
      );
    },
  }),
  route({
    method: 'get',
    path: '/:month/salary.csv',
    summary: 'Salary sheet for the month (CSV; format=xlsx|pdf) — only once the month is approved (409 NOT_APPROVED before); not a bank transfer file',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    raw: true,
    params: monthParam,
    query: z.object({ format: exportFormat }),
    handler: async ({ params, query, user, res, req }) => {
      assertPayrollEnabled();
      // The monthly salary list is released by the owner's approval (client requirement); the screens show the draft.
      await assertMonthApproved(user.orgId, params.month);
      const register = await buildRegister(user.orgId, params.month);
      const { head, table } = salarySheet(params.month, register);
      if (query.format !== 'csv') {
        const money = ['Rate', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay', 'Gross earnings', 'Carried forward from last month', 'PF (employee)', 'ESI (employee)', 'Professional tax', 'TDS', 'Total deductions', 'Carried forward to next month', 'Reimbursement', 'Loan EMI', 'PF wages'];
        return sendReportFile({ user, req, res }, {
          base: 'salary', format: query.format, query: { month: params.month, approved: !!register.run }, filename: `salary_${params.month}${register.run ? '' : '_draft'}`, title: `Salary sheet${register.run ? '' : ' (draft — not approved)'}`,
          headers: head, rows: table, types: { Month: 'text', ...Object.fromEntries(money.map((m) => [m, 'currency' as const])) }, sum: ['Hours worked', 'Overtime hours', ...money.slice(1)],
        });
      }
      await audit({ actor: user, action: 'report.export', resourceType: 'salary_csv', after: { month: params.month, rows: table.length, approved: !!register.run }, req });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="salary_${params.month}${register.run ? '' : '_draft'}.csv"`);
      // The first 16 columns are unchanged from earlier releases; the statutory breakdown follows them.
      res.send(
        toCsv(head, table),
      );
    },
  }),
]);


