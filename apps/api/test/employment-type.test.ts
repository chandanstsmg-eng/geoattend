/**
 * In-house and contract staff (migration 033): the columns and their rules, the employees API (create, edit,
 * import, list filters, agencies), the employment filters on every report and the dashboard, the CSV columns,
 * the in-house / contract split with per-agency rows, supervisor scoping and company isolation.
 *
 * Layout (company A, site A, an all-day shift every day), two past days d1, d2:
 *   inA1  in-house   works d1 (late) and d2
 *   inA2  in-house   works d1, absent d2
 *   cP1   contract   Prime Manpower Services      works d1 and d2 (an absence interval on d1)
 *   cP2   contract   Prime Manpower Services      absent both days
 *   cS1   contract   Sri Sai Facility Services    works d1 (late), absent d2
 *   cN    contract   no agency                    works d1 (+60 min approved overtime) and d2
 * Company B has one contract employee of an agency with the same name, who must never appear in A.
 * A supervisor of site A has inA1 and cP1 in their team.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { adminAgent, assignTeam, createEmployee, createTestDatabase, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let owner: Agent;
let sup: Agent & { id: string };
let ownerB: Agent;
const E: Record<string, { id: string; email: string; name: string }> = {};

const PRIME = 'Prime Manpower Services';
const SRI = 'Sri Sai Facility Services';
const daysAgo = (n: number) => DateTime.utc().minus({ days: n }).toISODate()!;
const d1 = daysAgo(4);
const d2 = daysAgo(3);
const range = `from=${d1}&to=${d2}`;

const cells = (l: string) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].slice(0, -1).map((m) => m[1]!.replace(/^"|"$/g, '').replaceAll('""', '"'));
const csv = (text: string) => {
  const [head, ...rows] = text.replace(/^﻿/, '').trim().split(/\r?\n/).filter(Boolean).map(cells);
  return { head: head!, rows: rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i] ?? '']))) };
};

/** A finished tracked shift on `date` (09:00–17:00 UTC) with verified attendance. */
async function work(emp: string, date: string, o: { late?: boolean; otMin?: number; absence?: boolean } = {}) {
  const start = `${date}T09:00:00Z`;
  const end = `${date}T17:00:00Z`;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, ended_at, authorization_status)
     VALUES ($1,$2,$3,$4,$5,$6,'SHIFT_COMPLETED',$5,$6,'ENDED') RETURNING id`,
    [emp, base.shiftId, base.workplaceId, date, start, end],
  );
  const ar = await one(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, recorded_at, is_late, late_by_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',$7,$8,$9) RETURNING id`,
    [emp, base.workplaceId, base.shiftId, s.id, date, crypto.randomUUID(), start, !!o.late, o.late ? 30 : 0],
  );
  if (o.otMin) {
    await q(
      `INSERT INTO overtime_entries (session_id, attendance_id, employee_id, workplace_id, shift_date, started_at, ended_at, end_reason, start_latitude, start_longitude, start_accuracy_m, start_distance_m, status, approved_minutes, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'EMPLOYEE',0,0,5,0,'APPROVED',$8,now())`,
      [s.id, ar.id, emp, base.workplaceId, date, end, DateTime.fromISO(end).plus({ minutes: o.otMin }).toISO(), o.otMin],
    );
  }
  if (o.absence) {
    await q(`INSERT INTO absence_intervals (session_id, employee_id, workplace_id, started_at, ended_at, threshold_minutes) VALUES ($1,$2,$3,$4,$5,15)`, [s.id, emp, base.workplaceId, `${date}T12:00:00Z`, `${date}T12:30:00Z`]);
  }
}

async function staff(key: string, name: string, type: 'IN_HOUSE' | 'CONTRACT', agency: string | null) {
  const e = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  await q(`UPDATE users SET full_name = $2 WHERE id = $1`, [e.id, name]);
  await q(`UPDATE employee_profiles SET employment_type = $2, contractor_agency = $3 WHERE user_id = $1`, [e.id, type, agency]);
  // Employed and rostered well before the report days.
  await q(`UPDATE workplace_assignments SET effective_from = $2 WHERE employee_id = $1`, [e.id, daysAgo(30)]);
  await q(`UPDATE employee_shift_assignments SET effective_from = $2 WHERE employee_id = $1`, [e.id, daysAgo(30)]);
  E[key] = { ...e, name };
}

