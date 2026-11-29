/**
 * Payroll reports (docs/PAYROLL-REPORTS.md): bulk payslips of a month, YTD pay statement, reimbursements, PF statement and
 * IT statement. Owners and accountants company-wide (/payroll/reports/*); an employee their own YTD and IT statement
 * (/me/reports/*). Only official months count (payroll-reports.service.ts OFFICIAL_RUN_STATUSES); for an employee only
 * processed months (EMPLOYEE_SCOPE), as their payslips are published only then. Every route is
 * behind the per-user export limiter, and every file is audited.
 *
 * Mounted on /api/v1/payroll BEFORE the payroll router, whose `/:month` routes would otherwise take `/reports`.
 */
import { Router } from 'express';
import { z } from 'zod';
import { q } from '../../db/pool.js';
import { orgToday } from '../../lib/dates.js';
import type { AuthUser } from '../../lib/auth.js';
import { badRequest, HttpError, notFound } from '../../lib/errors.js';
import { mount, PAY_ADMINS, route } from '../../lib/http.js';
import { heavyExport } from '../../lib/busy.js';
import { assertInOrg } from '../../lib/tenancy.js';
import { exportLimiter } from '../reports/report-files.js';
import { assertOwnPayroll, assertPayrollEnabled } from './guard.js';
import { getPayrollSettings, payslipDetailsFor } from './payroll.service.js';
import { EMPLOYEE_SCOPE, fyMonths, fyOf, itStatement, officialRun, pfStatement, reimbursementReport, ytdStatement } from './payroll-reports.service.js';
import { sendBulkPayslips, sendItFile, sendPfFile, sendReimbursementFile, sendYtdFile } from './payroll-reports-files.js';

const fy = z.string().refine((v) => fyMonths(v) !== null, 'Expected a financial year such as 2026-27').optional();
/** A month, YYYY-MM (a date YYYY-MM-DD stands for its month). */
const monthValue = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/, 'Expected YYYY-MM').transform((v) => v.slice(0, 7));
const format = z.enum(['json', 'pdf', 'xlsx', 'csv']).default('json');
const statementQuery = z.object({ fy, employeeId: z.guid().optional(), format });
const ownQuery = z.object({ fy, format });
/** YTD only: `month` (YYYY-MM) ends the statement at that month of the financial year. */
const ytdQuery = statementQuery.extend({ month: monthValue.optional() });
const ownYtdQuery = ownQuery.extend({ month: monthValue.optional() });

const currentFy = async (orgId: string) => fyOf(await orgToday(orgId));

/** The FY a YTD statement is for, and the month it runs to (which must be one of that FY's months). */
async function ytdPeriod(orgId: string, q0: { fy?: string; month?: string }) {
  const year = q0.fy ?? (q0.month ? fyOf(q0.month) : await currentFy(orgId));
  if (q0.month && fyOf(q0.month) !== year) throw badRequest('BAD_PERIOD', `${q0.month} is not in financial year ${year} (April to March).`);
  return { fy: year, month: q0.month };
}

async function checkEmployee(orgId: string, employeeId: string | undefined) {
  if (employeeId) await assertInOrg('employee', employeeId, orgId);
}

