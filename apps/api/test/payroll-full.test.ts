/**
 * Full payroll (client release): statutory settings and opt-outs, the payroll register, carry-forward of
 * shortfalls across approval / reopen / re-approval, approval computed under the month lock, and the
 * salary sheet. Payroll is on here (vitest.config.ts).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import type pg from 'pg';
import { getTenantPool, one, q, tx } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { calculatePay, EMPLOYEE_STATUTORY_DEFAULT, STATUTORY_OFF } from '../src/modules/payroll/calc.js';
import { salarySheet } from '../src/modules/payroll/payroll-files.js';
import { assertPayrollMonthOpen } from '../src/modules/payroll/guard.js';
import { carryNote, nextMonth, payslipLines, registerRow, registerTotals } from '../src/modules/payroll/payroll.service.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;
let sup: Awaited<ReturnType<typeof adminAgent>>;

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  const s = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) SELECT $1, password_hash, 'ADMIN', 'Site Supervisor', org_id FROM users WHERE id = $2 RETURNING id, email`, [`sup-${crypto.randomUUID()}@test.local`, base.adminId]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1,'SUPERVISOR',$2)`, [s.id, [base.workplaceId]]);
  sup = await adminAgent(app, s.email);
});
afterAll(async () => {
  await db.drop();
});

const post = (path: string, body: object = {}) => owner.agent.post(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const put = (path: string, body: object) => owner.agent.put(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const del = (path: string) => owner.agent.delete(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf);
const get = (path: string) => owner.agent.get(`/api/v1${path}`);

const monthsAgo = (n: number) => DateTime.utc().startOf('month').minus({ months: n });
const ym = (d: DateTime) => d.toFormat('yyyy-MM');
// ptGrossThreshold 0: PT on everyone with earnings when on, as these tests were written (the client's ₹25,000 rule is
// tested in payroll-statutory-rules.test.ts).
const OFF = { pfEnabled: false, esiEnabled: false, ptEnabled: false, ptGrossThreshold: 0 };
const ALL_ON = { pfEnabled: true, esiEnabled: true, ptEnabled: true };

async function newShift() {
  return (await one(
    `INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week, arrival_grace_minutes) VALUES ($1,$2,'09:00','17:00','UTC','{1,2,3,4,5,6,7}',10) RETURNING id`,
    [base.workplaceId, `Shift ${crypto.randomUUID().slice(0, 6)}`],
  )).id as string;
}
async function assign(employeeId: string, shiftId: string, from: string, to: string) {
  await q(`INSERT INTO employee_shift_assignments (employee_id, shift_id, effective_from, effective_to) VALUES ($1,$2,$3,$4)`, [employeeId, shiftId, from, to]);
}
/** A finished, verified shift on `date`, written through `db` when given (an open transaction). */
async function attended(employeeId: string, shiftId: string, date: string, db?: pg.PoolClient) {
  const at = (t: string) => `${date}T${t}:00Z`;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
     VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$6,'ENDED') RETURNING id`,
    [employeeId, shiftId, base.workplaceId, date, at('09:00'), at('17:00')],
    db,
  );
  await q(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, recorded_at)
     VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',$7)`,
    [employeeId, base.workplaceId, shiftId, s.id, date, crypto.randomUUID(), at('09:00')],
    db,
  );
}
async function closeDays(month: DateTime) {
  await q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, $4::date, interval '1 day') d ON CONFLICT DO NOTHING`,
    [DEFAULT_ORG_ID, base.adminId, month.toISODate(), month.endOf('month').toISODate()],
  );
}
const liveRow = async (month: string, employeeId: string) => (await get(`/payroll/${month}`).expect(200)).body.rows.find((r: any) => r.employee.id === employeeId);
const registerOf = async (month: string) => (await get(`/payroll/${month}/register`).expect(200)).body;
const setSettings = (s: object) => put('/payroll/settings', { ...OFF, ...s }).expect(200);

describe('statutory settings', () => {
  it('start with every deduction off and the documented defaults', async () => {
    expect((await get('/payroll/settings').expect(200)).body).toEqual({
      pfEnabled: false, pfEmployeeRate: 12, pfApplyWageCeiling: true, pfWageCeiling: 15000, pfBasicSharePercent: 50,
      esiEnabled: false, esiEmployeeRate: 0.75, esiGrossThreshold: 21000, ptEnabled: false, ptMonthlyAmount: 200,
      // Never saved (a company from before the client's rules): TDS typed per employee; PT, once on, above ₹25,000.
      ptGrossThreshold: 25000, tdsMode: 'MANUAL', tdsStandardDeduction: 75000, updatedAt: null,
    });
  });

  it('are the owner’s to change, validated and audited', async () => {
    expect((await sup.agent.put('/api/v1/payroll/settings').set('X-CSRF-Token', sup.csrf).send(ALL_ON).expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect((await sup.agent.get('/api/v1/payroll/settings').expect(403)).body.error.code).toBe('OWNER_ONLY');
    await put('/payroll/settings', { ...ALL_ON, pfEmployeeRate: 150 }).expect(400);
    await put('/payroll/settings', { ...ALL_ON, pfBasicSharePercent: 0 }).expect(400);
    const saved = (await setSettings({ ptEnabled: true, ptMonthlyAmount: 208 })).body;
    expect(saved).toMatchObject({ pfEnabled: false, ptEnabled: true, ptMonthlyAmount: 208, pfEmployeeRate: 12 });
    expect(saved.updatedAt).toBeTruthy();
    expect(await q(`SELECT 1 FROM audit_logs WHERE action = 'payroll.settings'`)).toHaveLength(1);
    await setSettings(OFF);
  });

  it('keep every field a save leaves out (a toggle does not reset a rate)', async () => {
    await put('/payroll/settings', { pfEmployeeRate: 10, pfApplyWageCeiling: false, esiGrossThreshold: 25000, ptMonthlyAmount: 175 }).expect(200);
    const s = (await put('/payroll/settings', { pfEnabled: true }).expect(200)).body;
    expect(s).toMatchObject({ pfEnabled: true, pfEmployeeRate: 10, pfApplyWageCeiling: false, esiEnabled: false, esiGrossThreshold: 25000, ptMonthlyAmount: 175 });
    const last = await one(`SELECT before_data, after_data FROM audit_logs WHERE action = 'payroll.settings' ORDER BY created_at DESC LIMIT 1`);
    expect(last.before_data).toMatchObject({ pfEnabled: false, pfEmployeeRate: 10 });
    expect(last.after_data).toMatchObject({ pfEnabled: true, pfEmployeeRate: 10, ptMonthlyAmount: 175 });
    await put('/payroll/settings', { ...OFF, pfEmployeeRate: 12, pfApplyWageCeiling: true, esiGrossThreshold: 21000, ptMonthlyAmount: 200 }).expect(200);
    expect((await get('/payroll/settings').expect(200)).body).toMatchObject({ pfEnabled: false, pfEmployeeRate: 12, pfApplyWageCeiling: true, esiGrossThreshold: 21000, ptMonthlyAmount: 200 });
  });
});

describe('pay setup with statutory choices', () => {
  it('saves opt-outs, TDS and a separate basic, and keeps them when an older form leaves them out', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const first = (await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 30000, pfOptOut: true, ptOptOut: true, tdsMonthly: 1500, basicMonthly: 12000 }).expect(200)).body;
    expect(first).toMatchObject({ pf_opt_out: true, esi_opt_out: false, pt_opt_out: true, tds_monthly: 1500, basic_monthly: 12000 });
    const kept = (await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 32000 }).expect(200)).body;
    expect(kept).toMatchObject({ amount: 32000, pf_opt_out: true, pt_opt_out: true, tds_monthly: 1500, basic_monthly: 12000 });
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 32000, basicMonthly: null }).expect(200)).body.basic_monthly).toBeNull();
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'DAILY', amount: 800, basicMonthly: 500 }).expect(400)).body.error.code).toBe('BASIC_MONTHLY_ONLY');
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 10000, basicMonthly: 12000 }).expect(400)).body.error.code).toBe('BASIC_ABOVE_SALARY');
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 30000, basicMonthly: 12000 }).expect(200);
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'DAILY', amount: 800 }).expect(200)).body.basic_monthly).toBeNull(); // only a monthly salary has one
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 30000, tdsMonthly: -1 }).expect(400);
  });

  it('checks a kept basic against a lowered salary (BASIC_ABOVE_SALARY), not only a basic sent now', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 30000, basicMonthly: 12000 }).expect(200);
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 10000 }).expect(400)).body.error.code).toBe('BASIC_ABOVE_SALARY');
    expect((await get(`/payroll/pay/${emp.id}`).expect(200)).body).toMatchObject({ amount: 30000, basic_monthly: 12000 }); // unchanged
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 12000 }).expect(200); // equal is fine
    expect((await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 10000, basicMonthly: null }).expect(200)).body.basic_monthly).toBeNull();
    await put(`/payroll/pay/${emp.id}`, { payType: 'DAILY', amount: 500 }).expect(200); // a daily wage drops the basic
  });
});

describe('statutory deductions through the API', () => {
  const month = ym(monthsAgo(11));
  let plain: { id: string };
  let optedOut: { id: string };
  let before: { plain: any; optedOut: any };

  beforeAll(async () => {
    plain = await createEmployee({ workplaceId: base.workplaceId });
    optedOut = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${plain.id}`, { payType: 'MONTHLY', amount: 20000 }).expect(200);
    await put(`/payroll/pay/${optedOut.id}`, { payType: 'MONTHLY', amount: 20000, pfOptOut: true, esiOptOut: true, ptOptOut: true }).expect(200);
    before = { plain: await liveRow(month, plain.id), optedOut: await liveRow(month, optedOut.id) };
  });

  it('leave existing numbers unchanged while off (regression)', async () => {
    const a = before.plain.attendance;
    // With the company's settings as saved (all off): the result records their thresholds too.
    const expected = calculatePay({ payType: 'MONTHLY', amount: 20000, otMultiplier: 1, hoursPerDay: 8 }, a, { advance: 0, bonus: 0, allowance: 0, deduction: 0 }, before.plain.statutorySettings, EMPLOYEE_STATUTORY_DEFAULT, { month });
    expect(before.plain.result).toEqual(expected);
    expect(before.plain.result).toMatchObject({ net: 20000, deductions: 0, pf: 0, esi: 0, professionalTax: 0, tds: 0 });
    expect(before.optedOut.result.net).toBe(20000);
  });

  it('are taken once the owner turns them on, each line separately, except for opted-out employees', async () => {
    await setSettings(ALL_ON);
    try {
      const on = await liveRow(month, plain.id);
      expect(on.result).toMatchObject({ gross: 20000, pf: 1200, esi: 150, professionalTax: 200, tds: 0, deductions: 1550, net: 18450 });
      expect(on.statutorySettings).toMatchObject({ pfEnabled: true, esiEnabled: true, ptEnabled: true });
      expect(on.lines).toEqual({
        earnings: [{ code: 'BASIC', label: 'Basic pay', amount: 20000 }],
        deductions: [
          { code: 'PF', label: 'Provident Fund (employee)', amount: 1200 },
          { code: 'ESI', label: 'ESI (employee)', amount: 150 },
          { code: 'PROFESSIONAL_TAX', label: 'Professional Tax', amount: 200 },
        ],
        gross: 20000, totalDeductions: 1550, netPay: 18450, carryForwardToNextMonth: 0,
      });
      expect((await liveRow(month, optedOut.id)).result).toMatchObject({ net: 20000, pf: 0, esi: 0, professionalTax: 0 });
      const reg = await registerOf(month);
      const row = reg.rows.find((r: any) => r.employeeId === plain.id);
      expect(row.deductions).toEqual({ advance: 0, other: 0, carriedForward: 0, pf: 1200, esi: 150, professionalTax: 200, tds: 0, total: 1550 });
    } finally {
      await setSettings(OFF);
    }
    expect((await liveRow(month, plain.id)).result).toEqual(before.plain.result);
  });
});