const ids = (keys: string[]) => keys.map((k) => E[k]!.id).sort();
const CONTRACT = ['cP1', 'cP2', 'cS1', 'cN'];
const IN_HOUSE = ['inA1', 'inA2'];

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  base = await seedBase();
  owner = await adminAgent(app);
  await staff('inA1', 'Anil Inhouse', 'IN_HOUSE', null);
  await staff('inA2', 'Bina Inhouse', 'IN_HOUSE', null);
  await staff('cP1', 'Chetan Prime', 'CONTRACT', PRIME);
  await staff('cP2', 'Divya Prime', 'CONTRACT', PRIME);
  await staff('cS1', 'Esha Srisai', 'CONTRACT', SRI);
  await staff('cN', 'Farid Noagency', 'CONTRACT', null);
  await work(E.inA1!.id, d1, { late: true });
  await work(E.inA1!.id, d2);
  await work(E.inA2!.id, d1);
  await work(E.cP1!.id, d1, { absence: true });
  await work(E.cP1!.id, d2);
  await work(E.cS1!.id, d1, { late: true });
  await work(E.cN!.id, d1, { otMin: 60 });
  await work(E.cN!.id, d2);

  // A supervisor of site A whose team is inA1 and cP1.
  const email = `sup-${crypto.randomUUID()}@emp.test`;
  const added = (await owner.agent.post('/api/v1/team').set('X-CSRF-Token', owner.csrf).send({ fullName: 'Sue Supervisor', email, access: 'SUPERVISOR', siteIds: [base.workplaceId] }).expect(201)).body;
  await q('UPDATE users SET must_change_password = false WHERE email = $1', [email]);
  const agent = request.agent(app);
  const login = await agent.post('/api/v1/auth/login').send({ email, password: added.temporaryPassword, client: 'web' }).expect(200);
  sup = { agent, csrf: login.body.csrfToken, id: added.admin.id };
  await assignTeam(sup.id, E.inA1!.id, E.cP1!.id);

  // Company B: an agency with the same name, and work on the same days.
  const orgB = (await one(`INSERT INTO organizations (name) VALUES ('Other Co') RETURNING id`)).id as string;
  const bBase = await seedBase(orgB, `b-${crypto.randomUUID()}@test.local`);
  await testSettings(orgB);
  const eb = await createEmployee({ workplaceId: bBase.workplaceId, shiftId: bBase.shiftId, orgId: orgB });
  await q(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = 'Other Agency' WHERE user_id = $1`, [eb.id]);
  E.b = { ...eb, name: 'B worker' };
  ownerB = await adminAgent(app, bBase.adminEmail);
});

afterAll(async () => {
  await db.drop();
});

describe('migration 033: columns and constraints', () => {
  it('defaults to in-house with no agency', async () => {
    const e = await createEmployee();
    const p = await one(`SELECT employment_type, contractor_agency FROM employee_profiles WHERE user_id = $1`, [e.id]);
    expect(p).toEqual({ employment_type: 'IN_HOUSE', contractor_agency: null });
  });

  it('rejects an unknown type, an agency on in-house staff, and blank or untrimmed agencies', async () => {
    const e = await createEmployee();
    const bad = async (sql: string, params: unknown[]) => expect(q(sql, [e.id, ...params])).rejects.toThrow(/check constraint/);
    await bad(`UPDATE employee_profiles SET employment_type = $2 WHERE user_id = $1`, ['PART_TIME']);
    await bad(`UPDATE employee_profiles SET contractor_agency = $2 WHERE user_id = $1`, ['Acme']); // still IN_HOUSE
    await bad(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = $2 WHERE user_id = $1`, ['']);
    await bad(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = $2 WHERE user_id = $1`, [' Acme ']);
    await expect(q(`UPDATE employee_profiles SET employment_type = NULL WHERE user_id = $1`, [e.id])).rejects.toThrow(/null/);
    // Contract staff with or without an agency are fine.
    await q(`UPDATE employee_profiles SET employment_type = 'CONTRACT', contractor_agency = 'Acme' WHERE user_id = $1`, [e.id]);
    await q(`UPDATE employee_profiles SET contractor_agency = NULL WHERE user_id = $1`, [e.id]);
  });

  it('has the (org_id, employment_type) index and keeps row-level security on employee_profiles', async () => {
    const idx = await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'employee_profiles_employment_type_idx'`);
    expect(idx.indexdef).toMatch(/\(org_id, employment_type\)/);
    const rls = await one(`SELECT relrowsecurity FROM pg_class WHERE relname = 'employee_profiles'`);
    expect(rls.relrowsecurity).toBe(true);
  });
});

