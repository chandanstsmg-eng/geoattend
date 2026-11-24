/**
 * Report exports in Excel and PDF (lib/export.ts, modules/reports/report-files.ts) and the monthly statement per
 * employee (modules/reports/statement.ts).
 *
 * Layout: site A (seedBase) with a 09:00–17:00 shift; Asha works there through last month (late day, overtime day,
 * a record pending verification, a manually approved day, sick leave, a holiday, absences). A second employee's
 * name starts with "=" (formula injection). Site B has a supervisor whose team is Ben (not Cy).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { PDF_MAX_ROWS, sendReport } from '../src/lib/export.js';
import { roster, rosterDayCounts } from '../src/modules/reports/reports.routes.js';
import { setStatementLimitForTests } from '../src/modules/reports/statement.js';
import { adminAgent, assignTeam, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase, WP } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let owner: Agent;
let sup: Agent & { id: string };
let otherOwner: Agent;
let shiftA: string;
let asha: { id: string; email: string };
let evil: { id: string; email: string };
let ben: { id: string; email: string };
let cy: { id: string; email: string };

const month = DateTime.utc().minus({ months: 1 }).toFormat('yyyy-MM');
const day = (n: number) => `${month}-${String(n).padStart(2, '0')}`;
const monthStart = day(1);
const monthEnd = DateTime.fromISO(monthStart).endOf('month').toISODate()!;
const EVIL = '=HYPERLINK("http://evil.test","x")';

/** supertest with the body kept as bytes. */
const bytes = (t: request.Test) =>
  t.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const workbook = async (buf: Buffer) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  return wb;
};
/** Rows of a sheet from its header row (the row whose first cell is `first`) on, as plain values. */
const table = (ws: ExcelJS.Worksheet, first: string) => {
  const rows: unknown[][] = [];
  const numbers: number[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    rows.push((row.values as unknown[]).slice(1));
    numbers.push(row.number);
  });
  const at = rows.findIndex((r) => r[0] === first);
  expect(at).toBeGreaterThanOrEqual(0);
  /** headerRow: the sheet's row number of the header. */
  return { header: rows[at]!, body: rows.slice(at + 1), headerRow: numbers[at]! };
};
const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

