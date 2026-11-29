// B9 retest after the fix (open item 2 and 4): expired -> one 'access limited' mail; renewal stays view only until
// the renewal invoice is paid -- C pays in the dashboard (verified mock checkout), B by a bank transfer recorded by the
// platform. Dates moved in this test database only (subscriptions.starts_on/ends_on), as in 05-expiry.mjs.
import { WEB, as, check, db, sql, state, today, addDays, writeResults } from './lib.mjs';
import { browser, companyPage, shot } from './browser.mjs';

const s = state();
const T = today();
const p = await as('platform');
const grace = (await p.get('/api/v1/platform/overview')).data.settings.graceDays;
const detail = async (org) => (await p.get(`/api/v1/platform/billing/companies/${org}`)).data;
const me = async (kind) => (await (await as(kind)).get('/api/v1/auth/me')).data.plan.subscription;
async function expire(org) {
  const c = db();
  await c.connect();
  await c.query(`UPDATE subscriptions SET starts_on = $2, ends_on = $3 WHERE org_id = $1 AND current`, [org, addDays(T, -400), addDays(T, -grace - 6)]);
  await c.end();
  await p.post('/api/v1/platform/billing/run');
}
const counts = async (org) => (await sql(`SELECT (SELECT count(*) FROM users WHERE org_id=$1)::int u, (SELECT count(*) FROM invoices WHERE org_id=$1)::int i, (SELECT count(*) FROM payment_receipts WHERE org_id=$1)::int r, (SELECT count(*) FROM holidays WHERE org_id=$1)::int h`, [org]))[0];

// ── Company C: pays the renewal in the dashboard ──
const C = s.orgs.C;
await expire(C);
await p.post('/api/v1/platform/billing/run');
let d = await detail(C);
const expMail = await sql(`SELECT dedupe_key, to_address, subject, body_text FROM email_messages WHERE org_id=$1 AND template='subscription_suspended' AND dedupe_key LIKE $2`, [C, `billing-suspended:${d.subscription.id}:EXPIRED:%`]);
check('B9r.1 C expired: EXPIRED, read-only, one subscription_suspended mail (job run twice)', d.subscription.status === 'EXPIRED' && (await me('ownerC')).readOnly === true && expMail.length === 1 && /data is kept/.test(expMail[0].body_text), { status: d.subscription.status, mail: expMail.map((m) => ({ key: m.dedupe_key, subject: m.subject, reason: (m.body_text.match(/Reason[^\n]*\n?[^\n]*/) ?? [''])[0] })) });
const before = await counts(C);
const ren = await p.post(`/api/v1/platform/billing/companies/${C}/subscription/renew`, { reason: 'e2e: renewal after expiry' });
d = await detail(C);
const renInv = d.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED');
const m1 = await me('ownerC');
const w1 = await (await as('ownerC')).post('/api/v1/holidays', { date: '2031-02-01', name: 'Blocked' });
check('B9r.2 renewed: SUSPENDED (awaiting renewal payment), invoice issued, still read-only, writes 403', ren.status === 200 && d.subscription.status === 'SUSPENDED' && !!renInv && m1.readOnly === true && w1.status === 403, { status: d.subscription.status, reason: d.subscription.suspendedReason, invoice: renInv?.number, readOnly: m1.readOnly, write: [w1.status, w1.data?.error?.message] });
const audit = await sql(`SELECT action, after_data->>'awaitingPayment' AS awaiting FROM platform_audit_logs WHERE org_id=$1 AND action LIKE 'platform.billing.subscription.renew%' ORDER BY created_at DESC LIMIT 1`, [C]);
check('B9r.3 renewal audited with awaitingPayment', audit[0]?.awaiting === 'true', audit);
const pendMail = await sql(`SELECT subject FROM email_messages WHERE org_id=$1 AND template='subscription_suspended' AND dedupe_key LIKE '%:RENEWAL_PENDING:%'`, [C]);
check('B9r.4 "pay the renewal invoice" mail', pendMail.length >= 1, pendMail);