describe('employees API', () => {
  const post = (body: object) => owner.agent.post('/api/v1/employees').set('X-CSRF-Token', owner.csrf).send({ fullName: 'New Person', email: `n-${crypto.randomUUID()}@emp.test`, employeeCode: `N-${crypto.randomBytes(3).toString('hex')}`, ...body });
  const patch = (id: string, body: object) => owner.agent.patch(`/api/v1/employees/${id}`).set('X-CSRF-Token', owner.csrf).send(body);

  it('creates in-house by default, and contract staff with an agency (stored trimmed, in the company’s existing spelling)', async () => {
    const a = (await post({}).expect(201)).body.employee;
    expect([a.employment_type, a.contractor_agency]).toEqual(['IN_HOUSE', null]);
    const b = (await post({ employmentType: 'CONTRACT', contractorAgency: '  prime   MANPOWER services ' }).expect(201)).body.employee;
    expect([b.employment_type, b.contractor_agency]).toEqual(['CONTRACT', PRIME]);
    const c = (await post({ employmentType: 'CONTRACT', contractorAgency: '' }).expect(201)).body.employee;
    expect([c.employment_type, c.contractor_agency]).toEqual(['CONTRACT', null]);
    const d = (await owner.agent.get(`/api/v1/employees/${b.id}`).expect(200)).body;
    expect(d.contractor_agency).toBe(PRIME);
    await q(`UPDATE users SET is_active = false WHERE id = ANY($1::uuid[])`, [[a.id, b.id, c.id]]); // out of the report tests below
  });

  it('refuses an unknown type and an agency for in-house staff', async () => {
    await post({ employmentType: 'PART_TIME' }).expect(400);
    const r = await post({ contractorAgency: 'Acme' }).expect(400);
    expect(r.body.code ?? r.body.error?.code).toBe('AGENCY_FOR_IN_HOUSE');
  });

  it('edits the type and agency; going in-house clears the agency', async () => {
    const e = (await post({}).expect(201)).body.employee;
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [e.id]);
    await patch(e.id, { contractorAgency: 'Acme' }).expect(400); // still in-house
    let r = (await patch(e.id, { employmentType: 'CONTRACT', contractorAgency: 'Acme Staffing' }).expect(200)).body;
    expect([r.employment_type, r.contractor_agency]).toEqual(['CONTRACT', 'Acme Staffing']);
    r = (await patch(e.id, { designation: 'Guard' }).expect(200)).body; // other edits keep both
    expect([r.employment_type, r.contractor_agency]).toEqual(['CONTRACT', 'Acme Staffing']);
    r = (await patch(e.id, { contractorAgency: null }).expect(200)).body;
    expect([r.employment_type, r.contractor_agency]).toEqual(['CONTRACT', null]);
    await patch(e.id, { contractorAgency: 'Acme Staffing' }).expect(200);
    r = (await patch(e.id, { employmentType: 'IN_HOUSE' }).expect(200)).body;
    expect([r.employment_type, r.contractor_agency]).toEqual(['IN_HOUSE', null]);
  });

  it('imports "In-house" / "Contract" in any case, with agencies; a wrong type fails only its row', async () => {
    const row = (extra: object) => ({ fullName: 'Imp', email: `i-${crypto.randomUUID()}@emp.test`, employeeCode: `I-${crypto.randomBytes(3).toString('hex')}`, ...extra });
    const r = (
      await owner.agent.post('/api/v1/employees/import').set('X-CSRF-Token', owner.csrf).send({
        rows: [row({ employmentType: 'In-house' }), row({ employmentType: 'CONTRACT', contractorAgency: SRI }), row({ employmentType: 'contract' }), row({}), row({ employmentType: 'Freelance' }), row({ employmentType: 'in-house', contractorAgency: 'Acme' })],
      }).expect(200)
    ).body;
    expect(r.results.map((x: any) => x.ok)).toEqual([true, true, true, true, false, false]);
    expect(r.results[4].error).toMatch(/employmentType/);
    const created = r.results.filter((x: any) => x.ok).map((x: any) => x.id);
    const stored = await q(`SELECT employment_type, contractor_agency FROM employee_profiles WHERE user_id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], user_id)`, [created]);
    expect(stored).toEqual([
      { employment_type: 'IN_HOUSE', contractor_agency: null },
      { employment_type: 'CONTRACT', contractor_agency: SRI },
      { employment_type: 'CONTRACT', contractor_agency: null },
      { employment_type: 'IN_HOUSE', contractor_agency: null },
    ]);
    await q(`UPDATE users SET is_active = false WHERE id = ANY($1::uuid[])`, [created]);
  });

  it('filters the list by type and by agency (any case)', async () => {
    const list = async (qs: string) => (await owner.agent.get(`/api/v1/employees?status=active&${qs}`).expect(200)).body.map((e: any) => e.id).sort();
    const mine = (got: string[]) => got.filter((id) => Object.values(E).some((e) => e.id === id)).sort();
    expect(mine(await list('employmentType=CONTRACT'))).toEqual(ids(CONTRACT));
    expect(mine(await list('employmentType=IN_HOUSE'))).toEqual(ids(IN_HOUSE));
    expect(await list(`agency=${encodeURIComponent('PRIME manpower services')}`)).toEqual(ids(['cP1', 'cP2']));
    expect(await list(`employmentType=IN_HOUSE&agency=${encodeURIComponent(PRIME)}`)).toEqual([]);
    await owner.agent.get('/api/v1/employees?employmentType=OTHER').expect(400);
  });

  it('lists the company’s agencies with counts; a supervisor sees only their team’s; other companies never', async () => {
    const all = (await owner.agent.get('/api/v1/employees/agencies?status=active').expect(200)).body;
    expect(all).toEqual([
      { agency: PRIME, employees: 2, active: 2 },
      { agency: SRI, employees: 1, active: 1 },
    ]);
    expect((await sup.agent.get('/api/v1/employees/agencies').expect(200)).body.map((a: any) => a.agency)).toEqual([PRIME]);
    expect((await ownerB.agent.get('/api/v1/employees/agencies').expect(200)).body.map((a: any) => a.agency)).toEqual(['Other Agency']);
  });
});

