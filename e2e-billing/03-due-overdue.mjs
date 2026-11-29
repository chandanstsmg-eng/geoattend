// B3-B5: second instalment due -> invoice + reminders once per offset; payment declined -> payment_failed; overdue past
// grace -> read-only (banner, data intact, employees still record attendance); verified payment -> access restored.
//
// Time travel: the platform's own PATCH moves the not-yet-invoiced instalment to "today + 7" (a supported action). After it
// is invoiced, the due date is moved backwards IN THIS TEST DATABASE ONLY with SQL (`session_replication_role = replica`
// to pass the immutable-invoice trigger), setting subscription_instalments.due_on and invoices.due_date together, and the
// billing job is run through POST /platform/billing/run (it has no `now` parameter).
import { WEB, as, check, db, saveState, sql, state, today, addDays, writeResults } from './lib.mjs';
import { browser, companyPage, shot } from './browser.mjs';
import { recordAttendance } from './attendance.mjs';

const s = state();
const T = today();
const p = await as('platform');
const A = s.orgs.A;
const detail = async () => (await p.get(`/api/v1/platform/billing/companies/${A}`)).data;
const run = async () => (await p.post('/api/v1/platform/billing/run')).data.result;
async function setDue(instId, invId, due) {
  const c = db();
  await c.connect();
  await c.query(`SET session_replication_role = replica`);
  await c.query(`UPDATE subscription_instalments SET due_on = $2 WHERE id = $1`, [instId, due]);
  if (invId) await c.query(`UPDATE invoices SET due_date = $2, issue_date = LEAST(issue_date, $2::date) WHERE id = $1`, [invId, due]);
  await c.end();
}
const reminders = (instId) => sql(`SELECT offset_days, email_message_id IS NOT NULL AS mailed FROM billing_reminders WHERE instalment_id = $1 ORDER BY sent_at`, [instId]);
const mailCount = (tpl, extra = '') => sql(`SELECT count(*)::int AS n FROM email_messages WHERE org_id = $1 AND template = $2 ${extra}`, [A, tpl]).then((r) => r[0].n);

