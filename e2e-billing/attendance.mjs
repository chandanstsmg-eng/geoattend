// An employee records attendance through the mobile API (no simulator): login (mobile), session, permissions,
// readings at the workplace, photo intent + upload, submit. Returns each step's status.
import crypto from 'node:crypto';
import { API, sql, state } from './lib.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function call(token, method, p, body) {
  const r = await fetch(API + p, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let data;
  try { data = JSON.parse(t); } catch { data = t; }
  return { status: r.status, data };
}

export async function recordAttendance(kind = 'employeeA') {
  const s = state();
  const u = s.users[kind];
  const steps = {};
  const deviceId = `e2e-billing-device-${kind}`;
  const login = await fetch(API + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password, client: 'mobile', deviceId, platform: 'android', model: 'e2e' }) });
  const lj = await login.json();
  steps.login = login.status;
  if (login.status !== 200) return { steps, error: lj };
  const tok = lj.accessToken;
  // Approve the device if the company requires approval (done as data setup, not part of the read-only check).
  await sql(`UPDATE device_registrations SET status = 'APPROVED' WHERE device_id = $1`, [deviceId]).catch(() => undefined);
  const notice = await call(tok, 'GET', '/api/v1/me/privacy-notice');
  steps.noticeAck = (await call(tok, 'POST', '/api/v1/me/privacy-notice/ack', { version: notice.data.version })).status;
  const asg = await call(tok, 'GET', '/api/v1/me/assignment');
  steps.assignment = asg.status;
  const shift = asg.data?.shifts?.[0];
  const wp = (await sql(`SELECT latitude AS lat, longitude AS lng FROM workplaces WHERE org_id = $1 LIMIT 1`, [s.orgs.A]))[0];
  let cur = await call(tok, 'GET', '/api/v1/tracking/sessions/current');
  let sessionId = cur.data?.status?.session?.id;
  if (!sessionId) {
    const st = await call(tok, 'POST', '/api/v1/tracking/sessions', { shiftId: shift.id, deviceId });
    steps.startSession = st.status;
    sessionId = st.data?.session?.id;
    if (st.status >= 300) return { steps, error: st.data };
  } else steps.startSession = 'reused';
  const perm = await call(tok, 'POST', `/api/v1/tracking/sessions/${sessionId}/permissions`, { foreground: 'granted', background: 'granted', locationServicesEnabled: true, precise: true, deviceId });
  steps.permissions = perm.status;
  let state2 = perm.data?.session?.state;
  for (let i = 0; i < 12 && state2 !== 'ATTENDANCE_READY'; i++) {
    const r = await call(tok, 'POST', '/api/v1/tracking/locations', { sessionId, readings: [{ clientEventId: crypto.randomUUID(), latitude: wp.lat + 0.00001 * (i % 3), longitude: wp.lng, accuracyM: 8, clientTime: new Date().toISOString() }] });
    steps.locations = r.status;
    state2 = r.data?.status?.session?.state;
    if (state2 !== 'ATTENDANCE_READY') await new Promise((res) => setTimeout(res, 5000));
  }
  steps.sessionState = state2;
  if (state2 !== 'ATTENDANCE_READY') return { steps };
  const intent = await call(tok, 'POST', '/api/v1/attendance/intents', { sessionId, idempotencyKey: crypto.randomUUID(), contentType: 'image/png', sizeBytes: PNG.length });
  steps.intent = intent.status;
  if (intent.status !== 201) return { steps, error: intent.data };
  const put = await fetch(intent.data.upload.url, { method: 'PUT', headers: intent.data.upload.headers, body: PNG });
  steps.upload = put.status;
  const sub = await call(tok, 'POST', '/api/v1/attendance', { sessionId, photoId: intent.data.photoId, idempotencyKey: crypto.randomUUID(), evidence: { clientEventId: crypto.randomUUID(), latitude: wp.lat, longitude: wp.lng, accuracyM: 8, clientTime: new Date().toISOString() } });
  steps.submit = sub.status;
  return { steps, attendance: sub.data?.attendance ?? sub.data };
}

if (process.argv[1]?.endsWith('attendance.mjs')) console.log(JSON.stringify(await recordAttendance(process.argv[2]), null, 2));
