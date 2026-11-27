/**
 * Payroll reports (payroll-reports.routes.ts): access by role, figures equal to the approved payslips, official months
 * only (a reopened or draft month never counts), masking in every file, reimbursements out of taxable gross, bulk
 * payslips, and company isolation.
 */
import crypto from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { DEFAULT_ORG_ID } from '../src/lib/tenancy.js';
import { hashPassword } from '../src/lib/password.js';
import { employerShares, fyMonths, fyOf, monthRange } from '../src/modules/payroll/payroll-reports.service.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, testSettings } from './helpers.js';

const FY = '2026-27';
const APR = '2026-04';
const MAY = '2026-05';
const JUN = '2026-06'; // approved, then reopened: not official
const JUL = '2026-07'; // never approved: draft
const AADHAAR = '987654321234';
const ACCOUNT = '501004278391';

type Agent = Awaited<ReturnType<typeof adminAgent>>;
let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
let owner: Agent;
let accountant: Agent;
let manager: Agent;
let supervisor: Agent;
let otherOwner: Agent;
let asha: { id: string; email: string };
let ben: { id: string; email: string };
let other: { id: string; email: string };
let ashaAuth: { Authorization: string };

const bytes = (t: request.Test) =>
  t.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const send = (a: Agent, method: 'post' | 'put', path: string, body: object = {}) => (a.agent as any)[method](`/api/v1${path}`).set('X-CSRF-Token', a.csrf).send(body);
const get = (a: Agent, path: string) => bytes(a.agent.get(`/api/v1${path}`));
const json = async (a: Agent, path: string) => JSON.parse((await get(a, path).expect(200)).body.toString());

async function addAdmin(access: string, sites: string[], orgId = DEFAULT_ORG_ID) {
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', $3, $4) RETURNING id, email`, [`${access}-${crypto.randomUUID()}@rep.test`, await hashPassword(PASSWORD), access, orgId]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, $2, $3)`, [u.id, access, sites]);
  return adminAgent(app, u.email);
}
async function closeDays(orgId: string, adminId: string, month: string) {
  await q(
    `INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, ($3::date + interval '1 month' - interval '1 day'), interval '1 day') d ON CONFLICT DO NOTHING`,
    [orgId, adminId, `${month}-01`],
  );
}

