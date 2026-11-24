/**
 * Salary advances and loans (docs/LOANS.md, migration 038).
 *
 * An employee asks from the phone (POST /me/loans), or an administrator raises a request for them (POST /loans). It
 * then goes up the chain SUPERVISOR → MANAGER → ACCOUNTANT (levels with nobody skipped; OWNER last when there is no
 * accountant; owners may act at any step). Each step approves (perhaps lowering the amount or the number of instalments)
 * or rejects (with a reason, which ends it). The accountant's approval is final and sets the interest rate, the
 * disbursement date and the first month payroll deducts the EMI. Every step is audited, on the request's timeline, and
 * notified: the next approvers, then the worker and everyone who acted.
 *
 * Accountants (and owners) also skip a month, record a lump sum, close a loan early and cancel one before anything was
 * collected. Payroll collects the instalments (payroll.service.ts computeMonth, loans.service.ts).
 */
import { Router } from 'express';
import { z } from 'zod';
import { one, q, tx, type Queryable } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import type { AuthUser } from '../../lib/auth.js';
import { orgToday } from '../../lib/dates.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { ALL_ADMINS, idParams, isoDate, mount, PAY_ADMINS, route } from '../../lib/http.js';
import { assertInOrg } from '../../lib/tenancy.js';
import { Outbox } from '../notifications/live-hub.js';
import { notify } from '../notifications/notify.js';
import { assertOwnPayroll, assertPayrollEnabled, assertPayrollMonthOpen } from '../payroll/guard.js';
import {
  approversAt, canAct, hasRepayments, raisedBy, SELF_APPROVAL, isFinalStage, LOAN_COLUMNS, LOAN_FROM, LOAN_SITE, loadLoans, loanDetail, MAX_INSTALMENTS, outstandingOf, resolveStage,
  stageAfter, startFor, summaries, visibleLoansSql, type LoanRow, type LoanType, type Stage,
} from './loans.service.js';
import { addMonths, emiFor, plan } from './schedule.js';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
const amount = z.number().positive().max(10_000_000).multipleOf(0.01);
const rate = z.number().min(0).max(60);
const reasonText = z.string().trim().min(3).max(500);
const LOAN_TYPES = ['ADVANCE', 'LOAN'] as const;
const STATUSES = ['PENDING', 'REJECTED', 'WITHDRAWN', 'ACTIVE', 'CLOSED', 'CANCELLED'] as const;

const requestBody = z
  .object({ type: z.enum(LOAN_TYPES), amount, instalments: z.number().int().min(1).max(60), reason: reasonText })
  .refine((b) => b.instalments <= MAX_INSTALMENTS[b.type], { message: 'An advance is repaid in at most 3 instalments', path: ['instalments'] });

const previewBody = z.object({ amount, annualRate: rate.default(0), instalments: z.number().int().min(1).max(60), firstMonth: month.optional() });

/** The role recorded on a step: the administrator's access, or EMPLOYEE. */
const roleOf = (u: AuthUser) => u.access ?? 'EMPLOYEE';
const inr = (n: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}`;
const what = (type: LoanType) => (type === 'ADVANCE' ? 'salary advance' : 'loan');

async function companyRate(orgId: string, db?: Queryable) {
  return Number((await one(`SELECT loan_default_rate FROM payroll_settings WHERE org_id = $1`, [orgId], db))?.loan_default_rate ?? 0);
}

async function step(db: Queryable, l: { id: string; org_id: string }, s: { stage?: Stage | null; action: string; actor?: AuthUser | null; amount?: number | null; instalments?: number | null; annualRate?: number | null; month?: string | null; comment?: string | null }) {
  await q(
    `INSERT INTO loan_steps (org_id, loan_id, stage, action, actor_id, actor_role, amount, instalments, annual_rate, month, comment) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [l.org_id, l.id, s.stage ?? null, s.action, s.actor?.id ?? null, s.actor ? roleOf(s.actor) : null, s.amount ?? null, s.instalments ?? null, s.annualRate ?? null, s.month ?? null, s.comment ?? null],
    db,
  );
}

