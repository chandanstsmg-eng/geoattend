/**
 * Golden headers of the report CSVs. Spreadsheets and imports read these files by column position, so the columns of
 * the release before the in-house / contract split (commit 14e7edf) keep their names and positions; columns added
 * later (Employment type, Agency) are only ever appended. The Excel file has the same columns in the same order.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { adminAgent, createEmployee, createTestDatabase, seedBase } from './helpers.js';

const ORIGINAL = {
  monthly: ['Month', 'Employee ID', 'Employee', 'Workplace', 'Shifts scheduled', 'Present', 'Late', 'Leave (days)', 'Holidays', 'Absent', 'Hours worked', 'Overtime (hours)', 'Left early', 'Pending days (not counted)', 'Pending hours (not counted)'],
  attendance: ['Date', 'Employee ID', 'Employee', 'Workplace', 'Shift', 'Recorded at (UTC, server)', 'Verification', 'Late', 'Late by (min)', 'Distance (m)', 'GPS accuracy (m)', 'Radius (m)', 'Risk flags', 'Away (min)', 'Prolonged absences', 'Shift ended at (UTC)', 'Worked (min)', 'Overtime worked (min)', 'Overtime status', 'Overtime approved (min)', 'Left early', 'Simulated', 'Recorded at (local)', 'Shift ended at (local)', 'Pending worked (min, not counted)'],
  absences: ['Employee ID', 'Employee', 'Workplace', 'Departed (UTC)', 'Returned / closed (UTC)', 'Status', 'Duration (min)', 'Threshold (min)', 'Prolonged at (UTC)', 'Tracking gap during absence', 'Simulated', 'Departed (local)', 'Returned / closed (local)'],
};
const ADDED = ['Employment type', 'Agency'];

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let owner: Awaited<ReturnType<typeof adminAgent>>;
const month = DateTime.utc().minus({ months: 1 }).toFormat('yyyy-MM');
const date = `${month}-03`;
const range = `from=${month}-01&to=${month}-28`;

/** One CSV line as cells (quoted cells may hold commas). */
const cells = (l: string) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].slice(0, -1).map((m) => m[1]!.replace(/^"|"$/g, '').replaceAll('""', '"'));
const lines = (text: string) => text.replace(/^﻿/, '').trim().split(/\r?\n/);
const header = (text: string) => cells(lines(text)[0]!);
const xlsxHeader = async (path: string, first: string) => {
  const res = await owner.agent.get(path).buffer(true).parse((r, cb) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
    r.on('end', () => cb(null, Buffer.concat(chunks)));
  }).expect(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body as any);
  let found: unknown[] | undefined;
  wb.worksheets[0]!.eachRow((row) => {
    const v = (row.values as unknown[]).slice(1);
    if (!found && v[0] === first) found = v;
  });
  return found;
};

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const base = await seedBase();
  owner = await adminAgent(app);
  const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  await q(`UPDATE employee_shift_assignments SET effective_from = $1 WHERE employee_id = $2`, [`${month}-01`, emp.id]);
  await q(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = 'Acme Guards' WHERE user_id = $1`, [emp.id]);
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
     VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$6,'ENDED') RETURNING id`,
    [emp.id, base.shiftId, base.workplaceId, date, `${date}T00:00:00Z`, `${date}T23:59:00Z`],
  );
  await q(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, recorded_at)
     VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',$7)`,
    [emp.id, base.workplaceId, base.shiftId, s.id, date, crypto.randomUUID(), `${date}T00:05:00Z`],
  );
  await q(
    `INSERT INTO absence_intervals (session_id, employee_id, workplace_id, started_at, ended_at, status, threshold_minutes)
     VALUES ($1,$2,$3,$4,$5,'RETURNED',5)`,
    [s.id, emp.id, base.workplaceId, `${date}T10:00:00Z`, `${date}T10:20:00Z`],
  );
});
afterAll(async () => db.drop());

describe('report CSV headers keep the original columns in place', () => {
  const cases = [
    ['monthly', () => `/api/v1/reports/monthly.csv?month=${month}`],
    ['attendance', () => `/api/v1/reports/attendance.csv?${range}`],
    ['absences', () => `/api/v1/reports/absences.csv?${range}`],
  ] as const;

  for (const [name, url] of cases) {
    it(`${name}.csv: the original header is a prefix, the new columns come last, and Excel has the same order`, async () => {
      const res = await owner.agent.get(url()).expect(200);
      const head = header(res.text);
      expect(head.slice(0, ORIGINAL[name].length)).toEqual(ORIGINAL[name]);
      expect(head).toEqual([...ORIGINAL[name], ...ADDED]);
      // The data row has the employment columns at the end too, not shifted into the original ones.
      const row = cells(lines(res.text)[1]!);
      expect(row.slice(-2)).toEqual(['Contract', 'Acme Guards']);
      expect(await xlsxHeader(`${url()}&format=xlsx`, ORIGINAL[name][0])).toEqual(head);
    });
  }

  it('hours.csv and overtime.csv headers are unchanged', async () => {
    expect(header((await owner.agent.get(`/api/v1/reports/hours.csv?${range}`).expect(200)).text)).toEqual(['Employee Name', 'Total Days Worked', 'Total Hours Worked']);
    expect(header((await owner.agent.get(`/api/v1/reports/overtime.csv?${range}`).expect(200)).text)).toEqual(['Employee Name', 'Total Overtime Hours']);
  });
});