// ── B3: second instalment becomes due ──
let d = await detail();
const FROM_B5 = process.env.FROM_B5 === '1';
let i2, inv2, page;
const b = await browser();
if (!FROM_B5) {
const inst2 = d.schedule.find((i) => i.seq === 2);
const mv = await p.patch(`/api/v1/platform/billing/companies/${A}/instalments/${inst2.id}`, { dueOn: addDays(T, 7), reason: 'e2e: bring instalment 2 forward' });
check('B3.0 platform moves un-invoiced instalment 2 to today+7', mv.status === 200, { status: mv.status, err: mv.data?.error });
const r1 = await run();
d = await detail();
i2 = d.schedule.find((i) => i.seq === 2);
inv2 = d.invoices.find((i) => i.id === i2.invoiceId);
check('B3.1 instalment 2 invoiced as soon as it is within issue-advance (7 days) — the PATCH re-syncs the company, so the job finds nothing left', inv2 && inv2.status === 'ISSUED' && i2.status !== 'SCHEDULED', { job: r1, number: inv2?.number, due: inv2?.dueDate, total: inv2?.totalPaise });
const nums = (await sql(`SELECT number FROM invoices WHERE kind='TAX_INVOICE' ORDER BY number`)).map((r) => r.number);
check('B3.2 invoice number format <= 16 chars; one gap-free series across companies', /^TS\/2627\/\d{6}$/.test(inv2.number) && nums.every((n, k) => n === `TS/2627/${String(k + 1).padStart(6, '0')}`), { inv2: inv2.number, all: nums });
check('B3.3 invoice_generated mail with PDF for invoice 2', (await sql(`SELECT count(*)::int n FROM email_messages m WHERE org_id=$1 AND template='invoice_generated' AND subject LIKE '%' || $2 || '%' AND EXISTS (SELECT 1 FROM email_attachments a WHERE a.message_id=m.id)`, [A, inv2.number]))[0].n >= 1, inv2.number);
check('B3.4 reminder at -7 sent', JSON.stringify(await reminders(i2.id)) === JSON.stringify([{ offset_days: -7, mailed: true }]), await reminders(i2.id));
const before = await mailCount('payment_reminder');
const r2 = await run();
check('B3.5 rerun: no duplicate reminder or invoice', r2.reminders === 0 && r2.invoices === 0 && (await mailCount('payment_reminder')) === before && (await reminders(i2.id)).length === 1, { job: r2 });

const offsets = [];
for (const [days, off] of [[3, -3], [1, -1], [0, 0]]) {
  await setDue(i2.id, inv2.id, addDays(T, days));
  const a = await run();
  const b = await run(); // rerun: nothing new
  offsets.push({ due: addDays(T, days), first: a.reminders, rerun: b.reminders });
}
const rem = await reminders(i2.id);
check('B3.6 reminders -7, -3, -1, 0 each sent once (rerun sends nothing)', JSON.stringify(rem.map((r) => r.offset_days)) === '[-7,-3,-1,0]' && rem.every((r) => r.mailed) && offsets.every((o) => o.first === 1 && o.rerun === 0), { offsets, rem });
const subj = await sql(`SELECT subject FROM email_messages WHERE org_id=$1 AND template='payment_reminder' AND to_address='owner-a@e2e.test' ORDER BY created_at`, [A]);
check('B3.7 reminder subjects', subj.length >= 5, subj.map((x) => x.subject));

// ── B4: payment declined in the dashboard, then still due ──
page = await companyPage(b, 'ownerA');
await page.goto(`${WEB}/billing`);
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().waitFor({ timeout: 90000 });
await page.waitForTimeout(1000);
await shot(page, '04-billing-due-today');
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().click();
await page.getByRole('dialog').getByRole('button', { name: 'Decline (test)' }).click();
await page.getByText(/Payment failed/).first().waitFor({ timeout: 60000 });
await page.waitForTimeout(1500);
await shot(page, '05-payment-declined', false);
const o = await as('ownerA');
const inv2b = (await o.get(`/api/v1/billing/invoices/${inv2.id}`)).data;
check('B4.1 declined: invoice still ISSUED with Rs 2,000 outstanding', inv2b.status === 'ISSUED' && inv2b.outstandingPaise === 200000, { status: inv2b.status, outstanding: inv2b.outstandingPaise });
const failed = await sql(`SELECT to_address, subject, status FROM email_messages WHERE org_id=$1 AND template='payment_failed'`, [A]);
check('B4.2 payment_failed mail queued', failed.length >= 1, failed);
const ledgerFail = await sql(`SELECT kind, reason FROM billing_ledger_entries WHERE org_id=$1 AND kind='PAYMENT_FAILED'`, [A]);
const payFail = await sql(`SELECT status, error_code, error_description FROM payments WHERE org_id=$1 AND status='FAILED'`, [A]);
check('B4.3 failure recorded (ledger PAYMENT_FAILED, payments FAILED)', ledgerFail.length === 1 && payFail.length === 1, { ledgerFail, payFail });

} else {
  i2 = d.schedule.find((i) => i.seq === 2);
  inv2 = d.invoices.find((i) => i.id === i2.invoiceId);
  page = await companyPage(b, 'ownerA');
}
// ── B5: overdue, grace (3 days), read-only ──
await setDue(i2.id, inv2.id, addDays(T, -1));
const r3 = await run();
d = await detail();
check('B5.1 one day late: OVERDUE, subscription PAST_DUE, not yet read-only', d.subscription.status === 'PAST_DUE' && d.schedule.find((i) => i.seq === 2).status === 'OVERDUE' && d.subscription.figures.readOnly === false, { job: r3, status: d.subscription.status, readOnlyFrom: d.subscription.figures.readOnlyFrom });
check('B5.2 +1 overdue mail to company and overdue notice to platform admins', (await mailCount('payment_overdue', `AND to_address='owner-a@e2e.test'`)) === 1 && (await mailCount('payment_overdue', `AND to_address='platform@e2e.test'`)) === 1, await sql(`SELECT to_address, subject FROM email_messages WHERE org_id=$1 AND template='payment_overdue'`, [A]));
await page.goto(`${WEB}/billing`);
await page.waitForTimeout(4000);
await shot(page, '06-banner-grace', false);

