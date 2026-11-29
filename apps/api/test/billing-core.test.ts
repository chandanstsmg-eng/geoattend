/**
 * Billing core end to end (migration 051, modules/billing): plans, subscriptions and schedules through the platform
 * API, amount paid against the commitment, gap-free numbering under concurrency, GST split, reminders once per
 * offset, overdue → read-only after grace → restored after payment, idempotent ledger, refunds as credit notes,
 * overpayment held as credit, and company isolation of everything billing.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { asSystem, one, q, tx, withOrg } from '../src/db/pool.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/lib/password.js';
import { invalidatePlatformSettings } from '../src/lib/company.js';
import { addDays, billingToday, gstinCheckChar } from '../src/modules/billing/money.js';
import { nextNumber } from '../src/modules/billing/invoices.js';
import { applyRefund, applyVerifiedPayment, recordFailedPayment } from '../src/modules/billing/ledger.js';
import { runBillingJob } from '../src/modules/billing/job.js';
import { adminAgent, createTestDatabase, PASSWORD, seedBase, testSettings } from './helpers.js';

let app: Express;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
type Agent = { agent: ReturnType<typeof request.agent>; csrf: string };
let P: Agent;
const uid = () => crypto.randomBytes(4).toString('hex');
const today = billingToday();
const send = (a: Agent, method: 'post' | 'put' | 'patch', url: string, body: unknown = {}) => (a.agent as any)[method](url).set('X-CSRF-Token', a.csrf).send(body);
const SELLER_GSTIN = `29ABCDE1234F1Z${gstinCheckChar('29ABCDE1234F1Z')}`;
const BUYER_GSTIN_MH = `27AAPFU0939F1Z${gstinCheckChar('27AAPFU0939F1Z')}`;

async function company(name = `Co ${uid()}`) {
  const org = (await one(`INSERT INTO organizations (name) VALUES ($1) RETURNING id`, [name])).id as string;
  const email = `owner-${uid()}@billing.test`;
  const base = await seedBase(org, email);
  await testSettings(org);
  const owner = await adminAgent(app, email);
  return { ...base, orgId: org, email, owner };
}

async function plan(body: Record<string, unknown>) {
  const r = await send(P, 'post', '/api/v1/platform/billing/plans', { editionCode: 'PROFESSIONAL', gstRateBp: 1800, ...body }).expect(201);
  return r.body;
}

const pay = (p: { orgId: string; invoiceId: string; amountPaise: number; paymentId?: string }) =>
  asSystem(() => tx((c) => applyVerifiedPayment(c, { paymentId: p.paymentId ?? `pay_${uid()}`, orgId: p.orgId, invoiceId: p.invoiceId, amountPaise: p.amountPaise, method: 'upi', provider: 'MOCK', reference: `ref_${uid()}`, paidAt: new Date() })));

const detail = async (orgId: string) => (await P.agent.get(`/api/v1/platform/billing/companies/${orgId}`).expect(200)).body;

beforeAll(async () => {
  db = await createTestDatabase();
  app = createApp();
  const email = `platform-${uid()}@billing.test`;
  await one(`INSERT INTO platform_admins (email, password_hash, full_name, must_change_password) VALUES ($1, $2, 'Platform Admin', false) RETURNING id`, [email, await hashPassword(PASSWORD)]);
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/platform/auth/login').send({ email, password: PASSWORD }).expect(200);
  P = { agent, csrf: r.body.csrfToken };
});
afterAll(async () => {
  await db.drop();
});

describe('plans and subscriptions (platform)', () => {
  it('no plan or price exists until the platform creates one; the seller profile starts empty', async () => {
    expect((await P.agent.get('/api/v1/platform/billing/plans').expect(200)).body).toEqual([]);
    const s = (await P.agent.get('/api/v1/platform/billing/settings').expect(200)).body;
    expect(Object.values(s.seller).every((v) => v === null)).toBe(true);
    expect(s.missingSellerFields).toContain('GSTIN');
    expect(s.reminders.offsets).toEqual([-7, -3, -1, 0, 1, 3, 7]);
  });

  it('annual ₹24,000 paid monthly: 12 × ₹2,000; after one payment the amount paid is ₹2,000, not the commitment', async () => {
    const p = await plan({ code: `ANNUAL_M_${uid().toUpperCase()}`, name: 'Annual (monthly)', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 2_400_000, instalments: 12 });
    expect(p).toMatchObject({ pricePaise: 2_400_000, instalments: 12, sacCode: null });
    const c = await company();
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body;
    expect(d.schedule).toHaveLength(12);
    expect(d.schedule.every((i: any) => i.amountPaise === 200_000)).toBe(true);
    // The first instalment is due today: invoiced at once (no GST without a seller GSTIN), the rest only when due.
    expect(d.invoices).toHaveLength(1);
    expect(d.invoices[0]).toMatchObject({ title: 'Invoice', supplyType: 'NO_GST', totalPaise: 200_000, status: 'ISSUED' });
    expect(d.invoices[0].number).toMatch(/^TS\/\d{4}\/\d{6}$/);
    expect(d.subscription.figures).toMatchObject({ commitmentPaise: 2_400_000, amountPaidPaise: 0, remainingPaise: 2_400_000, outstandingPaise: 200_000, instalmentsTotal: 12 });

    await pay({ orgId: c.orgId, invoiceId: d.invoices[0].id, amountPaise: 200_000 });
    const after = (await detail(c.orgId)).subscription.figures;
    expect(after).toMatchObject({ commitmentPaise: 2_400_000, amountPaidPaise: 200_000, remainingPaise: 2_200_000, outstandingPaise: 0, instalmentsPaid: 1, instalmentsRemaining: 11 });
    expect(after.amountPaidPaise).not.toBe(after.commitmentPaise);
    expect(after.nextPayment).toMatchObject({ seq: 2, amountPaise: 200_000, invoiceId: null });
    // The company sees the same figures.
    const own = (await c.owner.agent.get('/api/v1/billing/summary').expect(200)).body;
    expect(own.subscription.figures).toMatchObject({ commitmentPaise: 2_400_000, amountPaidPaise: 200_000, remainingPaise: 2_200_000 });
    expect((await c.owner.agent.get('/api/v1/billing/schedule').expect(200)).body.instalments[0]).toMatchObject({ status: 'PAID', paidPaise: 200_000 });
  });

  it('a partial payment never shows the instalment as paid, and a discount needs a reason and is audited', async () => {
    const p = await plan({ code: `ANNUAL_${uid().toUpperCase()}`, name: 'Annual', billingType: 'ANNUAL', termMonths: 12, pricePaise: 1_000_000, instalments: 1 });
    const c = await company();
    const noReason = await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today, discountPaise: 100_000 });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe('DISCOUNT_REASON_REQUIRED');
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today, discountPaise: 100_000, discountReason: 'Launch customer' }).expect(201)).body;
    expect(d.subscription).toMatchObject({ discountPaise: 100_000, discountReason: 'Launch customer' });
    expect(d.subscription.figures.commitmentPaise).toBe(900_000);
    expect(d.audit.map((a: any) => a.action)).toContain('platform.billing.subscription.assign');
    await pay({ orgId: c.orgId, invoiceId: d.invoices[0].id, amountPaise: 899_999 });
    const f = (await detail(c.orgId)).subscription.figures;
    expect(f.amountPaidPaise).toBeLessThan(900_000);
    expect(f.outstandingPaise).toBe(1);
    expect((await detail(c.orgId)).schedule[0].status).toBe('PARTIALLY_PAID');
    // A second subscription needs explicit replacement.
    const again = await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('HAS_CURRENT_SUBSCRIPTION');
  });

  it('every platform billing change is written to the PLATFORM audit log (who, what, which company, reason)', async () => {
    const since = (await one(`SELECT now() AS t`)).t;
    const p = await plan({ code: `AUD_${uid().toUpperCase()}`, name: 'Audited', billingType: 'ANNUAL', termMonths: 12, pricePaise: 1_200_000, instalments: 1 });
    await send(P, 'patch', `/api/v1/platform/billing/plans/${p.id}`, { name: 'Audited (renamed)' }).expect(200);
    const c = await company();
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201);
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/extend`, { days: 10, reason: 'Goodwill for the outage' }).expect(200);
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/suspend`, { reason: 'Audit test suspend' }).expect(200);
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/reactivate`, { reason: 'Audit test reactivate' }).expect(200);
    const s = (await P.agent.get('/api/v1/platform/billing/settings').expect(200)).body;
    await send(P, 'put', '/api/v1/platform/billing/settings/reminders', s.reminders).expect(200);

    const rows = await q(`SELECT action, org_id, target_id, reason, admin_id FROM platform_audit_logs WHERE created_at >= $1 AND action LIKE 'platform.billing.%' ORDER BY created_at`, [since]);
    const actions = rows.map((r) => r.action);
    for (const a of ['plan.create', 'plan.update', 'subscription.assign', 'subscription.extend', 'subscription.suspend', 'subscription.reactivate', 'settings.reminders']) expect(actions, a).toContain(`platform.billing.${a}`);
    expect(rows.every((r) => r.admin_id)).toBe(true);
    const ext = rows.find((r) => r.action === 'platform.billing.subscription.extend')!;
    expect(ext).toMatchObject({ org_id: c.orgId, reason: 'Goodwill for the outage' });
    expect(rows.find((r) => r.action === 'platform.billing.plan.update')!.target_id).toBe(p.id);
  });

  it('a trial: no charge, standing TRIAL on the company, edition and limits from the plan', async () => {
    const p = await plan({ code: `TRIAL_${uid().toUpperCase()}`, name: 'Trial', billingType: 'TRIAL', termMonths: 0, trialDays: 14, pricePaise: 0, employeeLimit: 10 });
    const c = await company();
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body;
    expect(d.subscription.status).toBe('TRIAL');
    expect(d.schedule).toEqual([]);
    expect(d.invoices).toEqual([]);
    const org = await one(`SELECT subscription_status, subscription_ends_on, edition_code, employee_limit FROM organizations WHERE id = $1`, [c.orgId]);
    expect(org).toMatchObject({ subscription_status: 'TRIAL', subscription_ends_on: addDays(today, 13), edition_code: 'PROFESSIONAL', employee_limit: 10 });
  });

  it('extend, suspend (read-only), reactivate, renew', async () => {
    const p = await plan({ code: `Q_${uid().toUpperCase()}`, name: 'Quarterly', billingType: 'QUARTERLY', termMonths: 3, pricePaise: 300_000, instalments: 1 });
    const c = await company();
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body;
    await pay({ orgId: c.orgId, invoiceId: d.invoices[0].id, amountPaise: d.invoices[0].totalPaise });
    const ext = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/extend`, { days: 10, reason: 'Service outage credit' }).expect(200)).body;
    expect(ext.subscription.endsOn).toBe(addDays(d.subscription.endsOn, 10));
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/suspend`, { reason: 'Customer request' }).expect(200);
    expect((await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription.readOnly).toBe(true);
    expect((await send(c.owner, 'post', '/api/v1/holidays', { date: '2031-01-01', name: 'X' })).body.error.code).toBe('SUBSCRIPTION_EXPIRED');
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/reactivate`, { reason: 'Resolved' }).expect(200);
    expect((await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription.readOnly).toBe(false);
    const ren = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscription/renew`, {}).expect(200)).body;
    expect(ren.subscription.startsOn).toBe(addDays(ext.subscription.endsOn, 1));
    expect(ren.history.map((h: any) => h.id)).toContain(d.subscription.id);
  });
});

describe('invoice numbers', () => {
  it('are gap-free and unique under concurrent issue, and a rolled-back issue gives its number back', async () => {
    const issue = (fail = false) =>
      asSystem(() =>
        tx(async (c) => {
          const n = await nextNumber(c, 'RECEIPT', '2030-06-01');
          if (fail) throw new Error('rolled back');
          return n.number;
        }),
      );
    const results = await Promise.allSettled([...Array.from({ length: 15 }, () => issue()), issue(true), issue(true), ...Array.from({ length: 5 }, () => issue())]);
    const numbers = results.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled').map((r) => r.value).sort();
    expect(numbers).toHaveLength(20);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => `TSRC/3031/${String(i + 1).padStart(6, '0')}`));
  });
});

describe('GST on invoices', () => {
  it('none without a seller GSTIN; CGST+SGST in the same state, IGST across states once it is set; SAC required', async () => {
    const p = await plan({ code: `M_${uid().toUpperCase()}`, name: 'Monthly', billingType: 'MONTHLY', termMonths: 1, pricePaise: 200_000, instalments: 1 });
    await send(P, 'put', '/api/v1/platform/billing/settings/seller', {
      legalName: 'Seller Pvt Ltd', tradeName: null, address: 'Bengaluru', stateCode: '29', gstin: SELLER_GSTIN, pan: SELLER_GSTIN.slice(2, 12), email: null, phone: null,
      paymentInstructions: 'Pay by UPI', bankDetails: null, supportEmail: 'billing@seller.test', supportPhone: null, signatory: 'A Signatory',
    }).expect(200);
    try {
      const bad = await send(P, 'put', '/api/v1/platform/billing/settings/seller', { ...EMPTY, gstin: `${SELLER_GSTIN.slice(0, 14)}0`, stateCode: '29' });
      if (SELLER_GSTIN[14] !== '0') expect(bad.body.error.code).toBe('INVALID_GSTIN');
      // No SAC on the plan: the tax invoice is refused (never invented).
      const k = await company();
      await send(k.owner, 'put', '/api/v1/billing/profile', { billingName: 'Karnataka Co', billingEmail: `kar-${uid()}@b.test`, stateCode: '29' }).expect(200);
      const refused = await send(P, 'post', `/api/v1/platform/billing/companies/${k.orgId}/subscriptions`, { planId: p.id, startsOn: today });
      expect(refused.body.error?.code).toBe('SAC_REQUIRED');
      await send(P, 'patch', `/api/v1/platform/billing/plans/${p.id}`, { sacCode: '998315' }).expect(200);
      const intra = (await send(P, 'post', `/api/v1/platform/billing/companies/${k.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
      expect(intra).toMatchObject({ title: 'Tax invoice', supplyType: 'INTRA_STATE', placeOfSupply: '29', taxablePaise: 200_000, cgstPaise: 18_000, sgstPaise: 18_000, igstPaise: 0, totalPaise: 236_000 });
      expect(intra.seller.gstin).toBe(SELLER_GSTIN);
      const m = await company();
      await send(m.owner, 'put', '/api/v1/billing/profile', { billingName: 'Mumbai Co', billingEmail: `mh-${uid()}@b.test`, gstin: BUYER_GSTIN_MH }).expect(200);
      const inter = (await send(P, 'post', `/api/v1/platform/billing/companies/${m.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
      expect(inter).toMatchObject({ supplyType: 'INTER_STATE', placeOfSupply: '27', cgstPaise: 0, sgstPaise: 0, igstPaise: 36_000, totalPaise: 236_000 });
      expect(inter.buyer.gstin).toBe(BUYER_GSTIN_MH);
      // The PDF prints, with ₹ (DejaVu) and the rule 46 particulars.
      const pdf = await m.owner.agent.get(`/api/v1/billing/invoices/${inter.id}/pdf`).buffer(true).parse((res: any, cb: any) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
      // An issued invoice is never edited, not even by the owner login.
      await expect(q(`UPDATE invoices SET total_paise = 1, taxable_paise = 1, igst_paise = 0 WHERE id = $1`, [inter.id])).rejects.toMatchObject({ code: '42501' });
      await expect(q(`DELETE FROM invoices WHERE id = $1`, [inter.id])).rejects.toMatchObject({ code: '42501' });
    } finally {
      await send(P, 'put', '/api/v1/platform/billing/settings/seller', EMPTY).expect(200);
    }
  });
});
const EMPTY = { legalName: null, tradeName: null, address: null, stateCode: null, gstin: null, pan: null, email: null, phone: null, paymentInstructions: null, bankDetails: null, supportEmail: null, supportPhone: null, signatory: null };

describe('reminders, overdue and read-only', () => {
  it('each reminder offset is sent once; a rerun the same day sends nothing more; a missed run sends only the latest', async () => {
    const p = await plan({ code: `R_${uid().toUpperCase()}`, name: 'Reminder plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 100_000, instalments: 1 });
    const c = await company();
    const startsOn = addDays(today, 10);
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn }).expect(201);
    const at = (d: number) => new Date(`${addDays(today, d)}T06:00:00Z`);
    const sent = async () => (await q(`SELECT offset_days FROM billing_reminders WHERE org_id = $1 ORDER BY offset_days`, [c.orgId])).map((r) => r.offset_days);
    expect(await sent()).toEqual([]);
    await runBillingJob(at(3)); // due in 7 days: invoice issued (7 days ahead) and the −7 reminder
    expect(await one(`SELECT count(*)::int AS n FROM invoices WHERE org_id = $1`, [c.orgId])).toEqual({ n: 1 });
    expect(await sent()).toEqual([-7]);
    await runBillingJob(at(3));
    await runBillingJob(at(4));
    expect(await sent()).toEqual([-7]);
    await runBillingJob(at(7)); // −3
    await runBillingJob(at(10)); // due today: −1 was missed, only 0 is sent
    await runBillingJob(at(10));
    expect(await sent()).toEqual([-7, -3, 0]);
    await runBillingJob(at(11)); // +1: overdue
    expect(await sent()).toEqual([-7, -3, 0, 1]);
    expect((await one(`SELECT status FROM subscriptions WHERE org_id = $1 AND current`, [c.orgId])).status).toBe('PAST_DUE');
  });

  it('overdue → read-only after the grace days → restored automatically by the payment', async () => {
    const p = await plan({ code: `O_${uid().toUpperCase()}`, name: 'Overdue plan', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 1_200_000, instalments: 12, graceDays: 5 });
    const c = await company();
    // Started 20 days ago: the first instalment is 20 days overdue (past 5 grace days); the next is due in ~10 days.
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: addDays(today, -20) }).expect(201)).body;
    expect(d.subscription.status).toBe('PAST_DUE');
    expect(d.subscription.figures).toMatchObject({ pastDueSince: addDays(today, -20), readOnlyFrom: addDays(today, -14), readOnly: true, overduePaise: 100_000 });
    const me = (await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription;
    expect(me).toMatchObject({ readOnly: true, billing: { paymentPending: true, amountDuePaise: 100_000, readOnly: true } });
    // Read-only: no changes (data is all still there), but billing stays reachable to pay and fix the contact.
    expect((await send(c.owner, 'post', '/api/v1/holidays', { date: '2031-01-01', name: 'X' })).status).toBe(403);
    await c.owner.agent.get('/api/v1/employees').expect(200);
    await send(c.owner, 'put', '/api/v1/billing/profile', { billingName: 'Late Payer', billingEmail: `late-${uid()}@b.test` }).expect(200);
    const banner = (await c.owner.agent.get('/api/v1/billing/summary').expect(200)).body.banner;
    expect(banner).toMatchObject({ kind: 'READ_ONLY', amountDuePaise: 100_000, invoiceId: d.invoices[0].id });
    // Platform dashboard counts it.
    const dash = (await P.agent.get('/api/v1/platform/billing/dashboard').expect(200)).body;
    expect(dash.overdue.invoices).toBeGreaterThanOrEqual(1);
    expect(dash.companies.readOnly).toBeGreaterThanOrEqual(1);
    // Paid: ACTIVE again at once, writes work.
    await pay({ orgId: c.orgId, invoiceId: d.invoices[0].id, amountPaise: 100_000 });
    const back = (await detail(c.orgId)).subscription;
    expect(back.status).toBe('ACTIVE');
    expect(back.figures).toMatchObject({ readOnly: false, pastDueSince: null });
    expect((await c.owner.agent.get('/api/v1/auth/me').expect(200)).body.plan.subscription.readOnly).toBe(false);
    await send(c.owner, 'post', '/api/v1/holidays', { date: '2031-01-02', name: 'Back' }).expect((r: any) => expect(r.status).toBeLessThan(300));
  });
});

describe('the ledger', () => {
  it('applyVerifiedPayment is idempotent on paymentId; failed attempts are logged once; it refuses the company login', async () => {
    const p = await plan({ code: `L_${uid().toUpperCase()}`, name: 'Ledger plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 50_000, instalments: 1 });
    const c = await company();
    const inv = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
    const paymentId = `pay_${uid()}`;
    expect(await pay({ orgId: c.orgId, invoiceId: inv.id, amountPaise: 20_000, paymentId })).toEqual({ applied: true });
    expect(await pay({ orgId: c.orgId, invoiceId: inv.id, amountPaise: 20_000, paymentId })).toEqual({ applied: false });
    expect((await one(`SELECT paid_paise FROM invoices WHERE id = $1`, [inv.id])).paid_paise).toBe(20_000);
    expect((await q(`SELECT 1 FROM payment_receipts WHERE payment_id = $1`, [paymentId])).length).toBe(1);
    const attempt = `att_${uid()}`;
    await asSystem(() => tx((x) => recordFailedPayment(x, { orgId: c.orgId, invoiceId: inv.id, reason: 'Card declined', attemptId: attempt })));
    await asSystem(() => tx((x) => recordFailedPayment(x, { orgId: c.orgId, invoiceId: inv.id, reason: 'Card declined', attemptId: attempt })));
    expect((await q(`SELECT 1 FROM billing_ledger_entries WHERE attempt_id = $1`, [attempt])).length).toBe(1);
    // Another company's invoice id: not found.
    const other = await company();
    await expect(pay({ orgId: other.orgId, invoiceId: inv.id, amountPaise: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(withOrg(c.orgId, () => tx((x) => applyVerifiedPayment(x, { paymentId: `p_${uid()}`, orgId: c.orgId, invoiceId: inv.id, amountPaise: 1, method: 'upi', provider: 'MOCK', reference: 'x', paidAt: new Date() })))).rejects.toMatchObject({ code: 'BILLING_NEEDS_SYSTEM' });
  });

  it('overpayment is held as credit and used on the next invoice', async () => {
    const p = await plan({ code: `C_${uid().toUpperCase()}`, name: 'Credit plan', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 120_000, instalments: 12 });
    const c = await company();
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: addDays(today, -20) }).expect(201)).body;
    expect(d.invoices).toHaveLength(1);
    await pay({ orgId: c.orgId, invoiceId: d.invoices[0].id, amountPaise: 15_000 }); // invoice is ₹100
    const r = await one(`SELECT applied_paise, credit_paise FROM payment_receipts WHERE invoice_id = $1`, [d.invoices[0].id]);
    expect(r).toEqual({ applied_paise: 10_000, credit_paise: 5_000 });
    expect((await detail(c.orgId)).subscription.figures.creditBalancePaise).toBe(5_000);
    // Five days on, the second instalment (due in about 10 days) is invoiced by the job; the credit pays half of it.
    await runBillingJob(new Date(Date.now() + 5 * 86_400_000));
    const second = (await detail(c.orgId)).invoices.find((i: any) => i.id !== d.invoices[0].id);
    expect(second).toMatchObject({ paidPaise: 5_000, outstandingPaise: 5_000, status: 'PARTIALLY_PAID' });
    expect((await detail(c.orgId)).subscription.figures.creditBalancePaise).toBe(0);
  });

  it('a refund issues a credit note (idempotent) and the balance stays honest', async () => {
    const p = await plan({ code: `F_${uid().toUpperCase()}`, name: 'Refund plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 200_000, instalments: 1 });
    const c = await company();
    const inv = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
    const paymentId = `pay_${uid()}`;
    await pay({ orgId: c.orgId, invoiceId: inv.id, amountPaise: 200_000, paymentId });
    const refund = { refundId: `rf_${uid()}`, paymentId, orgId: c.orgId, invoiceId: inv.id, amountPaise: 50_000, reason: 'Goodwill' };
    const r1 = await asSystem(() => tx((x) => applyRefund(x, refund)));
    const r2 = await asSystem(() => tx((x) => applyRefund(x, refund)));
    expect(r1.creditNoteId).toBeTruthy();
    expect(r2).toEqual(r1);
    const cn = await one(`SELECT kind, related_invoice_id, total_paise, number FROM invoices WHERE id = $1`, [r1.creditNoteId]);
    expect(cn).toMatchObject({ kind: 'CREDIT_NOTE', related_invoice_id: inv.id, total_paise: 50_000 });
    expect(cn.number).toMatch(/^TSCN\/\d{4}\/\d{6}$/);
    expect(await one(`SELECT paid_paise, credited_paise, status FROM invoices WHERE id = $1`, [inv.id])).toEqual({ paid_paise: 150_000, credited_paise: 50_000, status: 'PAID' });
    await expect(asSystem(() => tx((x) => applyRefund(x, { ...refund, refundId: `rf_${uid()}`, amountPaise: 150_001 })))).rejects.toMatchObject({ code: 'REFUND_TOO_LARGE' });
    // The company sees the credit note among its documents.
    const list = (await c.owner.agent.get('/api/v1/billing/invoices').expect(200)).body.items;
    expect(list.map((i: any) => i.kind).sort()).toEqual(['CREDIT_NOTE', 'TAX_INVOICE']);
  });

  it('void an unpaid invoice: credit note for its full value; reissue gives a new number', async () => {
    const p = await plan({ code: `V_${uid().toUpperCase()}`, name: 'Void plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 70_000, instalments: 1 });
    const c = await company();
    const inv = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
    const v = (await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/invoices/${inv.id}/void`, { reason: 'Wrong buyer name', reissue: true }).expect(200)).body;
    expect(v.invoice.status).toBe('VOID');
    expect(v.creditNote).toMatchObject({ kind: 'CREDIT_NOTE', totalPaise: 70_000, relatedInvoiceId: inv.id });
    const d = await detail(c.orgId);
    const fresh = d.invoices.find((i: any) => i.kind === 'TAX_INVOICE' && i.status !== 'VOID');
    expect(fresh.number).not.toBe(inv.number);
    expect(d.schedule[0].invoiceId).toBe(fresh.id);
  });
});

describe('company isolation of billing', () => {
  let A: Awaited<ReturnType<typeof company>>;
  let B: Awaited<ReturnType<typeof company>>;
  let invA: any;
  beforeAll(async () => {
    const p = await plan({ code: `ISO_${uid().toUpperCase()}`, name: 'Iso plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 90_000, instalments: 1 });
    A = await company('Alpha billing');
    B = await company('Bravo billing');
    await send(A.owner, 'put', '/api/v1/billing/profile', { billingName: 'ALPHA-SECRET', billingEmail: `alpha-${uid()}@a.test` }).expect(200);
    invA = (await send(P, 'post', `/api/v1/platform/billing/companies/${A.orgId}/subscriptions`, { planId: p.id, startsOn: today }).expect(201)).body.invoices[0];
    await pay({ orgId: A.orgId, invoiceId: invA.id, amountPaise: 10_000 });
  });

  it('B cannot read, download or list A’s invoices, receipts, schedule or profile', async () => {
    const rec = await one(`SELECT id FROM payment_receipts WHERE invoice_id = $1`, [invA.id]);
    for (const url of [`/api/v1/billing/invoices/${invA.id}`, `/api/v1/billing/invoices/${invA.id}/pdf`, `/api/v1/billing/receipts/${rec.id}/pdf`]) {
      const r = await B.owner.agent.get(url);
      expect(r.status, url).toBe(404);
    }
    for (const url of ['/api/v1/billing/summary', '/api/v1/billing/schedule', '/api/v1/billing/invoices', '/api/v1/billing/receipts', '/api/v1/billing/payments', '/api/v1/billing/profile']) {
      const r = await B.owner.agent.get(url).expect(200);
      expect(r.text, url).not.toContain(invA.id);
      expect(r.text, url).not.toContain('ALPHA-SECRET');
      expect(r.text, url).not.toContain(A.orgId);
    }
    const sch = await B.owner.agent.get(`/api/v1/billing/schedule?subscriptionId=${invA.subscriptionId}`).expect(200);
    expect(sch.body.instalments).toEqual([]);
  });

  it('the database itself keeps them apart, and the company login cannot change its own plan, discount or balance', async () => {
    for (const t of ['subscriptions', 'subscription_instalments', 'invoices', 'payment_receipts', 'billing_ledger_entries', 'company_billing_profiles']) {
      const seen = await withOrg(B.orgId, () => q(`SELECT org_id FROM ${t}`));
      expect(seen.every((r) => r.org_id === B.orgId), t).toBe(true);
    }
    const denied = { code: '42501' };
    await expect(withOrg(A.orgId, () => q(`UPDATE subscriptions SET discount_paise = commitment_paise, discount_reason = 'self'`))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`UPDATE invoices SET paid_paise = total_paise`))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`UPDATE subscription_instalments SET status = 'PAID'`))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`INSERT INTO billing_ledger_entries (org_id, kind, amount_paise) VALUES ($1, 'CREDIT', 99999999)`, [A.orgId]))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`UPDATE organizations SET billing_read_only = false, billing_due_paise = 0 WHERE id = $1`, [A.orgId]))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`SELECT * FROM billing_plans`))).rejects.toMatchObject(denied);
    await expect(withOrg(A.orgId, () => q(`SELECT * FROM invoice_sequences`))).rejects.toMatchObject(denied);
    // B cannot write A's billing contact.
    await expect(withOrg(B.orgId, () => q(`INSERT INTO company_billing_profiles (org_id, billing_name) VALUES ($1, 'B') `, [A.orgId]))).rejects.toMatchObject(denied);
    expect((await withOrg(B.orgId, () => q(`UPDATE company_billing_profiles SET billing_name = 'hacked' WHERE org_id = $1 RETURNING 1`, [A.orgId]))).length).toBe(0);
    expect((await one(`SELECT billing_name FROM company_billing_profiles WHERE org_id = $1`, [A.orgId])).billing_name).toBe('ALPHA-SECRET');
  });

  it('company accounts cannot call platform billing routes; accountants read, never change; supervisors get nothing', async () => {
    for (const [m, url] of [['get', '/api/v1/platform/billing/dashboard'], ['get', `/api/v1/platform/billing/companies/${A.orgId}`], ['post', `/api/v1/platform/billing/companies/${A.orgId}/subscriptions`], ['post', '/api/v1/platform/billing/plans']] as const) {
      const r = m === 'get' ? await A.owner.agent.get(url) : await send(A.owner, 'post', url, { planId: crypto.randomUUID(), startsOn: today, discountPaise: 100 });
      expect(r.status, url).toBe(401);
    }
    const acc = `acc-${uid()}@billing.test`;
    const u = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', 'Accountant', $3) RETURNING id`, [acc, await hashPassword(PASSWORD), A.orgId]);
    await q(`INSERT INTO administrator_profiles (user_id, access) VALUES ($1, 'ACCOUNTANT')`, [u.id]);
    const a = await adminAgent(app, acc);
    await a.agent.get('/api/v1/billing/summary').expect(200);
    await a.agent.get(`/api/v1/billing/invoices/${invA.id}/pdf`).expect(200);
    expect((await send(a, 'put', '/api/v1/billing/profile', { billingName: 'x', billingEmail: 'x@y.test' })).status).toBe(403);
    const sup = `sup-${uid()}@billing.test`;
    const s = await one(`INSERT INTO users (email, password_hash, role, full_name, org_id) VALUES ($1, $2, 'ADMIN', 'Supervisor', $3) RETURNING id`, [sup, await hashPassword(PASSWORD), A.orgId]);
    await q(`INSERT INTO administrator_profiles (user_id, access) VALUES ($1, 'SUPERVISOR')`, [s.id]);
    const sv = await adminAgent(app, sup);
    expect((await sv.agent.get('/api/v1/billing/summary')).status).toBe(403);
  });
});

describe('platform reports and settings', () => {
  it('outstanding report as CSV, Excel and PDF; prefixes are validated to keep numbers within 16 characters', async () => {
    const csv = await P.agent.get('/api/v1/platform/billing/invoices?status=outstanding&format=csv').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n')[0]).toContain('Outstanding');
    await P.agent.get('/api/v1/platform/billing/invoices?status=overdue&format=xlsx').expect(200);
    const pdf = await P.agent.get('/api/v1/platform/billing/invoices?status=all&format=pdf').expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const bad = await send(P, 'put', '/api/v1/platform/billing/settings/invoicing', { invoicePrefix: 'TIMESYNC', creditNotePrefix: 'CN', receiptPrefix: 'RC', issueAdvanceDays: 7 });
    expect(bad.body.error.code).toBe('BAD_PREFIX');
    const reminders = await send(P, 'put', '/api/v1/platform/billing/settings/reminders', { enabled: true, offsets: [3, -7, 0, -7], notifyPlatformAdmins: false }).expect(200);
    expect(reminders.body.reminders.offsets).toEqual([-7, 0, 3]);
    await send(P, 'put', '/api/v1/platform/billing/settings/reminders', { enabled: true, offsets: [-7, -3, -1, 0, 1, 3, 7], notifyPlatformAdmins: true }).expect(200);
    invalidatePlatformSettings();
    const list = (await P.agent.get('/api/v1/platform/billing/companies?state=overdue').expect(200)).body;
    expect(list.companies.every((c: any) => c.overduePaise > 0)).toBe(true);
  });
});

describe('billing e-mail (lib/email templates)', () => {
  /**
   * Every billing mail must render with the template's required fields (API-CONTRACT-MAIL.md). A missing field makes
   * queueEmail throw, and sendBilling only logs it — so without this test billing mail can silently never be sent.
   */
  it('every billing template is queued from the real flows, and reminders carry a payment link from the gateway', async () => {
    const mails = async (orgId: string) => q(`SELECT template, body_html, body_text FROM email_messages WHERE org_id = $1 ORDER BY created_at`, [orgId]);
    const at = (d: number) => new Date(`${addDays(today, d)}T06:00:00Z`);

    // A: activated → invoice and reminder (−7) → overdue (+1) → failed attempt → paid → refund.
    const p = await plan({ code: `MAIL_${uid().toUpperCase()}`, name: 'Mail plan', billingType: 'MONTHLY', termMonths: 1, pricePaise: 100_000, instalments: 1 });
    const a = await company();
    await send(P, 'post', `/api/v1/platform/billing/companies/${a.orgId}/subscriptions`, { planId: p.id, startsOn: addDays(today, 10) }).expect(201);
    await runBillingJob(at(3));
    const inv = await one(`SELECT id FROM invoices WHERE org_id = $1 AND kind = 'TAX_INVOICE'`, [a.orgId]);
    const reminder = (await mails(a.orgId)).find((m) => m.template === 'payment_reminder');
    expect(reminder, 'payment_reminder queued').toBeTruthy();
    // PAYMENT_GATEWAY makes links in tests (mock): the reminder's button is the gateway's link, not the dashboard.
    expect(reminder!.body_html).toContain('https://mock-gateway.invalid/pay/');
    expect(await one(`SELECT count(*)::int AS n FROM payment_orders WHERE invoice_id = $1 AND kind = 'LINK'`, [inv.id])).toEqual({ n: 1 });
    await runBillingJob(at(11));
    await asSystem(() => tx((x) => recordFailedPayment(x, { orgId: a.orgId, invoiceId: inv.id, reason: 'Card declined', attemptId: crypto.randomUUID() })));
    const paymentId = `pay_${uid()}`;
    await pay({ orgId: a.orgId, invoiceId: inv.id, amountPaise: 100_000, paymentId });
    await asSystem(() => tx((x) => applyRefund(x, { refundId: `rf_${uid()}`, paymentId, orgId: a.orgId, invoiceId: inv.id, amountPaise: 10_000, reason: 'Goodwill' })));

    // B: suspended (read-only) → reactivated → renewed.
    const q3 = await plan({ code: `MAILQ_${uid().toUpperCase()}`, name: 'Mail quarterly', billingType: 'QUARTERLY', termMonths: 3, pricePaise: 300_000, instalments: 1 });
    const b = await company();
    const d = (await send(P, 'post', `/api/v1/platform/billing/companies/${b.orgId}/subscriptions`, { planId: q3.id, startsOn: today }).expect(201)).body;
    await pay({ orgId: b.orgId, invoiceId: d.invoices[0].id, amountPaise: d.invoices[0].totalPaise });
    await send(P, 'post', `/api/v1/platform/billing/companies/${b.orgId}/subscription/suspend`, { reason: 'Customer request' }).expect(200);
    await send(P, 'post', `/api/v1/platform/billing/companies/${b.orgId}/subscription/reactivate`, { reason: 'Resolved' }).expect(200);
    await send(P, 'post', `/api/v1/platform/billing/companies/${b.orgId}/subscription/renew`, {}).expect(200);

    // C: a plan that does not renew by itself warns before it ends.
    const once = await plan({ code: `MAILX_${uid().toUpperCase()}`, name: 'Mail one-off', billingType: 'MONTHLY', termMonths: 1, pricePaise: 0, instalments: 1, autoRenew: false });
    const c = await company();
    await send(P, 'post', `/api/v1/platform/billing/companies/${c.orgId}/subscriptions`, { planId: once.id, startsOn: today }).expect(201);
    await runBillingJob(at(25));

    const templates = new Set([...(await mails(a.orgId)), ...(await mails(b.orgId)), ...(await mails(c.orgId))].map((m) => m.template));
    for (const t of ['subscription_activated', 'invoice_generated', 'payment_reminder', 'payment_overdue', 'payment_failed', 'payment_successful', 'refund_processed', 'subscription_suspended', 'subscription_reactivated', 'subscription_renewed', 'subscription_expiring']) {
      expect(templates.has(t), `${t} was not queued`).toBe(true);
    }
    // The mails name the company and the plan (template fields, not only the plain-text fallback).
    const all = await mails(a.orgId);
    expect(all.every((m) => m.body_text?.includes('Mail plan') || m.template !== 'invoice_generated')).toBe(true);
  }, 120_000);
});