describe('payroll register', () => {
  const m = monthsAgo(10);
  const month = ym(m);
  let a: { id: string };
  let b: { id: string };
  let unpaid: { id: string };

  beforeAll(async () => {
    a = await createEmployee({ workplaceId: base.workplaceId });
    b = await createEmployee({ workplaceId: base.workplaceId });
    unpaid = await createEmployee({ workplaceId: base.workplaceId });
    await q(`UPDATE employee_profiles SET department = 'Stores' WHERE user_id = $1`, [a.id]);
    const shift = await newShift();
    await assign(b.id, shift, m.toISODate()!, m.plus({ days: 1 }).toISODate()!);
    await assign(unpaid.id, shift, m.toISODate()!, m.toISODate()!);
    await attended(b.id, shift, m.toISODate()!);
    await put(`/payroll/pay/${a.id}`, { payType: 'MONTHLY', amount: 30000, tdsMonthly: 1000 }).expect(200);
    await put(`/payroll/pay/${b.id}`, { payType: 'DAILY', amount: 900 }).expect(200);
    await post('/payroll/adjustments', { employeeId: a.id, month, kind: 'BONUS', amount: 2000 }).expect(201);
    await post('/payroll/adjustments', { employeeId: a.id, month, kind: 'ALLOWANCE', amount: 500 }).expect(201);
    await post('/payroll/adjustments', { employeeId: a.id, month, kind: 'ADVANCE', amount: 3000 }).expect(201);
    await post('/payroll/adjustments', { employeeId: a.id, month, kind: 'DEDUCTION', amount: 250 }).expect(201);
  });

  it('gives one structured row per paid employee, with totals, and lists who has no pay set', async () => {
    const reg = await registerOf(month);
    expect(reg).toMatchObject({ month, status: 'DRAFT', run: null });
    const ra = reg.rows.find((r: any) => r.employeeId === a.id);
    expect(ra).toMatchObject({
      department: 'Stores', payType: 'MONTHLY', rate: 30000, daysPayable: m.daysInMonth, lossOfPayDays: 0, status: 'DRAFT', payslipId: null,
      earnings: { basic: 30000, lossOfPay: 0, base: 30000, overtime: 0, bonus: 2000, allowance: 500, gross: 32500 },
      deductions: { advance: 3000, other: 250, carriedForward: 0, pf: 0, esi: 0, professionalTax: 0, tds: 1000, total: 4250 },
      netPay: 28250, carryForwardToNextMonth: 0,
    });
    expect(Object.keys(ra).sort()).toEqual(['carryForwardToNextMonth', 'daysInMonth', 'daysPayable', 'deductions', 'department', 'designation', 'earnings', 'employeeCode', 'employeeId', 'fullName', 'hoursWorked', 'lossOfPayDays', 'netPay', 'overtimeHours', 'payType', 'payslipId', 'rate', 'status']);
    const rb = reg.rows.find((r: any) => r.employeeId === b.id);
    expect(rb).toMatchObject({ payType: 'DAILY', daysPayable: 1, lossOfPayDays: 0, netPay: 900, earnings: { base: 900, gross: 900 } });
    expect(reg.withoutPaySetup.map((x: any) => x.employeeId)).toContain(unpaid.id);
    expect(reg.rows.some((r: any) => r.employeeId === unpaid.id)).toBe(false);
    // Totals are the sums of the rows.
    expect(reg.totals.employees).toBe(reg.rows.length);
    expect(reg.totals.netPay).toBe(reg.rows.reduce((n: number, r: any) => n + r.netPay, 0));
    expect(reg.totals.deductions.tds).toBe(reg.rows.reduce((n: number, r: any) => n + r.deductions.tds, 0));
    expect(reg.totals.earnings.bonus).toBe(reg.rows.reduce((n: number, r: any) => n + r.earnings.bonus, 0));
  });

  it('reads the frozen payslips once approved, unaffected by later settings changes', async () => {
    await closeDays(m);
    const draft = await registerOf(month);
    const run = (await post(`/payroll/${month}/approve`, { expectedTotalNet: draft.totals.netPay }).expect(200)).body;
    await setSettings(ALL_ON);
    try {
      const reg = await registerOf(month);
      expect(reg.status).toBe('APPROVED');
      expect(reg.run).toMatchObject({ id: run.id, revision: 1, status: 'APPROVED' });
      expect(reg.totals).toEqual(draft.totals);
      expect(reg.rows.every((r: any) => r.payslipId && r.status === 'APPROVED')).toBe(true);
      await post(`/payroll/${month}/process`).expect(200); // paid comes after processing (migration 037)
      await post(`/payroll/${month}/paid`).expect(200);
      expect((await registerOf(month)).rows[0].status).toBe('PAID');
    } finally {
      await setSettings(OFF);
    }
  });

  it('keeps the salary sheet’s existing columns and adds the statutory breakdown after them', async () => {
    const csv = (await get(`/payroll/${month}/salary.csv`).expect(200)).text;
    const [header, ...lines] = csv.trim().split(/\r?\n/);
    expect(header!.split(',').slice(0, 16)).toEqual(['Month', 'Status', 'Employee ID', 'Employee', 'Pay type', 'Rate', 'Payable days', 'Loss-of-pay days', 'Hours worked', 'Overtime hours', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay']);
    expect(header).toContain('PF (employee),ESI (employee),Professional tax,TDS,Total deductions,Carried forward to next month');
    const code = (await one(`SELECT employee_code FROM employee_profiles WHERE user_id = $1`, [a.id])).employee_code;
    const line = lines.find((l) => l.includes(code))!.split(',');
    // Column 15 "Advances + deductions" is every deduction together (statutory included), as in earlier releases.
    expect(line.slice(10, 16)).toEqual(['30000', '0', '0', '2500', '4250', '28250']);
    expect(line[22]).toBe('1000'); // TDS
    expect(line[23]).toBe('4250'); // total deductions
    expect(Number(line[17]) - Number(line[14])).toBe(Number(line[15])); // gross − col 15 = net
  });

  it('salary sheet golden header: the 16 earlier columns exactly, then the new ones', () => {
    const { head } = salarySheet('2026-01', { month: '2026-01', status: 'DRAFT', run: null, rows: [], totals: registerTotals([]) });
    expect(head).toEqual([
      'Month', 'Status', 'Employee ID', 'Employee', 'Pay type', 'Rate', 'Payable days', 'Loss-of-pay days', 'Hours worked', 'Overtime hours', 'Basic', 'Loss of pay', 'Overtime pay', 'Bonus + allowance', 'Advances + deductions', 'Net pay',
      'Department', 'Gross earnings', 'Carried forward from last month', 'PF (employee)', 'ESI (employee)', 'Professional tax', 'TDS', 'Total deductions', 'Carried forward to next month',
    ]);
  });

  it('salary sheet: Gross − "Advances + deductions" = Net pay with statutory deductions on', () => {
    const on = { ...STATUTORY_OFF, pfEnabled: true, esiEnabled: true, ptEnabled: true };
    const pay = { payType: 'MONTHLY' as const, amount: 20000, otMultiplier: 1.5, hoursPerDay: 8 };
    const att = { daysInMonth: 30, scheduled: 26, present: 24, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 2, workedMinutes: 24 * 480, overtimeMinutes: 240 };
    const result = calculatePay(pay, att, { advance: 2000, bonus: 1000, allowance: 0, deduction: 0 }, on, { ...EMPLOYEE_STATUTORY_DEFAULT, tdsMonthly: 500 });
    const d = { employee: { id: 'e1', fullName: 'X', employeeCode: 'E1' }, pay, attendance: att, adjustments: [], result };
    const row = registerRow(d, 'DRAFT');
    const { table } = salarySheet('2026-01', { month: '2026-01', status: 'DRAFT', run: null, rows: [row], totals: registerTotals([row]) });
    const line = table[0]!;
    expect(line[14]).toBe(result.deductions);
    expect(result.statutoryTotal).toBeGreaterThan(0);
    expect(Math.round((line[17] as number) - (line[14] as number))).toBe(line[15]);
    expect(line[15]).toBe(16196);
  });

  it('payslip lines show a capped statutory deduction as the amount withheld, noting what was due', () => {
    const pay = { payType: 'DAILY' as const, amount: 100, otMultiplier: 1, hoursPerDay: 8 };
    const att = { daysInMonth: 30, scheduled: 26, present: 1, paidLeave: 0, unpaidLeave: 0, holidays: 0, absent: 0, workedMinutes: 480, overtimeMinutes: 0 };
    const result = calculatePay(pay, att, { advance: 0, bonus: 0, allowance: 0, deduction: 0 }, { ...STATUTORY_OFF, ptEnabled: true }, { ...EMPLOYEE_STATUTORY_DEFAULT, tdsMonthly: 1000 });
    const d = { employee: { id: 'e1', fullName: 'X' }, pay, attendance: att, adjustments: [], result };
    const lines = payslipLines(d)!;
    expect(lines.deductions).toEqual([{ code: 'PROFESSIONAL_TAX', label: 'Professional Tax', amount: 100, note: "₹200 due; capped at this month's earnings" }]);
    expect(lines).toMatchObject({ gross: 100, totalDeductions: 100, netPay: 0, carryForwardToNextMonth: 0 });
    expect(registerRow(d, 'DRAFT').deductions).toMatchObject({ professionalTax: 100, tds: 0, total: 100 });
  });

  it('reads payslips approved before the breakdown existed', () => {
    const legacy = {
      employee: { id: 'e1', fullName: 'Old Slip', employeeCode: 'E1', department: null, designation: null },
      pay: { payType: 'MONTHLY', amount: 10000, otMultiplier: 1, hoursPerDay: 8 },
      attendance: { daysInMonth: 30, workedMinutes: 600 },
      adjustments: [{ kind: 'ADVANCE', amount: 1000 }, { kind: 'BONUS', amount: 300 }, { kind: 'DEDUCTION', amount: 50 }],
      result: { basic: 10000, payableDays: 29, lossOfPayDays: 1, lossOfPay: 333.33, overtimeHours: 0, overtimePay: 0, additions: 300, deductions: 1050, gross: 9966.67, net: 8917, carryForward: 0 },
    };
    const row = registerRow(legacy, 'PAID', 'slip');
    expect(row.earnings).toEqual({ basic: 10000, lossOfPay: 333.33, base: 9666.67, overtime: 0, bonus: 300, allowance: 0, gross: 9966.67 });
    expect(row.deductions).toEqual({ advance: 1000, other: 50, carriedForward: 0, pf: 0, esi: 0, professionalTax: 0, tds: 0, total: 1050 });
    expect(row).toMatchObject({ netPay: 8917, hoursWorked: 10, status: 'PAID', payslipId: 'slip' });
    expect(registerTotals([row, row]).netPay).toBe(17834);
    expect(registerTotals([]).deductions.pf).toBe(0);
  });
});

describe('carry-forward', () => {
  const A = ym(monthsAgo(4));
  const B = ym(monthsAgo(3));
  let emp: { id: string };
  let advanceId: string;
  const carries = () => q(`SELECT id, month, kind, amount::float AS amount, note, source, carried_from_month, voided_at FROM pay_adjustments WHERE employee_id = $1 AND source = 'CARRY_FORWARD' ORDER BY created_at`, [emp.id]);
  const live = () => carries().then((c) => c.filter((x) => !x.voided_at));

  beforeAll(async () => {
    emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 10000 }).expect(200);
    advanceId = (await post('/payroll/adjustments', { employeeId: emp.id, month: A, kind: 'ADVANCE', amount: 13000, note: 'Medical advance' }).expect(201)).body.id;
    await closeDays(monthsAgo(4));
    await closeDays(monthsAgo(3));
  });

  it('names the month it came from', () => {
    expect(carryNote('2026-03')).toBe('Carried forward from Mar 2026');
    expect(nextMonth('2026-12')).toBe('2027-01');
    expect(nextMonth('2026-09')).toBe('2026-10');
  });

  it('posts the shortfall into the next month as an automatic deduction when the month is approved', async () => {
    expect((await liveRow(A, emp.id)).result).toMatchObject({ net: 0, carryForward: 3000 });
    expect(await carries()).toEqual([]); // nothing posted before approval
    await post(`/payroll/${A}/approve`).expect(200);
    const [c] = await carries();
    expect(c).toMatchObject({ month: B, kind: 'DEDUCTION', amount: 3000, source: 'CARRY_FORWARD', carried_from_month: A, voided_at: null });
    expect(c.note).toBe(carryNote(A));
    const b = await liveRow(B, emp.id);
    expect(b.result).toMatchObject({ carriedForwardIn: 3000, otherDeductions: 0, net: 7000 });
    expect((await registerOf(B)).rows.find((r: any) => r.employeeId === emp.id).deductions).toMatchObject({ carriedForward: 3000, other: 0, total: 3000 });
    expect((await registerOf(A)).rows.find((r: any) => r.employeeId === emp.id)).toMatchObject({ netPay: 0, carryForwardToNextMonth: 3000 });
    const audit = await one(`SELECT after_data FROM audit_logs WHERE action = 'payroll.approve' ORDER BY created_at DESC LIMIT 1`);
    expect(audit.after_data).toMatchObject({ month: A, carriedTo: B });
  });

  it('cannot be removed by hand, through the API or in the database', async () => {
    const [c] = await live();
    expect((await del(`/payroll/adjustments/${c.id}`).expect(409)).body.error.code).toBe('CARRIED_FORWARD');
    await expect(q(`DELETE FROM pay_adjustments WHERE id = $1`, [c.id])).rejects.toThrow(/cannot be deleted/);
  });

  it('is voided when its month is reopened, and posted once again on re-approval', async () => {
    await post(`/payroll/${A}/reopen`, { reason: 'Advance amount was wrong' }).expect(200);
    expect(await live()).toEqual([]);
    expect((await carries())[0].voided_at).toBeTruthy();
    expect((await liveRow(B, emp.id)).result).toMatchObject({ carriedForwardIn: 0, net: 10000 });

    // Re-approving without changes posts the same carry once; reopening and approving again never doubles it.
    await post(`/payroll/${A}/approve`).expect(200);
    await post(`/payroll/${A}/reopen`, { reason: 'Second look at it' }).expect(200);
    await post(`/payroll/${A}/approve`).expect(200);
    expect((await live()).map((c) => c.amount)).toEqual([3000]);
    expect(await carries()).toHaveLength(3);
    expect((await liveRow(B, emp.id)).result.net).toBe(7000);

    // A corrected advance changes the carry.
    await post(`/payroll/${A}/reopen`, { reason: 'Advance was 11000' }).expect(200);
    await del(`/payroll/adjustments/${advanceId}`).expect(204);
    await post('/payroll/adjustments', { employeeId: emp.id, month: A, kind: 'ADVANCE', amount: 11000 }).expect(201);
    await post(`/payroll/${A}/approve`).expect(200);
    expect((await live()).map((c) => c.amount)).toEqual([1000]);
    expect((await liveRow(B, emp.id)).result.net).toBe(9000);
  });

  it('keeps the next month consistent: no reopening under an approved next month, no carry into one', async () => {
    await post(`/payroll/${B}/approve`).expect(200);
    expect((await post(`/payroll/${A}/reopen`, { reason: 'Try to change it' }).expect(409)).body.error.code).toBe('NEXT_MONTH_APPROVED');
    expect((await get(`/payroll/${A}`).expect(200)).body.run).not.toBeNull(); // nothing changed
    expect((await live()).map((c) => c.amount)).toEqual([1000]);

    await post(`/payroll/${B}/reopen`, { reason: 'Reopen to fix A first' }).expect(200);
    await post(`/payroll/${A}/reopen`, { reason: 'Now it can be reopened' }).expect(200);
    await post(`/payroll/${B}/approve`).expect(200); // without the carry, which is void
    expect((await post(`/payroll/${A}/approve`).expect(409)).body.error.code).toBe('NEXT_MONTH_APPROVED');
    expect((await get(`/payroll/${A}`).expect(200)).body.run).toBeNull();
    await post(`/payroll/${B}/reopen`, { reason: 'Let the carry in' }).expect(200);
    await post(`/payroll/${A}/approve`).expect(200);
    expect((await live()).map((c) => c.amount)).toEqual([1000]);
  });

  it('shows the employee the carried-forward line on their payslip', async () => {
    await post(`/payroll/${B}/approve`).expect(200);
    await post(`/payroll/${B}/process`).expect(200); // employees see processed months only (migration 037)
    const email = (await one(`SELECT email FROM users WHERE id = $1`, [emp.id])).email;
    const token = await mobileLogin(app, email);
    const mine = (await request(app).get('/api/v1/me/earnings').set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    const slip = mine.payslips.find((p: any) => p.month === B);
    const full = (await request(app).get(`/api/v1/me/payslips/${slip.id}`).set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    expect(full.data.result).toMatchObject({ carriedForwardIn: 1000, net: 9000, pf: 0, esi: 0, professionalTax: 0, tds: 0 });
    expect(full.data.adjustments.find((x: any) => x.source === 'CARRY_FORWARD')).toMatchObject({ amount: 1000, note: carryNote(A) });
    expect(full.lines.deductions).toEqual([{ code: 'CARRIED_FORWARD', label: 'Carried forward', amount: 1000, note: carryNote(A) }]);
    expect(full.lines).toMatchObject({ gross: 10000, totalDeductions: 1000, netPay: 9000 });
  });
});

describe('approval under the month lock', () => {
  const m = monthsAgo(7);
  const month = ym(m);

  it('waits for an attendance change under way and freezes it, and later changes find the month locked', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const shift = await newShift();
    const day1 = m.toISODate()!;
    const day2 = m.plus({ days: 1 }).toISODate()!;
    await assign(emp.id, shift, day1, day2);
    await attended(emp.id, shift, day1);
    await put(`/payroll/pay/${emp.id}`, { payType: 'DAILY', amount: 1000 }).expect(200);
    await closeDays(m);
    expect((await liveRow(month, emp.id)).result.net).toBe(1000);

    // An attendance change in progress: it has passed the "month open" check and not yet committed.
    let commit!: () => void;
    const gate = new Promise<void>((r) => (commit = r));
    let checked!: () => void;
    const passedCheck = new Promise<void>((r) => (checked = r));
    const change = tx(async (db) => {
      await assertPayrollMonthOpen(DEFAULT_ORG_ID, day2, db);
      checked();
      await gate;
      await attended(emp.id, shift, day2, db);
    });
    await passedCheck;

    let settled = false;
    const approval = post(`/payroll/${month}/approve`).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((r) => setTimeout(r, 1500));
    expect(settled).toBe(false); // the approval waits for the change instead of computing without it
    commit();
    await change;
    const res = await approval;
    expect(res.status).toBe(200);
    const slip = await one(`SELECT net_amount::float AS net FROM payslips WHERE run_id = $1 AND employee_id = $2`, [res.body.id, emp.id]);
    expect(slip.net).toBe(2000); // both days: the frozen payslip includes the change that was under way

    // After approval, a change to the month is refused.
    await expect(tx((db) => assertPayrollMonthOpen(DEFAULT_ORG_ID, day2, db))).rejects.toMatchObject({ code: 'MONTH_LOCKED' });
  }, 30_000);

  it('makes an adjustment added during an approval wait, then refuses it', async () => {
    const m2 = monthsAgo(8);
    const month2 = ym(m2);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 5000 }).expect(200);
    await closeDays(m2);
    const [approval, adjustment] = await Promise.all([post(`/payroll/${month2}/approve`), post('/payroll/adjustments', { employeeId: emp.id, month: month2, kind: 'BONUS', amount: 100 })]);
    expect(approval.status).toBe(200);
    // Either the bonus got in first and is frozen in the payslip, or it was refused because the month was locked.
    const slip = await one(`SELECT net_amount::float AS net FROM payslips WHERE run_id = $1 AND employee_id = $2`, [approval.body.id, emp.id]);
    if (adjustment.status === 201) expect(slip.net).toBe(5100);
    else {
      expect(adjustment.body.error.code).toBe('MONTH_LOCKED');
      expect(slip.net).toBe(5000);
    }
  }, 30_000);

  it('refuses when pay changed since the owner reviewed the total', async () => {
    const m3 = monthsAgo(9);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 5000 }).expect(200);
    await closeDays(m3);
    const reviewed = (await registerOf(ym(m3))).totals.netPay;
    await post('/payroll/adjustments', { employeeId: emp.id, month: ym(m3), kind: 'BONUS', amount: 100 }).expect(201);
    const res = await post(`/payroll/${ym(m3)}/approve`, { expectedTotalNet: reviewed }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'TOTAL_CHANGED', details: { expectedTotalNet: reviewed, totalNet: reviewed + 100 } });
    expect((await get(`/payroll/${ym(m3)}`).expect(200)).body.run).toBeNull();
    await post(`/payroll/${ym(m3)}/approve`, { expectedTotalNet: reviewed + 100 }).expect(200);
  });

  it('takes no connection besides its transaction while holding the lock, with the same numbers', async () => {
    const m4 = monthsAgo(12);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    const shift = await newShift();
    await assign(emp.id, shift, m4.toISODate()!, m4.endOf('month').toISODate()!);
    for (const d of [0, 1, 2]) await attended(emp.id, shift, m4.plus({ days: d }).toISODate()!);
    await put(`/payroll/pay/${emp.id}`, { payType: 'DAILY', amount: 700 }).expect(200);
    await closeDays(m4);
    const live = await registerOf(ym(m4));
    expect(live.rows.find((r: any) => r.employeeId === emp.id).netPay).toBe(2100);

    // Connections checked out of the company pool at once during the approval request.
    const pool = getTenantPool();
    let out = 0;
    let most = 0;
    const acquire = () => { out++; most = Math.max(most, out); };
    const release = () => { out--; };
    pool.on('acquire', acquire);
    pool.on('release', release);
    try {
      const res = await post(`/payroll/${ym(m4)}/approve`).expect(200);
      expect(res.body.total_net).toBe(live.totals.netPay); // identical to the live numbers
    } finally {
      pool.off('acquire', acquire);
      pool.off('release', release);
    }
    expect(most).toBe(1); // the day-by-day attendance lookups ran on the approval's own connection
    expect((await registerOf(ym(m4))).totals).toEqual(live.totals);
  });

  it('marks only the current approved run as paid: a reopened month answers 409 NOT_APPROVED', async () => {
    const m5 = monthsAgo(13);
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 5000 }).expect(200);
    await closeDays(m5);
    const run = (await post(`/payroll/${ym(m5)}/approve`).expect(200)).body;
    await post(`/payroll/${ym(m5)}/reopen`, { reason: 'Wrong salary' }).expect(200);
    expect((await post(`/payroll/${ym(m5)}/paid`).expect(409)).body.error.code).toBe('NOT_APPROVED');
    expect(await one(`SELECT status, paid_at FROM payroll_runs WHERE id = $1`, [run.id])).toEqual({ status: 'APPROVED', paid_at: null }); // superseded run untouched
    const again = (await post(`/payroll/${ym(m5)}/approve`).expect(200)).body;
    await post(`/payroll/${ym(m5)}/process`).expect(200);
    expect((await post(`/payroll/${ym(m5)}/paid`).expect(200)).body).toMatchObject({ id: again.id, status: 'PAID' });
    expect((await post(`/payroll/${ym(m5)}/paid`).expect(409)).body.error.code).toBe('ALREADY_PAID');
  });
});