const counts = async () => (await sql(`SELECT (SELECT count(*) FROM users WHERE org_id=$1)::int AS users, (SELECT count(*) FROM attendance_records ar JOIN users u ON u.id = ar.employee_id WHERE u.org_id=$1)::int AS attendance, (SELECT count(*) FROM workplaces WHERE org_id=$1)::int AS workplaces, (SELECT count(*) FROM invoices WHERE org_id=$1)::int AS invoices`, [A]))[0];
const countsBefore = await counts();
await setDue(i2.id, inv2.id, addDays(T, -4));
const r4 = await run();
d = await detail();
const me = (await (await as('ownerA')).get('/api/v1/auth/me')).data.plan.subscription;
check('B5.3 past grace (due today-4, grace 3): company read-only', d.subscription.figures.readOnly === true && me.readOnly === true && me.billing.readOnly === true, { job: r4, readOnlyFrom: d.subscription.figures.readOnlyFrom, me: me.billing });
check('B5.4 subscription_suspended (read-only) mail + +3 reminder', (await mailCount('subscription_suspended')) >= 1 && (await reminders(i2.id)).map((r) => r.offset_days).includes(3), { rem: (await reminders(i2.id)).map((r) => r.offset_days) });
const o2 = await as('ownerA');
const w = await o2.post('/api/v1/holidays', { date: '2031-01-01', name: 'Blocked' });
check('B5.5 owner writes refused while read-only', w.status === 403, { status: w.status, code: w.data?.error?.code, message: w.data?.error?.message });
const g = await o2.get('/api/v1/employees');
const exp = await o2.get('/api/v1/billing/invoices');
check('B5.6 owner can still read (employees, billing)', g.status === 200 && exp.status === 200, { employees: g.status, invoices: exp.status });
const prof = await o2.put('/api/v1/billing/profile', { billingName: 'Alpha Traders Pvt Ltd', billingEmail: 'billing-a@e2e.test', stateCode: '29', address: '1 MG Road, Bengaluru' });
check('B5.7 billing routes stay writable while read-only (billing contact)', prof.status === 200, { status: prof.status, err: prof.data?.error });
const countsAfter = await counts();
check('B5.8 no data deleted', JSON.stringify(countsBefore) === JSON.stringify(countsAfter), { countsBefore, countsAfter });
const att = await recordAttendance('employeeA2');
check('B5.9 employee records attendance while the company is read-only (mobile API)', att.steps.submit === 201, att);
const sup = await as('supervisorA');
const supMe = (await sup.get('/api/v1/auth/me')).data.plan.subscription.billing;
check('B5.10 supervisor sees paymentPending/readOnly in /auth/me (for the banner)', supMe.readOnly === true && supMe.paymentPending === true, supMe);
await page.goto(`${WEB}/billing`);
await page.waitForTimeout(4000);
await shot(page, '07-banner-readonly-owner');
const acc = await companyPage(b, 'accountantA');
await acc.goto(`${WEB}/billing`);
await acc.waitForTimeout(8000);
await shot(acc, '08-banner-readonly-accountant');
check('B5.11 accountant page: no Pay now buttons', (await acc.locator('button:visible', { hasText: /^Pay now$/ }).count()) === 0, 'e2e-08');
const sp = await companyPage(b, 'supervisorA');
await sp.waitForTimeout(6000);
await shot(sp, '09-banner-readonly-supervisor', false);
check('B5.12 supervisor dashboard shows the read-only banner', /view only|Payment overdue/i.test(await sp.locator('body').innerText()), 'e2e-09');

// ── B5: retry succeeds -> restored ──
await page.goto(`${WEB}/billing`);
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().waitFor({ timeout: 90000 });
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().click();
await page.getByRole('dialog').getByRole('button', { name: /^Pay .*\(test\)$/ }).click();
await page.getByText(/Payment received and confirmed/).waitFor({ timeout: 60000 });
await page.waitForTimeout(2500);
await shot(page, '10-paid-access-restored');
d = await detail();
const me2 = (await (await as('ownerA')).get('/api/v1/auth/me')).data.plan.subscription;
check('B5.13 retry succeeded: invoice PAID, subscription ACTIVE, read-only lifted automatically', d.invoices.find((i) => i.id === inv2.id).status === 'PAID' && d.subscription.status === 'ACTIVE' && me2.readOnly === false && me2.billing.readOnly === false, { sub: d.subscription.status, me: me2.billing });
const w2 = await (await as('ownerA')).post('/api/v1/holidays', { date: '2031-01-02', name: 'Back' });
check('B5.14 owner writes work again', w2.status < 300, { status: w2.status });
const react = await sql(`SELECT to_address, subject FROM email_messages WHERE org_id=$1 AND template='subscription_reactivated'`, [A]);
check('B5.15 subscription_reactivated mail (to the new billing e-mail)', react.some((x) => x.to_address === 'billing-a@e2e.test'), react);
const sum = d.subscription.figures;
check('B5.16 figures: Rs 4,000 paid, Rs 20,000 remaining', sum.amountPaidPaise === 400000 && sum.remainingPaise === 2000000, { paid: sum.amountPaidPaise, remaining: sum.remainingPaise });
check('B5.17 no page errors', page.errors.length === 0 && acc.errors.length === 0, [...page.errors, ...acc.errors]);
saveState({ inv2: { id: inv2.id, number: inv2.number }, inst2: i2.id });
await b.close();
writeResults('results-03.json');