/** Accountant sends the month for approval, owner approves; `process`: the accountant then publishes the payslips. */
async function approveMonth(month: string, process: boolean) {
  await send(accountant, 'post', `/payroll/${month}/request-approval`).expect(201);
  await send(owner, 'post', `/payroll/${month}/approve`).expect(200);
  if (process) await send(accountant, 'post', `/payroll/${month}/process`).expect(200);
}

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
  owner = await adminAgent(app);
  accountant = await addAdmin('ACCOUNTANT', []);
  manager = await addAdmin('MANAGER', [base.workplaceId]);
  supervisor = await addAdmin('SUPERVISOR', [base.workplaceId]);

  asha = await createEmployee({ workplaceId: base.workplaceId });
  ben = await createEmployee({ workplaceId: base.workplaceId });
  await q(`UPDATE users SET full_name = 'Asha Rao' WHERE id = $1`, [asha.id]);
  await q(`UPDATE users SET full_name = 'Ben Das' WHERE id = $1`, [ben.id]);
  await q(`UPDATE employee_profiles SET designation = 'Guard', department = 'Security', joined_on = '2024-06-17' WHERE user_id = $1`, [asha.id]);
  await send(owner, 'put', '/payroll/settings', { pfEnabled: true, esiEnabled: true, ptEnabled: true }).expect(200);
  await send(owner, 'put', '/payroll/payslip-details', { legalName: 'Acme Facilities Pvt Ltd', pfEstablishmentCode: 'KNBLR0012345000', tan: 'BLRA12345B', companyPan: 'AABCA1234C' }).expect(200);
  await send(owner, 'put', `/payroll/pay/${asha.id}`, { payType: 'MONTHLY', amount: 30000, tdsMonthly: 500 }).expect(200);
  await send(owner, 'put', `/payroll/pay/${ben.id}`, { payType: 'MONTHLY', amount: 12000 }).expect(200);
  await send(owner, 'put', `/employees/${asha.id}/pay-identity`, { pan: 'ABCDE1234F', uan: '100123456789', pfNumber: 'KNBLR00123450000000123', aadhaar: AADHAAR, bankName: 'HDFC Bank', bankIfsc: 'HDFC0001234', bankAccountNumber: ACCOUNT }).expect(200);
  for (const [month, amount, note] of [[APR, 1250, 'Fuel'], [MAY, 800, 'Travel'], [MAY, 200, 'Phone'], [JUN, 999, 'Reopened month'], [JUL, 777, 'Draft month']] as const) {
    await send(accountant, 'post', '/payroll/adjustments', { employeeId: asha.id, month, kind: 'REIMBURSEMENT', amount, note }).expect(201);
  }
  await send(owner, 'post', '/payroll/adjustments', { employeeId: ben.id, month: MAY, kind: 'BONUS', amount: 1000 }).expect(201);
  for (const m of [APR, MAY, JUN, JUL]) await closeDays(DEFAULT_ORG_ID, base.adminId, m);
  // The approval workflow (the company has an accountant): the accountant sends each month, the owner approves it, and
  // April and May are processed (published), so the employee sees their payslips.
  for (const m of [APR, MAY, JUN]) await approveMonth(m, m !== JUN);
  await send(owner, 'post', `/payroll/${JUN}/reopen`, { reason: 'Correcting attendance' }).expect(200);
  ashaAuth = { Authorization: `Bearer ${await mobileLogin(app, asha.email)}` };

  // Another company, with an approved month of its own.
  const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id as string;
  await testSettings(orgB);
  const baseB = await seedBase(orgB, 'owner@other.test');
  otherOwner = await adminAgent(app, 'owner@other.test');
  other = await createEmployee({ workplaceId: baseB.workplaceId, orgId: orgB });
  await send(otherOwner, 'put', `/payroll/pay/${other.id}`, { payType: 'MONTHLY', amount: 50000 }).expect(200);
  await send(otherOwner, 'post', '/payroll/adjustments', { employeeId: other.id, month: APR, kind: 'REIMBURSEMENT', amount: 4444, note: 'Other company' }).expect(201);
  await closeDays(orgB, baseB.adminId, APR);
  await send(otherOwner, 'post', `/payroll/${APR}/approve`).expect(200);
});
afterAll(async () => {
  await db.drop();
});

/** Text written into any PDF during a test (pdfkit stores glyph ids, so the file itself is not searchable). */
let pdfText: string[] = [];
beforeEach(() => {
  pdfText = [];
  const original = PDFDocument.prototype.text;
  vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (this: any, ...args: any[]) {
    if (typeof args[0] === 'string' || typeof args[0] === 'number') pdfText.push(String(args[0]));
    return (original as any).apply(this, args);
  });
});
afterEach(() => vi.restoreAllMocks());

async function xlsxText(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const out: string[] = [];
  wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => out.push(String(c.value ?? '')))));
  return out;
}

/** The files in one of our zip archives (local headers walked in order). */
function unzip(buf: Buffer) {
  const files: Array<{ name: string; data: Buffer }> = [];
  let o = 0;
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const size = buf.readUInt32LE(o + 18);
    const nameLen = buf.readUInt16LE(o + 26);
    const extra = buf.readUInt16LE(o + 28);
    const name = buf.subarray(o + 30, o + 30 + nameLen).toString('utf8');
    const start = o + 30 + nameLen + extra;
    files.push({ name, data: inflateRawSync(buf.subarray(start, start + size)) });
    o = start + size;
  }
  return files;
}

const ROUTES = [
  `/payroll/reports/ytd?fy=${FY}`,
  `/payroll/reports/reimbursements?from=${APR}&to=${JUL}`,
  `/payroll/reports/pf-statement?fy=${FY}`,
  `/payroll/reports/it-statement?fy=${FY}`,
  `/payroll/reports/payslips/${APR}.pdf`,
  `/payroll/reports/payslips/${APR}.zip`,
];

