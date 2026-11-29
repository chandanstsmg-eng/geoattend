/**
 * A reminder is recorded as sent only once its mail is queued (e2e open item 1): a queue failure leaves no
 * billing_reminders row, so the next run tries again; and in tests a billing mail error is never swallowed.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { addDays, billingToday } from '../src/modules/billing/money.js';
import { runBillingJob } from '../src/modules/billing/job.js';
import { createTestDatabase, PASSWORD, seedBase, testSettings } from './helpers.js';

const fail = vi.hoisted(() => ({ template: null as string | null }));
vi.mock('../src/lib/email/index.js', async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    queueEmail: (input: any, db: any) => {
      if (fail.template && input.template === fail.template) throw new Error('mail queue down (test)');
      return real.queueEmail(input, db);
    },
  };
});

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let P: Agent;
const uid = () => crypto.randomBytes(4).toString('hex');
const today = billingToday();
const send = (a: Agent, url: string, body: unknown) => (a.agent as any).post(url).set('X-CSRF-Token', a.csrf).send(body);

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const email = `platform-${uid()}@retry.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false)`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  P = { agent, csrf: r.body.csrfToken };
});
afterAll(async () => {
  delete process.env.BILLING_MAIL_ERRORS;
  await db.drop();
});

describe('reminder bookkeeping', () => {
  it('a reminder whose mail cannot be queued is not logged, and the next run sends it once', async () => {
    const plan = (await send(P, '/api/v1/platform/billing/plans', { code: `R_${uid().toUpperCase()}`, name: 'Retry plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 100_000, instalments: 1, editionCode: 'PROFESSIONAL', gstRateBp: 1800 }).expect(201)).body;
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Retry Co') RETURNING id`)).id as string;
    await seedBase(org, `owner-${uid()}@retry.test`);
    await testSettings(org);

    // Production behaviour (logged, not thrown): the -3 reminder fails while the plan is assigned.
    process.env.BILLING_MAIL_ERRORS = 'log';
    fail.template = 'payment_reminder';
    await send(P, `/api/v1/platform/billing/companies/${org}/subscriptions`, { planId: plan.id, startsOn: addDays(today, 3) }).expect(201);
    const r1 = await runBillingJob();
    expect(r1.reminderFailures).toBeGreaterThanOrEqual(1);
    expect(await q(`SELECT 1 FROM billing_reminders WHERE org_id = $1`, [org])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM email_messages WHERE org_id = $1 AND template = 'payment_reminder'`, [org])).toHaveLength(0);

    // The queue works again: the next run sends it, and only once.
    fail.template = null;
    await runBillingJob();
    await runBillingJob();
    const logged = await q(`SELECT offset_days, email_message_id FROM billing_reminders WHERE org_id = $1`, [org]);
    expect(logged).toEqual([{ offset_days: -3, email_message_id: expect.any(String) }]);
    expect(await q(`SELECT 1 FROM email_messages WHERE org_id = $1 AND template = 'payment_reminder'`, [org])).toHaveLength(1);
  });

  it('in tests a billing mail error is not swallowed', async () => {
    delete process.env.BILLING_MAIL_ERRORS;
    const plan = (await send(P, '/api/v1/platform/billing/plans', { code: `T_${uid().toUpperCase()}`, name: 'Throw plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 100_000, instalments: 1, editionCode: 'PROFESSIONAL', gstRateBp: 1800 }).expect(201)).body;
    const org = (await one(`INSERT INTO organizations (name) VALUES ('Throw Co') RETURNING id`)).id as string;
    await seedBase(org, `owner-${uid()}@retry.test`);
    await testSettings(org);
    fail.template = 'invoice_generated';
    const r = await send(P, `/api/v1/platform/billing/companies/${org}/subscriptions`, { planId: plan.id, startsOn: today });
    fail.template = null;
    expect(r.status).toBe(500);
    // Rolled back as a whole: nothing half-issued.
    expect(await q(`SELECT 1 FROM subscriptions WHERE org_id = $1`, [org])).toHaveLength(0);
  });
});