export const payrollReportsRouter = Router();
mount(payrollReportsRouter, '/api/v1/payroll', 'payroll', [
  route({
    method: 'get',
    path: '/reports/payslips/:file',
    summary: "Every payslip of an approved month: YYYY-MM.pdf (one PDF, a payslip per page) or YYYY-MM.zip (a PDF per employee)",
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    raw: true,
    // Checked in the handler, after the payroll guard: while payroll is off every payroll route answers PAYROLL_DISABLED.
    params: z.object({ file: z.string() }),
    /** employeeIds: a comma-separated subset of the month's payslips. */
    query: z.object({ employeeIds: z.string().regex(/^[0-9a-fA-F-]{36}(,[0-9a-fA-F-]{36})*$/, 'Comma-separated employee ids').optional() }),
    handler: async ({ params, query, user, req, res }) => {
      assertPayrollEnabled();
      if (!/^\d{4}-(0[1-9]|1[0-2])\.(pdf|zip)$/.test(params.file)) throw badRequest('VALIDATION_FAILED', 'Expected YYYY-MM.pdf or YYYY-MM.zip');
      const [month, ext] = params.file.split('.') as [string, 'pdf' | 'zip'];
      const run = await officialRun(user.orgId, month);
      if (!run) throw new HttpError(404, 'NOT_APPROVED', 'This month has no approved payroll yet.');
      const only = query.employeeIds ? query.employeeIds.split(',') : null;
      const slips = await q(
        `SELECT p.id, p.month, p.employee_id, p.data, o.name AS company_name FROM payslips p JOIN payroll_runs r ON r.id = p.run_id JOIN organizations o ON o.id = r.org_id
         WHERE p.run_id = $1 AND ($2::uuid[] IS NULL OR p.employee_id = ANY($2::uuid[])) ORDER BY p.data->'employee'->>'fullName', p.employee_id`,
        [run.id, only],
      );
      if (!slips.length) throw notFound('Payslip');
      const docs = [];
      for (const s of slips) {
        docs.push({ id: s.id, month: s.month, status: run.status, paidAt: run.paid_at, companyName: s.company_name, data: s.data, details: await payslipDetailsFor(user.orgId, s.employee_id) });
      }
      await sendBulkPayslips({ user, req, res }, ext, month, docs);
    },
  }),
  route({
    method: 'get',
    path: '/reports/ytd',
    summary: 'Year-to-date pay statement (approved months): month by month gross, each earning and deduction, reimbursements, net, totals; `month` ends it at that month of the FY',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: ytdQuery,
    handler: async ({ query, user, req, res }) => {
      assertPayrollEnabled();
      await checkEmployee(user.orgId, query.employeeId);
      const p = await ytdPeriod(user.orgId, query);
      const st = await ytdStatement(user.orgId, p.fy, query.employeeId, undefined, {}, p.month);
      if (query.format === 'json') return st;
      await sendYtdFile({ user, req, res }, query.format, st, { fy: st.fy, month: p.month, employeeId: query.employeeId });
    },
  }),
  route({
    method: 'get',
    path: '/reports/reimbursements',
    summary: 'Reimbursements paid with salary (approved months) by period and employee, with totals by employee and by month',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: z.object({ from: monthValue.optional(), to: monthValue.optional(), employeeId: z.guid().optional(), format }),
    handler: async ({ query, user, req, res }) => {
      assertPayrollEnabled();
      await checkEmployee(user.orgId, query.employeeId);
      const today = (await orgToday(user.orgId)).slice(0, 7);
      const from = query.from ?? fyMonths(fyOf(today))![0]!;
      const to = query.to ?? (today >= from ? today : from);
      if (to < from) throw badRequest('BAD_PERIOD', '"to" must not be before "from".');
      const r = await reimbursementReport(user.orgId, from, to, query.employeeId);
      if (query.format === 'json') return r;
      await sendReimbursementFile({ user, req, res }, query.format, r, { from, to, employeeId: query.employeeId });
    },
  }),
  route({
    method: 'get',
    path: '/reports/pf-statement',
    summary: 'PF statement for a financial year (approved months): PF wages, employee share, employer EPF and EPS (worked out for the statement), UAN and PF number; not an ECR or challan',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: statementQuery,
    handler: async ({ query, user, req, res }) => {
      assertPayrollEnabled();
      await checkEmployee(user.orgId, query.employeeId);
      const settings = await getPayrollSettings(user.orgId);
      const st = await pfStatement(user.orgId, query.fy ?? (await currentFy(user.orgId)), settings.pfEmployeeRate, query.employeeId);
      if (query.format === 'json') return st;
      await sendPfFile({ user, req, res }, query.format, st, { fy: st.fy, employeeId: query.employeeId });
    },
  }),
  route({
    method: 'get',
    path: '/reports/it-statement',
    summary: 'Income tax statement for a financial year (approved months): PAN, taxable gross (reimbursements excluded), TDS by month; not Form 16',
    access: 'admin',
    afterAuth: [exportLimiter, heavyExport()],
    ownerOnly: true,
    allow: PAY_ADMINS,
    query: statementQuery,
    handler: async ({ query, user, req, res }) => {
      assertPayrollEnabled();
      await checkEmployee(user.orgId, query.employeeId);
      const st = await itStatement(user.orgId, query.fy ?? (await currentFy(user.orgId)), query.employeeId);
      if (query.format === 'json') return st;
      await sendItFile({ user, req, res }, query.format, st, { fy: st.fy, employeeId: query.employeeId });
    },
  }),
]);


export const meReportsRouter = Router();
mount(meReportsRouter, '/api/v1/me', 'me', [
  route({
    method: 'get',
    path: '/reports/ytd',
    summary: 'My year-to-date pay statement (processed months: those whose payslips are published)',
    access: 'employee',
    afterAuth: [exportLimiter, heavyExport()],
    query: ownYtdQuery,
    handler: async ({ query, user, req, res }) => {
      assertOwnPayroll(user, 'Statement'); // payroll on and in the company's plan (as /me/payslips), their own id only
      const p = await ytdPeriod(user.orgId, query);
      const st = await ytdStatement(user.orgId, p.fy, user.id, undefined, EMPLOYEE_SCOPE, p.month);
      if (query.format === 'json') return st;
      await sendYtdFile({ user, req, res }, query.format, st, { fy: st.fy, month: p.month, employeeId: user.id, own: true });
    },
  }),
  route({
    method: 'get',
    path: '/reports/it-statement',
    summary: 'My income tax statement (salary and TDS, processed months); not Form 16',
    access: 'employee',
    afterAuth: [exportLimiter, heavyExport()],
    query: ownQuery,
    handler: async ({ query, user, req, res }) => {
      assertOwnPayroll(user, 'Statement'); // payroll on and in the company's plan (as /me/payslips), their own id only
      const st = await itStatement(user.orgId, query.fy ?? (await currentFy(user.orgId)), user.id, undefined, EMPLOYEE_SCOPE);
      if (query.format === 'json') return st;
      await sendItFile({ user, req, res }, query.format, st, { fy: st.fy, employeeId: user.id, own: true });
    },
  }),
]);
