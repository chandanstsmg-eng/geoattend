/**
 * Audit fixture (docs/audit/MULTI_TENANT_SECURITY_REPORT.md): one company with every role and a record of
 * every kind for three workers, so the attack tests can tell exactly whose data a response carries.
 *
 *   owner        signed up through the real API
 *   manager      sites [X]                   → may see W1, W2 (site X); never W3 (site Y)
 *   accountant   no sites                    → pay routes company-wide; refused everything else
 *   sup1         sites [X], team {W1}        → may see W1 only
 *   sup2         sites [X], no team          → may see no worker
 *   W1           site X, reports to sup1
 *   W2           site X, no supervisor
 *   W3           site Y, no supervisor
 *
 * Every worker has a unique tag in its name and in the text of each of its records, so a response that
 * mentions a worker's tag, e-mail or id carries that worker's data.
 */
import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { signToken, writeLocalObject } from '../src/lib/storage.js';
import { createEmployee, fakeJpeg, mobileLogin, PASSWORD, testSettings, WP } from './helpers.js';

export type Agent = { agent: ReturnType<typeof request.agent>; csrf: string; id: string; email: string };

const hex = () => crypto.randomBytes(5).toString('hex');

async function seedWorker(app: Express, c: { orgId: string; adminId: string }, wpId: string, shiftId: string, tag: string, supervisorId?: string) {
  const emp = await createEmployee({ workplaceId: wpId, shiftId, orgId: c.orgId, supervisorId });
  await q('UPDATE users SET full_name = $2 WHERE id = $1', [emp.id, `Worker ${tag}`]);
  const token = await mobileLogin(app, emp.email);
  const today = DateTime.now().setZone('Asia/Kolkata').toISODate()!;
  const s = await one(
    `INSERT INTO tracking_sessions (employee_id, shift_id, workplace_id, shift_date, scheduled_start_at, scheduled_end_at, state, started_at, last_latitude, last_longitude)
     VALUES ($1,$2,$3,$4,now() - interval '1 hour',now() + interval '4 hours','PRESENT',now() - interval '1 hour',12.97,77.59) RETURNING id`,
    [emp.id, shiftId, wpId, today],
  );
  const key = `attendance/2026/11/${emp.id}/${crypto.randomUUID()}.jpg`;
  await writeLocalObject(key, fakeJpeg());
  const photo = await one(
    `INSERT INTO attendance_photos (employee_id, session_id, object_key, content_type, declared_bytes, status, idempotency_key, upload_expires_at) VALUES ($1,$2,$3,'image/jpeg',100,'ATTACHED',$4,now()) RETURNING id`,
    [emp.id, s.id, key, crypto.randomUUID()],
  );
  const att = await one(
    `INSERT INTO attendance_records (employee_id, workplace_id, shift_id, session_id, shift_date, idempotency_key, radius_m_at_record, verification_status, photo_id, is_late, late_by_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,30,'VERIFIED',$7,true,5) RETURNING id`,
    [emp.id, wpId, shiftId, s.id, today, `i-${crypto.randomUUID()}`, photo.id],
  );
  await q(`INSERT INTO absence_intervals (session_id, employee_id, workplace_id, started_at, threshold_minutes) VALUES ($1,$2,$3,now(),15)`, [s.id, emp.id, wpId]);
  const review = await one(`INSERT INTO review_requests (kind, employee_id, attendance_id, reason, requested_by) VALUES ('DISPUTE',$1,$2,$3,$1) RETURNING id`, [emp.id, att.id, `Dispute ${tag}`]);
  const device = await one(`INSERT INTO device_registrations (user_id, device_id, platform, status) VALUES ($1,$2,'android','PENDING') RETURNING id`, [emp.id, `dev-${tag}`]);
  const leave = await one(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, reason, requested_by) VALUES ($1,'SICK',$2,$2,$3,$1) RETURNING id`, [emp.id, today, `Leave ${tag}`]);
  const notification = await one(`INSERT INTO notifications (type, audience, severity, title, body, employee_id, org_id) VALUES ('NO_SHOW','ADMIN','INFO',$1,'b',$2,$3) RETURNING id`, [`Note ${tag}`, emp.id, c.orgId]);
  const empNote = await one(`INSERT INTO notifications (type, audience, severity, title, body, employee_id, org_id) VALUES ('BROADCAST','EMPLOYEE','INFO',$1,'b',$2,$3) RETURNING id`, [`Inbox ${tag}`, emp.id, c.orgId]);
  await q(`INSERT INTO employee_pay (employee_id, pay_type, amount) VALUES ($1, 'MONTHLY', 12345)`, [emp.id]);
  const adjustment = await one(`INSERT INTO pay_adjustments (employee_id, month, kind, amount, note) VALUES ($1, '2020-01', 'ADVANCE', 500, $2) RETURNING id`, [emp.id, `Advance ${tag}`]);
  const task = await one(`INSERT INTO tasks (org_id, assignee_id, workplace_id, title, status) VALUES ($1, $2, $3, $4, 'SUBMITTED') RETURNING id`, [c.orgId, emp.id, wpId, `Task ${tag}`]);
  const sos = await one(`INSERT INTO sos_alerts (org_id, employee_id, workplace_id, message) VALUES ($1, $2, $3, $4) RETURNING id`, [c.orgId, emp.id, wpId, `SOS ${tag}`]);
  const overtime = await one(
    `INSERT INTO overtime_entries (session_id, attendance_id, employee_id, workplace_id, shift_date, note, started_at, ended_at, end_reason, start_latitude, start_longitude, start_accuracy_m, start_distance_m)
     VALUES ($1,$2,$3,$4,$5,$6, now() - interval '1 hour', now(), 'EMPLOYEE', 12.97, 77.59, 10, 0) RETURNING id`,
    [s.id, att.id, emp.id, wpId, today, `Overtime ${tag}`],
  );
  const loan = await one(
    `INSERT INTO loans (org_id, employee_id, type, status, stage, requested_amount, requested_instalments, amount, instalments, reason, requested_by)
     VALUES ($1, $2, 'LOAN', 'PENDING', 'ACCOUNTANT', 5000, 5, 5000, 5, $3, $2) RETURNING id`,
    [c.orgId, emp.id, `Loan ${tag}`],
  );
  return {
    tag, id: emp.id, email: emp.email, token, key, today, sessionId: s.id as string, attendanceId: att.id as string, photoId: photo.id as string, empNoteId: empNote.id as string,
    /** Record ids by the `scope` name routes declare (lib/tenancy.ts). */
    ids: { employee: emp.id, session: s.id, attendance: att.id, review: review.id, leave: leave.id, device: device.id, notification: notification.id, adjustment: adjustment.id, task: task.id, sos: sos.id, overtime: overtime.id, loan: loan.id } as Record<string, string>,
  };
}

export async function auditCompany(app: Express, name: string) {
  const tag = `${name}-${hex()}`;
  const agent = request.agent(app);
  const email = `owner-${tag}@${name.toLowerCase()}.test`;
  const signup = await agent.post('/api/v1/auth/signup').send({ companyName: `Company ${tag}`, fullName: `Owner ${tag}`, email, password: PASSWORD }).expect(201);
  const me = (await agent.get('/api/v1/auth/me').expect(200)).body;
  const orgId = me.organization.id as string;
  await testSettings(orgId);
  const adminId = (await one(`SELECT id FROM users WHERE email = $1`, [email])).id as string;
  const owner: Agent = { agent, csrf: signup.body.csrfToken, id: adminId, email };
  const post = (url: string, body: object) => owner.agent.post(url).set('X-CSRF-Token', owner.csrf).send(body);

  const site = async (label: string, lat: number) => {
    const wp = (await post('/api/v1/workplaces', { name: `Site ${label}`, latitude: lat, longitude: WP.lng, radiusM: 50, timezone: 'Asia/Kolkata' }).expect(201)).body;
    const shift = (await post('/api/v1/shifts', { workplaceId: wp.id, name: `Shift ${label}`, startTime: '00:00', endTime: '23:59', timezone: 'Asia/Kolkata', daysOfWeek: [1, 2, 3, 4, 5, 6, 7], arrivalGraceMinutes: 10, confirmLongShift: true }).expect(201)).body;
    return { wpId: wp.id as string, shiftId: shift.id as string };
  };
  const yTag = `${tag}-y${hex()}`;
  const X = await site(`${tag}-x${hex()}`, WP.lat);
  const Y = await site(yTag, WP.lat + 0.5);

  const admin = async (access: string, siteIds: string[]): Promise<Agent> => {
    const e = `${access.toLowerCase()}-${hex()}-${tag}@${name.toLowerCase()}.test`;
    const t = await post('/api/v1/team', { fullName: `${access} ${tag} ${hex()}`, email: e, access, siteIds }).expect(201);
    await q('UPDATE users SET must_change_password = false WHERE email = $1', [e]);
    const a = request.agent(app);
    const login = await a.post('/api/v1/auth/login').send({ email: e, password: t.body.temporaryPassword, client: 'web' }).expect(200);
    return { agent: a, csrf: login.body.csrfToken, id: t.body.admin.id, email: e };
  };
  const manager = await admin('MANAGER', [X.wpId]);
  const accountant = await admin('ACCOUNTANT', []);
  const sup1 = await admin('SUPERVISOR', [X.wpId]);
  const sup2 = await admin('SUPERVISOR', [X.wpId]);

  const base = { orgId, adminId };
  const w1 = await seedWorker(app, base, X.wpId, X.shiftId, `${tag}-w1${hex()}`, sup1.id);
  const w2 = await seedWorker(app, base, X.wpId, X.shiftId, `${tag}-w2${hex()}`);
  const w3 = await seedWorker(app, base, Y.wpId, Y.shiftId, `${tag}-w3${hex()}`);

  // A payroll month with a payslip for each worker.
  const run = await one(`INSERT INTO payroll_runs (org_id, month, status, total_net, employees) VALUES ($1, '2020-01', 'APPROVED', 37035, 3) RETURNING id`, [orgId]);
  const payslips: Record<string, string> = {};
  for (const w of [w1, w2, w3]) {
    payslips[w.id] = (await one(`INSERT INTO payslips (run_id, employee_id, month, net_amount, data) VALUES ($1, $2, '2020-01', 12345, $3) RETURNING id`, [run.id, w.id, JSON.stringify({ employee: { fullName: `Worker ${w.tag}` } })])).id;
    w.ids.payslip = payslips[w.id]!;
  }
  // Site-level records: Y's are outside sup1, sup2 and the manager.
  const holidayY = await one(`INSERT INTO holidays (org_id, workplace_id, holiday_date, name) VALUES ($1,$2,'2031-02-02',$3) RETURNING id`, [orgId, Y.wpId, `Holiday ${yTag}`]);
  const broadcastY = await one(`INSERT INTO broadcasts (org_id, workplace_id, title, body, recipients) VALUES ($1, $2, $3, 'x', 1) RETURNING id`, [orgId, Y.wpId, `Message ${yTag}`]);
  await q(`INSERT INTO broadcast_recipients (broadcast_id, employee_id) VALUES ($1, $2)`, [broadcastY.id, w3.id]);
  const siteY = { workplace: Y.wpId, shift: Y.shiftId, holiday: holidayY.id as string, broadcast: broadcastY.id as string };

  return { tag, yTag, orgId, owner, manager, accountant, sup1, sup2, X, Y, w1, w2, w3, runId: run.id as string, siteY, adminId };
}

export type AuditCompany = Awaited<ReturnType<typeof auditCompany>>;
export type Worker = AuditCompany['w1'];

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Sends `method url` as an agent (cookie + CSRF) or with a bearer token; non-GET requests carry `body`. */
export function send(app: Express, who: Agent | string, method: string, url: string, body: object = {}) {
  if (typeof who === 'string') {
    const r = (request(app) as any)[method](url).set(bearer(who));
    return method === 'get' ? r : r.send(body);
  }
  const r = (who.agent as any)[method](url);
  if (method !== 'get') r.set('X-CSRF-Token', who.csrf);
  return method === 'get' ? r : r.send(body);
}

/** Whether a response carries anything of one of these workers (tag, e-mail or id), or one of the extra strings. */
export function carries(res: { text?: string; body?: unknown }, workers: Worker[], extra: string[] = []) {
  const text = (res.text ?? '') + JSON.stringify(res.body ?? '');
  const hits: string[] = [];
  for (const w of workers) for (const s of [w.tag, w.email, w.id]) if (text.includes(s)) hits.push(s === w.id ? `id of ${w.tag}` : s);
  for (const s of extra) if (text.includes(s)) hits.push(s);
  return hits;
}

/** A path with its `:params` filled: `:id` with `id`, `:month` with 2020-01, anything else with a random uuid. */
export const filled = (path: string, id: string) => path.replace(':id', id).replace(':month', '2020-01').replace(/:(\w+)/g, () => crypto.randomUUID());

export const wideQuery = (today: string) => `?from=2000-01-01&to=2100-01-01&date=${today}&month=${today.slice(0, 7)}&includeSimulated=true&limit=500&status=all`;

export const photoLink = (key: string) => signToken({ op: 'get', key, exp: Math.floor(Date.now() / 1000) + 60 });
