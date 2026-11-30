/**
 * Platform console extras (modules/platform/insights-extras*.ts): search, notifications and their read marks, dashboard
 * preferences and CSV exports. Access (anonymous and company accounts refused), an empty platform, a populated one,
 * validation and CSV formula injection.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { DateTime } from 'luxon';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { adminAgent, createEmployee, createTestDatabase, mobileLogin, PASSWORD, seedBase } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string; id: string };
const uid = () => crypto.randomBytes(4).toString('hex');
const todayIst = () => DateTime.now().setZone('Asia/Kolkata').toISODate()!;
const plusDays = (n: number) => DateTime.fromISO(todayIst()).plus({ days: n }).toISODate()!;

async function platformAgent(): Promise<Agent> {
  const email = `platform-${uid()}@geoattend.test`;
  const a = await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { agent, csrf: r.body.csrfToken, id: a.id };
}
const send = (a: Agent, method: 'post' | 'put', url: string, body: unknown) => (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf).send(body);

const BASE = '/api/v1/platform';
const ROUTES: Array<['get' | 'post' | 'put', string, object?]> = [
  ['get', `${BASE}/search?q=acme`],
  ['get', `${BASE}/notifications`],
  ['post', `${BASE}/notifications/read`, { all: true }],
  ['get', `${BASE}/preferences/dashboard`],
  ['put', `${BASE}/preferences/dashboard`, { order: ['kpis'], hidden: [] }],
  ['get', `${BASE}/exports/companies.csv`],
  ['get', `${BASE}/exports/subscriptions.csv`],
  ['get', `${BASE}/exports/payments.csv?range=30d`],
  ['get', `${BASE}/exports/overdue.csv`],
];

let P: Agent;
let P2: Agent;

async function company(name: string) {
  const ownerEmail = `owner-${uid()}@company.test`;
  const r = await send(P, 'post', `${BASE}/companies`, { name: `Company ${uid()}`, editionCode: 'PROFESSIONAL', owner: { fullName: `Owner ${name.slice(0, 20)}`, email: ownerEmail } }).expect(201);
  const orgId = r.body.company.id as string;
  await q('UPDATE organizations SET name = $2 WHERE id = $1', [orgId, name]);
  return { orgId, ownerEmail };
}
async function invoice(orgId: string, number: string, dueDate: string, totalPaise: number, paidPaise = 0) {
  return one(
    `INSERT INTO invoices (org_id, number, kind, fy, issue_date, due_date, seller, buyer, lines, supply_type, gst_rate_bp, taxable_paise, total_paise, paid_paise, status)
     VALUES ($1, $2, 'TAX_INVOICE', '2026-27', $3::date - 7, $3, '{}', '{}', '[]', 'NO_GST', 0, $4, $4, $5, $6) RETURNING id`,
    [orgId, number, dueDate, totalPaise, paidPaise, paidPaise > 0 ? 'PARTIALLY_PAID' : 'ISSUED'],
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  P = await platformAgent();
  P2 = await platformAgent();
});
afterAll(async () => {
  await db?.drop();
});

describe('access', () => {
  it('refuses anonymous callers (401) on every route', async () => {
    for (const [m, url, body] of ROUTES) {
      const r = await (request(app) as any)[m](url).send(body ?? {});
      expect(r.status, `${m} ${url}`).toBe(401);
    }
  });

  it('refuses company accounts (owner cookie, worker bearer) with 401/403', async () => {
    await seedBase();
    const owner = await adminAgent(app);
    const bearer = await mobileLogin(app, (await createEmployee()).email);
    for (const [m, url, body] of ROUTES) {
      const a = await (owner.agent as any)[m](url).set('X-CSRF-Token', owner.csrf).send(body ?? {});
      expect([401, 403], `cookie ${m} ${url}`).toContain(a.status);
      const b = await (request(app) as any)[m](url).set('Authorization', `Bearer ${bearer}`).send(body ?? {});
      expect([401, 403], `bearer ${m} ${url}`).toContain(b.status);
    }
  });
});

describe('an empty platform', () => {
  it('has no notifications, finds nothing and exports headers only', async () => {
    const n = await P.agent.get(`${BASE}/notifications`).expect(200);
    expect(n.body).toMatchObject({ items: [], unread: 0, total: 0 });
    expect(typeof n.body.generatedAt).toBe('string');
    const s = await P.agent.get(`${BASE}/search?q=zzzz-nothing`).expect(200);
    expect(s.body).toMatchObject({ companies: [], admins: [], invoices: [], subscriptions: [], total: 0 });
    const o = await P.agent.get(`${BASE}/exports/overdue.csv`).expect(200);
    expect(o.text.replace(/^﻿/, '').trim().split('\r\n')).toHaveLength(1);
    const p = await P.agent.get(`${BASE}/exports/payments.csv?range=7d`).expect(200);
    expect(p.text.replace(/^﻿/, '').trim().split('\r\n')).toHaveLength(1);
  });

  it('gives the default dashboard layout', async () => {
    const r = await P.agent.get(`${BASE}/preferences/dashboard`).expect(200);
    expect(r.body).toMatchObject({ order: ['kpis', 'revenue', 'subscriptions', 'growth', 'finance', 'health', 'activity', 'renewals', 'editions'], hidden: [], isDefault: true, updatedAt: null });
  });
});

describe('validation', () => {
  it('search needs at least 2 characters', async () => {
    await P.agent.get(`${BASE}/search?q=a`).expect(400);
    await P.agent.get(`${BASE}/search?q=%20a%20`).expect(400);
    await P.agent.get(`${BASE}/search`).expect(400);
  });
  it('preferences accept only known widgets, each once', async () => {
    await send(P, 'put', `${BASE}/preferences/dashboard`, { order: ['kpis', 'nope'], hidden: [] }).expect(400);
    await send(P, 'put', `${BASE}/preferences/dashboard`, { order: ['kpis', 'kpis'], hidden: [] }).expect(400);
    await send(P, 'put', `${BASE}/preferences/dashboard`, { order: ['kpis'], hidden: [], extra: 1 }).expect(400);
    await send(P, 'put', `${BASE}/preferences/dashboard`, { reset: false }).expect(400);
  });
  it('read marks need ids or all: true; exports reject bad ranges', async () => {
    await send(P, 'post', `${BASE}/notifications/read`, {}).expect(400);
    await send(P, 'post', `${BASE}/notifications/read`, { ids: [] }).expect(400);
    await P.agent.get(`${BASE}/exports/payments.csv?range=2y`).expect(400);
    await P.agent.get(`${BASE}/exports/payments.csv?from=2026-01-01`).expect(400);
    await P.agent.get(`${BASE}/exports/payments.csv?from=2020-01-01&to=2026-01-01`).expect(400);
    await P.agent.get(`${BASE}/exports/payments.csv?from=2026-02-01&to=2026-01-01`).expect(400);
  });
});

describe('dashboard preferences', () => {
  it('are saved per administrator, completed with unmentioned widgets, and reset', async () => {
    const r = await send(P, 'put', `${BASE}/preferences/dashboard`, { order: ['revenue', 'kpis'], hidden: ['editions'] }).expect(200);
    expect(r.body.order).toEqual(['revenue', 'kpis', 'subscriptions', 'growth', 'finance', 'health', 'activity', 'renewals', 'editions']);
    expect(r.body).toMatchObject({ hidden: ['editions'], isDefault: false });
    expect((await P.agent.get(`${BASE}/preferences/dashboard`).expect(200)).body.order[0]).toBe('revenue');
    expect((await P2.agent.get(`${BASE}/preferences/dashboard`).expect(200)).body.isDefault).toBe(true);
    const reset = await send(P, 'put', `${BASE}/preferences/dashboard`, { reset: true }).expect(200);
    expect(reset.body).toMatchObject({ isDefault: true, hidden: [] });
    expect(reset.body.order[0]).toBe('kpis');
  });
});

describe('a populated platform', () => {
  let evil: { orgId: string; ownerEmail: string };
  let renewing: { orgId: string };
  let suspended: { orgId: string };
  let overdueId: string;
  let failedId: string;

  beforeAll(async () => {
    evil = await company('=HYPERLINK("http://x","Acme")');
    renewing = await company('Renewing Rentals');
    suspended = await company('Sleepy Suspended');
    await q(`UPDATE organizations SET subscription_status = 'ACTIVE', subscription_ends_on = $2 WHERE id = $1`, [renewing.orgId, plusDays(3)]);
    await q(`UPDATE organizations SET status = 'SUSPENDED', status_changed_at = now() WHERE id = $1`, [suspended.orgId]);
    const inv = await invoice(evil.orgId, `TS/X/${uid()}`, plusDays(-10), 123456, 23456);
    overdueId = inv.id;
    await invoice(renewing.orgId, `TS/F/${uid()}`, plusDays(5), 5000); // not yet due: no notification
    const p = await one(
      `INSERT INTO payments (org_id, invoice_id, gateway, gateway_payment_id, status, amount_paise, method, error_description) VALUES ($1, $2, 'MOCK', $3, 'FAILED', 50000, 'upi', 'Declined') RETURNING id`,
      [evil.orgId, inv.id, `pay_${uid()}`],
    );
    failedId = p.id;
    await q(`INSERT INTO payments (org_id, invoice_id, gateway, gateway_payment_id, status, amount_paise, created_at) VALUES ($1, $2, 'MOCK', $3, 'FAILED', 100, now() - interval '9 days')`, [evil.orgId, inv.id, `old_${uid()}`]);
    await q(`INSERT INTO job_state (job, holder, lease_until, last_failed_at, last_error, consecutive_failures) VALUES ('billing', 'test', now(), now(), 'boom', 3) ON CONFLICT (job) DO UPDATE SET consecutive_failures = 3, last_error = 'boom', last_failed_at = now()`);
  });

  it('derives notifications from real rows, with stable ids', async () => {
    const r = await P.agent.get(`${BASE}/notifications`).expect(200);
    const ids = r.body.items.map((n: any) => n.id);
    expect(ids).toContain(`failed_payment:${failedId}`);
    expect(ids).toContain(`overdue_invoice:${overdueId}`);
    expect(ids).toContain(`renewal:${renewing.orgId}:${plusDays(3)}`);
    expect(ids.some((i: string) => i.startsWith(`suspended:${suspended.orgId}:`))).toBe(true);
    expect(ids.some((i: string) => i.startsWith('job_failing:billing:'))).toBe(true);
    expect(r.body.items.filter((n: any) => n.kind === 'failed_payment')).toHaveLength(1); // the 9-day-old one is out
    expect(r.body.items.filter((n: any) => n.kind === 'overdue_invoice')).toHaveLength(1);
    const od = r.body.items.find((n: any) => n.kind === 'overdue_invoice');
    expect(od).toMatchObject({ companyId: evil.orgId, href: `/platform/companies/${evil.orgId}?tab=billing`, readAt: null });
    expect(od.detail).toContain('₹1,000.00');
    expect(r.body.unread).toBe(r.body.total);
    const again = await P.agent.get(`${BASE}/notifications`).expect(200);
    expect(again.body.items.map((n: any) => n.id)).toEqual(ids);
  });

  it('keeps read marks per administrator; { all: true } marks the rest; unknown ids are ignored', async () => {
    const before = (await P.agent.get(`${BASE}/notifications`).expect(200)).body;
    const m = await send(P, 'post', `${BASE}/notifications/read`, { ids: [`failed_payment:${failedId}`, 'made_up:1'] }).expect(200);
    expect(m.body).toMatchObject({ marked: 1, unread: before.total - 1 });
    const after = (await P.agent.get(`${BASE}/notifications`).expect(200)).body;
    expect(after.items.find((n: any) => n.id === `failed_payment:${failedId}`).readAt).toEqual(expect.any(String));
    expect((await P2.agent.get(`${BASE}/notifications`).expect(200)).body.unread).toBe(before.total);
    await send(P, 'post', `${BASE}/notifications/read`, { all: true }).expect(200);
    expect((await P.agent.get(`${BASE}/notifications`).expect(200)).body.unread).toBe(0);
    const stored = await one('SELECT notification_reads FROM platform_admin_prefs WHERE admin_id = $1', [P.id]);
    expect(Object.keys(stored.notification_reads)).not.toContain('made_up:1');
    // A new problem arrives unread.
    await invoice(renewing.orgId, `TS/N/${uid()}`, plusDays(-1), 700);
    expect((await P.agent.get(`${BASE}/notifications`).expect(200)).body.unread).toBe(1);
  });

  it('searches companies, administrators, invoices and subscriptions with console links', async () => {
    const c = await P.agent.get(`${BASE}/search?q=Renewing`).expect(200);
    expect(c.body.companies).toEqual([expect.objectContaining({ id: renewing.orgId, name: 'Renewing Rentals', status: 'EXPIRING', href: `/platform/companies/${renewing.orgId}` })]);
    const a = await P.agent.get(`${BASE}/search?q=${encodeURIComponent(evil.ownerEmail)}`).expect(200);
    expect(a.body.admins).toEqual([expect.objectContaining({ email: evil.ownerEmail, access: 'OWNER', companyId: evil.orgId, href: `/platform/companies/${evil.orgId}` })]);
    const i = await P.agent.get(`${BASE}/search?q=TS/X/`).expect(200);
    expect(i.body.invoices).toEqual([expect.objectContaining({ id: overdueId, outstandingPaise: 100000, href: `/platform/companies/${evil.orgId}?tab=billing` })]);
    // LIKE wildcards are literal.
    expect((await P.agent.get(`${BASE}/search?q=%25%25`).expect(200)).body.total).toBe(0);
    // Never more than 20 results.
    for (let k = 0; k < 8; k++) await invoice(renewing.orgId, `TS/M/${uid()}`, plusDays(30), 100);
    const many = await P.agent.get(`${BASE}/search?q=TS/`).expect(200);
    expect(many.body.invoices.length).toBeLessThanOrEqual(5);
    expect(many.body.total).toBeLessThanOrEqual(20);
  });

  it('exports CSV: IST dates, rupees with 2 decimals, formula-injection safe, audited', async () => {
    const r = await P.agent.get(`${BASE}/exports/overdue.csv`).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="timesync-overdue-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = r.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Company,Invoice,Issue date,Due date,Total (INR),Paid (INR),Credited (INR),Outstanding (INR),Days overdue,Status');
    const row = lines.find((l) => l.includes('TS/X/'))!;
    expect(row.startsWith(`"'=HYPERLINK(`)).toBe(true);
    expect(row).toContain(`,${plusDays(-10)},1234.56,234.56,0.00,1000.00,10,PARTIALLY_PAID`);

    const c = await P.agent.get(`${BASE}/exports/companies.csv?range=7d`).expect(200);
    const cl = c.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(cl.slice(1).some((l) => l.startsWith(`"'=HYPERLINK(`))).toBe(true);
    expect(cl.find((l) => l.startsWith('Renewing Rentals'))).toMatch(/,EXPIRING,/);
    expect(cl.find((l) => l.startsWith('Sleepy Suspended'))).toMatch(/,SUSPENDED,/);
    expect(cl.find((l) => l.startsWith('Renewing Rentals'))).toMatch(/,\d{4}-\d{2}-\d{2} \d{2}:\d{2},/);
    // A range in the past has none of today's sign-ups.
    const old = await P.agent.get(`${BASE}/exports/companies.csv?from=2020-01-01&to=2020-12-31`).expect(200);
    expect(old.text.replace(/^﻿/, '').trim().split('\r\n')).toHaveLength(1);

    const p = await P.agent.get(`${BASE}/exports/payments.csv?range=30d`).expect(200);
    const pl = p.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(pl).toHaveLength(3); // header + both failed payments (9 days ago is inside 30 days)
    expect(pl.some((l) => l.includes(',FAILED,500.00,0.00,'))).toBe(true);
    expect((await P.agent.get(`${BASE}/exports/payments.csv?range=7d`).expect(200)).text.trim().split('\r\n')).toHaveLength(2);

    await P.agent.get(`${BASE}/exports/subscriptions.csv`).expect(200);

    const logs = await q(`SELECT target_id, after_data FROM platform_audit_logs WHERE admin_id = $1 AND action = 'platform.export' ORDER BY id DESC`, [P.id]);
    expect(logs.map((l) => l.target_id)).toEqual(expect.arrayContaining(['overdue', 'companies', 'payments', 'subscriptions']));
    expect(logs.find((l) => l.target_id === 'overdue').after_data).toMatchObject({ kind: 'overdue', rows: lines.length - 1 });
  });
});
