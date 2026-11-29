/**
 * Lapsed subscriptions (e2e open items 2 and 4):
 *  - when a subscription becomes EXPIRED, 'subscription_suspended' is queued once per subscription and state;
 *  - renewing a lapsed subscription keeps the company view only until the first renewal invoice is paid (verified
 *    payment or a recorded bank transfer), unless the platform chooses "reactivate now" with a reason (audited).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { asSystem, one, q, tx } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { addDays, billingToday } from '../src/modules/billing/money.js';
import { applyVerifiedPayment } from '../src/modules/billing/ledger.js';
import { runBillingJob } from '../src/modules/billing/job.js';
import { adminAgent, createTestDatabase, PASSWORD, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let P: Agent;
let planId: string;
const uid = () => crypto.randomBytes(4).toString('hex');
const today = billingToday();
const send = (a: Agent, url: string, body: unknown = {}) => (a.agent as any).post(url).set('X-CSRF-Token', a.csrf).send(body);
const detail = async (orgId: string) => (await P.agent.get(`/api/v1/platform/billing/companies/${orgId}`).expect(200)).body;
const pay = (orgId: string, invoiceId: string, amountPaise: number) =>
  asSystem(() => tx((c) => applyVerifiedPayment(c, { paymentId: `pay_${uid()}`, orgId, invoiceId, amountPaise, method: 'upi', provider: 'MOCK', reference: `ref_${uid()}`, paidAt: new Date() })));

/** A company whose monthly subscription (paid) ended 10 days ago: EXPIRED after the job. */
async function expiredCompany() {
  const org = (await one(`INSERT INTO organizations (name) VALUES ($1) RETURNING id`, [`Lapsed ${uid()}`])).id as string;
  const email = `owner-${uid()}@renew.test`;
  await seedBase(org, email);
  await testSettings(org);
  const d = (await send(P, `/api/v1/platform/billing/companies/${org}/subscriptions`, { planId, startsOn: addDays(today, -40) }).expect(201)).body;
  await pay(org, d.invoices[0].id, d.invoices[0].totalPaise);
  await runBillingJob();
  return { org, email, owner: await adminAgent(app, email) };
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const email = `platform-${uid()}@renew.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false)`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  P = { agent, csrf: r.body.csrfToken };
  planId = (await send(P, '/api/v1/platform/billing/plans', { code: `MO_${uid().toUpperCase()}`, name: 'Monthly', billingType: 'MONTHLY', termMonths: 1, pricePaise: 150_000, instalments: 1, editionCode: 'PROFESSIONAL', gstRateBp: 1800 }).expect(201)).body.id;
});
afterAll(async () => {
  await db.drop();
});

const suspendedMails = (org: string) => q(`SELECT dedupe_key, subject FROM email_messages WHERE org_id = $1 AND template = 'subscription_suspended' ORDER BY created_at`, [org]);

