/**
 * Production-readiness audit (Phase 9), the phone's check-in path under races and wrong clocks, in-process.
 * The same scenarios also run against a live stack (docs/audit/END_TO_END_TEST_REPORT.md); here they are kept as
 * regression tests: concurrent check-ins and check-outs, an offline check-in judged by the server, phone clocks that
 * are wrong, a geofence edit applied to the next reading, and a supervisor change applied at once.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { adminAgent, assignTeam, createEmployee, createTestDatabase, deviceClock, fakeJpeg, mobileLogin, PASSWORD, reading, seedBase } from './helpers.js';
import { hashPassword } from '../src/lib/password.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let base: Awaited<ReturnType<typeof seedBase>>;
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  db = await createTestDatabase();
  base = await seedBase();
  app = createApp();
});
afterAll(async () => {
  await db.drop();
});

async function ready() {
  const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
  const token = await mobileLogin(app, emp.email);
  const start = await request(app).post('/api/v1/tracking/sessions').set(bearer(token)).send({ shiftId: base.shiftId, deviceId: 'audit-device-0001' }).expect(201);
  const sessionId = start.body.session.id as string;
  await request(app).post(`/api/v1/tracking/sessions/${sessionId}/permissions`).set(bearer(token)).send({ foreground: 'granted', background: 'granted', locationServicesEnabled: true }).expect(200);
  const clock = deviceClock();
  const send = async (...readings: any[]) => (await request(app).post('/api/v1/tracking/locations').set(bearer(token)).send({ sessionId, source: 'BACKGROUND', readings }).expect(200)).body;
  await send(reading(5, 6, clock(0)));
  const r = await send(reading(4, 6, clock(11)));
  expect(r.status.session.state).toBe('ATTENDANCE_READY');
  return { emp, token, sessionId, clock, send };
}
type Ctx = Awaited<ReturnType<typeof ready>>;

async function capture(ctx: Ctx, extra: Record<string, unknown> = {}) {
  const key = `audit-${crypto.randomUUID()}`;
  const img = fakeJpeg();
  const intent = await request(app).post('/api/v1/attendance/intents').set(bearer(ctx.token)).send({ sessionId: ctx.sessionId, idempotencyKey: key, contentType: 'image/jpeg', sizeBytes: img.length, ...extra }).expect(201);
  const u = new URL(intent.body.upload.url);
  await request(app).put(u.pathname + u.search).set('Content-Type', 'image/jpeg').send(img).expect(201);
  return { key, photoId: intent.body.photoId as string };
}
const submit = (ctx: Ctx, cap: { key: string; photoId: string }, evidence: any, extra: Record<string, unknown> = {}) =>
  request(app).post('/api/v1/attendance').set(bearer(ctx.token)).send({ sessionId: ctx.sessionId, photoId: cap.photoId, idempotencyKey: cap.key, evidence, ...extra });
const count = async (sessionId: string) => (await one('SELECT count(*)::int n FROM attendance_records WHERE session_id = $1', [sessionId])).n as number;

describe('check-in races', () => {
  it('six concurrent check-ins with different keys record exactly one attendance', async () => {
    const ctx = await ready();
    const caps = [];
    for (let i = 0; i < 6; i++) caps.push(await capture(ctx));
    const rs = await Promise.all(caps.map((c) => submit(ctx, c, reading(3, 5, ctx.clock(1)))));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 201)) {
      expect([409, 422]).toContain(r.status);
      expect(['DUPLICATE_SUBMISSION', 'PHOTO_EXPIRED']).toContain(r.body.error.code);
    }
    expect(await count(ctx.sessionId)).toBe(1);
  });

  it('five concurrent submits with the same key give one record and replays of it', async () => {
    const ctx = await ready();
    const cap = await capture(ctx);
    const ev = reading(3, 5, ctx.clock(1));
    const rs = await Promise.all([0, 1, 2, 3, 4].map(() => submit(ctx, cap, ev)));
    const ids = new Set(rs.map((r) => r.body?.attendance?.id).filter(Boolean));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.every((r) => r.status < 500)).toBe(true);
    expect(ids.size).toBe(1);
    expect(await count(ctx.sessionId)).toBe(1);
  });

  it('five concurrent check-outs end the session once', async () => {
    const ctx = await ready();
    await submit(ctx, await capture(ctx), reading(3, 5, ctx.clock(1))).expect(201);
    const rs = await Promise.all([0, 1, 2, 3, 4].map(() => request(app).post(`/api/v1/tracking/sessions/${ctx.sessionId}/end`).set(bearer(ctx.token)).send({})));
    expect(rs.every((r) => r.status < 500)).toBe(true);
    expect(rs.some((r) => r.status === 200)).toBe(true);
    const s = await one('SELECT state, ended_at FROM tracking_sessions WHERE id = $1', [ctx.sessionId]);
    expect(s.state).toBe('SHIFT_COMPLETED');
    const again = await request(app).post(`/api/v1/tracking/sessions/${ctx.sessionId}/end`).set(bearer(ctx.token)).send({});
    expect([200, 409]).toContain(again.status);
    expect((await one('SELECT ended_at FROM tracking_sessions WHERE id = $1', [ctx.sessionId])).ended_at.getTime()).toBe(s.ended_at.getTime());
  });
});

describe('the server decides, not the phone clock', () => {
  it('an offline check-in is accepted from its evidence but waits for a person', async () => {
    const ctx = await ready();
    const at = new Date(Date.now() - 60_000).toISOString();
    const r = await submit(ctx, await capture(ctx, { capturedOffline: true }), reading(3, 5, at), { capturedOffline: true }).expect(201);
    expect(r.body.attendance.verificationStatus).toBe('PENDING_VERIFICATION');
    const rec = await one('SELECT risk_flags FROM attendance_records WHERE id = $1', [r.body.attendance.id]);
    expect(rec.risk_flags).toContain('OFFLINE_CAPTURE');
  });

  it('refuses offline evidence stamped a day back or an hour ahead', async () => {
    const ctx = await ready();
    const old = await submit(ctx, await capture(ctx, { capturedOffline: true }), reading(3, 5, new Date(Date.now() - 24 * 3600_000).toISOString()), { capturedOffline: true });
    expect(old.status).toBeGreaterThanOrEqual(400);
    const ahead = await submit(ctx, await capture(ctx, { capturedOffline: true }), reading(3, 5, new Date(Date.now() + 3600_000).toISOString()), { capturedOffline: true });
    expect(ahead.status).toBeGreaterThanOrEqual(400);
    expect(await count(ctx.sessionId)).toBe(0);
  });

  it('online evidence five minutes old is stale', async () => {
    const ctx = await ready();
    const r = await submit(ctx, await capture(ctx), reading(3, 5, new Date(Date.now() - 5 * 60_000).toISOString()));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('EVIDENCE_STALE');
  });

  it('records the server time, not the phone time, for an online check-in', async () => {
    const ctx = await ready();
    const before = Date.now();
    const r = await submit(ctx, await capture(ctx), reading(3, 5, new Date(Date.now() - 30_000).toISOString())).expect(201);
    expect(Date.parse(r.body.attendance.recordedAt)).toBeGreaterThanOrEqual(before - 1000);
  });
});

describe('changes made by the owner apply at once', () => {
  it('a smaller radius judges the next reading of an employee already on shift', async () => {
    const wp = await one(`INSERT INTO workplaces (name, latitude, longitude, radius_m, timezone, absence_threshold_minutes, org_id) SELECT 'Audit Radius Site', latitude, longitude, 100, 'UTC', 5, org_id FROM workplaces WHERE id = $1 RETURNING id`, [base.workplaceId]);
    const shift = await one(`INSERT INTO shifts (workplace_id, name, start_time, end_time, timezone, days_of_week, arrival_grace_minutes) VALUES ($1, 'All day', '00:00', '23:59', 'UTC', '{1,2,3,4,5,6,7}', 240) RETURNING id`, [wp.id]);
    const emp = await createEmployee({ workplaceId: wp.id, shiftId: shift.id });
    const token = await mobileLogin(app, emp.email);
    const s = (await request(app).post('/api/v1/tracking/sessions').set(bearer(token)).send({ shiftId: shift.id, deviceId: 'audit-device-0002' }).expect(201)).body.session.id;
    await request(app).post(`/api/v1/tracking/sessions/${s}/permissions`).set(bearer(token)).send({ foreground: 'granted', background: 'granted', locationServicesEnabled: true }).expect(200);
    const clock = deviceClock();
    const send = async (...readings: any[]) => (await request(app).post('/api/v1/tracking/locations').set(bearer(token)).send({ sessionId: s, source: 'BACKGROUND', readings }).expect(200)).body;
    await send(reading(10, 6, clock(0)));
    expect((await send(reading(10, 6, clock(11)))).status.session.state).toBe('ATTENDANCE_READY');
    const { agent, csrf } = await adminAgent(app);
    const patched = await agent.patch(`/api/v1/workplaces/${wp.id}`).set('X-CSRF-Token', csrf).send({ radiusM: 50, reason: 'audit' }).expect(200);
    expect(patched.body.config_version).toBe(2);
    // 70 m at walking pace: outside the new 50 m circle, confirmed by the exit rule (2 readings over 60 s).
    await send(reading(70, 6, clock(30)));
    const out = await send(reading(72, 6, clock(61)));
    expect(out.status.session.state).toBe('OUTSIDE_GEOFENCE');
    const rows = await q(`SELECT workplace_config_version v FROM location_updates WHERE session_id = $1 ORDER BY client_time`, [s]);
    expect(rows.at(-1).v).toBe(2);
    expect(await one(`SELECT 1 FROM notifications WHERE type = 'GEOFENCE_CHANGED' AND workplace_id = $1`, [wp.id])).toBeTruthy();
  });

  it('moving a worker to another supervisor changes what both supervisors see at once', async () => {
    const mk = async (email: string) => {
      const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) SELECT $1, $2, 'ADMIN', $1, org_id FROM workplaces WHERE id = $3 RETURNING id`, [email, await hashPassword(PASSWORD), base.workplaceId]);
      await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1, 'SUPERVISOR', $2)`, [u.id, [base.workplaceId]]);
      return u.id as string;
    };
    const s1 = await mk(`audit-s1-${crypto.randomUUID()}@test.local`);
    const s2 = await mk(`audit-s2-${crypto.randomUUID()}@test.local`);
    const emp = await createEmployee({ workplaceId: base.workplaceId, shiftId: base.shiftId });
    await assignTeam(s1, emp.id);
    const e1 = (await one('SELECT email FROM users WHERE id = $1', [s1])).email;
    const e2 = (await one('SELECT email FROM users WHERE id = $1', [s2])).email;
    const a1 = await adminAgent(app, e1);
    const a2 = await adminAgent(app, e2);
    const sees = async (a: typeof a1) => JSON.stringify((await a.agent.get('/api/v1/employees').expect(200)).body).includes(emp.id);
    expect(await sees(a1)).toBe(true);
    expect(await sees(a2)).toBe(false);
    const owner = await adminAgent(app);
    await owner.agent.put(`/api/v1/employees/${emp.id}/supervisor`).set('X-CSRF-Token', owner.csrf).send({ supervisorId: s2 }).expect(200);
    expect(await sees(a1)).toBe(false);
    expect(await sees(a2)).toBe(true);
    expect([403, 404]).toContain((await a1.agent.get(`/api/v1/employees/${emp.id}`)).status);
  });
});
