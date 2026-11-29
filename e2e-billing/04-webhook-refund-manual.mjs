// B6 duplicate signed webhook applied once; B7 refund by the platform -> credit note, balances, mail; B8 manual bank transfer.
import crypto from 'node:crypto';
import { API, WEB, as, check, saveState, sql, state, today, writeResults } from './lib.mjs';
import { browser, platformPage, shot } from './browser.mjs';

const s = state();
const A = s.orgs.A;
const T = today();
const p = await as('platform');
const o = await as('ownerA');
const detail = async () => (await p.get(`/api/v1/platform/billing/companies/${A}`)).data;
let d = await detail();

// ── B6: webhook ──
const inst3 = d.schedule.find((i) => i.seq === 3);
let inv3 = inst3.invoiceId ? d.invoices.find((i) => i.id === inst3.invoiceId) : (await p.post(`/api/v1/platform/billing/companies/${A}/instalments/${inst3.id}/invoice`)).data;
check('B6.0 platform issues instalment 3 invoice now', !!inv3?.id && inv3.status === 'ISSUED', { number: inv3?.number, total: inv3?.totalPaise });
const start = await o.post(`/api/v1/billing/invoices/${inv3.id}/pay`, { mode: 'checkout' });
check('B6.1 owner starts checkout (amount from the server)', start.status === 200 && start.data.amountPaise === inv3.totalPaise && start.data.gateway === 'MOCK', { orderId: start.data.orderId, amount: start.data.amountPaise });
const again = await o.post(`/api/v1/billing/invoices/${inv3.id}/pay`, { mode: 'checkout' });
check('B6.1b second Pay click reuses the same order', again.data.orderId === start.data.orderId && again.data.reused === true, { reused: again.data.reused });
const crafted = await o.post(`/api/v1/billing/invoices/${inv3.id}/pay`, { mode: 'checkout', amountPaise: 100 });
check('B6.1c crafted amount refused (400)', crafted.status === 400, crafted.data?.error);

