/**
 * Every billing mail is actually queued (e2e finding, 2026-11-29): the billing module's data must carry the field names
 * the mail templates require (API-CONTRACT-MAIL.md). Before the fix every billing mail was refused with EmailDataError
 * (`companyName is required`, `totalPaise must be a whole number`) and only logged, so no invoice, reminder, receipt,
 * failure, refund or read-only mail ever reached the outbox.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { asSystem, one, q, tx } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { billingToday } from '../src/modules/billing/money.js';
import { applyRefund, applyVerifiedPayment, recordFailedPayment } from '../src/modules/billing/ledger.js';
import { runBillingJob } from '../src/modules/billing/job.js';
import { adminAgent, createTestDatabase, PASSWORD, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let P: Agent;
const uid = () => crypto.randomBytes(4).toString('hex');
const today = billingToday();
const send = (a: Agent, method: 'post' | 'put', url: string, body: unknown = {}) => (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf).send(body);

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const email = `platform-${uid()}@mail.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false)`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  P = { agent, csrf: r.body.csrfToken };
});
afterAll(async () => {
  await db.drop();
});

const mails = (orgId: string) =>
  q(`SELECT m.template, m.to_address, m.subject, m.status, (SELECT count(*) FROM email_attachments a WHERE a.message_id = m.id)::int AS attachments FROM email_messages m WHERE m.org_id = $1 ORDER BY m.created_at`, [orgId]);

describe('billing mail reaches the outbox', () => {
  it('activation, invoice (PDF), reminders, overdue, read-only, payment (PDFs), failure, refund (credit note), restored', async () => {
    const plan = (await send(P, 'post', '/api/v1/platform/billing/plans', { code: `M_${uid().toUpperCase()}`, name: 'Mail plan', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 2_400_000, instalments: 12, editionCode: 'PROFESSIONAL', gstRateBp: 1800, graceDays: 3 }).expect(201)).body;
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Mail Co') RETURNING id`)).id as string;
    const email = `owner-${uid()}@mail.test`;
    await seedBase(org, email);
    await testSettings(org);
    await adminAgent(app, email);
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${org}/subscriptions`, { planId: plan.id, startsOn: today }).expect(201)).body;
    const inv = d.invoices[0];

    let m = await mails(org);
    expect(m.find((x: any) => x.template === 'subscription_activated')).toMatchObject({ to_address: email, subject: expect.stringContaining('Mail plan') });
    expect(m.find((x: any) => x.template === 'invoice_generated')).toMatchObject({ attachments: 1, subject: expect.stringContaining(inv.number) });

    // Due today (offset 0), then overdue and read-only after the 3 grace days.
    await runBillingJob();
    await runBillingJob(new Date(Date.now() + 4 * 86_400_000));
    m = await mails(org);
    expect(m.filter((x: any) => x.template === 'payment_reminder')).toHaveLength(1);
    expect(m.filter((x: any) => x.template === 'payment_overdue').length).toBeGreaterThanOrEqual(1);
    expect(m.filter((x: any) => x.template === 'subscription_suspended')).toHaveLength(1);
    // Read-only for non-payment says so (not "your subscription has ended").
    const ro = await send(await adminAgent(app, email), 'post', '/api/v1/holidays', { date: '2031-01-01', name: 'X' });
    expect(ro.status).toBe(403);
    expect(ro.body.error).toMatchObject({ code: 'SUBSCRIPTION_EXPIRED', message: expect.stringContaining('payment is overdue') });

    const attemptId = `att_${uid()}`;
    await asSystem(() => tx((x) => recordFailedPayment(x, { orgId: org, invoiceId: inv.id, reason: 'Card declined', attemptId })));
    const paymentId = `pay_${uid()}`;
    await asSystem(() => tx((x) => applyVerifiedPayment(x, { paymentId, orgId: org, invoiceId: inv.id, amountPaise: inv.totalPaise, method: 'upi', provider: 'MOCK', reference: 'ref1', paidAt: new Date() })));
    await asSystem(() => tx((x) => applyRefund(x, { refundId: `rf_${uid()}`, paymentId, orgId: org, invoiceId: inv.id, amountPaise: 50_000, reason: 'Goodwill' })));
    m = await mails(org);
    expect(m.find((x: any) => x.template === 'payment_failed')).toBeTruthy();
    expect(m.find((x: any) => x.template === 'payment_successful')).toMatchObject({ attachments: 2 });
    expect(m.find((x: any) => x.template === 'refund_processed')).toMatchObject({ attachments: 1 });
    expect(m.find((x: any) => x.template === 'subscription_reactivated')).toBeTruthy();
    // A changed billing e-mail is announced to the previous address.
    const owner = await adminAgent(app, email);
    await send(owner, 'put', '/api/v1/billing/profile', { billingName: 'Mail Co', billingEmail: 'old-billing@mail.test' }).expect(200);
    await send(owner, 'put', '/api/v1/billing/profile', { billingName: 'Mail Co', billingEmail: 'new-billing@mail.test' }).expect(200);
    m = await mails(org);
    expect(m.find((x: any) => x.template === 'account_security_notice')).toMatchObject({ to_address: 'old-billing@mail.test' });
    // Nothing was refused by the templates.
    expect(m.every((x: any) => x.status !== 'FAILED')).toBe(true);
  });
});
