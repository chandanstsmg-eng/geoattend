/**
 * Reimbursements (migration 036): paid with salary, added to net pay only, never part of gross wages, so never PF,
 * ESI, PT or TDS wages. And the company details printed on payslips, with the employee's masked identity.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { calculatePay, EMPLOYEE_STATUTORY_DEFAULT, STATUTORY_OFF, type StatutorySettings } from '../src/modules/payroll/calc.js';
import { payslipLines, registerRow, registerTotals } from '../src/modules/payroll/payroll.service.js';
import { registerTable, salarySheet } from '../src/modules/payroll/payroll-files.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

const ON: StatutorySettings = { ...STATUTORY_OFF, pfEnabled: true, esiEnabled: true, ptEnabled: true };
const pay = { payType: 'MONTHLY' as const, amount: 20000, otMultiplier: 1, hoursPerDay: 8 };
const month = { daysInMonth: 30, scheduled: 26, present: 26, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 0, workedMinutes: 26 * 480, overtimeMinutes: 0 };
const none = { advance: 0, bonus: 0, allowance: 0, deduction: 0 };

describe('reimbursement in the calculation', () => {
  it('is added to net pay and nothing else: gross and every statutory deduction stay as without it', () => {
    const emp = { ...EMPLOYEE_STATUTORY_DEFAULT, tdsMonthly: 500 };
    const without = calculatePay(pay, month, none, ON, emp);
    const withR = calculatePay(pay, month, { ...none, reimbursement: 1750 }, ON, emp);
    expect(withR.gross).toBe(without.gross);
    expect(withR.deductions).toBe(without.deductions);
    for (const k of ['pf', 'esi', 'professionalTax', 'tds', 'statutoryTotal'] as const) expect(withR[k]).toBe(without[k]);
    expect(withR.statutory.pf.wages).toBe(without.statutory.pf.wages);
    expect(withR.statutory.esi.wages).toBe(without.statutory.esi.wages);
    expect(withR.net).toBe(without.net + 1750);
    expect(withR.reimbursement).toBe(1750);
    expect(without.reimbursement).toBe(0);
  });

  it('does not bring gross over the ESI threshold', () => {
    const near = { ...pay, amount: 20900 };
    const r = calculatePay(near, month, { ...none, reimbursement: 5000 }, ON);
    expect(r.statutory.esi.applied).toBe(true);
    expect(r.esi).toBe(calculatePay(near, month, none, ON).esi);
  });

  it('alone is not earnings: no PT or TDS in a month with nothing earned, and it is still paid', () => {
    const nothing = { ...month, present: 0, absent: 30 };
    const r = calculatePay(pay, nothing, { ...none, reimbursement: 800 }, ON, { ...EMPLOYEE_STATUTORY_DEFAULT, tdsMonthly: 500 });
    expect(r.gross).toBe(0);
    expect(r.statutoryTotal).toBe(0);
    expect(r.statutory.professionalTax.reason).toBe('NO_EARNINGS');
    expect(r.net).toBe(800);
  });

  it('is paid after recovering what deductions could not (so less is carried forward)', () => {
    const r = calculatePay({ ...pay, amount: 3000 }, month, { ...none, advance: 5000, reimbursement: 1500 }, STATUTORY_OFF);
    expect(r.net).toBe(0);
    expect(r.carryForward).toBe(500);
  });

  it('changes nothing when absent (existing numbers)', () => {
    const a = calculatePay(pay, month, { advance: 100, bonus: 200, allowance: 50, deduction: 10 }, ON);
    const b = calculatePay(pay, month, { advance: 100, bonus: 200, allowance: 50, deduction: 10, reimbursement: 0 }, ON);
    expect(b).toEqual(a);
  });

  it('appears in the register, the payslip lines and the files only when there is one', () => {
    const adjustments = [{ kind: 'REIMBURSEMENT', amount: 1750, note: 'Travel', source: 'MANUAL' }];
    const result = calculatePay(pay, month, { ...none, reimbursement: 1750 }, ON);
    const d = { employee: { id: 'e1', fullName: 'R', employeeCode: 'R1' }, pay, attendance: month, adjustments, result };
    const row = registerRow(d, 'DRAFT');
    expect(row.reimbursement).toBe(1750);
    expect(row.netPay).toBe(row.earnings.gross - row.deductions.total + 1750);
    expect(registerTotals([row]).reimbursement).toBe(1750);
    expect(payslipLines(d)!.reimbursements).toEqual([{ code: 'REIMBURSEMENT', label: 'Reimbursement', amount: 1750, note: 'Travel' }]);
    const register = { month: '2026-01', status: 'DRAFT' as const, run: null, rows: [row], totals: registerTotals([row]) };
    const sheet = salarySheet('2026-01', register);
    expect(sheet.head.at(-1)).toBe('Reimbursement');
    expect(sheet.table[0]!.at(-1)).toBe(1750);
    expect(registerTable(register).columns.map((c) => c.key).slice(-3)).toEqual(['reimbursement', 'net', 'carryOut']);
    // Without one: no key, no column.
    const plain = { ...d, adjustments: [], result: calculatePay(pay, month, none, ON) };
    expect(payslipLines(plain)!.reimbursements).toBeUndefined();
    const plainRegister = { ...register, rows: [registerRow(plain, 'DRAFT')], totals: registerTotals([registerRow(plain, 'DRAFT')]) };
    expect(salarySheet('2026-01', plainRegister).head).not.toContain('Reimbursement');
    expect(registerTable(plainRegister).columns.map((c) => c.key)).not.toContain('reimbursement');
  });
});

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;
let accountant: Awaited<ReturnType<typeof adminAgent>>;
let manager: Awaited<ReturnType<typeof adminAgent>>;
beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  for (const [access, sites] of [['ACCOUNTANT', []], ['MANAGER', [base.workplaceId]]] as const) {
    const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id, email`, [`${access}-${crypto.randomUUID()}@r.test`, await hashPassword(PASSWORD), access, DEFAULT_ORG_ID]);
    await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
    if (access === 'ACCOUNTANT') accountant = await adminAgent(app, u.email);
    else manager = await adminAgent(app, u.email);
  }
});
afterAll(async () => {
  await db.drop();
});
const send = (a: typeof owner, method: string, path: string, body?: object) => {
  const r = (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf);
  return method === 'get' ? r : r.send(body ?? {});
};

describe('payslip details and reimbursements through the API', () => {
  it('company payslip details: empty by default, validated, owner and accountant only, audited', async () => {
    expect((await send(owner, 'get', '/payroll/payslip-details').expect(200)).body).toEqual({
      legalName: null, registeredAddress: null, pfEstablishmentCode: null, esiEmployerCode: null, tan: null, companyPan: null, showBankOnPayslip: true, updatedAt: null,
    });
    for (const bad of [{ tan: 'BLR12345B' }, { companyPan: 'ABCDE12345' }, { esiEmployerCode: '1234' }, { pfEstablishmentCode: 'MH12345' }]) {
      expect((await send(owner, 'put', '/payroll/payslip-details', bad).expect(400)).body.error.code, JSON.stringify(bad)).toBe('VALIDATION_FAILED');
    }
    const saved = (await send(accountant, 'put', '/payroll/payslip-details', { legalName: 'Acme Facilities Pvt Ltd', registeredAddress: '12 MG Road, Bengaluru', pfEstablishmentCode: 'kn/blr/0012345/000', esiEmployerCode: '53000123450001001', tan: 'blra12345b', companyPan: 'AABCA1234C' }).expect(200)).body;
    expect(saved).toMatchObject({ legalName: 'Acme Facilities Pvt Ltd', pfEstablishmentCode: 'KNBLR0012345000', tan: 'BLRA12345B', showBankOnPayslip: true });
    expect(saved.updatedAt).toBeTruthy();
    // The statutory settings in the same row are untouched, and still answer exactly as before.
    expect((await send(owner, 'get', '/payroll/settings').expect(200)).body).toMatchObject({ pfEnabled: false, esiEnabled: false, ptEnabled: false, pfEmployeeRate: 12 });
    expect((await send(owner, 'put', '/payroll/payslip-details', { registeredAddress: null }).expect(200)).body).toMatchObject({ registeredAddress: null, legalName: 'Acme Facilities Pvt Ltd' });
    expect((await send(manager, 'get', '/payroll/payslip-details').expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'payroll.payslip_details'`)).toEqual({ n: 2 });
  });

  it('a reimbursement is added to net pay, shown on its own line, and frozen into the payslip with the payslip details', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const m = DateTime.utc().startOf('month').minus({ months: 2 }).toFormat('yyyy-MM');
    await send(owner, 'put', `/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 20000 }).expect(200);
    const before = (await send(owner, 'get', `/payroll/${m}`).expect(200)).body.rows.find((r: any) => r.employee.id === emp.id);
    await send(accountant, 'post', '/payroll/adjustments', { employeeId: emp.id, month: m, kind: 'REIMBURSEMENT', amount: 1250, note: 'Fuel' }).expect(201);
    const live = (await send(owner, 'get', `/payroll/${m}`).expect(200)).body.rows.find((r: any) => r.employee.id === emp.id);
    expect(live.result.gross).toBe(before.result.gross);
    expect(live.result.net).toBe(before.result.net + 1250);
    expect(live.lines.reimbursements).toEqual([{ code: 'REIMBURSEMENT', label: 'Reimbursement', amount: 1250, note: 'Fuel' }]);
    const reg = (await send(owner, 'get', `/payroll/${m}/register`).expect(200)).body;
    const row = reg.rows.find((r: any) => r.employeeId === emp.id);
    expect(row).toMatchObject({ reimbursement: 1250, netPay: live.result.net });
    expect(reg.totals.reimbursement).toBe(1250);
    // The salary sheet comes with approval (migration 037); checked below once approved.
    expect((await send(owner, 'get', `/payroll/${m}/salary.csv`).expect(409)).body.error.code).toBe('NOT_APPROVED');

    await send(owner, 'put', `/employees/${emp.id}/pay-identity`, { pan: 'ABCDE1234F', uan: '100123456789', bankName: 'HDFC Bank', bankIfsc: 'HDFC0001234', bankAccountNumber: '501004278391' }).expect(200);
    await q(`INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`, [DEFAULT_ORG_ID, base.adminId, `${m}-01`]);
    expect((await send(accountant, 'post', `/payroll/${m}/approve`).expect(403)).body.error.code).toBe('ACCESS_DENIED');
    // This company has an accountant: the month is sent for approval first (migration 037).
    expect((await send(owner, 'post', `/payroll/${m}/approve`).expect(409)).body.error.code).toBe('NO_PENDING_REQUEST');
    await send(accountant, 'post', `/payroll/${m}/request-approval`).expect(201);
    await send(owner, 'post', `/payroll/${m}/approve`).expect(200);
    const csv = (await send(accountant, 'get', `/payroll/${m}/salary.csv`).expect(200)).text;
    expect(csv.split(/\r?\n/)[0]).toMatch(/,Reimbursement$/);
    await send(accountant, 'post', `/payroll/${m}/process`).expect(200); // published to the employee
    const slip = await one(`SELECT p.id, p.net_amount::float AS net FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND r.superseded_at IS NULL`, [emp.id]);
    expect(slip.net).toBe(live.result.net);
    const admin = (await send(accountant, 'get', `/payroll/payslips/${slip.id}`).expect(200)).body;
    expect(admin.lines.reimbursements[0].amount).toBe(1250);
    expect(admin.payslipDetails).toEqual({
      company: { legalName: 'Acme Facilities Pvt Ltd', registeredAddress: null, pfEstablishmentCode: 'KNBLR0012345000', esiEmployerCode: '53000123450001001', tan: 'BLRA12345B', companyPan: 'AABCA1234C' },
      showBankOnPayslip: true,
      employee: { pfNumber: null, uan: '100123456789', esiNumber: null, pan: 'ABCDE1234F', paymentMode: 'BANK', bankName: 'HDFC Bank', bankIfsc: 'HDFC0001234', bankAccountMasked: 'XXXXXX8391' },
    });
    expect(JSON.stringify(admin)).not.toContain('501004278391');
    const pdf = await send(owner, 'get', `/payroll/payslips/${slip.id}?format=pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    // The employee's own copy; with bank details turned off, they are left out.
    await send(owner, 'put', '/payroll/payslip-details', { showBankOnPayslip: false }).expect(200);
    const token = await mobileLogin(app, emp.email);
    const mine = (await request(app).get(`/api/v1/me/payslips/${slip.id}`).set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    expect(mine.payslipDetails.employee).toMatchObject({ pan: 'ABCDE1234F', bankName: null, bankIfsc: null, bankAccountMasked: null });
    expect(mine.lines.reimbursements[0].amount).toBe(1250);
    await request(app).get(`/api/v1/me/payslips/${slip.id}?format=pdf`).set({ Authorization: `Bearer ${token}` }).expect(200);
  });
});