const hex = start.data.orderId.slice('order_mock_'.length);
const payId = `pay_mock_C${start.data.amountPaise}_${hex}`;
const SECRET = 'mock-gateway-webhook-secret-not-a-secret'; // modules/payments/mock.ts MOCK_WEBHOOK_SECRET (public on purpose)
const event = (name, id) => {
  const body = {
    entity: 'event', account_id: 'acc_mock', event: name, contains: ['payment'],
    payload: { payment: { entity: { id: payId, entity: 'payment', amount: start.data.amountPaise, currency: 'INR', status: 'captured', order_id: start.data.orderId, method: 'upi', vpa: 'success@razorpay', captured: true, amount_refunded: 0, notes: {}, created_at: Math.floor(Date.now() / 1000) } } },
    created_at: Math.floor(Date.now() / 1000),
  };
  const raw = JSON.stringify(body);
  return { raw, sig: crypto.createHmac('sha256', SECRET).update(raw).digest('hex'), id };
};
const post = async (e, gw = 'mock', sig = e.sig) => {
  const r = await fetch(`${API}/api/v1/payments/webhooks/${gw}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig, 'x-razorpay-event-id': e.id }, body: e.raw });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const ev = event('payment.captured', `evt_e2e_${hex}`);
const w1 = await post(ev);
const w2 = await post(ev);
const rcpts = await sql(`SELECT number FROM payment_receipts WHERE invoice_id = $1`, [inv3.id]);
check('B6.2 same signed event twice: first APPLIED, second DUPLICATE; one receipt', w1.status === 200 && w1.body.result === 'APPLIED' && w2.status === 200 && w2.body.duplicate === true && rcpts.length === 1, { w1: w1.body, w2: w2.body, receipts: rcpts });
const w3 = await post(event('order.paid', `evt_e2e_other_${hex}`));
check('B6.3 another event for the same payment: ALREADY_APPLIED (still one receipt)', w3.status === 200 && w3.body.result === 'ALREADY_APPLIED' && (await sql(`SELECT 1 FROM payment_receipts WHERE invoice_id = $1`, [inv3.id])).length === 1, w3.body);
const bad = await post(event('payment.captured', `evt_e2e_bad_${hex}`), 'mock', 'deadbeef'.repeat(8));
check('B6.4 bad signature refused (400) and stored as invalid', bad.status === 400 && (await sql(`SELECT result FROM webhook_events WHERE event_id = $1`, [`evt_e2e_bad_${hex}`]))[0]?.result === 'INVALID_SIGNATURE', bad.body);
const rz = await post(ev, 'razorpay');
check('B6.5 /webhooks/razorpay is 404 while PAYMENT_GATEWAY=mock', rz.status === 404, rz.body);
const events = await sql(`SELECT event_id, event_type, signature_valid, result, attempts FROM webhook_events ORDER BY received_at`);
check('B6.6 webhook_events log', events.length >= 3, events);
const inv3b = (await o.get(`/api/v1/billing/invoices/${inv3.id}`)).data;
check('B6.7 invoice 3 PAID by the webhook', inv3b.status === 'PAID', { status: inv3b.status });

// ── B7: refund ──
const pay3 = (await p.get(`/api/v1/platform/payments?invoiceId=${inv3.id}`)).data.items[0];
const before = (await detail()).subscription.figures;
const rf = await p.post(`/api/v1/platform/payments/${pay3.id}/refund`, { amountPaise: 200000, reason: 'Customer paid twice by mistake (e2e)' });
check('B7.1 platform refund accepted', rf.status === 201 && rf.data.refund.amountPaise === 200000, { status: rf.status, refund: rf.data.refund, paymentStatus: rf.data.payment?.status, err: rf.data?.error });
await new Promise((r) => setTimeout(r, 1500));
d = await detail();
const cn = d.invoices.find((i) => i.kind === 'CREDIT_NOTE' && i.relatedInvoiceId === inv3.id);
check('B7.2 credit note issued against invoice 3 (TSCN/yyzz/nnnnnn)', cn && /^TSCN\/\d{4}\/\d{6}$/.test(cn.number) && cn.totalPaise === 200000, { number: cn?.number, total: cn?.totalPaise });
const inv3c = d.invoices.find((i) => i.id === inv3.id);
const after = d.subscription.figures;
check('B7.3 balances: invoice 3 credited, received net of refund, nothing outstanding re-opened', inv3c.creditedPaise === 200000 && inv3c.outstandingPaise === 0 && after.receivedPaise === before.receivedPaise - 200000, { inv3: { paid: inv3c.paidPaise, credited: inv3c.creditedPaise, outstanding: inv3c.outstandingPaise, status: inv3c.status }, before: { paid: before.amountPaidPaise, credited: before.creditedPaise, remaining: before.remainingPaise, received: before.receivedPaise }, after: { paid: after.amountPaidPaise, credited: after.creditedPaise, remaining: after.remainingPaise, received: after.receivedPaise } });
const rmail = await sql(`SELECT m.to_address, m.subject, (SELECT string_agg(filename, ',') FROM email_attachments a WHERE a.message_id = m.id) AS files FROM email_messages m WHERE org_id = $1 AND template = 'refund_processed'`, [A]);
check('B7.4 refund_processed mail with the credit note PDF', rmail.length >= 1 && rmail.every((x) => /TSCN/.test(x.files ?? '')), rmail);
const pay3b = (await p.get(`/api/v1/platform/payments/${pay3.id}`)).data;
check('B7.5 payment REFUNDED, refund PROCESSED', pay3b.status === 'REFUNDED' && pay3b.refunds?.[0]?.status === 'PROCESSED', { status: pay3b.status, refunded: pay3b.refundedPaise, refunds: pay3b.refunds });
const rf2 = await p.post(`/api/v1/platform/payments/${pay3.id}/refund`, { amountPaise: 1, reason: 'again' });
check('B7.6 refund beyond the refundable amount refused', rf2.status === 409, rf2.data?.error);

// ── B8: manual bank transfer ──
const inst4 = d.schedule.find((i) => i.seq === 4);
const inv4 = inst4.invoiceId ? d.invoices.find((i) => i.id === inst4.invoiceId) : (await p.post(`/api/v1/platform/billing/companies/${A}/instalments/${inst4.id}/invoice`)).data;
const over = await p.post('/api/v1/platform/payments/manual', { invoiceId: inv4.id, amountPaise: inv4.totalPaise + 1, reference: 'UTR-E2E-0001', receivedOn: T, proofNote: 'Bank statement line 14', method: 'bank_transfer' });
check('B8.0 manual payment above outstanding refused', over.status === 409 && over.data.error.code === 'AMOUNT_EXCEEDS_OUTSTANDING', over.data.error);
const man = await p.post('/api/v1/platform/payments/manual', { invoiceId: inv4.id, amountPaise: inv4.totalPaise, reference: 'UTR-E2E-0001', receivedOn: T, proofNote: 'Bank statement line 14', method: 'bank_transfer' });
check('B8.1 manual bank transfer recorded', man.status === 201 && man.data.gateway === 'MANUAL', { status: man.status, id: man.data?.id, status2: man.data?.status, err: man.data?.error });
const rec4 = await sql(`SELECT number, amount_paise, method, provider, reference FROM payment_receipts WHERE invoice_id = $1`, [inv4.id]);
check('B8.2 receipt issued for the bank transfer; invoice 4 PAID', rec4.length === 1 && rec4[0].provider === 'MANUAL' && (await o.get(`/api/v1/billing/invoices/${inv4.id}`)).data.status === 'PAID', rec4);
const dupRef = await p.post('/api/v1/platform/payments/manual', { invoiceId: inv3.id, amountPaise: 100, reference: 'UTR-E2E-0001', receivedOn: T, proofNote: 'x', method: 'bank_transfer' });
check('B8.3 same UTR again refused', dupRef.status === 409, dupRef.data?.error);
const fut = await p.post('/api/v1/platform/payments/manual', { invoiceId: inv4.id, amountPaise: 100, reference: 'UTR-E2E-FUT', receivedOn: '2099-01-01', proofNote: 'x', method: 'bank_transfer' });
check('B8.4 future received date refused', fut.status === 400 || fut.status === 409, fut.data?.error);
const okMail = await sql(`SELECT count(*)::int n FROM email_messages WHERE org_id=$1 AND template='payment_successful' AND subject LIKE '%' || $2 || '%'`, [A, inv4.number]);
check('B8.5 payment_successful mail for the bank transfer', okMail[0].n >= 1, okMail);

const b = await browser();
const pg = await platformPage(b);
await pg.goto(`${WEB}/platform/companies/${A}?tab=billing`);
await pg.waitForTimeout(10000);
await shot(pg, '11-platform-company-billing');
await b.close();
saveState({ inv3: inv3.id, inv4: inv4.id, pay3: pay3.id, manual: man.data?.id });
writeResults('results-04.json');
