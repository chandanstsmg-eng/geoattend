// M: multi-company billing security with crafted requests.
import { API, Client, as, check, sql, state, writeResults } from './lib.mjs';

const s = state();
const { A, B } = s.orgs;
const p = await as('platform');
const oa = await as('ownerA');
const ob = await as('ownerB');
const dB = (await p.get(`/api/v1/platform/billing/companies/${B}`)).data;
const dA = (await p.get(`/api/v1/platform/billing/companies/${A}`)).data;
const invB = dB.invoices.find((i) => i.kind === 'TAX_INVOICE');
const recB = dB.receipts[0];
const subB = dB.subscription.id;
const instB = dB.schedule[0].id;
const payB = (await p.get(`/api/v1/platform/payments?orgId=${B}`)).data.items[0];
const invA = dA.invoices.find((i) => i.kind === 'TAX_INVOICE');
const bNumbers = new Set(dB.invoices.map((i) => i.number));
const st = (r) => r.status;

// ── listing / reading B's documents as owner A ──
const listInv = (await oa.get('/api/v1/billing/invoices?status=all&limit=100')).data.items;
check('M1 owner A lists invoices: none of B', listInv.length > 0 && listInv.every((i) => !bNumbers.has(i.number)), { a: listInv.map((i) => i.number), bNumbers: [...bNumbers] });
const r1 = [await oa.get(`/api/v1/billing/invoices/${invB.id}`), await oa.get(`/api/v1/billing/invoices/${invB.id}/pdf`), await oa.get(`/api/v1/billing/receipts/${recB.id}/pdf`)];
check('M2 owner A cannot get / download B invoice, invoice PDF, receipt PDF (404)', r1.every((r) => r.status === 404), r1.map(st));
const recs = (await oa.get('/api/v1/billing/receipts')).data.items;
const pays = (await oa.get('/api/v1/billing/payments')).data;
check('M3 owner A receipts and payments lists contain nothing of B', recs.every((r) => r.id !== recB.id) && pays.items.every((x) => x.invoiceId !== invB.id) && pays.gatewayPayments.every((x) => x.id !== payB.id && x.invoice_id !== invB.id), { receipts: recs.map((r) => r.number), ledger: pays.items.length, gateway: pays.gatewayPayments.length });
const sch = await oa.get(`/api/v1/billing/schedule?subscriptionId=${subB}`);
check('M4 owner A cannot read B schedule (subscriptionId of B)', sch.status === 404 || (sch.status === 200 && (sch.data.instalments ?? []).length === 0), { status: sch.status, body: JSON.stringify(sch.data).slice(0, 150) });

// ── paying B's invoice as owner A ──
const payAttempt = [await oa.post(`/api/v1/billing/invoices/${invB.id}/pay`, { mode: 'checkout' }), await oa.post(`/api/v1/billing/invoices/${invB.id}/payment-link`, {}), await oa.post(`/api/v1/billing/invoices/${invB.id}/pay`, { mode: 'link' })];
check('M5 owner A cannot start payment of B invoice (404)', payAttempt.every((r) => r.status === 404), payAttempt.map((r) => [r.status, r.data?.error?.code]));
const orderB = (await ob.post(`/api/v1/billing/invoices/${invB.id}/pay`, { mode: 'checkout' })).data;
const doneA = await oa.post('/api/v1/billing/payments/mock/complete', { orderId: orderB.orderId, outcome: 'success' });
const doneB = (await ob.post('/api/v1/billing/payments/mock/complete', { orderId: orderB.orderId, outcome: 'success' })).data;
const verA = await oa.post('/api/v1/billing/payments/verify', doneB);
const cancelA = await oa.post('/api/v1/billing/payments/cancel', { orderId: orderB.orderId });
const invB2 = (await ob.get(`/api/v1/billing/invoices/${invB.id}`)).data;
check('M6 owner A cannot complete/verify/cancel B order; B invoice untouched', doneA.status === 404 && verA.status === 404 && [204, 404].includes(cancelA.status) && invB2.paidPaise === invB.paidPaise, { mockComplete: doneA.status, verify: [verA.status, verA.data?.error?.code], cancel: cancelA.status, bPaid: invB2.paidPaise });
const forged = await oa.post('/api/v1/billing/payments/verify', { razorpay_order_id: orderB.orderId, razorpay_payment_id: doneB.razorpay_payment_id, razorpay_signature: '0'.repeat(64) });
const forgedA = await (async () => {
  const ordA = (await oa.post(`/api/v1/billing/invoices/${dA.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED')?.id}/pay`, { mode: 'checkout' })).data;
  return oa.post('/api/v1/billing/payments/verify', { razorpay_order_id: ordA.orderId, razorpay_payment_id: `pay_mock_C${ordA.amountPaise}_${ordA.orderId.slice(11)}`, razorpay_signature: 'ab'.repeat(32) });
})();
check('M7 forged checkout signature refused (own order: 400 INVALID_SIGNATURE)', forgedA.status === 400 && forgedA.data.error.code === 'INVALID_SIGNATURE' && [400, 404].includes(forged.status), { ownOrder: [forgedA.status, forgedA.data?.error?.code], bOrder: forged.status });