/** Tells everyone who can act at `stage` (owners when the step is theirs), except whoever raised it. */
async function notifyApprovers(db: Queryable, outbox: Outbox, l: LoanRow & { employee_name?: string }, stage: Stage, key: string) {
  const to = (await approversAt(stage, l.employee_id, l.org_id, db)).filter((id) => id !== l.requested_by);
  const name = l.employee_name ?? (await one(`SELECT full_name FROM users WHERE id = $1`, [l.employee_id], db))?.full_name;
  for (const recipientId of to) {
    await notify(db, outbox, {
      type: 'LOAN_REQUESTED',
      severity: 'INFO',
      title: `${l.type === 'ADVANCE' ? 'Salary advance' : 'Loan'} request to approve`,
      body: `${name} asks for a ${what(l.type)} of ${inr(l.amount)} in ${l.instalments} instalment${l.instalments === 1 ? '' : 's'}: “${l.reason}”. It is at your step.`,
      employeeId: l.employee_id,
      recipientId,
      data: { loanId: l.id, stage },
      dedupeKey: `loan:${l.id}:${key}:${recipientId}`,
    });
  }
}

/** The final decision: the worker on the phone, and every administrator who raised or approved it (not `actor`). */
async function notifyDecision(db: Queryable, outbox: Outbox, l: LoanRow, actor: AuthUser, approved: boolean, detail: string, key: string) {
  await notify(db, outbox, {
    type: 'LOAN_DECIDED',
    severity: 'INFO',
    audience: 'EMPLOYEE',
    title: approved ? `${l.type === 'ADVANCE' ? 'Salary advance' : 'Loan'} approved` : `${l.type === 'ADVANCE' ? 'Salary advance' : 'Loan'} request not approved`,
    body: detail,
    employeeId: l.employee_id,
    data: { loanId: l.id },
    dedupeKey: `loan:${l.id}:${key}:employee`,
  });
  const earlier = await q(
    `SELECT DISTINCT st.actor_id FROM loan_steps st JOIN users u ON u.id = st.actor_id WHERE st.loan_id = $1 AND u.role = 'ADMIN' AND u.is_active AND st.actor_id <> $2`,
    [l.id, actor.id],
    db,
  );
  const name = (await one(`SELECT full_name FROM users WHERE id = $1`, [l.employee_id], db))?.full_name;
  for (const { actor_id } of earlier) {
    await notify(db, outbox, {
      type: 'LOAN_DECIDED',
      severity: 'INFO',
      title: approved ? 'Advance / loan approved' : 'Advance / loan rejected',
      body: `${name}: ${detail}`,
      employeeId: l.employee_id,
      recipientId: actor_id,
      data: { loanId: l.id },
      dedupeKey: `loan:${l.id}:${key}:${actor_id}`,
    });
  }
}

/**
 * Creates a request at the first step that has someone to act (from `from` on), records the skipped levels and tells
 * the approvers. Returns the new loan's id.
 */
async function createRequest(db: Queryable, outbox: Outbox, by: AuthUser, employeeId: string, body: z.infer<typeof requestBody>, from: Stage, req: any) {
  const { stage, skipped } = await resolveStage(from, employeeId, by.orgId, db);
  const l = await one<LoanRow>(
    `INSERT INTO loans (org_id, employee_id, type, status, stage, requested_amount, requested_instalments, amount, instalments, reason, requested_by)
     VALUES ($1,$2,$3,'PENDING',$4,$5,$6,$5,$6,$7,$8) RETURNING ${LOAN_COLUMNS.replace(/l\./g, '')}`,
    [by.orgId, employeeId, body.type, stage, body.amount, body.instalments, body.reason, by.id],
    db,
  );
  await step(db, l!, { action: 'REQUESTED', actor: by, amount: body.amount, instalments: body.instalments, comment: body.reason });
  for (const s of skipped) await step(db, l!, { stage: s, action: 'SKIPPED', comment: s === 'SUPERVISOR' ? 'No supervisor for this employee' : s === 'MANAGER' ? 'No manager for this workplace' : 'No accountant' });
  // An accountant's own request: the owner gives the final approval (nobody approves a request they raised).
  if (by.access === 'ACCOUNTANT') await step(db, l!, { stage: 'ACCOUNTANT', action: 'SKIPPED', comment: 'Raised by the accountant: the owner gives the final approval' });
  await audit({ actor: by, action: 'loan.request', resourceType: 'loan', resourceId: l!.id, after: { employeeId, ...body, stage, skipped: by.access === 'ACCOUNTANT' ? [...skipped, 'ACCOUNTANT'] : skipped }, req }, db);
  await notifyApprovers(db, outbox, l!, stage, 'requested');
  return l!.id;
}