describe('reports honour the employment filters', () => {
  const get = async (path: string) => (await owner.agent.get(path).expect(200));
  const P = encodeURIComponent(PRIME.toLowerCase());

  it('/hours: rows by type and agency, each row says its type', async () => {
    const rows = async (qs: string) => (await get(`/api/v1/reports/hours?${range}&${qs}`)).body.rows;
    const all = await rows('');
    expect(all.map((r: any) => r.employee_id).sort()).toEqual(ids(['inA1', 'inA2', 'cP1', 'cS1', 'cN']));
    expect(all.find((r: any) => r.employee_id === E.cP1!.id)).toMatchObject({ employment_type: 'CONTRACT', contractor_agency: PRIME });
    expect(all.find((r: any) => r.employee_id === E.inA1!.id)).toMatchObject({ employment_type: 'IN_HOUSE', contractor_agency: null });
    expect((await rows('employmentType=CONTRACT')).map((r: any) => r.employee_id).sort()).toEqual(ids(['cP1', 'cS1', 'cN']));
    expect((await rows('employmentType=IN_HOUSE')).map((r: any) => r.employee_id).sort()).toEqual(ids(['inA1', 'inA2']));
    expect((await rows(`agency=${P}`)).map((r: any) => r.employee_id)).toEqual([E.cP1!.id]);
  });

  it('/hours.csv keeps exactly its three columns and is filtered', async () => {
    const c = csv((await get(`/api/v1/reports/hours.csv?${range}&employmentType=CONTRACT`)).text);
    expect(c.head).toEqual(['Employee Name', 'Total Days Worked', 'Total Hours Worked']);
    expect(c.rows.map((r) => r['Employee Name']).sort()).toEqual([E.cP1!.name, E.cS1!.name, E.cN!.name].sort());
    expect(csv((await get(`/api/v1/reports/hours.csv?${range}&agency=${P}`)).text).rows.map((r) => r['Employee Name'])).toEqual([E.cP1!.name]);
  });

  it('/overtime.csv keeps its header and is filtered', async () => {
    const c = csv((await get(`/api/v1/reports/overtime.csv?${range}&employmentType=IN_HOUSE`)).text);
    expect(c.head).toEqual(['Employee Name', 'Total Overtime Hours']);
    expect(c.rows.map((r) => r['Employee Name']).sort()).toEqual([E.inA1!.name, E.inA2!.name].sort());
    const ot = csv((await get(`/api/v1/reports/overtime.csv?${range}&employmentType=CONTRACT`)).text).rows.find((r) => r['Employee Name'] === E.cN!.name)!;
    expect(ot['Total Overtime Hours']).toBe('1.00');
  });

  it('/overview: the roster and cards of one type', async () => {
    const o = (await get(`/api/v1/reports/overview?date=${d1}&employmentType=CONTRACT`)).body;
    expect([...new Set(o.roster.map((r: any) => r.employee_id))].sort()).toEqual(ids(CONTRACT));
    expect(o.cards.late).toBe(1); // cS1
    const i = (await get(`/api/v1/reports/overview?date=${d1}&employmentType=IN_HOUSE`)).body;
    expect([...new Set(i.roster.map((r: any) => r.employee_id))].sort()).toEqual(ids(IN_HOUSE));
    expect(i.cards.late).toBe(1); // inA1
    const a = (await get(`/api/v1/reports/overview?date=${d1}&agency=${encodeURIComponent(SRI)}`)).body;
    expect(a.roster.map((r: any) => r.employee_id)).toEqual([E.cS1!.id]);
  });

  it('/monthly and /monthly.csv: rows of one type, with type and agency columns', async () => {
    const month = d1.slice(0, 7);
    const m = (await get(`/api/v1/reports/monthly?month=${month}&employmentType=CONTRACT`)).body.rows;
    expect(m.map((r: any) => r.employee_id).sort()).toEqual(ids(CONTRACT));
    expect(m.every((r: any) => r.employment_type === 'CONTRACT')).toBe(true);
    const c = csv((await get(`/api/v1/reports/monthly.csv?month=${month}&agency=${P}`)).text);
    expect(c.head.slice(0, 4)).toEqual(['Month', 'Employee ID', 'Employee', 'Workplace']);
    expect(c.head.slice(-2)).toEqual(['Employment type', 'Agency']);
    expect(c.rows.map((r) => [r.Employee, r['Employment type'], r.Agency]).sort()).toEqual([[E.cP1!.name, 'Contract', PRIME], [E.cP2!.name, 'Contract', PRIME]]);
    const inh = csv((await get(`/api/v1/reports/monthly.csv?month=${month}&employmentType=IN_HOUSE`)).text);
    expect(inh.rows.map((r) => [r['Employment type'], r.Agency])).toEqual([['In-house', ''], ['In-house', '']]);
  });

  it('/daily-summary counts only the chosen staff', async () => {
    const day = async (qs: string) => (await get(`/api/v1/reports/daily-summary?${range}&${qs}`)).body.find((r: any) => r.shift_date?.slice?.(0, 10) === d1 || String(r.shift_date).startsWith(d1)) ?? { attended: 0, late: 0 };
    const all = await day('');
    const c = await day('employmentType=CONTRACT');
    const i = await day('employmentType=IN_HOUSE');
    expect([all.attended, c.attended, i.attended]).toEqual([5, 3, 2]);
    expect([c.late, i.late]).toEqual([1, 1]);
    expect((await day(`agency=${P}`)).attended).toBe(1);
  });

  it('/attendance.csv: filtered, with type and agency columns', async () => {
    const c = csv((await get(`/api/v1/reports/attendance.csv?${range}&employmentType=CONTRACT`)).text);
    expect(c.head.slice(0, 4)).toEqual(['Date', 'Employee ID', 'Employee', 'Workplace']);
    expect(c.head.slice(-2)).toEqual(['Employment type', 'Agency']);
    expect(c.rows).toHaveLength(5); // cP1 ×2, cS1, cN ×2
    expect(c.rows.find((r) => r.Employee === E.cS1!.name)).toMatchObject({ 'Employment type': 'Contract', Agency: SRI });
    expect(c.rows.find((r) => r.Employee === E.cN!.name)).toMatchObject({ 'Employment type': 'Contract', Agency: '' });
    expect(csv((await get(`/api/v1/reports/attendance.csv?${range}&employmentType=IN_HOUSE`)).text).rows.map((r) => r['Employment type'])).toEqual(['In-house', 'In-house', 'In-house']);
  });

  it('/absences.csv: filtered, with type and agency columns', async () => {
    const c = csv((await get(`/api/v1/reports/absences.csv?${range}&agency=${P}`)).text);
    expect(c.head.slice(0, 3)).toEqual(['Employee ID', 'Employee', 'Workplace']);
    expect(c.head.slice(-2)).toEqual(['Employment type', 'Agency']);
    expect(c.rows.map((r) => [r.Employee, r['Employment type'], r.Agency])).toEqual([[E.cP1!.name, 'Contract', PRIME]]);
    expect(csv((await get(`/api/v1/reports/absences.csv?${range}&employmentType=IN_HOUSE`)).text).rows).toHaveLength(0);
  });

  it('/shift.csv: the roster of one type', async () => {
    const all = csv((await get(`/api/v1/reports/shift.csv?date=${d1}`)).text).rows.length;
    const c = csv((await get(`/api/v1/reports/shift.csv?date=${d1}&employmentType=CONTRACT`)).text).rows.length;
    const i = csv((await get(`/api/v1/reports/shift.csv?date=${d1}&employmentType=IN_HOUSE`)).text).rows.length;
    expect(c).toBe(4);
    expect(i).toBe(2);
    expect(all).toBe(6);
  });

  it('/analytics/dashboard: every section narrowed to the chosen staff', async () => {
    const dash = async (qs: string) => (await get(`/api/v1/analytics/dashboard?${range}&includeSimulated=false&${qs}`)).body.summary;
    const all = await dash('');
    const c = await dash('employmentType=CONTRACT');
    const i = await dash('employmentType=IN_HOUSE');
    expect([c.present, i.present, all.present]).toEqual([5, 3, 8]);
    expect([c.absent, i.absent, all.absent]).toEqual([3, 1, 4]);
    expect(c.late + i.late).toBe(all.late);
    expect(c.totalMinutes + i.totalMinutes).toBe(all.totalMinutes);
    expect(c.overtimeMinutes).toBe(60);
    expect(i.overtimeMinutes).toBe(0);
    expect((await dash(`agency=${P}`)).present).toBe(2);
  });

  it('/attendance and /absence-intervals lists: filtered, each item says its type; a supervisor sees only their team', async () => {
    const att = async (a: Agent, qs: string) => (await a.agent.get(`/api/v1/attendance?${range}&limit=100&${qs}`).expect(200)).body;
    const c = await att(owner, 'employmentType=CONTRACT');
    expect(c.total).toBe(5);
    expect(c.summary.late).toBe(1);
    expect(new Set(c.items.map((r: any) => r.employment_type))).toEqual(new Set(['CONTRACT']));
    expect((await att(owner, 'employmentType=IN_HOUSE')).total).toBe(3);
    const p = await att(owner, `agency=${P}`);
    expect(p.items.map((r: any) => [r.employee_id, r.contractor_agency])).toEqual([[E.cP1!.id, PRIME], [E.cP1!.id, PRIME]]);
    expect((await att(sup, 'employmentType=CONTRACT')).items.map((r: any) => r.employee_id)).toEqual([E.cP1!.id, E.cP1!.id]);
    expect((await att(sup, 'employmentType=IN_HOUSE')).total).toBe(2); // inA1 only
    const abs = async (a: Agent, qs: string) => (await a.agent.get(`/api/v1/absence-intervals?${range}&${qs}`).expect(200)).body;
    const ab = await abs(owner, `agency=${P}`);
    expect([ab.total, ab.items[0].employee_id, ab.items[0].employment_type, ab.items[0].contractor_agency]).toEqual([1, E.cP1!.id, 'CONTRACT', PRIME]);
    expect((await abs(owner, 'employmentType=IN_HOUSE')).total).toBe(0);
    expect((await abs(sup, 'employmentType=CONTRACT')).total).toBe(1);
    expect((await abs(ownerB, 'employmentType=CONTRACT')).total).toBe(0);
    await owner.agent.get('/api/v1/attendance?employmentType=TEMP').expect(400);
    await owner.agent.get('/api/v1/absence-intervals?employmentType=TEMP').expect(400);
  });

  it('refuses an unknown type', async () => {
    await owner.agent.get(`/api/v1/reports/hours?${range}&employmentType=TEMP`).expect(400);
    await owner.agent.get(`/api/v1/reports/workforce-split?${range}&employmentType=TEMP`).expect(400);
  });
});