describe('access', () => {
  it('owner and accountant: every report; supervisor and manager: 403 OWNER_ONLY; an employee: 403', async () => {
    for (const path of ROUTES) {
      await get(owner, path).expect(200);
      await get(accountant, path).expect(200);
      expect(JSON.parse((await get(supervisor, path).expect(403)).body.toString()).error.code, path).toBe('OWNER_ONLY');
      expect(JSON.parse((await get(manager, path).expect(403)).body.toString()).error.code, path).toBe('OWNER_ONLY');
      await request(app).get(`/api/v1${path}`).set(ashaAuth).expect(403);
    }
  });

  it('an employee gets their own YTD and IT statement only; administrators cannot use the /me routes', async () => {
    const own = (await request(app).get(`/api/v1/me/reports/ytd?fy=${FY}&employeeId=${ben.id}`).set(ashaAuth).expect(200)).body;
    expect(own.employees.map((e: any) => e.employee.id)).toEqual([asha.id]);
    const it = (await request(app).get(`/api/v1/me/reports/it-statement?fy=${FY}`).set(ashaAuth).expect(200)).body;
    expect(it.employees.map((e: any) => e.employee.id)).toEqual([asha.id]);
    for (const f of ['pdf', 'xlsx', 'csv']) {
      await request(app).get(`/api/v1/me/reports/ytd?fy=${FY}&format=${f}`).set(ashaAuth).expect(200);
      await request(app).get(`/api/v1/me/reports/it-statement?fy=${FY}&format=${f}`).set(ashaAuth).expect(200);
    }
    await get(owner, `/me/reports/ytd?fy=${FY}`).expect(403);
    // Their own payslip, in the new template.
    const slip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [asha.id, MAY]);
    const pdf = await bytes(request(app).get(`/api/v1/me/payslips/${slip.id}?format=pdf`).set(ashaAuth)).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdfText).toContain('XXXX XXXX 1234');
  });

  it('validates the year and the period', async () => {
    for (const path of ['/payroll/reports/ytd?fy=2026-28', '/payroll/reports/ytd?fy=26-27', `/payroll/reports/reimbursements?from=${MAY}&to=${APR}`, '/payroll/reports/reimbursements?from=2026-13', '/payroll/reports/payslips/2026-04.docx', '/payroll/reports/ytd?format=docx']) {
      await get(owner, path).expect(400);
    }
    expect(JSON.parse((await get(owner, '/payroll/reports/payslips/2026-08.pdf').expect(404)).body.toString()).error.code).toBe('NOT_APPROVED');
    expect(JSON.parse((await get(owner, `/payroll/reports/payslips/${JUN}.pdf`).expect(404)).body.toString()).error.code).toBe('NOT_APPROVED'); // reopened
  });
});

