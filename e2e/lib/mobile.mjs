/**
 * The mobile app's API as an employee: a sign-in on the phone the sample data already approved for them
 * (device binding is enforced), cached per employee for the whole run because sign-ins are rate-limited.
 */
import { apiGet, assert, skip } from './harness.mjs';

const listItems = (body) => body?.items ?? body?.employees ?? body?.data ?? (Array.isArray(body) ? body : []);

/** { id, email, token, get(path), send(method, path, body), raw(path) } for one employee. */
export async function mobileSession(suite, email) {
  suite.data.mobile ??= {};
  const cached = suite.data.mobile[email];
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached;
  const api = suite.state.apiUrl;
  const owner = await suite.page('owner');
  let me;
  let dev;
  try {
    const emps = await apiGet(owner, `/employees?search=${encodeURIComponent(email)}&status=all`);
    me = listItems(emps.body).find((e) => e.email === email);
    const devs = await apiGet(owner, '/devices?status=APPROVED');
    if (devs.status !== 200) skip(`owner cannot list devices (${devs.status}); signed out?`);
    dev = (devs.body ?? []).find((d) => me && d.user_id === me.id && d.status === 'APPROVED');
  } finally {
    await owner.close();
  }
  assert(me, `${email} not found`);
  if (!dev) skip(`no approved phone for ${email} in the sample data`);
  const login = await fetch(`${api}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: suite.state.owner.password, client: 'mobile', deviceId: dev.device_id, platform: dev.platform ?? 'android' }) });
  const lb = await login.json().catch(() => null);
  assert(login.status === 200 && lb?.accessToken, `mobile sign-in of ${email} on the approved phone → ${login.status} ${JSON.stringify(lb?.error ?? lb)}`);
  const auth = { authorization: `Bearer ${lb.accessToken}` };
  const json = async (r) => {
    const text = await r.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  const s = {
    id: me.id,
    email,
    name: me.full_name,
    at: Date.now(),
    raw: (p) => fetch(`${api}/api/v1${p}`, { headers: auth }),
    get: async (p) => {
      const r = await fetch(`${api}/api/v1${p}`, { headers: auth });
      return { status: r.status, body: await json(r), headers: r.headers };
    },
    send: async (method, p, body) => {
      const r = await fetch(`${api}/api/v1${p}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await json(r) };
    },
  };
  suite.data.mobile[email] = s;
  return s;
}
