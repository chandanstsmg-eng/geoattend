// B1: plans (monthly, annual, annual commitment paid monthly), assignment, schedule, first invoices.
import { as, check, saveState, sql, state, today, addDays, writeResults } from './lib.mjs';

const s = state();
const p = await as('platform');
const T = today();

const settings = await p.get('/api/v1/platform/billing/settings');
check('B1.0 settings defaults', settings.status === 200 && JSON.stringify(settings.data.reminders.offsets) === '[-7,-3,-1,0,1,3,7]' && settings.data.invoicing.invoicePrefix === 'TS', settings.data.reminders);

const plans = {
  monthly: { code: 'E2E_MONTHLY', name: 'E2E Monthly', billingType: 'MONTHLY', termMonths: 1, pricePaise: 150000, instalments: 1, editionCode: 'PROFESSIONAL', gstRateBp: 1800, graceDays: 3, autoRenew: true },
  annual: { code: 'E2E_ANNUAL', name: 'E2E Annual', billingType: 'ANNUAL', termMonths: 12, pricePaise: 1800000, instalments: 1, editionCode: 'PROFESSIONAL', gstRateBp: 1800, graceDays: 3, autoRenew: false },
  instal: { code: 'E2E_ANNUAL_12', name: 'E2E Annual paid monthly', billingType: 'ANNUAL_MONTHLY_INSTALMENTS', termMonths: 12, pricePaise: 2400000, instalments: 12, editionCode: 'ENTERPRISE', gstRateBp: 1800, graceDays: 3, autoRenew: false },
};
const ids = {};
const existing = (await p.get('/api/v1/platform/billing/plans')).data;
for (const [k, body] of Object.entries(plans)) {
  let plan = existing.find((x) => x.code === body.code);
  if (!plan) {
    const r = await p.post('/api/v1/platform/billing/plans', body);
    check(`B1.1 create plan ${body.code}`, r.status === 201 && r.data.pricePaise === body.pricePaise, { status: r.status, id: r.data?.id, billingType: r.data?.billingType, instalments: r.data?.instalments });
    plan = r.data;
  }
  ids[k] = plan.id;
}
const dup = await p.post('/api/v1/platform/billing/plans', plans.monthly);
check('B1.1b duplicate plan code refused', dup.status === 409 && dup.data.error.code === 'PLAN_CODE_TAKEN', dup.data.error);

const assign = async (org, planId) => {
  const cur = await p.get(`/api/v1/platform/billing/companies/${org}`);
  if (cur.data.subscription) return cur;
  return p.post(`/api/v1/platform/billing/companies/${org}/subscriptions`, { planId, startsOn: T, reason: 'e2e' });
};
const a = await assign(s.orgs.A, ids.instal);
const b = await assign(s.orgs.B, ids.monthly);
const c = await assign(s.orgs.C, ids.annual);
check('B1.2 assign instalment plan to A', [200, 201].includes(a.status) && a.data.subscription.status === 'ACTIVE', { status: a.status, sub: a.data.subscription?.status, freq: a.data.subscription?.billingFrequency });
check('B1.2 assign monthly plan to B', [200, 201].includes(b.status) && b.data.schedule.length === 1, { status: b.status, n: b.data.schedule?.length, endsOn: b.data.subscription?.endsOn });
check('B1.2 assign annual plan to C', [200, 201].includes(c.status) && c.data.schedule.length === 1 && c.data.schedule[0].amountPaise === 1800000, { status: c.status, n: c.data.schedule?.length, amt: c.data.schedule?.[0]?.amountPaise });

const sch = a.data.schedule;
const months = sch.map((i) => i.dueOn);
check('B1.3 A schedule: 12 x Rs 2,000 monthly from start', sch.length === 12 && sch.every((i) => i.amountPaise === 200000) && months[0] === T && new Set(months).size === 12, months);
check('B1.3 A commitment Rs 24,000, ends after 12 months', a.data.subscription.figures.commitmentPaise === 2400000, { commitment: a.data.subscription.figures.commitmentPaise, startsOn: a.data.subscription.startsOn, endsOn: a.data.subscription.endsOn });

// First invoices: issued on assignment or by the job (issueAdvanceDays = 7)
const run = await p.post('/api/v1/platform/billing/run');
check('B1.4 billing job run', run.status === 200, run.data);
const A2 = (await p.get(`/api/v1/platform/billing/companies/${s.orgs.A}`)).data;
const inv1 = A2.invoices.find((i) => i.kind === 'TAX_INVOICE');
check('B1.4 first instalment invoiced only (not the whole year)', A2.invoices.filter((i) => i.kind === 'TAX_INVOICE').length === 1 && A2.schedule[0].invoiceId === inv1.id, A2.schedule.slice(0, 3).map((i) => [i.seq, i.status, i.invoiceNumber]));
check('B1.4 invoice number format <=16 chars', /^TS\/\d{4}\/\d{6}$/.test(inv1.number) && inv1.number.length <= 16, { number: inv1.number, len: inv1.number.length, title: inv1.title, supplyType: inv1.supplyType, total: inv1.totalPaise });
const mails = await sql(`SELECT template, to_address, status, (SELECT count(*) FROM email_attachments a WHERE a.message_id = m.id)::int AS att FROM email_messages m WHERE org_id = $1 ORDER BY created_at`, [s.orgs.A]).catch(async (e) => {
  console.log('email_messages columns?', e.message);
  return [];
});
check('B1.5 activation + invoice_generated mails queued for A', mails.some((m) => m.template === 'subscription_activated') && mails.some((m) => m.template === 'invoice_generated' && m.att >= 1), mails);
saveState({ plans: ids, inv1: { id: inv1.id, number: inv1.number }, startedOn: T });
writeResults('results-01.json');