const b = await browser();
const page = await companyPage(b, 'ownerC');
await page.goto(`${WEB}/billing`);
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().waitFor({ timeout: 90000 });
await page.waitForTimeout(1500);
await shot(page, '15-renewal-awaiting-payment');
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().click();
await page.getByRole('dialog').getByRole('button', { name: /^Pay .*\(test\)$/ }).click();
await page.getByText(/Payment received and confirmed/).waitFor({ timeout: 60000 });
await page.waitForTimeout(2500);
await shot(page, '16-renewal-paid-active');
check('B9r.5 no page errors', page.errors.length === 0, page.errors);
await b.close();
d = await detail(C);
const m2 = await me('ownerC');
const w2 = await (await as('ownerC')).post('/api/v1/holidays', { date: '2031-02-02', name: 'Renewed' });
check('B9r.6 renewal paid (verified checkout): ACTIVE, read-only lifted, writes work, nothing deleted', d.subscription.status === 'ACTIVE' && m2.readOnly === false && w2.status < 300 && (await counts(C)).u === before.u && (await counts(C)).i === before.i + 1, { status: d.subscription.status, readOnly: m2.readOnly, write: w2.status, before, after: await counts(C) });
check('B9r.7 subscription_reactivated mail', (await sql(`SELECT 1 FROM email_messages WHERE org_id=$1 AND template='subscription_reactivated'`, [C])).length >= 1, 'C');

// ── Company B: renewal paid by a bank transfer recorded by the platform ──
const B = s.orgs.B;
let dB = await detail(B);
for (const inv of dB.invoices.filter((i) => i.kind === 'TAX_INVOICE' && i.outstandingPaise > 0)) {
  await p.post('/api/v1/platform/payments/manual', { invoiceId: inv.id, amountPaise: inv.outstandingPaise, reference: `UTR-E2E-B-${inv.number.slice(-6)}`, receivedOn: T, proofNote: 'e2e: settle before expiry', method: 'bank_transfer' });
}
await expire(B);
dB = await detail(B);
check('B9r.8 B expired (auto-renew plan, renewal is due at once)', ['EXPIRED', 'SUSPENDED'].includes(dB.subscription.status), { status: dB.subscription.status, endsOn: dB.subscription.endsOn, reason: dB.subscription.suspendedReason });
if (dB.subscription.status === 'EXPIRED') await p.post(`/api/v1/platform/billing/companies/${B}/subscription/renew`, { reason: 'e2e' });
dB = await detail(B);
const invB = dB.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED');
const mb = await me('ownerB');
check('B9r.9 B renewal awaiting payment: SUSPENDED and read-only', dB.subscription.status === 'SUSPENDED' && mb.readOnly === true && !!invB, { status: dB.subscription.status, invoice: invB?.number, readOnly: mb.readOnly });
const man = await p.post('/api/v1/platform/payments/manual', { invoiceId: invB.id, amountPaise: invB.outstandingPaise, reference: 'UTR-E2E-B-RENEWAL', receivedOn: T, proofNote: 'e2e: renewal by bank transfer', method: 'bank_transfer' });
dB = await detail(B);
const mb2 = await me('ownerB');
check('B9r.10 bank transfer recorded -> B ACTIVE, read-only lifted', man.status === 201 && dB.subscription.status === 'ACTIVE' && mb2.readOnly === false, { manual: man.status, status: dB.subscription.status, readOnly: mb2.readOnly });

// ── UTR across companies (open item 3) ──
const dA = await detail(s.orgs.A);
const openA = dA.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED');
const dup = await p.post('/api/v1/platform/payments/manual', { invoiceId: openA.id, amountPaise: 100, reference: ' utr-e2e-b-renewal ', receivedOn: T, proofNote: 'e2e: duplicate across companies', method: 'bank_transfer' });
check('B8.6 a UTR used for company B is refused for company A (normalised, case-insensitive)', dup.status === 409 && dup.data.error.code === 'DUPLICATE_REFERENCE', dup.data.error);
writeResults('results-05b.json');