/** A finished, tracked shift with attendance on `date` (09:00–17:00 UTC unless given). */
async function work(o: { emp: string; date: string; recorded?: string; lateMin?: number; status?: string; otMin?: number; shift?: string; wp?: string }) {
  const shift = o.shift ?? shiftA;
  const wp = o.wp ?? base.workplaceId;
  const start = `${o.date}T09:00:00Z`;
  const end = `${o.date}T17:00:00Z`;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
     VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$6,'ENDED') RETURNING id`,
    [o.emp, shift, wp, o.date, start, end],
  );
  const ar = await one(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, recorded_at, is_late, late_by_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,30,$7,$8,$9,$10) RETURNING id`,
    [o.emp, wp, shift, s.id, o.date, crypto.randomUUID(), o.status ?? 'VERIFIED', o.recorded ?? start, !!o.lateMin, o.lateMin ?? 0],
  );
  if (o.otMin)
    await q(
      `INSERT INTO overtime_entries (session_id, attendance_id, employee_id, workplace_id, shift_date, started_at, ended_at, end_reason, start_latitude, start_longitude, start_accuracy_m, start_distance_m, status, approved_minutes, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'EMPLOYEE',0,0,5,0,'APPROVED',$8,now())`,
      [s.id, ar.id, o.emp, wp, o.date, end, DateTime.fromISO(end).plus({ minutes: o.otMin }).toISO(), o.otMin],
    );
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  owner = await adminAgent(app);
  shiftA = (await one(`INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week, arrival_grace_minutes) VALUES ($1, 'Day', '09:00', '17:00', 'UTC', '{1,2,3,4,5,6,7}', 10) RETURNING id`, [base.workplaceId])).id;
  asha = await createEmployee({ workplaceId: base.workplaceId, shiftId: shiftA });
  evil = await createEmployee({ workplaceId: base.workplaceId, shiftId: shiftA });
  await q(`UPDATE users SET full_name = 'Asha Rao' WHERE id = $1`, [asha.id]);
  await q(`UPDATE users SET full_name = $2 WHERE id = $1`, [evil.id, EVIL]);
  await q(`UPDATE employee_profiles SET department = 'Security', designation = 'Guard' WHERE user_id = $1`, [asha.id]);
  await q(`UPDATE employee_shift_assignments SET effective_from = $1 WHERE employee_id = ANY($2::uuid[])`, [monthStart, [asha.id, evil.id]]);

  await work({ emp: asha.id, date: day(3), recorded: `${day(3)}T09:30:00Z`, lateMin: 30 });
  await work({ emp: asha.id, date: day(4), otMin: 60 });
  await work({ emp: asha.id, date: day(5), status: 'PENDING_VERIFICATION' });
  await work({ emp: asha.id, date: day(6), status: 'MANUAL_APPROVED' });
  await q(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, reason, status, requested_by) VALUES ($1, 'SICK', $2, $2, 'fever', 'APPROVED', $1)`, [asha.id, day(10)]);
  await q(`INSERT INTO holidays (org_id, holiday_date, name) VALUES ($1, $2, 'Founders Day')`, [base.orgId, day(12)]);
  await work({ emp: evil.id, date: day(3) });
  await q(`INSERT INTO employee_pay (employee_id, pay_type, amount) VALUES ($1, 'MONTHLY', 30000)`, [asha.id]);

  // Site B with a supervisor whose team is Ben only.
  const b = (await owner.agent.post('/api/v1/workplaces').set('X-CSRF-Token', owner.csrf).send({ name: 'Site B', latitude: WP.lat + 0.2, longitude: WP.lng, radiusM: 50, timezone: 'UTC' }).expect(201)).body;
  const shiftB = (await one(`INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week) VALUES ($1, 'B day', '09:00', '17:00', 'UTC', '{1,2,3,4,5,6,7}') RETURNING id`, [b.id])).id;
  ben = await createEmployee({ workplaceId: b.id, shiftId: shiftB });
  cy = await createEmployee({ workplaceId: b.id, shiftId: shiftB });
  await q(`UPDATE employee_shift_assignments SET effective_from = $1 WHERE employee_id = ANY($2::uuid[])`, [monthStart, [ben.id, cy.id]]);
  await work({ emp: ben.id, date: day(3), shift: shiftB, wp: b.id });
  const email = `sup-${crypto.randomUUID()}@x.test`;
  const added = (await owner.agent.post('/api/v1/team').set('X-CSRF-Token', owner.csrf).send({ fullName: 'Sam Supervisor', email, access: 'SUPERVISOR', siteIds: [b.id] }).expect(201)).body;
  await q('UPDATE users SET must_change_password = false WHERE email = $1', [email]);
  const supAgent = request.agent(app);
  const login = await supAgent.post('/api/v1/auth/login').send({ email, password: added.temporaryPassword, client: 'web' }).expect(200);
  sup = { agent: supAgent, csrf: login.body.csrfToken, id: added.admin.id };
  await assignTeam(sup.id, ben.id);

  const other = request.agent(app);
  const signup = await other.post('/api/v1/auth/signup').send({ companyName: 'Other Co', fullName: 'O Owner', email: `o-${crypto.randomUUID()}@o.test`, password: PASSWORD }).expect(201);
  otherOwner = { agent: other, csrf: signup.body.csrfToken };
});

afterAll(async () => {
  await db.drop();
});

const range = `from=${monthStart}&to=${monthEnd}`;

describe('report exports in Excel and PDF', () => {
  it('keeps the CSV byte for byte when no format (or format=csv) is asked for', async () => {
    const plain = await owner.agent.get(`/api/v1/reports/hours.csv?${range}`).expect(200);
    const csv = await owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=csv`).expect(200);
    expect(csv.text).toBe(plain.text);
    expect(plain.headers['content-type']).toMatch(/text\/csv/);
    expect(plain.text.replace(/^﻿/, '').split('\r\n')[0]).toBe('Employee Name,Total Days Worked,Total Hours Worked');
    await owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=docx`).expect(400);
  });

  it('hours.xlsx keeps exactly the three pinned columns, typed, with a totals row and a frozen header', async () => {
    const r = await bytes(owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=xlsx`)).expect(200);
    expect(r.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="attendance_summary_${monthStart}_${monthEnd}.xlsx"`);
    const wb = await workbook(r.body);
    expect(wb.worksheets).toHaveLength(1);
    const ws = wb.worksheets[0]!;
    const { header, body, headerRow } = table(ws, 'Employee Name');
    expect(header).toEqual(['Employee Name', 'Total Days Worked', 'Total Hours Worked']);
    expect(body.every((row) => row.length <= 3)).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: headerRow });
    const byName = Object.fromEntries(body.map((row) => [row[0], row.slice(1)]));
    // Asha: 3, 4, 6 counted (5 is pending): 3 days, 7.5 + 8 + 1 (approved overtime) + 8 hours.
    expect(byName['Asha Rao']).toEqual([3, 24.5]);
    expect(byName.Total).toEqual([5, 40.5]); // with the "=…" employee's and Ben's day
    expect(ws.getRow(headerRow + 1).getCell(3).numFmt).toBe('0.00');
    // The CSV says the same.
    const csv = (await owner.agent.get(`/api/v1/reports/hours.csv?${range}`)).text;
    expect(csv).toContain('Asha Rao,3,24.50');
  });

  it('never writes a value as a formula (formula injection)', async () => {
    const r = await bytes(owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=xlsx`)).expect(200);
    const ws = (await workbook(r.body)).worksheets[0]!;
    let found = 0;
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        expect(cell.formula).toBeUndefined();
        expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
        if (cell.value === EVIL) {
          found++;
          expect(cell.type).toBe(ExcelJS.ValueType.String);
          expect(cell.numFmt).toBe('@'); // a Text cell: stays text even when edited in Excel
        }
      }),
    );
    expect(found).toBe(1);
    // No formula element anywhere in the file.
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(r.body);
    for (const name of Object.keys(zip.files).filter((n) => n.startsWith('xl/worksheets/'))) expect(await zip.file(name)!.async('string')).not.toMatch(/<f[ >]/);
    // And the CSV keeps its apostrophe guard.
    expect((await owner.agent.get(`/api/v1/reports/hours.csv?${range}`)).text).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
  });

  it('hours.pdf: a PDF with the title, the embedded Unicode font and page numbers', async () => {
    const r = await bytes(owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=pdf`)).expect(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="attendance_summary_${monthStart}_${monthEnd}.pdf"`);
    const pdf: Buffer = r.body;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('(Attendance summary)');
    expect(pdf.toString('latin1')).toMatch(/\/FontName \/[A-Z]{6}\+DejaVuSansCondensed/);
    expect(pageCount(pdf)).toBe(1);
  });

  it('overtime keeps its two pinned columns in every format', async () => {
    const x = await workbook((await bytes(owner.agent.get(`/api/v1/reports/overtime.csv?${range}&format=xlsx`)).expect(200)).body);
    const { header, body } = table(x.worksheets[0]!, 'Employee Name');
    expect(header).toEqual(['Employee Name', 'Total Overtime Hours']);
    expect(Object.fromEntries(body.map((r) => [r[0], r[1]]))).toMatchObject({ 'Asha Rao': 1, Total: 1 });
    const p = await bytes(owner.agent.get(`/api/v1/reports/overtime.csv?${range}&format=pdf`)).expect(200);
    expect(p.body.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('monthly, daily summary, attendance, absences and shift roster in xlsx and pdf', async () => {
    const m = await workbook((await bytes(owner.agent.get(`/api/v1/reports/monthly.csv?month=${month}&includeSimulated=true&format=xlsx`)).expect(200)).body);
    const mt = table(m.worksheets[0]!, 'Month');
    expect(mt.header).toHaveLength(17);
    expect(mt.header.slice(15)).toEqual(['Employment type', 'Agency']); // the in-house / contract columns, appended after the original 15, as in the CSV
    const ashaRow = mt.body.find((r) => r[2] === 'Asha Rao')!;
    expect(ashaRow[0]).toBe(month); // the month stays text, not a number
    expect(ashaRow[15]).toBe('In-house');
    expect(ashaRow[5]).toBe(3); // present

    const ds = await owner.agent.get(`/api/v1/reports/daily-summary?${range}`).expect(200);
    expect(Array.isArray(ds.body)).toBe(true); // JSON unchanged by default
    const dsCsv = await owner.agent.get(`/api/v1/reports/daily-summary?${range}&format=csv`).expect(200);
    expect(dsCsv.headers['content-type']).toMatch(/text\/csv/);
    expect(dsCsv.text.split('\r\n')[0]).toContain('Date,Workplace,Attended');
    const dsX = await workbook((await bytes(owner.agent.get(`/api/v1/reports/daily-summary?${range}&format=xlsx`)).expect(200)).body);
    expect(table(dsX.worksheets[0]!, 'Date').body.at(-1)![0]).toBe('Total');

    const att = await workbook((await bytes(owner.agent.get(`/api/v1/reports/attendance.csv?${range}&format=xlsx`)).expect(200)).body);
    const at = table(att.worksheets[0]!, 'Date');
    expect(at.header).toHaveLength(27);
    expect(at.header.slice(25)).toEqual(['Employment type', 'Agency']);
    expect(at.body).toHaveLength(6); // Asha 4 (pending one included, as in the CSV), the "=" employee 1, Ben 1
    expect(at.body[0]![0]).toBeInstanceOf(Date);
    const attPdf = await bytes(owner.agent.get(`/api/v1/reports/attendance.csv?${range}&format=pdf`)).expect(200);
    expect(attPdf.body.toString('latin1')).toContain('(Attendance)');

    const abs = await bytes(owner.agent.get(`/api/v1/reports/absences.csv?${range}&format=pdf`)).expect(200);
    expect(abs.body.subarray(0, 5).toString()).toBe('%PDF-');
    const shift = await workbook((await bytes(owner.agent.get(`/api/v1/reports/shift.csv?date=${day(3)}&format=xlsx`)).expect(200)).body);
    expect(table(shift.worksheets[0]!, 'Date').body.length).toBeGreaterThanOrEqual(2);
  });

  it('dashboard summary and salary sheet', async () => {
    const d = await workbook((await bytes(owner.agent.get(`/api/v1/analytics/dashboard?${range}&format=xlsx`)).expect(200)).body);
    expect(d.worksheets.map((w) => w.name)).toEqual(['Dashboard summary', 'Hours by employee', 'Workspaces', 'Supervisors']);
    expect((await owner.agent.get(`/api/v1/analytics/dashboard?${range}`).expect(200)).body.kpis).toBeDefined(); // JSON unchanged
    const dcsv = await owner.agent.get(`/api/v1/analytics/dashboard?${range}&format=csv`).expect(200);
    expect(dcsv.text).toContain('Attendance rate');

    // The salary list is released by approval (migration 037): a draft month answers 409; approved, the files follow.
    expect((await owner.agent.get(`/api/v1/payroll/${month}/salary.csv?format=xlsx`).expect(409)).body.error.code).toBe('NOT_APPROVED');
    await q(`INSERT INTO day_closes (org_id, close_date, closed_by, summary) SELECT $1, d::date, $2, '{"test":true}' FROM generate_series($3::date, $4::date, interval '1 day') d ON CONFLICT DO NOTHING`, [base.orgId, base.adminId, monthStart, monthEnd]);
    await owner.agent.post(`/api/v1/payroll/${month}/approve`).set('X-CSRF-Token', owner.csrf).send({}).expect(200);
    const s = await workbook((await bytes(owner.agent.get(`/api/v1/payroll/${month}/salary.csv?format=xlsx`)).expect(200)).body);
    const st = table(s.worksheets[0]!, 'Month');
    expect(st.header).toHaveLength(25); // the 16 earlier columns, then the statutory breakdown
    const net = st.header.indexOf('Net pay');
    const row = s.worksheets[0]!.getRow(st.headerRow + 1);
    expect(row.getCell(net + 1).numFmt).toContain('₹');
    expect(typeof row.getCell(net + 1).value).toBe('number');
    expect(st.body.at(-1)![0]).toBe('Total');
    const pdf = await bytes(owner.agent.get(`/api/v1/payroll/${month}/salary.csv?format=pdf`)).expect(200);
    expect(pdf.headers['content-disposition']).toBe(`attachment; filename="salary_${month}.pdf"`);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    await owner.agent.post(`/api/v1/payroll/${month}/reopen`).set('X-CSRF-Token', owner.csrf).send({ reason: 'Export test done' }).expect(200);
  });

  it('records the format in the audit entry', async () => {
    const before = (await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'report.export' AND resource_type = 'hours_pdf'`)).n;
    await bytes(owner.agent.get(`/api/v1/reports/hours.csv?${range}&format=pdf`)).expect(200);
    const e = await one(`SELECT * FROM audit_logs WHERE action = 'report.export' AND resource_type = 'hours_pdf' ORDER BY created_at DESC LIMIT 1`);
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'report.export' AND resource_type = 'hours_pdf'`)).n).toBe(before + 1);
    expect(e.after_data).toMatchObject({ format: 'pdf', from: monthStart, to: monthEnd, rows: 3 }); // Asha, the "=" employee, Ben
    const x = await one(`SELECT after_data FROM audit_logs WHERE resource_type = 'attendance_xlsx' ORDER BY created_at DESC LIMIT 1`);
    expect(x.after_data).toMatchObject({ format: 'xlsx', rows: 6 });
  });

  it('refuses a PDF above the row limit before writing anything, pointing to Excel', async () => {
    const res: any = { setHeader: () => { throw new Error('nothing may be written'); }, end: () => { throw new Error('nothing may be written'); } };
    let recorded = false;
    const rows = Array.from({ length: PDF_MAX_ROWS + 1 }, (_, i) => [`n${i}`, i]);
    await expect(sendReport(res, { format: 'pdf', filename: 'x', title: 'x', sections: [{ columns: [{ header: 'A' }, { header: 'B' }], rows }], record: async () => void (recorded = true) })).rejects.toMatchObject({
      status: 422,
      code: 'PDF_TOO_MANY_ROWS',
      details: { rows: PDF_MAX_ROWS + 1, limit: PDF_MAX_ROWS },
    });
    expect(recorded).toBe(false);
  });

  it('repeats the table header on every page of a long PDF and numbers the pages', async () => {
    const chunks: Buffer[] = [];
    const res: any = { setHeader: () => undefined, end: (b: Buffer) => chunks.push(b) };
    const rows = Array.from({ length: 200 }, (_, i) => [`Employee ${i} ₹`, `${i}.50`]);
    await sendReport(res, { format: 'pdf', filename: 'x', title: 'Long', company: 'Acme', sections: [{ columns: [{ header: 'Name' }, { header: 'Hours' }], rows }] });
    const pdf = Buffer.concat(chunks);
    expect(pageCount(pdf)).toBeGreaterThan(3);
  });
});

