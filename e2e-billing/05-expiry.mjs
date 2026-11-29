// B9: subscription expires -> EXPIRED, no data deleted; renewal paid with a verified payment -> active again.
// Time travel: subscriptions.ends_on (and starts_on) of company C moved back in THIS test database by SQL, then the job runs.
import { as, check, db, sql, state, today, addDays, writeResults } from './lib.mjs';

const s = state();
const C = s.orgs.C;
const T = today();
const p = await as('platform');
const oc = await as('ownerC');
const detail = async () => (await p.get(`/api/v1/platform/billing/companies/${C}`)).data;
async function payMock(client, invoiceId) {
  const st = await client.post(`/api/v1/billing/invoices/${invoiceId}/pay`, { mode: 'checkout' });
  const done = await client.post('/api/v1/billing/payments/mock/complete', { orderId: st.data.orderId, outcome: 'success' });
  return client.post('/api/v1/billing/payments/verify', done.data);
}

let d = await detail();
const invC = d.invoices[0];
const v = await payMock(oc, invC.id);
check('B9.0 company C pays its annual invoice (Rs 18,000) via the API mock checkout', v.data.status === 'PAID', v.data);
const settings = (await p.get('/api/v1/platform/overview')).data.settings;
const grace = settings.graceDays;
const counts = async () => (await sql(`SELECT (SELECT count(*) FROM users WHERE org_id=$1)::int u, (SELECT count(*) FROM invoices WHERE org_id=$1)::int i, (SELECT count(*) FROM payment_receipts WHERE org_id=$1)::int r, (SELECT count(*) FROM subscriptions WHERE org_id=$1)::int s`, [C]))[0];
const before = await counts();
const c = db();
await c.connect();
await c.query(`UPDATE subscriptions SET starts_on = $2, ends_on = $3 WHERE org_id = $1 AND current`, [C, addDays(T, -366 - grace - 5), addDays(T, -grace - 6)]);
await c.end();
await p.post('/api/v1/platform/billing/run');
d = await detail();
const me = (await (await as('ownerC')).get('/api/v1/auth/me')).data.plan.subscription;
check('B9.1 past its end date: subscription EXPIRED; company read-only (expired past platform grace)', d.subscription.status === 'EXPIRED' && me.readOnly === true, { status: d.subscription.status, endsOn: d.subscription.endsOn, platformGraceDays: grace, me: { state: me.state, readOnly: me.readOnly, daysLeft: me.daysLeft } });
const w = await (await as('ownerC')).post('/api/v1/holidays', { date: '2031-01-01', name: 'x' });
check('B9.2 writes refused, reads allowed, nothing deleted', w.status === 403 && (await (await as('ownerC')).get('/api/v1/billing/invoices')).status === 200 && JSON.stringify(await counts()) === JSON.stringify(before), { write: w.status, code: w.data?.error?.code, before, after: await counts() });
const exMail = await sql(`SELECT template, subject FROM email_messages WHERE org_id=$1 AND template IN ('subscription_expiring','subscription_suspended') ORDER BY created_at`, [C]);
check('B9.3 (info) expiry mails', true, exMail);

const ren = await p.post(`/api/v1/platform/billing/companies/${C}/subscription/renew`, { reason: 'e2e renewal' });
d = await detail();
const renInv = d.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status !== 'PAID' && i.status !== 'VOID');
const meR = (await (await as('ownerC')).get('/api/v1/auth/me')).data.plan.subscription;
check('B9.4 platform renews: new subscription + renewal invoice', [200, 201].includes(ren.status) && !!renInv, { status: ren.status, err: ren.data?.error, sub: d.subscription?.status, startsOn: d.subscription?.startsOn, endsOn: d.subscription?.endsOn, invoice: renInv?.number, total: renInv?.totalPaise, readOnlyBeforePayment: meR.readOnly });
if (renInv) {
  const v2 = await payMock(await as('ownerC'), renInv.id);
  d = await detail();
  const me2 = (await (await as('ownerC')).get('/api/v1/auth/me')).data.plan.subscription;
  const w2 = await (await as('ownerC')).post('/api/v1/holidays', { date: '2031-01-03', name: 'Renewed' });
  check('B9.5 renewal paid (verified) -> ACTIVE, writes work, old data still there', v2.data.status === 'PAID' && d.subscription.status === 'ACTIVE' && me2.readOnly === false && w2.status < 300, { verify: v2.data.status, sub: d.subscription.status, readOnly: me2.readOnly, write: w2.status, history: d.history.map((h) => [h.status, h.startsOn, h.endsOn]), counts: await counts() });
  const rm = await sql(`SELECT template FROM email_messages WHERE org_id=$1 AND template IN ('subscription_renewed','payment_successful')`, [C]);
  check('B9.6 renewal + payment mails', rm.some((x) => x.template === 'subscription_renewed') && rm.filter((x) => x.template === 'payment_successful').length >= 2, rm);
}
writeResults('results-05.json');