describe('figures match the approved payslips', () => {
  const slipOf = async (employeeId: string, month: string) => {
    const s = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [employeeId, month]);
    return json(owner, `/payroll/payslips/${s.id}`);
  };

  it('YTD: only approved months; each month equals its payslip; FY totals are the sums', async () => {
    const st = await json(owner, `/payroll/reports/ytd?fy=${FY}`);
    expect(st.officialMonths).toEqual([APR, MAY]);
    expect(st.months).toEqual(fyMonths(FY));
    expect(st.employees.map((e: any) => e.employee.fullName)).toEqual(['Asha Rao', 'Ben Das']);
    for (const e of st.employees) {
      expect(e.months.map((m: any) => m.month)).toEqual([APR, MAY]);
      for (const m of e.months) {
        const slip = await slipOf(e.employee.id, m.month);
        expect(m.payslipId).toBe(slip.id);
        expect(m.gross).toBe(slip.lines.gross);
        expect(m.totalDeductions).toBe(slip.lines.totalDeductions);
        expect(m.netPay).toBe(slip.lines.netPay);
        expect(m.netPay).toBe(Number(slip.net_amount));
        for (const l of slip.lines.earnings) expect(m.earnings[l.code]).toBe(l.amount);
        for (const l of slip.lines.deductions) expect(m.deductions[l.code]).toBe(l.amount);
        expect(m.reimbursements).toBe((slip.lines.reimbursements ?? []).reduce((n: number, r: any) => n + r.amount, 0));
      }
      expect(e.totals.netPay).toBeCloseTo(e.months.reduce((n: number, m: any) => n + m.netPay, 0), 2);
      expect(e.totals.gross).toBeCloseTo(e.months.reduce((n: number, m: any) => n + m.gross, 0), 2);
    }
    const a = st.employees.find((e: any) => e.employee.id === asha.id);
    expect(a.totals.reimbursements).toBe(2250); // April and May only: June was reopened, July is a draft
    expect(st.columns.deductions.map((c: any) => c.code)).toEqual(['PF', 'ESI', 'PROFESSIONAL_TAX', 'TDS']);
    expect(st.totals.netPay).toBeCloseTo(st.employees.reduce((n: number, e: any) => n + e.totals.netPay, 0), 2);
    // One employee.
    const one1 = await json(accountant, `/payroll/reports/ytd?fy=${FY}&employeeId=${ben.id}`);
    expect(one1.employees).toHaveLength(1);
    expect(one1.employees[0].employee.id).toBe(ben.id);
  });

  it('YTD up to a chosen month: April to that month only, totals to that month, and the month must be in the FY', async () => {
    const whole = await json(owner, `/payroll/reports/ytd?fy=${FY}`);
    const toApr = await json(owner, `/payroll/reports/ytd?fy=${FY}&month=${APR}`);
    expect(toApr.months).toEqual([APR]);
    expect(toApr).toMatchObject({ from: APR, to: APR, throughMonth: APR, officialMonths: [APR] });
    for (const e of toApr.employees) {
      expect(e.months.map((m: any) => m.month)).toEqual([APR]);
      const full = whole.employees.find((x: any) => x.employee.id === e.employee.id);
      expect(e.totals.netPay).toBe(full.months.find((m: any) => m.month === APR).netPay);
    }
    // Up to the last month: the same figures as the whole year.
    const toMar = await json(owner, `/payroll/reports/ytd?fy=${FY}&month=2027-03`);
    expect(toMar.totals.netPay).toBe(whole.totals.netPay);
    // Without fy the month's own FY is used; a month of another FY is refused.
    expect((await json(owner, `/payroll/reports/ytd?month=${MAY}`)).fy).toBe(FY);
    const bad = await get(owner, `/payroll/reports/ytd?fy=${FY}&month=2026-03`).expect(400);
    expect(JSON.parse(bad.body.toString()).error.code).toBe('BAD_PERIOD');
    // The file names the period.
    const csv = (await get(owner, `/payroll/reports/ytd?fy=${FY}&month=${APR}&format=csv`).expect(200)).body.toString();
    expect(csv).toContain('Total to Apr 2026');
    expect(csv).not.toContain(MAY);
  });

  it('PF statement: employee share and wages from the payslip, employer EPF / EPS worked out for the statement', async () => {
    const st = await json(owner, `/payroll/reports/pf-statement?fy=${FY}&employeeId=${asha.id}`);
    expect(st.basis).toEqual({ employerRate: 12, epsRate: 8.33, epsWageCeiling: 15000 });
    const e = st.employees[0];
    expect(e.employee).toMatchObject({ uan: '100123456789', pfNumber: 'KNBLR00123450000000123' });
    for (const m of e.months) {
      const slip = await slipOf(asha.id, m.month);
      expect(m.pfWages).toBe(slip.data.result.statutory.pf.wages);
      expect(m.employeeShare).toBe(slip.lines.deductions.find((l: any) => l.code === 'PF').amount);
      // 30,000 salary: PF wages 15,000 (50% basic share, at the ceiling) → employer 1,800 = EPS 1,250 + EPF 550.
      expect(m).toMatchObject({ pfWages: 15000, employeeShare: 1800, employerEps: 1250, employerEpf: 550, employerTotal: 1800, total: 3600 });
    }
    expect(e.totals).toMatchObject({ pfWages: 30000, employeeShare: 3600, employerEps: 2500, employerEpf: 1100 });
    expect(employerShares(10000, 12)).toEqual({ employerTotal: 1200, employerEps: 833, employerEpf: 367 });
    expect(employerShares(25000, 12)).toEqual({ employerTotal: 3000, employerEps: 1250, employerEpf: 1750 });
    expect(employerShares(0, 12)).toEqual({ employerTotal: 0, employerEps: 0, employerEpf: 0 });
  });

  it('IT statement: taxable gross is the payslip gross, reimbursements excluded; TDS as deducted', async () => {
    const st = await json(owner, `/payroll/reports/it-statement?fy=${FY}&employeeId=${asha.id}`);
    const e = st.employees[0];
    expect(e.employee.pan).toBe('ABCDE1234F');
    for (const m of e.months) {
      const slip = await slipOf(asha.id, m.month);
      expect(m.taxableGross).toBe(slip.lines.gross);
      expect(m.tds).toBe(500);
      expect(m.reimbursementsExcluded).toBe(slip.lines.reimbursements.reduce((n: number, r: any) => n + r.amount, 0));
      expect(m.taxableGross).toBeLessThan(slip.lines.netPay + slip.lines.totalDeductions); // net includes the reimbursement, gross does not
    }
    expect(e.totals).toMatchObject({ tds: 1000, reimbursementsExcluded: 2250, taxableGross: 60000 });
  });

  it('reimbursement report: each item from approved months, totals by employee and month', async () => {
    const r = await json(owner, `/payroll/reports/reimbursements?from=${APR}&to=${JUL}`);
    expect(r.items.map((i: any) => [i.month, i.label, i.amount])).toEqual([[APR, 'Fuel', 1250], [MAY, 'Travel', 800], [MAY, 'Phone', 200]]);
    expect(r.byEmployee).toEqual([{ employeeId: asha.id, employeeCode: expect.any(String), fullName: 'Asha Rao', count: 3, amount: 2250 }]);
    expect(r.byMonth).toEqual([{ month: APR, count: 1, amount: 1250 }, { month: MAY, count: 2, amount: 1000 }]);
    expect(r.total).toBe(2250);
    expect((await json(owner, `/payroll/reports/reimbursements?from=${MAY}&to=${MAY}&employeeId=${ben.id}`)).items).toEqual([]);
  });
});

