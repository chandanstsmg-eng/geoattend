// Billing end-to-end helpers (own stack: API 4721, dashboard 3721, Postgres 54721). Not part of the product.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
pg.types.setTypeParser(1082, (v) => v);

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
export const API = `http://localhost:${env.API_PORT}`;
export const WEB = `http://localhost:${env.ADMIN_PORT}`;
export const STATE_FILE = path.join(here, 'state.local.json');
export const state = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
export const saveState = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...state(), ...s }, null, 2));

export const db = () => new pg.Client({ host: 'localhost', port: Number(env.PG_PORT), user: 'geoattend', password: env.PG_PASSWORD, database: env.PG_DATABASE });
export async function sql(text, params = []) {
  const c = db();
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** A cookie-jar client: company (`/api/v1/auth/login`) or platform (`/api/v1/platform/auth/login`). */
export class Client {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
    this.csrf = null;
  }
  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async req(method, p, body, extra = {}) {
    const headers = { ...(extra.headers ?? {}) };
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    if (this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const r = await fetch(API + p, { method, headers, body: payload, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie?.() ?? []) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (v === '' || /Max-Age=0/i.test(sc) || /Expires=Thu, 01 Jan 1970/i.test(sc)) this.cookies.delete(kv.slice(0, i));
      else this.cookies.set(kv.slice(0, i), v);
    }
    const ct = r.headers.get('content-type') ?? '';
    let data;
    if (extra.raw || ct.includes('application/pdf') || ct.includes('octet') || ct.includes('spreadsheet')) data = Buffer.from(await r.arrayBuffer());
    else {
      const t = await r.text();
      try {
        data = t ? JSON.parse(t) : null;
      } catch {
        data = t;
      }
    }
    return { status: r.status, data, headers: r.headers };
  }
  get(p, e) { return this.req('GET', p, undefined, e); }
  post(p, b = {}, e) { return this.req('POST', p, b, e); }
  put(p, b = {}, e) { return this.req('PUT', p, b, e); }
  patch(p, b = {}, e) { return this.req('PATCH', p, b, e); }
  del(p, e) { return this.req('DELETE', p, undefined, e); }
  async login(email, password) {
    const r = await this.post('/api/v1/auth/login', { email, password, client: 'web' });
    if (r.status !== 200) throw new Error(`${this.name} login ${r.status} ${JSON.stringify(r.data)}`);
    this.csrf = r.data.csrfToken;
    return r.data;
  }
  async platformLogin(email, password) {
    const r = await this.post('/api/v1/platform/auth/login', { email, password });
    if (r.status !== 200) throw new Error(`${this.name} platform login ${r.status} ${JSON.stringify(r.data)}`);
    this.csrf = r.data.csrfToken;
    return r.data;
  }
}

// Sign-ins are rate limited (platform: 10 per 15 min per address), so sessions are reused across runs while valid.
const SESS_FILE = path.join(here, 'sessions.local.json');
const memo = new Map();
export async function as(kind) {
  if (memo.has(kind)) return memo.get(kind);
  const s = state();
  const u = s.users[kind];
  const c = new Client(kind);
  const saved = fs.existsSync(SESS_FILE) ? JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'))[kind] : null;
  if (saved) {
    c.cookies = new Map(saved.cookies);
    c.csrf = saved.csrf;
    const ok = await c.get(kind === 'platform' ? '/api/v1/platform/auth/me' : '/api/v1/auth/me');
    if (ok.status !== 200) {
      c.cookies = new Map();
      c.csrf = null;
    }
  }
  if (!c.csrf) {
    if (kind === 'platform') await c.platformLogin(u.email, u.password);
    else await c.login(u.email, u.password);
    const all = fs.existsSync(SESS_FILE) ? JSON.parse(fs.readFileSync(SESS_FILE, 'utf8')) : {};
    all[kind] = { cookies: [...c.cookies], csrf: c.csrf };
    fs.writeFileSync(SESS_FILE, JSON.stringify(all));
  }
  memo.set(kind, c);
  return c;
}

export const results = [];
export function check(id, ok, evidence) {
  results.push({ id, ok: !!ok, evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${typeof evidence === 'string' ? evidence : JSON.stringify(evidence)}`);
  return !!ok;
}
export function writeResults(file) {
  const f = path.join(here, file);
  fs.writeFileSync(f, JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed -> ${f}`);
}
export const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
