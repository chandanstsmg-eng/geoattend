import { API, state } from './lib.mjs';
const u = state().users.employeeA;
const r = await fetch(API + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password, client: 'mobile', deviceId: 'e2e-billing-device-0001', platform: 'android' }) });
const t = (await r.json()).accessToken;
const h = { authorization: 'Bearer ' + t, 'content-type': 'application/json' };
const c = await (await fetch(API + '/api/v1/tracking/sessions/current', { headers: h })).json();
const id = c.status?.session?.id;
if (id) {
  const e = await fetch(API + `/api/v1/tracking/sessions/${id}/end`, { method: 'POST', headers: h, body: '{}' });
  console.log('end', e.status, (await e.text()).slice(0, 200));
} else console.log('no open session');