describe('files', () => {
  const formats = ['pdf', 'xlsx', 'csv'] as const;
  const reports = [`ytd?fy=${FY}`, `reimbursements?from=${APR}&to=${JUL}`, `pf-statement?fy=${FY}`, `it-statement?fy=${FY}`];

  it('every report as PDF, Excel and CSV: no full Aadhaar or account number anywhere; audited', async () => {
    for (const r of reports) {
      for (const scope of ['', `&employeeId=${asha.id}`]) {
        for (const f of formats) {
          pdfText = [];
          const res = await get(owner, `/payroll/reports/${r}${scope}&format=${f}`).expect(200);
          const body = res.body as Buffer;
          const all = f === 'pdf' ? pdfText.join('\n') : f === 'xlsx' ? (await xlsxText(body)).join('\n') : body.toString('utf8');
          if (f === 'pdf') expect(body.subarray(0, 5).toString()).toBe('%PDF-');
          if (f === 'csv') expect(body.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf])); // BOM, as every CSV export
          expect(all.length, `${r}${scope} ${f}`).toBeGreaterThan(50);
          expect(all).not.toContain(AADHAAR);
          expect(all).not.toContain(ACCOUNT);
          expect(all).not.toContain('Other Co'); // company isolation
          expect(all).not.toContain('Reopened month');
          expect(all).not.toContain('Draft month');
        }
      }
    }
    const n = await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'report.export' AND resource_type LIKE 'payroll\\_%' AND resource_type NOT LIKE 'payroll_register%'`);
    expect(n.n).toBeGreaterThanOrEqual(24);
    const ytdCsv = await one(`SELECT after_data FROM audit_logs WHERE resource_type = 'payroll_ytd_csv' ORDER BY created_at DESC LIMIT 1`);
    expect(ytdCsv.after_data).toMatchObject({ fy: FY, format: 'csv' });
  });

  it('the PF and IT PDFs say what they are not; the YTD CSV holds the FY totals', async () => {
    await get(owner, `/payroll/reports/pf-statement?fy=${FY}&format=pdf`).expect(200);
    expect(pdfText.join(' ')).toContain('It is not an ECR or a challan');
    expect(pdfText.join(' ')).toContain('UAN: 100123456789'); // UAN printed
    pdfText = [];
    await get(owner, `/payroll/reports/it-statement?fy=${FY}&employeeId=${asha.id}&format=pdf`).expect(200);
    expect(pdfText.join(' ')).toContain('It is not Form 16');
    expect(pdfText.join(' ')).toContain('ABCDE1234F');
    const csv = (await get(owner, `/payroll/reports/ytd?fy=${FY}&format=csv`).expect(200)).body.toString('utf8').replace(/^﻿/, '') as string;
    const rows = csv.trim().split(/\r\n/).map((l) => l.split(','));
    expect(rows[0]!.slice(0, 4)).toEqual(['Employee ID', 'Employee', 'Month', 'Paid days']);
    const st = await json(owner, `/payroll/reports/ytd?fy=${FY}`);
    const net = rows[0]!.indexOf('Net pay');
    const ashaTotal = rows.find((r: string[]) => r[1] === 'Asha Rao' && r[2] === 'FY total')!;
    expect(Number(ashaTotal[net])).toBe(st.employees[0].totals.netPay);
    expect(rows.at(-1)!.slice(0, 3)).toEqual(['Total', 'All employees', 'FY total']);
    expect(Number(rows.at(-1)![net])).toBe(st.totals.netPay);
  });

  it('bulk payslips: one PDF with every payslip, or a zip of one PDF each; masked; audited', async () => {
    const pdf = await get(accountant, `/payroll/reports/payslips/${MAY}.pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toBe(`attachment; filename="payslips_${MAY}.pdf"`);
    expect((pdf.body as Buffer).toString('latin1').match(/\/Type \/Page\b/g)!.length).toBe(2);
    const text = pdfText.join('\n');
    for (const s of ['Asha Rao', 'Ben Das', 'XXXX XXXX 1234', 'XXXXXX8391', 'Acme Facilities Pvt Ltd', 'KNBLR0012345000', 'YTD']) expect(text, s).toContain(s);
    expect(text).not.toContain(AADHAAR);
    expect(text).not.toContain(ACCOUNT);
    const zipRes = await get(owner, `/payroll/reports/payslips/${MAY}.zip?employeeIds=${asha.id}`).expect(200);
    expect(zipRes.headers['content-type']).toBe('application/zip');
    const files = unzip(zipRes.body as Buffer);
    expect(files.map((f) => f.name)).toEqual([expect.stringMatching(new RegExp(`^payslip_.+_${MAY}\\.pdf$`))]);
    expect(files[0]!.data.subarray(0, 5).toString()).toBe('%PDF-');
    expect(unzip((await get(owner, `/payroll/reports/payslips/${MAY}.zip`).expect(200)).body as Buffer)).toHaveLength(2);
    const audit = await one(`SELECT after_data FROM audit_logs WHERE resource_type = 'payslips_bulk_zip' ORDER BY created_at DESC LIMIT 1`);
    expect(audit.after_data).toMatchObject({ month: MAY, format: 'zip', rows: 2 });
  });

  it('without loans there is no Loan EMI column: register file, salary sheet, YTD statement', async () => {
    const reg = await xlsxText((await get(owner, `/payroll/${MAY}/register?format=xlsx`).expect(200)).body as Buffer);
    expect(reg).toContain('Net pay');
    expect(reg).not.toContain('Loan EMI');
    const csv = (await get(accountant, `/payroll/${MAY}/salary.csv`).expect(200)).body.toString('utf8') as string;
    expect(csv.split('\n')[0]).not.toMatch(/Loan EMI/);
    const st = await json(owner, `/payroll/reports/ytd?fy=${FY}`);
    expect(st.columns.deductions.map((c: any) => c.code)).not.toContain('LOAN_EMI');
  });

  it('the payslip YTD column sums the approved months of the FY up to the payslip', async () => {
    const may = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [asha.id, MAY]);
    await get(owner, `/payroll/payslips/${may.id}?format=pdf`).expect(200);
    const st = await json(owner, `/payroll/reports/ytd?fy=${FY}&employeeId=${asha.id}`);
    const fmt = (n: number) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
    expect(pdfText).toContain(fmt(st.employees[0].totals.gross)); // April + May gross
    expect(pdfText).toContain(fmt(st.employees[0].totals.deductions.TDS)); // ₹1,000.00
  });
});

