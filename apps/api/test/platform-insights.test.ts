/**
 * Platform console insights (modules/platform/insights.ts): access, empty database, populated answers against direct
 * SQL, range validation, activity pagination, health from real checks.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { consoleStatus } from '../src/lib/company.js';
import { resolvePeriod } from '../src/modules/platform/insights.js';
import { createTestDatabase } from './helpers.js';
import { company, invoice, platformAgent, type Agent } from './payments-fixture.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let P: Agent;
const ENDPOINTS = ['revenue', 'growth', 'subscriptions', 'payments', 'activity', 'health'].map((e) => `/api/v1/platform/insights/${e}`);

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  P = await platformAgent(app);
});
afterAll(async () => {
  await db.drop();
});

describe('access', () => {
  it('anonymous callers get 401 on every insights endpoint', async () => {
    for (const u of ENDPOINTS) expect((await request(app).get(u)).status, u).toBe(401);
  });
  it('a company owner is refused on every insights endpoint', async () => {
    const c = await company(app, 'Access Co');
    for (const u of ENDPOINTS) expect([401, 403], u).toContain((await c.owner.agent.get(u)).status);
  });
});

describe('empty billing', () => {
  it('revenue has no history and nulls, never zeros invented before records', async () => {
    const r = await P.agent.get('/api/v1/platform/insights/revenue?range=7d').expect(200);
    expect(r.body.bucket).toBe('day');
    expect(r.body.series).toHaveLength(7);
    expect(r.body.hasHistory).toBe(false);
    for (const s of r.body.series) expect(s.collectedPaise).toBeNull();
    expect(r.body.notes.length).toBeGreaterThan(0);
  });
  it('every endpoint answers on an almost empty database', async () => {
    for (const u of ENDPOINTS) expect((await P.agent.get(u)).status, u).toBe(200);
  });
});

describe('populated', () => {
  let org: string;
  beforeAll(async () => {
    org = (await company(app, 'Paying Co')).org;
    const inv = await invoice(org, 118_000);
    // A verified payment applied the way the ledger records it, and an older unpaid invoice past its due date.
    await q(`INSERT INTO billing_ledger_entries (org_id, kind, invoice_id, amount_paise, payment_id, provider, method) VALUES ($1, 'PAYMENT', $2, 50000, $3, 'MOCK', 'upi')`, [org, inv.id, `pay_${crypto.randomUUID()}`]);
    await q(`UPDATE invoices SET paid_paise = 50000, status = 'PARTIALLY_PAID' WHERE id = $1`, [inv.id]);
    await q(`INSERT INTO invoices (org_id, number, kind, fy, issue_date, due_date, seller, buyer, lines, supply_type, gst_rate_bp, taxable_paise, total_paise, status)
             VALUES ($1, 'OD/1', 'TAX_INVOICE', '2026-27', CURRENT_DATE, CURRENT_DATE - 3, '{}', '{}', '[]', 'NO_GST', 0, 7000, 7000, 'ISSUED')`, [org]);
  });

  it('revenue today matches the ledger and the open invoices', async () => {
    const r = await P.agent.get('/api/v1/platform/insights/revenue?range=7d').expect(200);
    const last = r.body.series.at(-1);
    const collected = Number((await one(`SELECT COALESCE(sum(amount_paise), 0) AS s FROM billing_ledger_entries WHERE kind IN ('PAYMENT', 'CREDIT')`))!.s);
    const open = Number((await one(`SELECT COALESCE(sum(total_paise - paid_paise - credited_paise), 0) AS s FROM invoices WHERE kind = 'TAX_INVOICE' AND status IN ('ISSUED', 'PARTIALLY_PAID')`))!.s);
    expect(last.collectedPaise).toBe(collected);
    expect(last.outstandingPaise).toBe(open);
    expect(r.body.totals.outstandingPaise).toBe(open);
    expect(r.body.hasHistory).toBe(true);
  });

  it('payments counts overdue invoices like direct SQL', async () => {
    const r = await P.agent.get('/api/v1/platform/insights/payments?range=30d').expect(200);
    const od = (await one(`SELECT count(*)::int AS n FROM invoices WHERE kind = 'TAX_INVOICE' AND status IN ('ISSUED', 'PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date`))!.n;
    expect(r.body.invoices.overdue).toBe(od);
    expect(r.body.forecast).toHaveLength(3);
  });

  it('subscriptions use the console status rule and add up', async () => {
    await q(`UPDATE organizations SET status = 'SUSPENDED' WHERE id = $1`, [org]);
    const r = await P.agent.get('/api/v1/platform/insights/subscriptions').expect(200);
    const total = (await one(`SELECT count(*)::int AS n FROM organizations`))!.n;
    expect(r.body.total).toBe(total);
    expect(r.body.active + r.body.trial + r.body.endingSoon + r.body.grace + r.body.expired + r.body.suspended).toBe(total);
    expect(r.body.suspended).toBeGreaterThanOrEqual(1);
    expect(r.body.byEdition.reduce((n: number, e: any) => n + e.count, 0)).toBe(total);
    expect(consoleStatus({ status: 'ACTIVE', subscription: { status: 'ACTIVE', state: 'GRACE', readOnly: false } })).toBe('GRACE');
  });

  it('growth counts companies created today', async () => {
    const r = await P.agent.get('/api/v1/platform/insights/growth?range=7d').expect(200);
    const created = (await one(`SELECT count(*)::int AS n FROM organizations WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')`))!.n;
    expect(r.body.series.at(-1).newCompanies).toBe(created);
    expect(r.body.series[0].supervisors).toBeNull();
  });

  it('activity pages newest first without repeats', async () => {
    const a = await P.agent.get('/api/v1/platform/insights/activity?limit=1').expect(200);
    expect(a.body.items).toHaveLength(1);
    expect(a.body.nextCursor).toBeTruthy();
    const b = await P.agent.get(`/api/v1/platform/insights/activity?limit=1&cursor=${a.body.nextCursor}`).expect(200);
    const ids = [...a.body.items, ...b.body.items].map((i: any) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(a.body.items[0].at >= b.body.items[0].at).toBe(true);
    await P.agent.get('/api/v1/platform/insights/activity?cursor=bad').expect(400);
  });

  it('health reports a real database ping and never ok without checks', async () => {
    const r = await P.agent.get('/api/v1/platform/insights/health').expect(200);
    expect(r.body.database.ok).toBe(true);
    expect(typeof r.body.database.latencyMs).toBe('number');
    expect(['ok', 'warn', 'fail', 'unknown']).toContain(r.body.status);
    expect(r.body.email.provider).toBeTruthy();
  });
});

describe('range validation', () => {
  it('accepts presets and custom ranges, refuses bad ones', async () => {
    expect(resolvePeriod({ range: '90d' }).bucket).toBe('week');
    expect(resolvePeriod({ range: '12m' }).bucket).toBe('month');
    expect(resolvePeriod({ from: '2026-01-01', to: '2026-01-31' }).bucket).toBe('day');
    await P.agent.get('/api/v1/platform/insights/revenue?range=5y').expect(400);
    await P.agent.get('/api/v1/platform/insights/revenue?from=2026-02-01').expect(400);
    await P.agent.get('/api/v1/platform/insights/revenue?from=2026-02-01&to=2026-01-01').expect(400);
    await P.agent.get('/api/v1/platform/insights/revenue?from=2020-01-01&to=2026-01-01').expect(400);
    await P.agent.get('/api/v1/platform/insights/revenue?range=7d&from=2026-01-01&to=2026-01-02').expect(400);
  });
});