describe('payslips with statutory lines', () => {
  const m = monthsAgo(6);
  const month = ym(m);

  it('freeze PF, ESI, PT and TDS as separate lines, for the owner and the employee', async () => {
    const emp = await createEmployee({ workplaceId: base.workplaceId });
    await put(`/payroll/pay/${emp.id}`, { payType: 'MONTHLY', amount: 20000, tdsMonthly: 500 }).expect(200);
    await post('/payroll/adjustments', { employeeId: emp.id, month, kind: 'ADVANCE', amount: 2000, note: 'Festival advance' }).expect(201);
    await closeDays(m);
    await setSettings(ALL_ON);
    let slipId: string;
    try {
      const run = (await post(`/payroll/${month}/approve`).expect(200)).body;
      slipId = (await one(`SELECT id FROM payslips WHERE run_id = $1 AND employee_id = $2`, [run.id, emp.id])).id;
    } finally {
      await setSettings(OFF);
    }
    const expected = [
      { code: 'PF', label: 'Provident Fund (employee)', amount: 1200 },
      { code: 'ESI', label: 'ESI (employee)', amount: 150 },
      { code: 'PROFESSIONAL_TAX', label: 'Professional Tax', amount: 200 },
      { code: 'TDS', label: 'TDS (income tax)', amount: 500 },
      { code: 'ADVANCE', label: 'Advance recovery', amount: 2000, note: 'Festival advance' },
    ];
    // Frozen: settings turned off after approval change nothing.
    const adminSlip = (await get(`/payroll/payslips/${slipId}`).expect(200)).body;
    expect(adminSlip.lines.deductions).toEqual(expected);
    expect(adminSlip.lines).toMatchObject({ gross: 20000, totalDeductions: 4050, netPay: 15950 });
    const month0 = (await get(`/payroll/${month}`).expect(200)).body.rows.find((r: any) => r.employee.id === emp.id);
    expect(month0.lines.deductions).toEqual(expected);

    const email = (await one(`SELECT email FROM users WHERE id = $1`, [emp.id])).email;
    const token = await mobileLogin(app, email);
    await post(`/payroll/${month}/process`).expect(200); // published to the employee (migration 037)
    const mine = (await request(app).get(`/api/v1/me/payslips/${slipId}`).set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    expect(mine.lines.deductions).toEqual(expected);
    expect(mine.data.result).toMatchObject({ pf: 1200, esi: 150, professionalTax: 200, tds: 500, net: 15950 });
    // This month's estimate carries the same lines (live, statutory off now: TDS and the pay only).
    const earnings = (await request(app).get('/api/v1/me/earnings').set({ Authorization: `Bearer ${token}` }).expect(200)).body;
    expect(earnings.estimate.lines.earnings[0]).toMatchObject({ code: 'BASIC', amount: 20000 });
    expect(earnings.estimate.lines.deductions.map((l: any) => l.code)).toEqual(['TDS']);
  });

  it('build the same lines from payslips approved before the breakdown existed', () => {
    const legacy = {
      employee: { id: 'e1', fullName: 'Old Slip' }, pay: { payType: 'MONTHLY', amount: 10000 }, attendance: { daysInMonth: 30, workedMinutes: 0 },
      adjustments: [{ kind: 'ADVANCE', amount: 1000, note: 'Loan' }, { kind: 'BONUS', amount: 300 }],
      result: { basic: 10000, payableDays: 29, lossOfPayDays: 1, lossOfPay: 333.33, overtimeHours: 0, overtimePay: 0, additions: 300, deductions: 1000, gross: 9966.67, net: 8967, carryForward: 0 },
    };
    expect(payslipLines(legacy)).toEqual({
      earnings: [
        { code: 'BASIC', label: 'Basic pay', amount: 10000 },
        { code: 'LOSS_OF_PAY', label: 'Loss of pay', amount: -333.33, note: '1 day' },
        { code: 'BONUS', label: 'Bonus', amount: 300 },
      ],
      deductions: [{ code: 'ADVANCE', label: 'Advance recovery', amount: 1000, note: 'Loan' }],
      gross: 9966.67, totalDeductions: 1000, netPay: 8967, carryForwardToNextMonth: 0,
    });
  });
});