describe('company isolation', () => {
  it("another company's employee is 404; its reports hold only its own people", async () => {
    for (const r of ['ytd', 'pf-statement', 'it-statement']) await get(owner, `/payroll/reports/${r}?fy=${FY}&employeeId=${other.id}`).expect(404);
    await get(owner, `/payroll/reports/reimbursements?employeeId=${other.id}&from=${APR}&to=${APR}`).expect(404);
    const mine = await json(owner, `/payroll/reports/reimbursements?from=${APR}&to=${APR}`);
    expect(mine.items.map((i: any) => i.employeeId)).toEqual([asha.id]);
    const theirs = await json(otherOwner, `/payroll/reports/reimbursements?from=${APR}&to=${APR}`);
    expect(theirs.items.map((i: any) => [i.employeeId, i.amount])).toEqual([[other.id, 4444]]);
    const ytd = await json(otherOwner, `/payroll/reports/ytd?fy=${FY}`);
    expect(ytd.employees.map((e: any) => e.employee.id)).toEqual([other.id]);
    expect(ytd.officialMonths).toEqual([APR]);
    await get(otherOwner, `/payroll/reports/ytd?fy=${FY}&employeeId=${asha.id}`).expect(404);
    const zipRes = await get(otherOwner, `/payroll/reports/payslips/${APR}.zip?employeeIds=${asha.id}`).expect(404);
    expect(zipRes.status).toBe(404);
  });
});

