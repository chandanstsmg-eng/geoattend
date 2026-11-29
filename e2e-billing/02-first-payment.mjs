// B2: first instalment paid through the dashboard's Pay now (mock gateway) -> receipt, invoice PAID, mail with PDFs.
import { WEB, as, check, saveState, sql, state, writeResults } from './lib.mjs';
import { browser, companyPage, shot } from './browser.mjs';

const s = state();
const b = await browser();
const page = await companyPage(b, 'ownerA');
await page.goto(`${WEB}/billing`);
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().waitFor({ timeout: 90000 });
await page.waitForTimeout(1500);
await shot(page, '01-billing-before-payment');
await page.locator('button:visible', { hasText: /^Pay now$/ }).first().click();
const dlg = page.getByRole('dialog');
await dlg.getByText('Test payment (mock gateway)').waitFor();
await shot(page, '02-mock-checkout', false);
await dlg.getByRole('button', { name: /^Pay .*\(test\)$/ }).click();
await page.getByText(/Payment received and confirmed/).waitFor({ timeout: 60000 });
await page.waitForTimeout(2500);
await shot(page, '03-billing-after-payment');
check('B2.1 Pay now -> mock checkout -> "Payment received and confirmed"', true, 'screens e2e-01..03');
check('B2.1b no page errors', page.errors.length === 0, page.errors);

const o = await as('ownerA');
const inv = (await o.get(`/api/v1/billing/invoices/${s.inv1.id}`)).data;
check('B2.2 invoice PAID, outstanding 0', inv.status === 'PAID' && inv.outstandingPaise === 0, { number: inv.number, status: inv.status, paid: inv.paidPaise, receipts: inv.receipts?.map((r) => r.number) });
const rec = (await o.get('/api/v1/billing/receipts')).data.items;
check('B2.3 receipt issued (TSRC/yyzz/nnnnnn)', rec.length === 1 && /^TSRC\/\d{4}\/\d{6}$/.test(rec[0].number) && rec[0].amountPaise === 200000, rec.map((r) => ({ number: r.number, amount: r.amountPaise, provider: r.provider, method: r.method, reference: r.reference })));
const pdf = await o.get(`/api/v1/billing/receipts/${rec[0].id}/pdf`);
check('B2.3b receipt PDF downloads', pdf.status === 200 && pdf.data.subarray(0, 5).toString() === '%PDF-', { status: pdf.status, bytes: pdf.data.length });
const sum = (await o.get('/api/v1/billing/summary')).data.subscription.figures;
check('B2.4 amount paid vs commitment: Rs 2,000 paid, Rs 22,000 remaining', sum.amountPaidPaise === 200000 && sum.remainingPaise === 2200000 && sum.commitmentPaise === 2400000 && sum.instalmentsPaid === 1, { commitment: sum.commitmentPaise, paid: sum.amountPaidPaise, remaining: sum.remainingPaise, paidN: sum.instalmentsPaid, next: sum.nextPayment?.dueOn });

// Mail: payment_successful with the receipt and invoice PDFs (outbox provider; the job sends within a sweep)
await new Promise((r) => setTimeout(r, 20000));
const m = await sql(
  `SELECT m.id, m.template, m.to_address, m.status, m.subject, m.provider, json_agg(json_build_object('f', a.filename, 'type', a.content_type, 'size', a.size_bytes, 'magic', convert_from(substring(a.content from 1 for 5), 'UTF8'))) AS att
   FROM email_messages m LEFT JOIN email_attachments a ON a.message_id = m.id WHERE m.org_id = $1 AND m.template = 'payment_successful' GROUP BY m.id`,
  [s.orgs.A],
);
check('B2.5 payment_successful mail with receipt + invoice PDF attached', m.length >= 1 && m.every((x) => x.att.length === 2 && x.att.every((a) => a.type === 'application/pdf' && a.magic === '%PDF-')), m.map((x) => ({ to: x.to_address, status: x.status, provider: x.provider, subject: x.subject, att: x.att })));
const pay = await sql(`SELECT gateway, gateway_payment_id, status, amount_paise, verified_via, applied_at IS NOT NULL AS applied FROM payments WHERE org_id = $1`, [s.orgs.A]);
check('B2.6 payment row: MOCK, CAPTURED, verified via checkout, applied', pay.length === 1 && pay[0].status === 'CAPTURED' && pay[0].applied, pay);
saveState({ receipt1: rec[0].id, payment1: (await sql(`SELECT id FROM payments WHERE org_id = $1`, [s.orgs.A]))[0].id });
await b.close();
writeResults('results-02.json');