/** The loan with what deciding who may act needs, locked for the rest of the transaction. */
async function lockLoan(id: string, db: Queryable) {
  const l = await one<LoanRow & { site_id: string | null; supervisor_id: string | null }>(`SELECT ${LOAN_COLUMNS}, ${LOAN_SITE} AS site_id, ep.supervisor_id FROM ${LOAN_FROM} WHERE l.id = $1 FOR UPDATE OF l`, [id], db);
  if (!l) throw notFound('Advance or loan');
  return l;
}

/** Within the caller's scope (team / sites / company) every request is visible at every stage; acting is checked apart. */
async function assertVisible(user: AuthUser, id: string) {
  if (user.access === 'OWNER') return;
  const ok = await one(`SELECT 1 FROM ${LOAN_FROM} WHERE l.id = $1 AND ${visibleLoansSql('$2', '$3', '$4', false)}`, [id, user.id, user.access, user.sites]);
  if (!ok) throw notFound('Advance or loan');
}

const detailFor = async (id: string, user: AuthUser) => (await loanDetail(id, user, user.orgId))!;

function pendingOrThrow(l: LoanRow) {
  if (l.status !== 'PENDING') throw conflict('LOAN_NOT_PENDING', 'This request has already been decided.');
}

export const loansRouter = Router();
mount(loansRouter, '/api/v1/loans', 'loans', [
  route({
    method: 'post',
    path: '/emi-preview',
    summary: 'EMI and repayment schedule for an amount, rate and number of instalments (nothing is saved)',
    access: 'admin',
    allow: ALL_ADMINS,
    body: previewBody,
    handler: async ({ body, user }) => {
      assertPayrollEnabled();
      const first = body.firstMonth ?? addMonths((await orgToday(user.orgId)).slice(0, 7));
      return { amount: body.amount, annualRate: body.annualRate, instalments: body.instalments, ...plan(body.amount, body.annualRate, body.instalments, first) };
    },
  }),
  route({
    method: 'get',
    path: '/settings',
    summary: "The company's default interest rate for loans (% a year; advances carry none)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    handler: async ({ user }) => {
      assertPayrollEnabled();
      const r = await one(`SELECT loan_default_rate::float AS rate, loan_settings_updated_at FROM payroll_settings WHERE org_id = $1`, [user.orgId]);
      return { defaultAnnualRate: r?.rate ?? 0, updatedAt: r?.loan_settings_updated_at ?? null };
    },
  }),
  route({
    method: 'put',
    path: '/settings',
    summary: "Change the company's default loan interest rate (used when the accountant does not set one; audited)",
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    body: z.object({ defaultAnnualRate: rate }),
    handler: async ({ body, user, req }) => {
      assertPayrollEnabled();
      return tx(async (db) => {
        const before = await companyRate(user.orgId, db);
        const r = await one(
          `INSERT INTO payroll_settings (org_id, loan_default_rate, loan_settings_updated_by, loan_settings_updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (org_id) DO UPDATE SET loan_default_rate = EXCLUDED.loan_default_rate, loan_settings_updated_by = EXCLUDED.loan_settings_updated_by, loan_settings_updated_at = now()
           RETURNING loan_default_rate::float AS rate, loan_settings_updated_at`,
          [user.orgId, body.defaultAnnualRate, user.id],
          db,
        );
        await audit({ actor: user, action: 'loan.settings', resourceType: 'organization', resourceId: user.orgId, before: { defaultAnnualRate: before }, after: body, req }, db);
        return { defaultAnnualRate: r.rate, updatedAt: r.loan_settings_updated_at };
      });
    },
  }),
  route({
    method: 'post',
    path: '/',
    summary: "Raise an advance or loan request for an employee (supervisors: their team; managers: their sites); it starts above the raiser's step (an accountant's goes to the owner), and the raiser never approves it",
    access: 'admin',
    allow: ALL_ADMINS,
    body: z.intersection(z.object({ employeeId: z.guid() }), requestBody),
    handler: async ({ body, user, req, res }) => {
      assertPayrollEnabled();
      await assertInOrg('employee', body.employeeId, user.orgId, user.sites);
      if (!(await one(`SELECT 1 FROM users WHERE id = $1 AND role = 'EMPLOYEE' AND is_active`, [body.employeeId]))) throw notFound('Employee');
      const outbox = new Outbox();
      const { employeeId, ...rest } = body;
      const id = await tx((db) => createRequest(db, outbox, user, employeeId, rest, startFor(user.access), req));
      outbox.flush();
      res.status(201);
      return detailFor(id, user);
    },
  }),
  route({
    method: 'get',
    path: '/',
    summary: 'Advance and loan requests at every stage: owners and accountants the company, managers their sites, supervisors their team (atMyStep=true: those the caller can act on now)',
    access: 'admin',
    allow: ALL_ADMINS,
    query: z.object({
      status: z.string().optional().transform((v, ctx) => {
        if (!v) return null;
        const list = v.split(',').map((s) => s.trim().toUpperCase());
        if (list.some((s) => !(STATUSES as readonly string[]).includes(s))) {
          ctx.addIssue({ code: 'custom', message: `status: one or more of ${STATUSES.join(', ')}` });
          return z.NEVER;
        }
        return list;
      }),
      type: z.enum(LOAN_TYPES).optional(),
      employeeId: z.guid().optional(),
      atMyStep: z.enum(['true', 'false']).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: async ({ query, user }) => {
      assertPayrollEnabled();
      const where = `l.org_id = $1 AND ${visibleLoansSql('$2', '$3', '$4', query.atMyStep === 'true')}
        AND ($5::text[] IS NULL OR l.status = ANY($5::text[])) AND ($6::text IS NULL OR l.type = $6) AND ($7::uuid IS NULL OR l.employee_id = $7)`;
      const params = [user.orgId, user.id, user.access, user.sites, query.status, query.type ?? null, query.employeeId ?? null];
      const rows = await loadLoans(where, params, `ORDER BY (l.status = 'PENDING') DESC, l.created_at DESC, l.id LIMIT ${query.limit} OFFSET ${query.offset}`);
      const total = (await one(`SELECT count(*)::int AS n FROM ${LOAN_FROM} WHERE ${where}`, params))!.n;
      return { items: await summaries(rows, user, user.orgId), total, limit: query.limit, offset: query.offset };
    },
  }),
  route({
    method: 'get',
    path: '/:id',
    summary: 'One advance or loan: terms, timeline of every step, schedule, repayments and skipped months',
    access: 'admin',
    allow: ALL_ADMINS,
    params: idParams,
    scope: 'loan',
    handler: async ({ params, user }) => {
      assertPayrollEnabled();
      await assertVisible(user, params.id);
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/approve',
    summary: "Approve at your step (optionally lowering the amount or instalments). The accountant's approval is final and sets the rate, disbursement date and first deduction month. 403 SELF_APPROVAL for a request you raised or an earlier step of which you approved (owners excepted)",
    access: 'admin',
    allow: ALL_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({
      amount: amount.optional(),
      instalments: z.number().int().min(1).max(60).optional(),
      comment: z.string().trim().max(500).optional(),
      annualRate: rate.optional(),
      disbursedOn: isoDate.optional(),
      firstDeductionMonth: month.optional(),
    }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await assertVisible(user, params.id);
      const outbox = new Outbox();
      const today = await orgToday(user.orgId);
      const first = body.firstDeductionMonth ?? addMonths(today.slice(0, 7));
      await tx(async (db) => {
        const peek = await lockLoan(params.id, db);
        pendingOrThrow(peek);
        // Separation of duties: never one's own request (said before the step check, so the refusal says why), never
        // a second step of the same request (owners excepted).
        if (raisedBy(user, peek)) throw new HttpError(403, 'SELF_APPROVAL', SELF_APPROVAL.raised);
        if (!canAct(user, peek)) throw new HttpError(403, 'NOT_YOUR_STEP', `This request is at the ${peek.stage!.toLowerCase()}'s step.`);
        if (user.access !== 'OWNER' && (await one(`SELECT 1 FROM loan_steps WHERE loan_id = $1 AND actor_id = $2 AND action = 'APPROVED'`, [peek.id, user.id], db))) {
          throw new HttpError(403, 'SELF_APPROVAL', SELF_APPROVAL.approvedEarlier);
        }
        const final = isFinalStage(peek.stage!);
        // An owner may approve a request they raised (top authority); it is recorded on the step and in the audit.
        const ownRequest = peek.requested_by === user.id;
        const comment = [body.comment, ownRequest ? 'Approved by the owner who raised this request' : null].filter(Boolean).join(' · ') || null;
        if (!final && (body.annualRate !== undefined || body.disbursedOn !== undefined || body.firstDeductionMonth !== undefined)) {
          throw badRequest('TERMS_AT_FINAL_STEP', 'The interest rate, disbursement date and first deduction month are set by the accountant at the last step.');
        }
        if (body.amount !== undefined && body.amount > peek.amount) throw badRequest('AMOUNT_NOT_LOWER', `The amount can only be lowered (now ${inr(peek.amount)}).`);
        if (body.instalments !== undefined && body.instalments > peek.instalments) throw badRequest('INSTALMENTS_NOT_LOWER', `The number of instalments can only be lowered (now ${peek.instalments}).`);
        const newAmount = body.amount ?? peek.amount;
        const newInstalments = body.instalments ?? peek.instalments;
        const before = { stage: peek.stage, amount: peek.amount, instalments: peek.instalments };
        if (final) {
          if (first < today.slice(0, 7)) throw badRequest('MONTH_IN_PAST', 'The first deduction month cannot be before this month.');
          // Lock order: this request's row is already locked (peek, above) and the first deduction month's lock is taken
          // after it, the reverse of payroll approval (month, then ACTIVE loans). That cannot deadlock: the request is
          // still PENDING, so approval's "status = 'ACTIVE' ... FOR UPDATE" never waits for this row. Read again after.
          await assertPayrollMonthOpen(user.orgId, `${first}-01`, db);
          const l = await lockLoan(params.id, db);
          pendingOrThrow(l);
          const annualRate = l.type === 'ADVANCE' ? 0 : (body.annualRate ?? (await companyRate(user.orgId, db)));
          if (l.type === 'ADVANCE' && body.annualRate) throw badRequest('ADVANCE_NO_INTEREST', 'A salary advance carries no interest.');
          const emi = emiFor(newAmount, annualRate, newInstalments);
          const disbursedOn = body.disbursedOn ?? today;
          await q(
            `UPDATE loans SET status = 'ACTIVE', stage = NULL, amount = $2, instalments = $3, annual_rate = $4, emi = $5, disbursed_on = $6, first_deduction_month = $7,
               approved_by = $8, approved_at = now(), updated_at = now() WHERE id = $1`,
            [l.id, newAmount, newInstalments, annualRate, emi, disbursedOn, first, user.id],
            db,
          );
          await step(db, l, { stage: l.stage, action: 'APPROVED', actor: user, amount: newAmount, instalments: newInstalments, annualRate, month: first, comment });
          await audit({ actor: user, action: 'loan.approve', resourceType: 'loan', resourceId: l.id, before, after: { final: true, amount: newAmount, instalments: newInstalments, annualRate, emi, disbursedOn, firstDeductionMonth: first, comment: body.comment ?? null, ...(ownRequest ? { ownRequest: true } : {}) }, req }, db);
          const monthName = new Date(`${first}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
          const detail = `Your ${what(l.type)} of ${inr(newAmount)} is approved: ${newInstalments} instalment${newInstalments === 1 ? '' : 's'} of ${inr(emi)}${annualRate ? ` (interest ${annualRate}% a year)` : ''}, deducted from your salary from ${monthName}.`;
          await notifyDecision(db, outbox, l, user, true, detail, 'approved');
        } else {
          const { stage, skipped } = await resolveStage(stageAfter(peek.stage!), peek.employee_id, user.orgId, db);
          await q(`UPDATE loans SET stage = $2, amount = $3, instalments = $4, updated_at = now() WHERE id = $1`, [peek.id, stage, newAmount, newInstalments], db);
          await step(db, peek, { stage: peek.stage, action: 'APPROVED', actor: user, amount: newAmount, instalments: newInstalments, comment });
          for (const s of skipped) await step(db, peek, { stage: s, action: 'SKIPPED', comment: s === 'MANAGER' ? 'No manager for this workplace' : 'No accountant' });
          await audit({ actor: user, action: 'loan.approve', resourceType: 'loan', resourceId: peek.id, before, after: { final: false, nextStage: stage, skipped, amount: newAmount, instalments: newInstalments, comment: body.comment ?? null, ...(ownRequest ? { ownRequest: true } : {}) }, req }, db);
          const stepCount = (await one(`SELECT count(*)::int AS n FROM loan_steps WHERE loan_id = $1`, [peek.id], db))!.n;
          await notifyApprovers(db, outbox, { ...peek, amount: newAmount, instalments: newInstalments }, stage, `step${stepCount}`);
        }
      });
      outbox.flush();
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/reject',
    summary: 'Reject at your step (reason required); the request ends and the worker and earlier approvers are told',
    access: 'admin',
    allow: ALL_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ reason: reasonText }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await assertVisible(user, params.id);
      const outbox = new Outbox();
      await tx(async (db) => {
        const l = await lockLoan(params.id, db);
        pendingOrThrow(l);
        if (!canAct(user, l)) throw new HttpError(403, 'NOT_YOUR_STEP', `This request is at the ${l.stage!.toLowerCase()}'s step.`);
        await q(
          `UPDATE loans SET status = 'REJECTED', stage = NULL, rejected_by = $2, rejected_at = now(), rejected_stage = $3, rejection_reason = $4, updated_at = now() WHERE id = $1`,
          [l.id, user.id, l.stage, body.reason],
          db,
        );
        await step(db, l, { stage: l.stage, action: 'REJECTED', actor: user, comment: body.reason });
        await audit({ actor: user, action: 'loan.reject', resourceType: 'loan', resourceId: l.id, before: { stage: l.stage }, reason: body.reason, req }, db);
        await notifyDecision(db, outbox, l, user, false, `Your request for a ${what(l.type)} of ${inr(l.amount)} was not approved: “${body.reason}”`, 'rejected');
      });
      outbox.flush();
      return detailFor(params.id, user);
    },
  }),

  // ── accountant controls (owners and accountants) ──
  route({
    method: 'post',
    path: '/:id/skip',
    summary: 'Skip a month: nothing is collected and no interest is charged for it; later instalments move a month on',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ month, reason: reasonText }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await tx(async (db) => {
        await assertPayrollMonthOpen(user.orgId, `${body.month}-01`, db);
        const l = await lockLoan(params.id, db);
        if (l.status !== 'ACTIVE') throw conflict('LOAN_NOT_ACTIVE', 'Only a loan being repaid can skip a month.');
        if (body.month < l.first_deduction_month!) throw badRequest('BEFORE_FIRST_MONTH', `Deductions start in ${l.first_deduction_month}.`);
        if (await one(`SELECT 1 FROM loan_skips WHERE loan_id = $1 AND month = $2`, [l.id, body.month], db)) throw conflict('ALREADY_SKIPPED', `${body.month} is already skipped.`);
        await q(`INSERT INTO loan_skips (org_id, loan_id, month, reason, created_by) VALUES ($1,$2,$3,$4,$5)`, [l.org_id, l.id, body.month, body.reason, user.id], db);
        await step(db, l, { action: 'MONTH_SKIPPED', actor: user, month: body.month, comment: body.reason });
        await audit({ actor: user, action: 'loan.skip_month', resourceType: 'loan', resourceId: l.id, after: { month: body.month }, reason: body.reason, req }, db);
      });
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/unskip',
    summary: 'Collect in a month that was skipped after all (open months only)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ month }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      await tx(async (db) => {
        await assertPayrollMonthOpen(user.orgId, `${body.month}-01`, db);
        const l = await lockLoan(params.id, db);
        const gone = await one(`DELETE FROM loan_skips WHERE loan_id = $1 AND month = $2 RETURNING id`, [l.id, body.month], db);
        if (!gone) throw notFound('Skipped month');
        await step(db, l, { action: 'MONTH_UNSKIPPED', actor: user, month: body.month });
        await audit({ actor: user, action: 'loan.unskip_month', resourceType: 'loan', resourceId: l.id, after: { month: body.month }, req }, db);
      });
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/repayment',
    summary: 'Record a lump-sum repayment outside payroll (all to principal; the EMI stays, so the schedule gets shorter)',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ amount, paidOn: isoDate.optional(), note: z.string().trim().max(300).optional() }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      const paidOn = body.paidOn ?? (await orgToday(user.orgId));
      await tx(async (db) => {
        const l = await lockLoan(params.id, db);
        if (l.status !== 'ACTIVE') throw conflict('LOAN_NOT_ACTIVE', 'Only a loan being repaid can take a repayment.');
        const outstanding = await outstandingOf(l, db);
        if (body.amount > outstanding) throw badRequest('MORE_THAN_OUTSTANDING', `Only ${inr(outstanding)} is outstanding.`, { outstanding });
        await q(`INSERT INTO loan_repayments (org_id, loan_id, source, paid_on, amount, principal, note, created_by) VALUES ($1,$2,'MANUAL',$3,$4,$4,$5,$6)`, [l.org_id, l.id, paidOn, body.amount, body.note || null, user.id], db);
        await step(db, l, { action: 'REPAYMENT', actor: user, amount: body.amount, comment: body.note || null });
        const repaid = body.amount >= outstanding;
        if (repaid) {
          await q(`UPDATE loans SET status = 'CLOSED', closed_at = now(), closed_by = $2, close_reason = 'REPAID', updated_at = now() WHERE id = $1`, [l.id, user.id], db);
          await step(db, l, { action: 'CLOSED', actor: user, comment: 'Repaid in full' });
        }
        await audit({ actor: user, action: 'loan.repayment', resourceType: 'loan', resourceId: l.id, after: { amount: body.amount, paidOn, note: body.note ?? null, outstandingBefore: outstanding, closed: repaid }, req }, db);
      });
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/close',
    summary: 'Close a loan early: records the final repayment (default: everything outstanding); anything left is written off',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ reason: reasonText, amount: z.number().min(0).max(10_000_000).multipleOf(0.01).optional(), paidOn: isoDate.optional() }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      const paidOn = body.paidOn ?? (await orgToday(user.orgId));
      await tx(async (db) => {
        const l = await lockLoan(params.id, db);
        if (l.status !== 'ACTIVE') throw conflict('LOAN_NOT_ACTIVE', 'Only a loan being repaid can be closed.');
        const outstanding = await outstandingOf(l, db);
        const paid = body.amount ?? outstanding;
        if (paid > outstanding) throw badRequest('MORE_THAN_OUTSTANDING', `Only ${inr(outstanding)} is outstanding.`, { outstanding });
        if (paid > 0) {
          await q(`INSERT INTO loan_repayments (org_id, loan_id, source, paid_on, amount, principal, note, created_by) VALUES ($1,$2,'MANUAL',$3,$4,$4,$5,$6)`, [l.org_id, l.id, paidOn, paid, `Closed early: ${body.reason}`.slice(0, 300), user.id], db);
          await step(db, l, { action: 'REPAYMENT', actor: user, amount: paid, comment: 'Final repayment' });
        }
        const writtenOff = Math.round((outstanding - paid) * 100) / 100;
        await q(`UPDATE loans SET status = 'CLOSED', closed_at = now(), closed_by = $2, close_reason = $3, written_off = $4, updated_at = now() WHERE id = $1`, [l.id, user.id, body.reason, writtenOff], db);
        await step(db, l, { action: 'CLOSED', actor: user, amount: writtenOff || null, comment: body.reason });
        await audit({ actor: user, action: 'loan.close', resourceType: 'loan', resourceId: l.id, after: { paid, writtenOff, paidOn, outstandingBefore: outstanding }, reason: body.reason, req }, db);
      });
      return detailFor(params.id, user);
    },
  }),
  route({
    method: 'post',
    path: '/:id/cancel',
    summary: 'Cancel a request, or an approved loan before anything was collected',
    access: 'admin',
    ownerOnly: true,
    allow: PAY_ADMINS,
    params: idParams,
    scope: 'loan',
    body: z.object({ reason: reasonText }),
    handler: async ({ params, body, user, req }) => {
      assertPayrollEnabled();
      const outbox = new Outbox();
      await tx(async (db) => {
        const l = await lockLoan(params.id, db);
        if (l.status !== 'PENDING' && l.status !== 'ACTIVE') throw conflict('LOAN_CLOSED', 'This request is already closed.');
        if (l.status === 'ACTIVE' && (await hasRepayments(l.id, db))) throw conflict('LOAN_HAS_REPAYMENTS', 'Something has already been repaid. Close the loan instead.');
        await q(`UPDATE loans SET status = 'CANCELLED', stage = NULL, cancelled_by = $2, cancelled_at = now(), cancel_reason = $3, updated_at = now() WHERE id = $1`, [l.id, user.id, body.reason], db);
        await step(db, l, { stage: l.stage, action: 'CANCELLED', actor: user, comment: body.reason });
        await audit({ actor: user, action: 'loan.cancel', resourceType: 'loan', resourceId: l.id, before: { status: l.status, stage: l.stage }, reason: body.reason, req }, db);
        await notifyDecision(db, outbox, l, user, false, `Your ${what(l.type)} of ${inr(l.amount)} was cancelled: “${body.reason}”`, 'cancelled');
      });
      outbox.flush();
      return detailFor(params.id, user);
    },
  }),
]);

