/**
 * The client's statutory rules through the API: the PT gross threshold and TDS mode settings, an employee's manual-TDS
 * override, automatic TDS projected from the financial year's approved months, payslips frozen at approval, and the
 * approval fingerprint covering the new settings. Payroll is on here (vitest.config.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { adminAgent, createEmployee, createTestDatabase, PASSWORD, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
});
afterAll(async () => {
  await db.drop();
});

const post = (path: string, body: object = {}) => owner.agent.post(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const put = (path: string, body: object) => owner.agent.put(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const get = (path: string) => owner.agent.get(`/api/v1${path}`);
const closeMonth = (month: string) =>
  q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}'
     FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day')::date, interval '1 day') d ON CONFLICT DO NOTHING`,
    [DEFAULT_ORG_ID, base.adminId, `${month}-01`],
  );
const rowOf = async (month: string, employeeId: string) => (await get(`/payroll/${month}`).expect(200)).body.rows.find((r: any) => r.employee.id === employeeId);

describe('settings', () => {
  it('a company that never saved them: every deduction off, TDS manual, PT threshold ₹25,000 ready for when PT is turned on', async () => {
    expect((await get('/payroll/settings').expect(200)).body).toMatchObject({ pfEnabled: false, ptEnabled: false, ptGrossThreshold: 25000, tdsMode: 'MANUAL', tdsStandardDeduction: 75000, updatedAt: null });
  });

  it('saves the PT threshold, TDS mode and standard deduction, validated and audited', async () => {
    await put('/payroll/settings', { tdsMode: 'SOMETIMES' }).expect(400);
    await put('/payroll/settings', { ptGrossThreshold: -1 }).expect(400);
    await put('/payroll/settings', { tdsStandardDeduction: 2_000_000 }).expect(400);
    const s = (await put('/payroll/settings', { pfEnabled: true, ptEnabled: true, ptGrossThreshold: 25000, tdsMode: 'AUTO', tdsStandardDeduction: 75000 }).expect(200)).body;
    expect(s).toMatchObject({ pfEnabled: true, ptEnabled: true, ptGrossThreshold: 25000, tdsMode: 'AUTO', tdsStandardDeduction: 75000 });
    // A save that leaves them out keeps them.
    expect((await put('/payroll/settings', { ptMonthlyAmount: 200 }).expect(200)).body).toMatchObject({ ptGrossThreshold: 25000, tdsMode: 'AUTO' });
    const last = await one(`SELECT after_data FROM audit_logs WHERE action = 'payroll.settings' ORDER BY created_at DESC LIMIT 1`);
    expect(last.after_data).toMatchObject({ ptGrossThreshold: 25000, tdsMode: 'AUTO', tdsStandardDeduction: 75000 });
  });

  it('saves an employee’s manual-TDS override and keeps it when a form leaves it out', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 50000 }).expect(200)).body).toMatchObject({ tds_manual: false, tds_monthly: 0 });
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 50000, tdsManual: true, tdsMonthly: 3000 }).expect(200)).body).toMatchObject({ tds_manual: true, tds_monthly: 3000 });
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 52000 }).expect(200)).body).toMatchObject({ tds_manual: true, tds_monthly: 3000 });
    expect((await get(`/payroll/pay/${emp.id}`).expect(200)).body.tds_manual).toBe(true);
  });
});

describe('the rules on live months (FY 2025-26, PF + PT on, TDS automatic)', () => {
  let low: { id: string };
  let high: { id: string };
  let override: { id: string };
  beforeAll(async () => {
    await put('/payroll/settings', { pfEnabled: true, esiEnabled: false, ptEnabled: true, ptGrossThreshold: 25000, ptMonthlyAmount: 200, tdsMode: 'AUTO', tdsStandardDeduction: 75000 }).expect(200);
    low = await createEmployee({ workplaceId: base.workplaceId });
    high = await createEmployee({ workplaceId: base.workplaceId });
    override = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${low.id}`, { payType: 'MONTHLY', amount: 24000 }).expect(200);
    await put(`/payroll/pay/${high.id}`, { payType: 'MONTHLY', amount: 150000 }).expect(200);
    await put(`/payroll/pay/${override.id}`, { payType: 'MONTHLY', amount: 150000, tdsManual: true, tdsMonthly: 4000 }).expect(200);
  });

  it('takes PT only above ₹25,000 gross', async () => {
    const r = await rowOf('2025-04', low.id);
    expect(r.result).toMatchObject({ gross: 24000, professionalTax: 0, pf: 1440, tds: 0 });
    expect(r.result.statutory.professionalTax).toMatchObject({ reason: 'BELOW_THRESHOLD', threshold: 25000 });
    // A bonus lifts the month above the threshold.
    const bonus = (await post('/payroll/adjustments', { employeeId: low.id, month: '2025-04', kind: 'BONUS', amount: 1500 }).expect(201)).body;
    expect((await rowOf('2025-04', low.id)).result).toMatchObject({ gross: 25500, professionalTax: 200 });
    await owner.agent.delete(`/api/v1/payroll/adjustments/${bonus.id}`).set('X-CSRF-Token', owner.csrf).expect(204);
  });

  it('projects TDS over the year, then from the approved months', async () => {
    const april = await rowOf('2025-04', high.id);
    // 1,50,000 × 12 − 75,000 = 17,25,000 → 1,50,800 for the year → 12,567 a month.
    expect(april.result.tds).toBe(12567);
    expect(april.result.statutory.tds).toMatchObject({ mode: 'AUTO', basis: { fy: '2025-26', monthsLeft: 12, grossToDate: 0, projectedTaxable: 1_725_000, annual: { total: 150_800 } } });
    expect((await rowOf('2025-04', override.id)).result).toMatchObject({ tds: 4000, statutory: { tds: { mode: 'EMPLOYEE_MANUAL', basis: null } } });

    await closeMonth('2025-04');
    await post('/payroll/2025-04/approve').expect(200);
    // May: April's frozen gross and TDS count; the rest of the year is projected at May's pay.
    const may = await rowOf('2025-05', high.id);
    expect(may.result.statutory.tds.basis).toMatchObject({ monthsLeft: 11, grossToDate: 150000, tdsToDate: 12567, projectedGross: 1_800_000 });
    expect(may.result.tds).toBe(Math.round((150_800 - 12_567) / 11));
    // A raise from May: the projection and the monthly amount follow.
    await put(`/payroll/pay/${high.id}`, { payType: 'MONTHLY', amount: 200000 }).expect(200);
    const raised = await rowOf('2025-05', high.id);
    expect(raised.result.statutory.tds.basis).toMatchObject({ projectedGross: 150000 + 200000 * 11, projectedTaxable: 2_275_000 });
  });

  it('keeps an approved month’s payslips frozen when the settings change', async () => {
    const before = (await q(`SELECT data FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE r.month = '2025-04' AND r.superseded_at IS NULL AND p.employee_id = $1`, [high.id]))[0]!.data;
    await put('/payroll/settings', { tdsStandardDeduction: 50000, ptGrossThreshold: 10000 }).expect(200);
    const slip = (await get('/payroll/2025-04').expect(200)).body.rows.find((r: any) => r.employee.id === high.id);
    expect(slip.result).toEqual(before.result);
    expect(slip.statutorySettings).toMatchObject({ tdsStandardDeduction: 75000, ptGrossThreshold: 25000 });
    // The draft month follows the new settings.
    expect((await rowOf('2025-05', low.id)).result.professionalTax).toBe(200);
    await put('/payroll/settings', { tdsStandardDeduction: 75000, ptGrossThreshold: 25000 }).expect(200);
  });

  it('includes the new settings in the approval fingerprint', async () => {
    await closeMonth('2025-05');
    await post('/payroll/2025-05/request-approval', {}).expect(201);
    await put('/payroll/settings', { tdsStandardDeduction: 70000 }).expect(200);
    expect((await post('/payroll/2025-05/approve').expect(409)).body.error.code).toBe('CHANGED_SINCE_REQUEST');
    await put('/payroll/settings', { tdsStandardDeduction: 75000 }).expect(200);
    await post('/payroll/2025-05/approve').expect(200);
    // Switching only the PT threshold changes the fingerprint too (it decides PT).
    await closeMonth('2025-06');
    await post('/payroll/2025-06/request-approval', {}).expect(201);
    await put('/payroll/settings', { ptGrossThreshold: 30000 }).expect(200);
    expect((await post('/payroll/2025-06/approve').expect(409)).body.error.code).toBe('CHANGED_SINCE_REQUEST');
    await put('/payroll/settings', { ptGrossThreshold: 25000 }).expect(200);
  });

  it('MANUAL mode keeps the typed amounts exactly as before', async () => {
    await put('/payroll/settings', { tdsMode: 'MANUAL' }).expect(200);
    await put(`/payroll/pay/${high.id}`, { payType: 'MONTHLY', amount: 150000, tdsMonthly: 2500 }).expect(200);
    const r = await rowOf('2025-06', high.id);
    expect(r.result).toMatchObject({ tds: 2500, statutory: { tds: { mode: 'MANUAL', basis: null } } });
    await put('/payroll/settings', { tdsMode: 'AUTO' }).expect(200);
  });

  it('adds PF wages to the register, its files and the salary sheet when PF was taken', async () => {
    const reg = (await get('/payroll/2025-04/register').expect(200)).body;
    const row = reg.rows.find((r: any) => r.employeeId === high.id);
    expect(row).toMatchObject({ pfWages: 15000, deductions: { pf: 1800, professionalTax: 200, tds: 12567 } });
    expect(reg.rows.find((r: any) => r.employeeId === low.id).pfWages).toBe(12000); // 50% of 24,000
    expect(reg.totals.pfWages).toBe(reg.rows.reduce((n: number, r: any) => n + (r.pfWages ?? 0), 0));
    const { registerTable, salarySheet } = await import('../src/modules/payroll/payroll-files.js');
    const keys = registerTable(reg).columns.map((c) => c.key);
    expect(keys.slice(keys.indexOf('gross'), keys.indexOf('gross') + 3)).toEqual(['gross', 'pfWages', 'pf']);
    const sheet = salarySheet('2025-04', reg);
    expect(sheet.head.at(-1)).toBe('PF wages'); // after the statutory breakdown; Reimbursement / Loan EMI follow it when present
    expect(sheet.head.slice(0, 16)).toEqual(['Month', 'Status', 'Employee ID', 'Employee', 'Pay type', 'Rate', 'Payable days', 'Loss-of-pay days', 'Hours worked', 'Overtime hours', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay']);
    const csv = (await get('/payroll/2025-04/salary.csv').expect(200)).text;
    expect(csv.split(/\r?\n/)[0]).toMatch(/,PF wages$/);
  });

  it('sends the basis of each deduction with payslips and live rows', async () => {
    const id = (await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE r.month = '2025-04' AND r.superseded_at IS NULL AND p.employee_id = $1`, [high.id])).id;
    const slip = (await get(`/payroll/payslips/${id}`).expect(200)).body;
    expect(slip.basis.map((b: any) => b.code)).toEqual(['PF', 'PROFESSIONAL_TAX', 'TDS']);
    expect(slip.basis[2].text).toBe('New regime, FY 2025-26: projected annual taxable income ₹17,25,000 (after standard deduction ₹75,000) → annual tax ₹1,50,800, deducted so far ₹0, this month ₹12,567 (12 months left)');
    expect((await rowOf('2025-07', low.id)).basis[1].text).toBe('PT not applied: gross ₹24,000 not above ₹25,000');
    const pdf = await get(`/payroll/payslips/${id}?format=pdf`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('a new company', () => {
  it('starts with PF on, PT ₹200 above ₹25,000 and TDS automatic', async () => {
    const agent = request.agent(app);
    const signup = await agent.post('/api/v1/auth/signup').send({ companyName: 'New Co', fullName: 'New Owner', email: `n-${crypto.randomUUID()}@new.test`, password: PASSWORD }).expect(201);
    const s = (await agent.get('/api/v1/payroll/settings').expect(200)).body;
    expect(s).toMatchObject({ pfEnabled: true, pfEmployeeRate: 12, pfApplyWageCeiling: true, pfWageCeiling: 15000, esiEnabled: false, ptEnabled: true, ptMonthlyAmount: 200, ptGrossThreshold: 25000, tdsMode: 'AUTO', tdsStandardDeduction: 75000 });
    // The owner changing one setting keeps the rest (a row was written at creation).
    const changed = (await agent.put('/api/v1/payroll/settings').set('X-CSRF-Token', signup.body.csrfToken).send({ ptMonthlyAmount: 208 }).expect(200)).body;
    expect(changed).toMatchObject({ pfEnabled: true, ptEnabled: true, ptMonthlyAmount: 208, tdsMode: 'AUTO' });
  });

  it('the creation step (sign-up, platform console, demo) writes them once and never overwrites; older companies have no row', async () => {
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Older Co') RETURNING id`)).id as string;
    expect(await one(`SELECT 1 AS x FROM payroll_settings WHERE org_id = $1`, [org])).toBeNull();
    const { writeNewCompanyPayrollSettings } = await import('../src/modules/payroll/defaults.js');
    await writeNewCompanyPayrollSettings(org);
    await q(`UPDATE payroll_settings SET pt_monthly_amount = 175 WHERE org_id = $1`, [org]);
    await writeNewCompanyPayrollSettings(org); // never overwrites what is saved
    expect(await one(`SELECT pf_enabled, pt_enabled, pt_monthly_amount::float AS pt, tds_mode FROM payroll_settings WHERE org_id = $1`, [org])).toEqual({ pf_enabled: true, pt_enabled: true, pt: 175, tds_mode: 'AUTO' });
  });
});