describe('GET /api/v1/reports/workforce-split', () => {
  const split = async (a: Agent, qs = '') => (await a.agent.get(`/api/v1/reports/workforce-split?${range}${qs}`).expect(200)).body;

  it('totals per type and per agency, matching the people', async () => {
    const s = await split(owner);
    expect([s.from, s.to, s.limited]).toEqual([d1, d2, false]);
    const [inh, con] = s.types;
    expect(inh).toMatchObject({ employmentType: 'IN_HOUSE', label: 'In-house', headcount: 2, scheduled: 4, present: 3, absent: 1, late: 1, attendanceRate: 0.75 });
    expect(con).toMatchObject({ employmentType: 'CONTRACT', label: 'Contract', headcount: 4, scheduled: 8, present: 5, absent: 3, late: 1, attendanceRate: 5 / 8 });
    expect(con.overtimeMinutes).toBe(60);
    expect(inh.overtimeMinutes).toBe(0);
    expect(s.agencies.map((a: any) => [a.agency, a.headcount, a.present, a.absent, a.late])).toEqual([
      [PRIME, 2, 2, 2, 0],
      [SRI, 1, 1, 1, 1],
      [null, 1, 2, 0, 0],
    ]);
    // Each level is the sum of the one below.
    for (const k of ['headcount', 'scheduled', 'present', 'absent', 'late', 'leave', 'workedMinutes', 'overtimeMinutes', 'totalMinutes'] as const) {
      expect(inh[k] + con[k], k).toBe(s.total[k]);
      expect(s.agencies.reduce((n: number, a: any) => n + a[k], 0), k).toBe(con[k]);
    }
  });

  it('agrees with the per-employee figures of the monthly report and /hours', async () => {
    const s = await split(owner);
    const hours = (await owner.agent.get(`/api/v1/reports/hours?${range}`).expect(200)).body.rows;
    const sumOf = (keys: string[], k: string) => hours.filter((r: any) => ids(keys).includes(r.employee_id)).reduce((n: number, r: any) => n + r[k], 0);
    expect(s.types[0].workedMinutes).toBe(sumOf(IN_HOUSE, 'regular_minutes'));
    expect(s.types[1].workedMinutes).toBe(sumOf(CONTRACT, 'regular_minutes'));
    expect(s.types[1].totalMinutes).toBe(sumOf(CONTRACT, 'total_minutes'));
    expect(s.types[0].workedMinutes).toBeGreaterThan(0);
    // The same days through the monthly summary (when both days fall in one month).
    if (d1.slice(0, 7) === d2.slice(0, 7)) {
      const m = (await owner.agent.get(`/api/v1/reports/monthly?month=${d1.slice(0, 7)}&employmentType=CONTRACT`).expect(200)).body.rows;
      const mine = m.filter((r: any) => ids(CONTRACT).includes(r.employee_id));
      expect(mine.reduce((n: number, r: any) => n + r.worked_minutes, 0)).toBe(s.types[1].workedMinutes);
    }
  });

  it('honours the type and agency filters', async () => {
    const c = await split(owner, '&employmentType=CONTRACT');
    expect(c.types[0].headcount).toBe(0);
    expect(c.types[1].headcount).toBe(4);
    const p = await split(owner, `&agency=${encodeURIComponent('prime manpower SERVICES')}`);
    expect(p.agencies.map((a: any) => a.agency)).toEqual([PRIME]);
    expect(p.total.headcount).toBe(2);
  });

  it('a supervisor sees only their team, whatever supervisor they name; an owner can look as them', async () => {
    const s = await split(sup);
    expect([s.types[0].headcount, s.types[1].headcount]).toEqual([1, 1]);
    expect(s.agencies.map((a: any) => a.agency)).toEqual([PRIME]);
    expect((await split(sup, `&supervisorId=${crypto.randomUUID()}`)).total.headcount).toBe(2);
    const asSup = await split(owner, `&supervisorId=${sup.id}`);
    expect(asSup.total).toEqual(s.total);
  });

  it('keeps companies apart', async () => {
    const b = await split(ownerB);
    expect(b.agencies.map((a: any) => a.agency)).not.toContain(PRIME);
    expect(b.total.headcount).toBeLessThanOrEqual(1);
    const a = await split(owner);
    expect(a.agencies.map((x: any) => x.agency)).not.toContain('Other Agency');
  });

  it('refuses an end before the start', async () => {
    await owner.agent.get(`/api/v1/reports/workforce-split?from=${d2}&to=${d1}`).expect(400);
  });
});
