// B10: super admin dashboard figures against the data created by 01-05 (expected values computed independently by SQL).
import { WEB, as, check, sql, writeResults } from './lib.mjs';
import { browser, platformPage, shot } from './browser.mjs';

const p = await as('platform');
const dash = (await p.get('/api/v1/platform/billing/dashboard')).data;
console.log(JSON.stringify(dash, null, 1));

const subs = await sql(`SELECT o.name, s.status, s.commitment_paise::bigint c, (s.plan_snapshot->>'termMonths')::int t, s.ends_on, s.auto_renew FROM subscriptions s JOIN organizations o ON o.id = s.org_id WHERE s.current`);
const mrr = subs.filter((x) => ['ACTIVE', 'PAST_DUE'].includes(x.status)).reduce((a, x) => a + Math.round(Number(x.c) / x.t), 0);
check('B10.1 MRR = sum(commitment / term months) of current ACTIVE/PAST_DUE = Rs 2,000 (A) + Rs 1,500 (B) + Rs 1,500 (C)', dash.mrrPaise === mrr && mrr === 500000, { api: dash.mrrPaise, expected: mrr, subs });
check('B10.2 ARR = 12 x MRR = Rs 60,000', dash.arrPaise === 12 * mrr, { api: dash.arrPaise });
const open = await sql(`SELECT count(*)::int n, COALESCE(sum(total_paise - paid_paise - credited_paise),0)::bigint amt FROM invoices WHERE kind='TAX_INVOICE' AND status IN ('ISSUED','PARTIALLY_PAID')`);
check('B10.3 outstanding = unpaid issued invoices (A inv 7 Rs 2,000 + B Rs 1,499 after the Re 1 transfer)', dash.outstanding.invoices === open[0].n && dash.outstanding.amountPaise === Number(open[0].amt), { api: dash.outstanding, expected: open[0] });
const od = await sql(`SELECT count(*)::int n FROM invoices WHERE kind='TAX_INVOICE' AND status IN ('ISSUED','PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date`);
check('B10.4 overdue invoices = 0 now (all overdue ones were paid)', dash.overdue.invoices === od[0].n && od[0].n === 0, { api: dash.overdue, expected: od[0].n });
const failed = await sql(`SELECT count(*)::int n FROM billing_ledger_entries WHERE kind = 'PAYMENT_FAILED' AND occurred_at > now() - interval '30 days'`);
check('B10.5 failed payments (30 days) = 1 (the declined attempt)', dash.failedPayments30d === failed[0].n && failed[0].n === 1, { api: dash.failedPayments30d, expected: failed[0].n });
const ren = subs.filter((x) => x.ends_on <= new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10));
check('B10.6 upcoming renewals (ends within 30 days) = Company B', dash.upcomingRenewals.length === ren.length && dash.upcomingRenewals[0]?.name?.includes('Company B'), { api: dash.upcomingRenewals, expected: ren.map((x) => x.name) });
const rec = await sql(`SELECT COALESCE(sum(amount_paise),0)::bigint r FROM payment_receipts`);
const refunds = await sql(`SELECT COALESCE(sum(amount_paise),0)::bigint r FROM billing_ledger_entries WHERE kind IN ('REFUND','REFUND_CREDIT')`);
const net = Number(rec[0].r) - Number(refunds[0].r);
check('B10.7 payments received (all time / this month) = receipts net of refunds', [Number(rec[0].r), net].includes(dash.paymentsReceived.allTimePaise) && dash.paymentsReceived.thisMonthPaise === dash.paymentsReceived.allTimePaise, { api: dash.paymentsReceived, receiptsGross: Number(rec[0].r), refunds: Number(refunds[0].r), net, basis: dash.paymentsReceived.allTimePaise === net ? 'net of refunds' : 'gross' });
check('B10.8 companies / subscriptions counts', dash.companies.total === 3 && dash.subscriptions.active === 3 && dash.companies.readOnly === 0, { companies: dash.companies, subscriptions: dash.subscriptions });

const b = await browser();
const pg = await platformPage(b);
await pg.goto(`${WEB}/platform`);
await pg.waitForTimeout(10000);
await shot(pg, '12-platform-overview');
await pg.goto(`${WEB}/platform/billing`);
await pg.waitForTimeout(8000);
await shot(pg, '13-platform-billing-outstanding');
await pg.goto(`${WEB}/platform/emails`);
await pg.waitForTimeout(8000);
await shot(pg, '14-platform-email-log');
check('B10.9 platform pages render without page errors', pg.errors.length === 0, pg.errors);
await b.close();
writeResults('results-06.json');