// ── B's billing e-mail and A's own plan / outstanding / discount ──
const profB0 = (await ob.get('/api/v1/billing/profile')).data;
const c1 = await oa.put('/api/v1/billing/profile', { billingName: 'Hijack', billingEmail: 'attacker@a.test', orgId: B });
const c2 = await oa.put(`/api/v1/platform/billing/companies/${B}/billing-profile`, { billingName: 'Hijack', billingEmail: 'attacker@a.test' });
const profB1 = (await ob.get('/api/v1/billing/profile')).data;
check('M8 owner A cannot change B billing e-mail (company route ignores/refuses orgId; platform route 401)', [400].includes(c1.status) && c2.status === 401 && profB1.billingEmail === profB0.billingEmail, { companyRouteWithOrgId: [c1.status, c1.data?.error?.code], platformRoute: c2.status, bEmail: profB1.billingEmail });
const crafted = [
  ['PUT /billing/profile + outstanding/discount/plan keys', await oa.put('/api/v1/billing/profile', { billingName: 'A', billingEmail: 'billing-a@e2e.test', outstandingPaise: 0, discountPaise: 2400000, planId: s.plans.monthly })],
  ['POST /platform/billing/companies/A/subscriptions', await oa.post(`/api/v1/platform/billing/companies/${A}/subscriptions`, { planId: s.plans.monthly, startsOn: '2026-11-29', discountPaise: 2400000, discountReason: 'x', replaceCurrent: true })],
  ['POST /platform/billing/companies/A/subscription/renew (discount)', await oa.post(`/api/v1/platform/billing/companies/${A}/subscription/renew`, { discountPaise: 100000, discountReason: 'x' })],
  ['POST waive own instalment', await oa.post(`/api/v1/platform/billing/companies/${A}/instalments/${dA.schedule[6].id}/waive`, { reason: 'free' })],
  ['POST void own invoice', await oa.post(`/api/v1/platform/billing/companies/${A}/invoices/${invA.id}/void`, { reason: 'x' })],
  ['PATCH plan price', await oa.patch(`/api/v1/platform/billing/plans/${s.plans.instal}`, { pricePaise: 1 })],
  ['POST manual payment on own invoice', await oa.post('/api/v1/platform/payments/manual', { invoiceId: invA.id, amountPaise: 1, reference: 'X', receivedOn: '2026-11-29', proofNote: 'xxx' })],
  ['POST /billing/subscription (no such company route)', await oa.post('/api/v1/billing/subscription', { planId: s.plans.monthly })],
  ['PATCH /billing/invoices/:id', await oa.patch(`/api/v1/billing/invoices/${invA.id}`, { paidPaise: 999999 })],
];
const dA2 = (await p.get(`/api/v1/platform/billing/companies/${A}`)).data;
check('M9 owner A cannot change own outstanding / plan / discount (crafted requests)', crafted[0][1].status === 400 && crafted.slice(1, 7).every(([, r]) => r.status === 401) && crafted.slice(7).every(([, r]) => r.status === 404) && dA2.subscription.id === dA.subscription.id && dA2.subscription.discountPaise === 0 && dA2.subscription.figures.commitmentPaise === 2400000, Object.fromEntries(crafted.map(([k, r]) => [k, r.status])));