describe('employee: processed months only', () => {
  const AUG = '2026-08'; // approved, not processed: the employee does not see it yet
  const SEP = '2026-09'; // approved and processed
  it('own YTD, IT statement and payslip YTD leave out an approved month until it is processed; administrators count it', async () => {
    for (const m of [AUG, SEP]) await closeDays(DEFAULT_ORG_ID, base.adminId, m);
    await approveMonth(AUG, false);
    await approveMonth(SEP, true);
    try {
      const admin = await json(owner, `/payroll/reports/ytd?fy=${FY}&employeeId=${asha.id}`);
      expect(admin.officialMonths).toEqual([APR, MAY, AUG, SEP]);
      expect(admin.employees[0].months.map((m: any) => m.month)).toEqual([APR, MAY, AUG, SEP]);
      const ytd = (await request(app).get(`/api/v1/me/reports/ytd?fy=${FY}`).set(ashaAuth).expect(200)).body;
      expect(ytd.officialMonths).toEqual([APR, MAY, SEP]);
      expect(ytd.employees[0].months.map((m: any) => m.month)).toEqual([APR, MAY, SEP]);
      const aug = admin.employees[0].months.find((m: any) => m.month === AUG);
      expect(ytd.employees[0].totals.netPay).toBeCloseTo(admin.employees[0].totals.netPay - aug.netPay, 2);
      const it = (await request(app).get(`/api/v1/me/reports/it-statement?fy=${FY}`).set(ashaAuth).expect(200)).body;
      expect(it.officialMonths).toEqual([APR, MAY, SEP]);
      expect(it.employees[0].months.map((m: any) => m.month)).toEqual([APR, MAY, SEP]);
      const adminIt = await json(accountant, `/payroll/reports/it-statement?fy=${FY}&employeeId=${asha.id}`);
      expect(adminIt.employees[0].months.map((m: any) => m.month)).toEqual([APR, MAY, AUG, SEP]);
      // Files too: the employee's CSV has no August row.
      const csv = (await bytes(request(app).get(`/api/v1/me/reports/ytd?fy=${FY}&format=csv`).set(ashaAuth)).expect(200)).body.toString('utf8') as string;
      expect(csv).not.toMatch(/Aug(ust)? 2026|2026-08/);
      expect(csv).toMatch(/Sep(tember)? 2026|2026-09/);
      // An August payslip is not theirs to see yet; September's YTD (TDS ₹500 a month) counts April, May and September.
      const augSlip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [asha.id, AUG]);
      await request(app).get(`/api/v1/me/payslips/${augSlip.id}`).set(ashaAuth).expect(404);
      const sepSlip = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [asha.id, SEP]);
      const fmt = (n: number) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
      pdfText = [];
      await bytes(request(app).get(`/api/v1/me/payslips/${sepSlip.id}?format=pdf`).set(ashaAuth)).expect(200);
      expect(pdfText).toContain(fmt(1500));
      expect(pdfText).not.toContain(fmt(2000));
      expect(pdfText.join(' ')).toMatch(/to date \(April to this month, processed months\)/);
      // Their YTD statement names the months it counts as processed months.
      pdfText = [];
      await bytes(request(app).get(`/api/v1/me/reports/ytd?fy=${FY}&format=pdf`).set(ashaAuth)).expect(200);
      expect(pdfText.join(' ')).toContain('Processed months included: Apr 2026, May 2026, Sep 2026');
      // The administrator's copy of the same payslip counts August, and says approved months.
      pdfText = [];
      await get(owner, `/payroll/payslips/${sepSlip.id}?format=pdf`).expect(200);
      expect(pdfText).toContain(fmt(2000));
      expect(pdfText.join(' ')).toMatch(/to date \(April to this month, approved months\)/);
      pdfText = [];
      await get(owner, `/payroll/reports/ytd?fy=${FY}&employeeId=${asha.id}&format=pdf`).expect(200);
      expect(pdfText.join(' ')).toContain('Approved months included: Apr 2026, May 2026, Aug 2026, Sep 2026');
    } finally {
      // Back to the months the other tests expect (newest first: reopening needs the later month open).
      for (const m of [SEP, AUG]) await send(owner, 'post', `/payroll/${m}/reopen`, { reason: 'Test clean-up' }).expect(200);
    }
  });
});