// ── the employee's own ──

/** Every route: payroll switched on and in the company's plan (as /me/payslips and /me/reports), else 404. */
export const meLoansRouter = Router();
mount(meLoansRouter, '/api/v1/me', 'me', [
  route({
    method: 'post',
    path: '/loans/emi-preview',
    summary: 'EMI and repayment schedule for an amount and number of instalments (nothing is saved; the rate is set at approval)',
    access: 'employee',
    body: previewBody,
    handler: async ({ body, user }) => {
      assertOwnPayroll(user, 'Advance or loan');
      const first = body.firstMonth ?? addMonths((await orgToday(user.orgId)).slice(0, 7));
      return { amount: body.amount, annualRate: body.annualRate, instalments: body.instalments, ...plan(body.amount, body.annualRate, body.instalments, first) };
    },
  }),
  route({
    method: 'post',
    path: '/loans',
    summary: 'Ask for a salary advance or a loan; it goes to your supervisor, manager and accountant in turn',
    access: 'employee',
    body: requestBody,
    handler: async ({ body, user, req, res }) => {
      assertOwnPayroll(user, 'Advance or loan');
      const outbox = new Outbox();
      const id = await tx((db) => createRequest(db, outbox, user, user.id, body, 'SUPERVISOR', req));
      outbox.flush();
      res.status(201);
      return loanDetail(id, null, user.orgId);
    },
  }),
  route({
    method: 'get',
    path: '/loans',
    summary: 'Your advances and loans, newest first, with status and next instalment',
    access: 'employee',
    handler: async ({ user }) => {
      assertOwnPayroll(user, 'Advance or loan');
      return { items: await summaries(await loadLoans('l.employee_id = $1', [user.id], 'ORDER BY l.created_at DESC, l.id'), null, user.orgId) };
    },
  }),
  route({
    method: 'get',
    path: '/loans/:id',
    summary: 'One of your advances or loans: every step, the schedule and repayments',
    access: 'employee',
    params: idParams,
    handler: async ({ params, user }) => {
      assertOwnPayroll(user, 'Advance or loan');
      if (!(await one(`SELECT 1 FROM loans WHERE id = $1 AND employee_id = $2`, [params.id, user.id]))) throw notFound('Advance or loan');
      return loanDetail(params.id, null, user.orgId);
    },
  }),
  route({
    method: 'post',
    path: '/loans/:id/withdraw',
    summary: 'Withdraw a request that is still waiting for approval',
    access: 'employee',
    params: idParams,
    handler: async ({ params, user, req }) => {
      assertOwnPayroll(user, 'Advance or loan');
      await tx(async (db) => {
        const l = await one<LoanRow>(`SELECT ${LOAN_COLUMNS} FROM loans l WHERE l.id = $1 AND l.employee_id = $2 FOR UPDATE`, [params.id, user.id], db);
        if (!l) throw notFound('Advance or loan');
        pendingOrThrow(l);
        await q(`UPDATE loans SET status = 'WITHDRAWN', stage = NULL, cancelled_by = $2, cancelled_at = now(), cancel_reason = 'Withdrawn by the employee', updated_at = now() WHERE id = $1`, [l.id, user.id], db);
        await step(db, l, { stage: l.stage, action: 'WITHDRAWN', actor: user });
        await audit({ actor: user, action: 'loan.withdraw', resourceType: 'loan', resourceId: l.id, before: { stage: l.stage }, req }, db);
      });
      return loanDetail(params.id, null, user.orgId);
    },
  }),
]);