// ── roles inside A ──
const acc = await as('accountantA');
const accGets = await Promise.all(['/summary', '/schedule', '/invoices', `/invoices/${invA.id}`, `/invoices/${invA.id}/pdf`, '/receipts', '/payments', '/profile', '/payment-instructions'].map((u) => acc.get(`/api/v1/billing${u}`)));
const accWrites = [await acc.put('/api/v1/billing/profile', { billingName: 'Acc', billingEmail: 'acc@a.test' }), await acc.post(`/api/v1/billing/invoices/${dA.invoices.find((i) => i.kind === 'TAX_INVOICE' && i.status === 'ISSUED')?.id}/pay`, { mode: 'checkout' }), await acc.post('/api/v1/billing/payments/cancel', { orderId: 'order_mock_00000000000000' })];
check('M10 accountant: every billing GET 200; profile/pay/cancel 403 (read-only)', accGets.every((r) => r.status === 200) && accWrites.every((r) => r.status === 403), { gets: accGets.map(st), writes: accWrites.map((r) => [r.status, r.data?.error?.code]) });
for (const k of ['supervisorA', 'managerA']) {
  const c = await as(k);
  const rs = [await c.get('/api/v1/billing/summary'), await c.get('/api/v1/billing/invoices'), await c.get(`/api/v1/billing/invoices/${invA.id}/pdf`), await c.put('/api/v1/billing/profile', { billingName: 'x', billingEmail: 'x@x.test' }), await c.post(`/api/v1/billing/invoices/${invA.id}/pay`, {})];
  check(`M11 ${k}: all billing routes 403`, rs.every((r) => r.status === 403), rs.map(st));
}
const lg = await fetch(`${API}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: s.users.employeeA.email, password: s.users.employeeA.password, client: 'mobile', deviceId: 'e2e-billing-device-employeeA', platform: 'android' }) });
const tok = (await lg.json()).accessToken;
const emp = await Promise.all(['/api/v1/billing/summary', '/api/v1/billing/invoices', `/api/v1/platform/billing/dashboard`].map((u) => fetch(API + u, { headers: { authorization: `Bearer ${tok}` } }).then((r) => r.status)));
check('M12 employee (mobile token): billing 403, platform 401', emp[0] === 403 && emp[1] === 403 && emp[2] === 401, emp);

// ── every platform billing / payments / email route: unauthenticated and company users refused ──
const X = '00000000-0000-0000-0000-0000000000ab';
const routes = [
  ['GET', '/billing/dashboard'], ['GET', '/billing/plans'], ['POST', '/billing/plans'], ['GET', `/billing/plans/${X}`], ['PATCH', `/billing/plans/${X}`],
  ['GET', '/billing/companies'], ['GET', `/billing/companies/${A}`], ['POST', `/billing/companies/${A}/subscriptions`], ['POST', `/billing/companies/${A}/subscription/extend`],
  ['POST', `/billing/companies/${A}/subscription/renew`], ['POST', `/billing/companies/${A}/subscription/suspend`], ['POST', `/billing/companies/${A}/subscription/reactivate`],
  ['POST', `/billing/companies/${A}/subscription/cancel`], ['PUT', `/billing/companies/${A}/billing-profile`], ['PATCH', `/billing/companies/${A}/instalments/${X}`],
  ['POST', `/billing/companies/${A}/instalments/${X}/waive`], ['POST', `/billing/companies/${A}/instalments/${X}/invoice`], ['POST', `/billing/companies/${A}/invoices/${X}/void`],
  ['POST', `/billing/companies/${A}/sync`], ['GET', '/billing/invoices'], ['GET', `/billing/invoices/${invA.id}/pdf`], ['GET', `/billing/receipts/${X}/pdf`], ['GET', '/billing/settings'],
  ['PUT', '/billing/settings/seller'], ['PUT', '/billing/settings/reminders'], ['PUT', '/billing/settings/invoicing'], ['POST', '/billing/run'],
  ['GET', '/payments'], ['GET', `/payments/${X}`], ['POST', '/payments/manual'], ['POST', `/payments/${X}/refund`], ['POST', '/payments/links'], ['GET', '/payments/reconciliation?from=2026-11-01&to=2026-11-29'],
  ['POST', '/payments/sync'], ['GET', '/payments/webhook-events'],
  ['GET', '/email/messages'], ['GET', `/email/messages/${X}`], ['GET', `/email/messages/${X}/preview`], ['POST', `/email/messages/${X}/retry`], ['GET', '/email/suppressions'],
  ['POST', '/email/suppressions'], ['POST', '/email/suppressions/remove'], ['GET', '/email/status'],
];
const anon = new Client('anon');
const out = { anon: {}, ownerA: {}, accountantA: {} };
const bad = [];
for (const [m, path] of routes) {
  for (const [who, c] of [['anon', anon], ['ownerA', oa], ['accountantA', acc]]) {
    const r = await c.req(m, `/api/v1/platform${path}`, m === 'GET' ? undefined : {});
    out[who][`${m} ${path.replace(A, ':A').replace(X, ':x').replace(invA.id, ':inv')}`] = r.status;
    if (![401, 403].includes(r.status)) bad.push([who, m, path, r.status]);
  }
}
check(`M13 ${routes.length} platform billing/payments/email routes x (unauthenticated, owner, accountant): all 401/403`, bad.length === 0, { bad, sample: Object.entries(out.ownerA).slice(0, 5) });
// The same company cookie with the platform CSRF header path: a company session never reaches platform routes even with a bearer
const bearer = await fetch(`${API}/api/v1/platform/billing/dashboard`, { headers: { authorization: `Bearer ${tok}` } });
check('M14 company bearer token on platform route: 401', bearer.status === 401, bearer.status);
// Platform session cannot use company billing routes as a company
const pc = await p.get('/api/v1/billing/summary');
check('M15 platform session on company billing route: 401 (no company context)', pc.status === 401, pc.status);
writeResults('results-07.json');