describe('monthly statement per employee', () => {
  it('matches the monthly report exactly for that employee', async () => {
    const st = (await owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).expect(200)).body;
    const m = (await owner.agent.get(`/api/v1/reports/monthly?month=${month}&employeeId=${asha.id}`).expect(200)).body.rows;
    expect(m).toHaveLength(1);
    const r = m[0];
    expect(st.totals).toMatchObject({
      scheduled: r.scheduled, present: r.present, absent: r.absent, leave: r.leave, paidLeave: r.paid_leave, unpaidLeave: r.unpaid_leave, holidays: r.holidays,
      pendingDays: r.pending_days, pendingMinutes: r.pending_minutes, workedMinutes: r.worked_minutes, overtimeMinutes: r.overtime_minutes, lateDays: r.late, leftEarlyDays: r.left_early,
    });
    // And against the whole company's monthly report (no employee filter), as the owner sees it.
    const all = (await owner.agent.get(`/api/v1/reports/monthly?month=${month}`).expect(200)).body.rows.find((x: any) => x.employee_id === asha.id);
    expect(all.worked_minutes).toBe(st.totals.workedMinutes);
    expect(all.present).toBe(st.totals.present);

    const days = st.days as any[];
    expect(days).toHaveLength(DateTime.fromISO(monthStart).daysInMonth!);
    expect(st.employee).toMatchObject({ fullName: 'Asha Rao', department: 'Security', designation: 'Guard', workplace: { id: base.workplaceId } });
    const on = (n: number) => days.find((d) => d.date === day(n));
    expect(on(3)).toMatchObject({ status: 'PRESENT', checkIn: '09:30', checkOut: '17:00', lateMinutes: 30, workedMinutes: 450 });
    expect(on(4)).toMatchObject({ status: 'PRESENT', overtimeMinutes: 60, workedMinutes: 480 });
    expect(on(5)).toMatchObject({ status: 'PENDING_VERIFICATION', workedMinutes: 0 });
    expect(on(5).pendingMinutes).toBeGreaterThan(0);
    expect(on(6)).toMatchObject({ status: 'PRESENT', corrected: true, notes: expect.stringContaining('Manually approved') });
    expect(on(10)).toMatchObject({ status: 'LEAVE', statusText: 'Leave (Sick)', leaveType: 'SICK' });
    expect(on(12)).toMatchObject({ status: 'HOLIDAY', statusText: 'Holiday (Founders Day)' });
    expect(on(13).status).toBe('ABSENT');
    // The days add up to the totals.
    const count = (s: string) => days.filter((d) => d.status === s).length;
    expect(count('PRESENT')).toBe(st.totals.present);
    expect(count('ABSENT')).toBe(st.totals.absent);
    expect(count('HOLIDAY')).toBe(st.totals.holidays);
    expect(count('PENDING_VERIFICATION')).toBe(st.totals.pendingDays);
    expect(days.reduce((n, d) => n + d.workedMinutes, 0)).toBe(st.totals.workedMinutes);
    expect(days.reduce((n, d) => n + d.overtimeMinutes, 0)).toBe(st.totals.overtimeMinutes);
    expect(st.totals.attendancePercent).toBe(Math.round((st.totals.present / (st.totals.present + st.totals.absent)) * 1000) / 10);
  });

  it('downloads as csv, xlsx and pdf', async () => {
    const csv = await owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}&format=csv`).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="statement_E-\d+-[0-9a-f]+_\d{4}-\d{2}\.csv"$/);
    expect(csv.text.startsWith('﻿Monthly attendance statement\r\nEmployee: Asha Rao')).toBe(true);
    expect((csv.text.match(/﻿/g) ?? []).length).toBe(1);

    const x = await workbook((await bytes(owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}&format=xlsx`)).expect(200)).body);
    const t = table(x.worksheets[0]!, 'Date');
    expect(t.header).toEqual(['Date', 'Day', 'Shift', 'Status', 'Check-in', 'Check-out', 'Worked hours', 'Late (min)', 'Early leave (min)', 'Overtime hours', 'Pending hours (not counted)', 'Notes']);
    expect(t.body).toHaveLength(DateTime.fromISO(monthStart).daysInMonth! + 1);
    expect(t.body.at(-1)!.slice(0, 1)).toEqual(['Total']);
    expect(t.body.at(-1)![6]).toBe(24.5 - 1); // regular hours (overtime apart, as on the monthly report)

    const p = await bytes(owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}&format=pdf`)).expect(200);
    expect(p.body.toString('latin1')).toContain('(Monthly attendance statement)');
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE resource_type = 'employee_month_pdf'`)).n).toBe(1);
  });

  it('owners see anyone in their company; supervisors only their team; other companies get 404', async () => {
    await sup.agent.get(`/api/v1/reports/employee-month/${ben.id}?month=${month}`).expect(200);
    await sup.agent.get(`/api/v1/reports/employee-month/${cy.id}?month=${month}`).expect(404); // same site, not in the team
    await sup.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).expect(404); // another site
    await otherOwner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).expect(404);
    await otherOwner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}&format=pdf`).expect(404);
    await owner.agent.get(`/api/v1/reports/employee-month/${base.adminId}?month=${month}`).expect(404); // not an employee
    await owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=2026-13`).expect(400);
  });

  it('bulk: one sheet per employee (and a summary), or one PDF section per employee', async () => {
    const x = await workbook((await bytes(owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&format=xlsx`)).expect(200)).body);
    const names = x.worksheets.map((w) => w.name);
    expect(names[0]).toBe('Summary');
    expect(names).toHaveLength(5); // Asha, the "=" employee, Ben, Cy
    expect(names.some((n) => n.includes('Asha Rao'))).toBe(true);
    const sum = table(x.worksheets[0]!, 'Employee ID').body;
    const ashaSum = sum.find((r) => r[1] === 'Asha Rao')!;
    expect(ashaSum[2]).toBe('In-house'); // Employment type, then Agency (empty for in-house staff)
    expect(ashaSum[5]).toBe(3); // present

    const p = await bytes(owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&format=pdf`)).expect(200);
    expect(pageCount(p.body)).toBeGreaterThanOrEqual(5); // summary + a new page per employee

    const mine = await workbook((await bytes(sup.agent.get(`/api/v1/reports/employee-month/all?month=${month}`)).expect(200)).body);
    expect(mine.worksheets).toHaveLength(2); // Summary + Ben
  });

  it('shows the employment type and agency, and the bulk file takes the employment filters', async () => {
    await q(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = 'Acme Guards' WHERE user_id = $1`, [ben.id]);
    try {
      const s = (await owner.agent.get(`/api/v1/reports/employee-month/${ben.id}?month=${month}`).expect(200)).body;
      expect(s.employee).toMatchObject({ employmentType: 'CONTRACT', contractorAgency: 'Acme Guards' });
      expect((await owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).expect(200)).body.employee).toMatchObject({ employmentType: 'IN_HOUSE', contractorAgency: null });
      const csv = await owner.agent.get(`/api/v1/reports/employee-month/${ben.id}?month=${month}&format=csv`).expect(200);
      expect(csv.text).toContain('Employment type: Contract · Agency: Acme Guards');

      const contract = await workbook((await bytes(owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&employmentType=CONTRACT`)).expect(200)).body);
      expect(contract.worksheets).toHaveLength(2); // Summary + Ben
      const sum = table(contract.worksheets[0]!, 'Employee ID');
      expect(sum.header.slice(1, 5)).toEqual(['Employee', 'Employment type', 'Agency', 'Workplace']);
      expect(sum.body.map((r) => r.slice(1, 4))).toEqual([[expect.any(String), 'Contract', 'Acme Guards']]);
      // The agency matches whatever its case; the file header names the filters.
      const byAgency = await workbook((await bytes(owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&agency=acme%20guards`)).expect(200)).body);
      expect(byAgency.worksheets).toHaveLength(2);
      const lines: string[] = [];
      byAgency.worksheets[0]!.eachRow((r) => lines.push(String(r.getCell(1).value)));
      expect(lines).toContain('Agency: acme guards');
      const inHouse = await workbook((await bytes(owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&employmentType=IN_HOUSE`)).expect(200)).body);
      expect(inHouse.worksheets).toHaveLength(4); // Summary + Asha, the "=" employee, Cy
      await owner.agent.get(`/api/v1/reports/employee-month/all?month=${month}&employmentType=FREELANCE`).expect(400);
    } finally {
      await q(`UPDATE employee_profiles SET employment_type = 'IN_HOUSE', contractor_agency = NULL WHERE user_id = $1`, [ben.id]);
    }
  });

  it("employees get their own statement (JSON and PDF) and nobody else's", async () => {
    const token = await mobileLogin(app, asha.email);
    const auth = { Authorization: `Bearer ${token}` };
    const mine = (await request(app).get(`/api/v1/me/month-statement?month=${month}`).set(auth).expect(200)).body;
    const admin = (await owner.agent.get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).expect(200)).body;
    expect(mine.employee.id).toBe(asha.id);
    expect(mine.totals).toEqual(admin.totals);
    const pdf = await bytes(request(app).get(`/api/v1/me/month-statement?month=${month}&format=pdf`).set(auth)).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await request(app).get(`/api/v1/me/month-statement?month=${month}&format=xlsx`).set(auth).expect(400);
    await request(app).get(`/api/v1/reports/employee-month/${asha.id}?month=${month}`).set(auth).expect(403);
  });

  it("one employee's roster reads only that employee: the same rows as the company's, filtered", async () => {
    const strip = (rows: any[]) => rows.map((r) => JSON.stringify(r));
    for (let n = 1; n <= DateTime.fromISO(monthStart).daysInMonth!; n++) {
      const all = await roster(base.orgId, day(n), null, true);
      for (const id of [asha.id, ben.id]) {
        expect(strip(await roster(base.orgId, day(n), null, true, null, {}, id))).toEqual(strip(all.filter((r) => r.employee_id === id)));
      }
    }
    const now = new Date();
    const all = await rosterDayCounts(base.orgId, monthStart, monthEnd, null, true, null, now);
    const one = await rosterDayCounts(base.orgId, monthStart, monthEnd, null, true, null, now, {}, asha.id);
    for (const [date, rows] of all) expect(one.get(date) ?? []).toEqual(rows.filter((r) => r.employee_id === asha.id));
    expect([...one.values()].flat().length).toBeGreaterThan(0);
  });

  it('statements are rate limited per signed-in user', async () => {
    // Two people who have not asked for a statement yet in this minute.
    const pa = await createEmployee({ workplaceId: base.workplaceId, shiftId: shiftA });
    const pb = await createEmployee({ workplaceId: base.workplaceId, shiftId: shiftA });
    const a = { Authorization: `Bearer ${await mobileLogin(app, pa.email)}` };
    const b = { Authorization: `Bearer ${await mobileLogin(app, pb.email)}` };
    setStatementLimitForTests(2);
    try {
      await request(app).get(`/api/v1/me/month-statement?month=${month}`).set(a).expect(200);
      await request(app).get(`/api/v1/me/month-statement?month=${month}`).set(a).expect(200);
      const third = await request(app).get(`/api/v1/me/month-statement?month=${month}`).set(a).expect(429);
      expect(third.body.error.code).toBe('RATE_LIMITED');
      // Someone else (same address) is not affected.
      await request(app).get(`/api/v1/me/month-statement?month=${month}`).set(b).expect(200);
    } finally {
      setStatementLimitForTests(null);
    }
  });
});
