/** Shared set-up for the payments tests: companies, owners and other roles, invoices, platform administrators, webhooks. */
import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { one, q } from '../src/db/pool.js';
import { hashPassword } from '../src/lib/password.js';
import { mockGateway } from '../src/modules/payments/mock.js';
import { adminAgent, PASSWORD, seedBase, testSettings } from './helpers.js';

export type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
export const send = (a: Agent, method: 'post' | 'get', url: string, body?: unknown) =>
  method === 'get' ? a.agent.get(url) : a.agent.post(url).set('X-CSRF-Token', a.csrf).send(body ?? {});

let seq = 0;
export async function company(app: Express, name: string) {
  const org = (await one(`INSERT INTO organizations (name) VALUES ($1) RETURNING id`, [name])).id as string;
  const base = await seedBase(org, `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomUUID()}@test.local`);
  await testSettings(org);
  const owner = await adminAgent(app, base.adminEmail);
  return { org, ownerId: base.adminId, owner, workplaceId: base.workplaceId };
}

/** An administrator with another role in the company, signed in. */
export async function roleAgent(app: Express, org: string, access: 'SUPERVISOR' | 'MANAGER' | 'ACCOUNTANT', workplaceId: string) {
  const email = `${access.toLowerCase()}-${crypto.randomUUID()}@test.local`;
  const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1,$2,'ADMIN',$3,$4) RETURNING id`, [email, await hashPassword(PASSWORD), access, org]);
  await q(`INSERT INTO administrator_profiles (user_id, access, site_ids) VALUES ($1,$2,$3)`, [u.id, access, access === 'ACCOUNTANT' ? [] : [workplaceId]]);
  return adminAgent(app, email);
}

/** An issued tax invoice (what billing-core issues), with nothing paid. */
export async function invoice(org: string, totalPaise: number) {
  const number = `TS/2627/${String(++seq + Math.floor(Math.random() * 800000)).padStart(6, '0')}`;
  const r = await one(
    `INSERT INTO invoices (org_id, number, kind, fy, issue_date, due_date, seller, buyer, lines, supply_type, gst_rate_bp, taxable_paise, total_paise, status)
     VALUES ($1,$2,'TAX_INVOICE','2026-27',CURRENT_DATE,CURRENT_DATE + 7,'{}','{}','[]','NO_GST',0,$3,$3,'ISSUED') RETURNING id, number`,
    [org, number, totalPaise],
  );
  return { id: r.id as string, number: r.number as string };
}

export async function platformAgent(app: Express): Promise<Agent & { id: string }> {
  const email = `platform-${crypto.randomUUID()}@geoattend.test`;
  const a = await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1,$2,'Platform Admin',false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  return { agent, csrf: r.body.csrfToken, id: a.id };
}

/** Delivers a signed mock-gateway webhook (Razorpay's format) with an event id. */
export function deliver(app: Express, event: string, payload: Record<string, unknown>, opts: { eventId?: string; badSignature?: boolean } = {}) {
  const w = mockGateway.webhook(event, payload);
  return request(app)
    .post('/api/v1/payments/webhooks/mock')
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Signature', opts.badSignature ? crypto.randomBytes(32).toString('hex') : w.signature)
    .set('x-razorpay-event-id', opts.eventId ?? `evt_${crypto.randomBytes(8).toString('hex')}`)
    .send(w.raw.toString('utf8'));
}

export const paymentEntity = (paymentId: string) => mockGateway.state.payments.get(paymentId);
