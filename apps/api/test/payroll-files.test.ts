/**
 * Payroll files (modules/payroll/payroll-files.ts): the register as Excel / PDF built from buildRegister, and the
 * payslip PDF for the owner and for the employee, with the payroll gates (server switch, plan, owner only) and audit.
 * Payroll is on here (vitest.config.ts).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { config } from '../src/config.js';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { rupeesInWords } from '../src/modules/payroll/payroll-files.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;
let sup: Awaited<ReturnType<typeof adminAgent>>;
let asha: { id: string; email: string };
let ben: { id: string; email: string };
let ashaSlip: string;
let benSlip: string;

const approvedMonth = DateTime.utc().startOf('month').minus({ months: 2 }).toFormat('yyyy-MM');
const draftMonth = DateTime.utc().startOf('month').minus({ months: 1 }).toFormat('yyyy-MM');

const bytes = (t: request.Test) =>
  t.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const post = (path: string, body: object = {}) => owner.agent.post(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const put = (path: string, body: object) => owner.agent.put(`/api/v1${path}`).set('X-CSRF-Token', owner.csrf).send(body);
const mediaBox = (pdf: Buffer) => pdf.toString('latin1').match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/)!.slice(1).map(Number);

beforeAll(async () => {
  db = await createTestDatabase();
  const base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  const s = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) SELECT $1, password_hash, 'ADMIN', 'Site Supervisor', org_id FROM users WHERE id = $2 RETURNING id, email`, [`sup-${crypto.randomUUID()}@test.local`, base.adminId]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1,'SUPERVISOR',$2)`, [s.id, [base.workplaceId]]);
  sup = await adminAgent(app, s.email);

  asha = await createEmployee({ workplaceId: base.workplaceId });
  ben = await createEmployee({ workplaceId: base.workplaceId });
  await q(`UPDATE users SET full_name = 'Asha Rao' WHERE id = $1`, [asha.id]);
  await q(`UPDATE employee_profiles SET department = 'Security', designation = 'Guard' WHERE user_id = $1`, [asha.id]);
  await put(`/payroll/pay/${asha.id}`, { payType: 'MONTHLY', amount: 30000, tdsMonthly: 500 }).expect(200);
  await put(`/payroll/pay/${ben.id}`, { payType: 'MONTHLY', amount: 12345.5 }).expect(200);
  await post('/payroll/adjustments', { employeeId: asha.id, month: approvedMonth, kind: 'BONUS', amount: 1000, note: 'Diwali' }).expect(201);
  await post('/payroll/adjustments', { employeeId: asha.id, month: approvedMonth, kind: 'ADVANCE', amount: 2000 }).expect(201);
  const first = DateTime.fromISO(`${approvedMonth}-01`);
  await q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, $4::date, interval '1 day') d ON CONFLICT DO NOTHING`,
    [DEFAULT_ORG_ID, base.adminId, first.toISODate(), first.endOf('month').toISODate()],
  );
  const run = (await post(`/payroll/${approvedMonth}/approve`).expect(200)).body;
  ashaSlip = (await one(`SELECT id FROM payslips WHERE run_id = $1 AND employee_id = $2`, [run.id, asha.id])).id;
  benSlip = (await one(`SELECT id FROM payslips WHERE run_id = $1 AND employee_id = $2`, [run.id, ben.id])).id;
});
afterAll(async () => {
  await db.drop();
});

describe('payroll register as a file', () => {
  it('xlsx: the register rows with ₹ money columns and a totals row equal to the register totals', async () => {
    const reg = (await owner.agent.get(`/api/v1/payroll/${approvedMonth}/register`).expect(200)).body;
    expect(reg.rows).toHaveLength(2); // JSON unchanged by default
    const res = await bytes(owner.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=xlsx`)).expect(200);
    expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="payroll_register_${approvedMonth}.xlsx"`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as any);
    const ws = wb.worksheets[0]!;
    let headerRow = 0;
    ws.eachRow((row, n) => { if (row.getCell(1).value === 'Employee ID' && !headerRow) headerRow = n; });
    expect(headerRow).toBeGreaterThan(0);
    const header = (ws.getRow(headerRow).values as unknown[]).slice(1);
    const net = header.indexOf('Net pay') + 1;
    const gross = header.indexOf('Gross earnings') + 1;
    const tds = header.indexOf('TDS') + 1;
    expect(net).toBeGreaterThan(0);
    const body: ExcelJS.Row[] = [];
    for (let n = headerRow + 1; n <= ws.rowCount; n++) if (ws.getRow(n).getCell(1).value != null) body.push(ws.getRow(n));
    expect(body).toHaveLength(3); // two employees and the totals
    const totals = body.at(-1)!;
    expect(totals.getCell(1).value).toBe('Total');
    expect(totals.getCell(net).value).toBe(reg.totals.netPay);
    expect(totals.getCell(gross).value).toBe(reg.totals.earnings.gross);
    expect(totals.getCell(tds).value).toBe(500);
    expect(body[0]!.getCell(net).numFmt).toContain('₹');
    expect(typeof body[0]!.getCell(net).value).toBe('number');
    const ashaRow = body.find((r) => r.getCell(2).value === 'Asha Rao')!;
    expect(ashaRow.getCell(net).value).toBe(reg.rows.find((r: any) => r.employeeId === asha.id).netPay);
  });

  it('pdf: landscape A4, audited; a month not yet approved has no file (migration 037)', async () => {
    const res = await bytes(owner.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=pdf`)).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    const [w, h] = mediaBox(res.body);
    expect(w).toBeGreaterThan(h); // landscape
    const audit = await one(`SELECT after_data FROM audit_logs WHERE action = 'report.export' AND resource_type = 'payroll_register_pdf' ORDER BY created_at DESC LIMIT 1`);
    expect(audit.after_data).toMatchObject({ month: approvedMonth, format: 'pdf', rows: 2, approved: true });
    // The salary list is released by the owner's approval: a draft month answers 409 NOT_APPROVED; its JSON stays.
    expect((await owner.agent.get(`/api/v1/payroll/${draftMonth}/register?format=xlsx`).expect(409)).body.error.code).toBe('NOT_APPROVED');
    expect((await owner.agent.get(`/api/v1/payroll/${draftMonth}/register`).expect(200)).body).toMatchObject({ status: 'DRAFT', draft: true });
    await owner.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=csv`).expect(400);
  });
});

describe('payslip PDF', () => {
  it('owner: an A4 portrait PDF, audited', async () => {
    const res = await bytes(owner.agent.get(`/api/v1/payroll/payslips/${ashaSlip}?format=pdf`)).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="payslip_.+\.pdf"$/);
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    const [w, h] = mediaBox(res.body);
    expect(h).toBeGreaterThan(w); // portrait
    expect(res.body.toString('latin1')).toContain('(GeoAttend)'); // document author
    const audit = await one(`SELECT resource_id, after_data FROM audit_logs WHERE action = 'report.export' AND resource_type = 'payslip_pdf' ORDER BY created_at DESC LIMIT 1`);
    expect(audit.resource_id).toBe(ashaSlip);
    expect(audit.after_data).toMatchObject({ month: approvedMonth, employeeId: asha.id });
    // JSON unchanged by default.
    expect((await owner.agent.get(`/api/v1/payroll/payslips/${ashaSlip}`).expect(200)).body.lines.netPay).toBeGreaterThan(0);
  });

  it('employee: their own payslip only, once the month is processed', async () => {
    const auth = { Authorization: `Bearer ${await mobileLogin(app, asha.email)}` };
    await request(app).get(`/api/v1/me/payslips/${ashaSlip}?format=pdf`).set(auth).expect(404);
    await post(`/payroll/${approvedMonth}/process`).expect(200);
    const mine = await bytes(request(app).get(`/api/v1/me/payslips/${ashaSlip}?format=pdf`).set(auth)).expect(200);
    expect(mine.headers['content-type']).toBe('application/pdf');
    expect(mine.body.subarray(0, 5).toString()).toBe('%PDF-');
    await request(app).get(`/api/v1/me/payslips/${benSlip}?format=pdf`).set(auth).expect(404);
    await request(app).get(`/api/v1/payroll/payslips/${ashaSlip}?format=pdf`).set(auth).expect(403);
  });

  it('keeps the payroll gates: owner only, the server switch and the plan', async () => {
    expect((await sup.agent.get(`/api/v1/payroll/payslips/${ashaSlip}?format=pdf`).expect(403)).body.error.code).toBe('OWNER_ONLY');
    expect((await sup.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=xlsx`).expect(403)).body.error.code).toBe('OWNER_ONLY');
    const auth = { Authorization: `Bearer ${await mobileLogin(app, asha.email)}` };

    config.payrollEnabled = false;
    try {
      for (const t of [() => owner.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=pdf`), () => owner.agent.get(`/api/v1/payroll/payslips/${ashaSlip}?format=pdf`), () => request(app).get(`/api/v1/me/payslips/${ashaSlip}?format=pdf`).set(auth)]) {
        expect((await t().expect(403)).body.error.code).toBe('PAYROLL_DISABLED');
      }
    } finally {
      config.payrollEnabled = true;
    }

    const before = (await one(`SELECT features FROM organizations WHERE id = $1`, [DEFAULT_ORG_ID])).features;
    await q(`UPDATE organizations SET features = COALESCE(features, '{}'::jsonb) || '{"payroll": false}'::jsonb WHERE id = $1`, [DEFAULT_ORG_ID]);
    try {
      expect((await owner.agent.get(`/api/v1/payroll/${approvedMonth}/register?format=xlsx`).expect(403)).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
      expect((await owner.agent.get(`/api/v1/payroll/payslips/${ashaSlip}?format=pdf`).expect(403)).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
      await request(app).get(`/api/v1/me/payslips/${ashaSlip}?format=pdf`).set(auth).expect(404);
    } finally {
      await q(`UPDATE organizations SET features = $2 WHERE id = $1`, [DEFAULT_ORG_ID, before]);
    }
  });

  it('writes the net pay in words (Indian numbering)', () => {
    expect(rupeesInWords(12345.5)).toBe('Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only');
    expect(rupeesInWords(2512000)).toBe('Rupees Twenty Five Lakh Twelve Thousand Only');
    expect(rupeesInWords(0)).toBe('Rupees Zero Only');
    expect(rupeesInWords(10_00_00_000)).toBe('Rupees Ten Crore Only');
  });
});