describe('a lapsed subscription', () => {
  it('EXPIRED: one subscription_suspended mail per subscription, however often the job runs', async () => {
    const c = await expiredCompany();
    const d = await detail(c.org);
    expect(d.subscription.status).toBe('EXPIRED');
    await runBillingJob();
    await runBillingJob();
    // (The company was also read-only for non-payment before the first invoice was paid: that is a separate state.)
    const m = (await suspendedMails(c.org)).filter((x: any) => x.dedupe_key.includes(':EXPIRED:'));
    expect(m).toHaveLength(1);
    expect(m[0].dedupe_key).toBe(`billing-suspended:${d.subscription.id}:EXPIRED:${c.email}`);
    expect(await one(`SELECT count(*)::int AS n FROM audit_logs WHERE org_id = $1 AND action = 'billing.subscription.expired'`, [c.org])).toEqual({ n: 1 });
  });

  it('renewal stays view only until the first renewal invoice is paid; then active by itself', async () => {
    const c = await expiredCompany();
    const r = (await send(P, `/api/v1/platform/billing/companies/${c.org}/subscription/renew`, { reason: 'Customer renewed' }).expect(200)).body;
    expect(r.subscription).toMatchObject({ status: 'SUSPENDED', suspendedReason: expect.stringContaining('renewal invoice') });
    const inv = r.invoices.find((i: any) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED');
    expect(inv).toBeTruthy(); // the renewal invoice is issued even though the subscription is suspended
    let me = (await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription;
    expect(me).toMatchObject({ readOnly: true, billing: { readOnly: true } });
    const refused = await c.owner.agent.post('/api/v1/holidays').set('X-CSRF-Token', c.owner.csrf).send({ date: '2031-01-01', name: 'X' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain('until the TimeSync invoice under Billing is paid');
    // The owner can still pay: billing routes stay open.
    const summary = (await c.owner.agent.get('/api/v1/billing/summary').expect(200)).body;
    // The banner says a renewal awaits payment, not that a payment is overdue.
    expect(summary.subscription.awaitingRenewalPayment).toBe(true);
    expect(summary.banner).toMatchObject({ kind: 'RENEWAL_PENDING', message: expect.stringContaining('renewal invoice') });
    expect(summary.banner.message).not.toMatch(/overdue/i);
    expect((await suspendedMails(c.org)).some((m: any) => m.dedupe_key.includes(':RENEWAL_PENDING:'))).toBe(true);
    // The job does not lift it while unpaid.
    await runBillingJob();
    expect((await detail(c.org)).subscription.status).toBe('SUSPENDED');

    await pay(c.org, inv.id, inv.totalPaise);
    const after = await detail(c.org);
    expect(after.subscription.status).toBe('ACTIVE');
    me = (await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription;
    expect(me.readOnly).toBe(false);
    expect((await c.owner.agent.post('/api/v1/holidays').set('X-CSRF-Token', c.owner.csrf).send({ date: '2031-01-02', name: 'Back' })).status).toBeLessThan(300);
    expect(await q(`SELECT 1 FROM email_messages WHERE org_id = $1 AND template = 'subscription_reactivated'`, [c.org])).not.toHaveLength(0);
  });

  it('"reactivate now" needs a reason, is audited, and restores access before payment', async () => {
    const c = await expiredCompany();
    await send(P, `/api/v1/platform/billing/companies/${c.org}/subscription/renew`, { reactivateNow: true }).expect(400);
    const r = (await send(P, `/api/v1/platform/billing/companies/${c.org}/subscription/renew`, { reactivateNow: true, reason: 'Paid by cheque, clearing tomorrow' }).expect(200)).body;
    expect(r.subscription.status).toBe('ACTIVE');
    expect((await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription.readOnly).toBe(false);
    const a = await one(`SELECT reason, after_data FROM platform_audit_logs WHERE action = 'platform.billing.subscription.renew_reactivate_now' AND org_id = $1`, [c.org]);
    expect(a).toMatchObject({ reason: 'Paid by cheque, clearing tomorrow', after_data: expect.objectContaining({ reactivatedBeforePayment: true, awaitingPayment: false }) });
  });

  it('renewing a subscription that has not lapsed changes nothing about access', async () => {
    const org = (await one(`INSERT INTO organizations (name) VALUES ($1) RETURNING id`, [`Current ${uid()}`])).id as string;
    await seedBase(org, `owner-${uid()}@renew.test`);
    await testSettings(org);
    const d = (await send(P, `/api/v1/platform/billing/companies/${org}/subscriptions`, { planId, startsOn: today }).expect(201)).body;
    await pay(org, d.invoices[0].id, d.invoices[0].totalPaise);
    const r = (await send(P, `/api/v1/platform/billing/companies/${org}/subscription/renew`, {}).expect(200)).body;
    expect(r.subscription.status).toBe('ACTIVE');
    expect(r.subscription.startsOn).toBe(addDays(d.subscription.endsOn, 1));
  });
});