describe('financial year helpers', () => {
  it('April to March', () => {
    expect(fyMonths('2026-27')).toEqual(['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
    expect(fyMonths('2099-00')).toHaveLength(12);
    expect(fyMonths('2026-28')).toBeNull();
    expect(fyOf('2027-03-31')).toBe('2026-27');
    expect(fyOf('2026-04')).toBe('2026-27');
    expect(fyOf('2026-03')).toBe('2025-26');
    expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});

/** Sample files for looking at the layouts: REPORT_SAMPLES_DIR=<folder> npx vitest run test/payroll-reports.test.ts */
describe.runIf(!!process.env.REPORT_SAMPLES_DIR)('samples', () => {
  it('writes a sample of every report', async () => {
    const { writeFileSync } = await import('node:fs');
    const dir = process.env.REPORT_SAMPLES_DIR!;
    const may = await one(`SELECT p.id FROM payslips p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = $1 AND p.month = $2 AND r.superseded_at IS NULL`, [asha.id, MAY]);
    const files: Array<[string, string]> = [
      ['payslip.pdf', `/payroll/payslips/${may.id}?format=pdf`],
      ['payslips-bulk.pdf', `/payroll/reports/payslips/${MAY}.pdf`],
      ['ytd-all.pdf', `/payroll/reports/ytd?fy=${FY}&format=pdf`],
      ['ytd-one.pdf', `/payroll/reports/ytd?fy=${FY}&employeeId=${asha.id}&format=pdf`],
      ['ytd-all.xlsx', `/payroll/reports/ytd?fy=${FY}&format=xlsx`],
      ['ytd-all.csv', `/payroll/reports/ytd?fy=${FY}&format=csv`],
      ['reimbursements.pdf', `/payroll/reports/reimbursements?from=${APR}&to=${JUL}&format=pdf`],
      ['reimbursements.xlsx', `/payroll/reports/reimbursements?from=${APR}&to=${JUL}&format=xlsx`],
      ['pf-all.pdf', `/payroll/reports/pf-statement?fy=${FY}&format=pdf`],
      ['pf-one.pdf', `/payroll/reports/pf-statement?fy=${FY}&employeeId=${asha.id}&format=pdf`],
      ['it-one.pdf', `/payroll/reports/it-statement?fy=${FY}&employeeId=${asha.id}&format=pdf`],
      ['it-all.xlsx', `/payroll/reports/it-statement?fy=${FY}&format=xlsx`],
    ];
    for (const [name, path] of files) writeFileSync(`${dir}/${name}`, (await get(owner, path).expect(200)).body as Buffer);
  });
});
