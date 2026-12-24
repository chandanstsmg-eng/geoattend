import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bannerFor,
  checkoutBusy,
  checkoutMessage,
  checkoutReducer,
  EMPTY_PROFILE,
  formatPaise,
  groupIndian,
  gstinCheckChar,
  gstinProblem,
  instalmentLabel,
  invoiceLabel,
  invoiceOutstanding,
  isPayable,
  profilePayload,
  subscriptionLabel,
  validateProfile,
  type CheckoutEvent,
  type CheckoutState,
} from './billing.ts';

test('Indian digit grouping', () => {
  assert.equal(groupIndian(0), '0');
  assert.equal(groupIndian(999), '999');
  assert.equal(groupIndian(1000), '1,000');
  assert.equal(groupIndian(100000), '1,00,000');
  assert.equal(groupIndian(1234567), '12,34,567');
  assert.equal(groupIndian(123456789012n), '1,23,45,67,89,012');
});

test('paise as rupees: whole amounts without decimals, paise always two digits', () => {
  assert.equal(formatPaise(2_400_000), '₹24,000');
  assert.equal(formatPaise(14_741_290), '₹1,47,412.90');
  assert.equal(formatPaise(5), '₹0.05');
  assert.equal(formatPaise(0), '₹0');
  assert.equal(formatPaise(0, { always2: true }), '₹0.00');
  assert.equal(formatPaise(200_000, { always2: true }), '₹2,000.00');
  assert.equal(formatPaise(-50_000), '−₹500');
  assert.equal(formatPaise(null), '—');
  assert.equal(formatPaise(Number.NaN), '—');
  // Large sums stay exact (no float rounding): ₹9,00,71,99,25,474.09
  assert.equal(formatPaise(9_007_199_254_740_9n), '₹9,00,71,99,25,474.09');
});

test('subscription labels', () => {
  assert.equal(subscriptionLabel('PAST_DUE'), 'Payment overdue');
  assert.equal(subscriptionLabel('ACTIVE'), 'Active');
  assert.equal(subscriptionLabel('SOMETHING_NEW'), 'Something new');
  assert.equal(subscriptionLabel(null), '—');
});

test('instalment labels: Paid / Due / Upcoming / Scheduled / Overdue', () => {
  const today = '2026-11-29';
  const i = (status: string, dueOn: string, paidPaise = 0) => instalmentLabel({ status, dueOn, amountPaise: 200_000, paidPaise }, today);
  assert.equal(i('PAID', '2026-10-01', 200_000), 'Paid');
  assert.equal(i('DUE', '2026-11-29'), 'Due');
  assert.equal(i('DUE', '2026-12-05'), 'Due');
  assert.equal(i('DUE', '2026-11-28'), 'Overdue', 'past its date before the nightly job ran');
  assert.equal(i('OVERDUE', '2026-11-01'), 'Overdue');
  assert.equal(i('PARTIALLY_PAID', '2026-12-01', 50_000), 'Part paid');
  assert.equal(i('SCHEDULED', '2026-12-20'), 'Upcoming');
  assert.equal(i('SCHEDULED', '2026-12-29'), 'Upcoming', '30 days ahead is still upcoming');
  assert.equal(i('SCHEDULED', '2026-12-30'), 'Scheduled');
  assert.equal(i('SCHEDULED', '2027-06-01'), 'Scheduled');
  assert.equal(i('SCHEDULED', '2026-11-29'), 'Due');
  assert.equal(i('WAIVED', '2026-11-01'), 'Waived');
  assert.equal(i('CANCELLED', '2026-11-01'), 'Cancelled');
  assert.equal(i('DUE', '2026-11-01', 200_000), 'Paid', 'fully paid even if the status lags');
});

test('invoice labels, outstanding and payability', () => {
  const today = '2026-11-29';
  const inv = { status: 'ISSUED', dueDate: '2026-12-05', totalPaise: 236_000, paidPaise: 0 };
  assert.equal(invoiceLabel(inv, today), 'Unpaid');
  assert.equal(invoiceLabel({ ...inv, dueDate: '2026-11-20' }, today), 'Overdue');
  assert.equal(invoiceLabel({ ...inv, status: 'PARTIALLY_PAID', paidPaise: 100_000 }, today), 'Part paid');
  assert.equal(invoiceLabel({ ...inv, status: 'PAID', paidPaise: 236_000 }, today), 'Paid');
  assert.equal(invoiceLabel({ ...inv, status: 'VOID' }, today), 'Void');
  assert.equal(invoiceLabel({ ...inv, kind: 'CREDIT_NOTE' }, today), 'Credit note');
  assert.equal(invoiceOutstanding({ ...inv, paidPaise: 36_000 }), 200_000);
  assert.equal(invoiceOutstanding({ ...inv, outstandingPaise: 1 }), 1, "the API's figure wins");
  assert.equal(invoiceOutstanding({ ...inv, kind: 'CREDIT_NOTE' }), 0);
  assert.ok(isPayable(inv));
  assert.ok(!isPayable({ ...inv, status: 'PAID' }));
  assert.ok(!isPayable({ ...inv, status: 'VOID' }));
  assert.ok(!isPayable({ ...inv, kind: 'CREDIT_NOTE' }));
});

test('banner: nothing when paid up; due soon for owners only', () => {
  const o = { isOwner: true };
  assert.equal(bannerFor({ status: 'ACTIVE' }, '2026-11-29', o), null);
  const due = bannerFor({ status: 'ACTIVE', nextDueOn: '2026-11-30', nextDuePaise: 200_000 }, '2026-11-29', o);
  assert.equal(due?.level, 'due');
  assert.match(due!.text, /₹2,000 is due tomorrow/);
  assert.equal(bannerFor({ status: 'ACTIVE', nextDueOn: '2026-11-30', nextDuePaise: 200_000 }, '2026-11-29', { isOwner: false }), null);
  assert.equal(bannerFor({ status: 'ACTIVE', nextDueOn: '2026-12-20', nextDuePaise: 200_000 }, '2026-11-29', o), null);
});

test('banner: grace, overdue and read-only, each with a clear message', () => {
  const g = bannerFor({ status: 'PAST_DUE', overduePaise: 200_000, oldestOverdueOn: '2026-11-25', readOnlyFrom: '2026-12-02' }, '2026-11-29', { isOwner: true });
  assert.equal(g?.level, 'grace');
  assert.match(g!.text, /₹2,000 is due on 2026-11-25\. Everything keeps working for now; from 2026-12-02 \(in 3 days\) the dashboard becomes view only/);
  assert.equal(g!.action, 'pay');
  const od = bannerFor({ status: 'PAST_DUE', overduePaise: 200_000, readOnlyFrom: '2026-11-29' }, '2026-11-29', { isOwner: true });
  assert.equal(od?.level, 'overdue');
  const ro = bannerFor({ status: 'SUSPENDED', readOnly: true, overduePaise: 400_000, oldestOverdueOn: '2026-10-25' }, '2026-11-29', { isOwner: false });
  assert.equal(ro?.level, 'readonly');
  assert.match(ro!.text, /₹4,000 is overdue since 2026-10-25/);
  assert.match(ro!.text, /view and export/);
  assert.match(ro!.text, /Ask the company owner/);
  assert.equal(ro!.action, 'ask-owner');
  assert.equal(bannerFor({ status: 'ACTIVE', readOnly: true }, '2026-11-29', { isOwner: true })?.level, 'readonly');
});

test('banner: a renewal awaiting payment says so, never "Payment overdue"', () => {
  const r = bannerFor({ status: 'SUSPENDED', readOnly: true, renewalAwaitingPayment: true, duePaise: 2_400_000 }, '2026-11-29', { isOwner: true });
  assert.equal(r?.level, 'readonly');
  assert.equal(r!.title, 'Renewal awaiting payment — the dashboard is view only');
  assert.match(r!.text, /renewed\. Pay the first renewal invoice \(₹24,000\) to make changes again/);
  assert.doesNotMatch(`${r!.title} ${r!.text}`, /overdue/i);
  assert.equal(r!.action, 'pay');
  // View only with nothing overdue (e.g. other roles, who only know the standing): no claim of an overdue payment.
  const v = bannerFor({ status: 'SUSPENDED', readOnly: true }, '2026-11-29', { isOwner: false });
  assert.equal(v!.title, 'The dashboard is view only');
  assert.doesNotMatch(`${v!.title} ${v!.text}`, /overdue/i);
  assert.match(v!.text, /Ask the company owner/);
});

const run = (events: CheckoutEvent[], from: CheckoutState = { s: 'idle' }) => events.reduce(checkoutReducer, from);

test('checkout: success path reaches paid only after the API verifies', () => {
  let st = run([{ t: 'start', invoiceId: 'inv1' }]);
  assert.equal(st.s, 'starting');
  assert.ok(checkoutBusy(st));
  st = run([{ t: 'opened', orderId: 'order_1' }], st);
  assert.equal(st.s, 'open');
  st = run([{ t: 'success', paymentId: 'pay_1' }], st);
  assert.equal(st.s, 'verifying', 'a Checkout success callback is not "Paid"');
  assert.match(checkoutMessage(st)!.text, /Verifying payment/);
  // A late close of the Checkout window does not cancel a payment being verified, nor does reset.
  assert.equal(run([{ t: 'dismissed' }, { t: 'reset' }], st).s, 'verifying');
  st = run([{ t: 'verified', status: 'PAID' }], st);
  assert.deepEqual(st, { s: 'paid', invoiceId: 'inv1', paymentId: 'pay_1' });
  assert.ok(!checkoutBusy(st));
  assert.match(checkoutMessage(st)!.text, /confirmed/);
});

test('checkout: PENDING (or anything unknown) is "pending", never "paid"; FAILED is failed', () => {
  const pre: CheckoutEvent[] = [{ t: 'start', invoiceId: 'i' }, { t: 'opened', orderId: 'o' }, { t: 'success', paymentId: 'p' }];
  const st = run([...pre, { t: 'verified', status: 'PENDING' }]);
  assert.equal(st.s, 'pending');
  assert.match(checkoutMessage(st)!.text, /do not need to pay again/);
  assert.equal(run([...pre, { t: 'verified', status: 'WHATEVER' }]).s, 'pending');
  const f = run([...pre, { t: 'verified', status: 'FAILED' }]);
  assert.equal(f.s, 'failed');
  assert.match(checkoutMessage(f)!.text, /reports that the payment failed\. If money/);
});

test('checkout: cancellation, gateway failure, verify refusal, start error', () => {
  assert.equal(run([{ t: 'start', invoiceId: 'i' }, { t: 'opened', orderId: 'o' }, { t: 'dismissed' }]).s, 'cancelled');
  const f = run([{ t: 'start', invoiceId: 'i' }, { t: 'opened', orderId: 'o' }, { t: 'gatewayFailed', message: 'Card declined.' }]);
  assert.equal(f.s, 'failed');
  assert.match(checkoutMessage(f)!.text, /Card declined/);
  assert.equal(run([{ t: 'start', invoiceId: 'i' }, { t: 'opened', orderId: 'o' }, { t: 'success', paymentId: 'p' }, { t: 'verifyFailed', message: 'Signature mismatch' }]).s, 'failed');
  const e = run([{ t: 'start', invoiceId: 'i' }, { t: 'error', message: 'Cannot reach iamin365.' }]);
  assert.deepEqual(e, { s: 'error', invoiceId: 'i', message: 'Cannot reach iamin365.' });
  // From any final state you can start again; events out of order are ignored.
  assert.equal(run([{ t: 'start', invoiceId: 'j' }], e).s, 'starting');
  assert.equal(run([{ t: 'success', paymentId: 'x' }]).s, 'idle');
  assert.equal(run([{ t: 'start', invoiceId: 'i' }, { t: 'start', invoiceId: 'k' }]).s, 'starting');
  assert.equal(run([{ t: 'reset' }], run([{ t: 'start', invoiceId: 'i' }, { t: 'opened', orderId: 'o' }, { t: 'dismissed' }])).s, 'idle');
});

test('GSTIN: format, state code and check character', () => {
  assert.equal(gstinCheckChar('27AAPFU0939F1Z'), 'V');
  assert.equal(gstinProblem('27AAPFU0939F1ZV'), null);
  assert.equal(gstinProblem('29AAGCB7383J1Z4'), null);
  assert.match(gstinProblem('27AAPFU0939F1ZX')!, /check character/);
  assert.match(gstinProblem('27AAPFU0939F1Z')!, /15 characters/);
  assert.match(gstinProblem('27AAPFU0939F0ZV')!, /Not a GSTIN/, 'entity number 0 is not allowed');
  assert.match(gstinProblem('27AAPFU0939F1YV')!, /Not a GSTIN/, '14th character must be Z');
  assert.match(gstinProblem('99AAPFU0939F1ZV')!, /Unknown state code 99/);
});

const good = { ...EMPTY_PROFILE, billingName: 'Shree Ganesh Traders', billingEmail: 'accounts@example.in', address: '12 MG Road\nPune', postalCode: '411001', stateCode: '27', gstin: '27aapfu0939f1zv' };

test('billing details: a complete form passes; GSTIN optional and normalised', () => {
  assert.deepEqual(validateProfile(good), {});
  assert.deepEqual(validateProfile({ ...good, gstin: '' }), {});
  const body = profilePayload({ ...good, billingEmail: ' Accounts@Example.in ', gstin: ' 27aapfu0939f1zv ', phone: '98765 43210' });
  assert.equal(body.billingEmail, 'accounts@example.in');
  assert.equal(body.gstin, '27AAPFU0939F1ZV');
  assert.equal(body.phone, '9876543210');
  assert.equal(body.address, '12 MG Road\nPune');
  assert.equal(body.postalCode, '411001');
  assert.equal(profilePayload({ ...good, postalCode: ' ' }).postalCode, null);
  assert.equal(profilePayload({ ...good, gstin: '' }).gstin, null);
});

test('billing details: each problem is explained', () => {
  const e = validateProfile(EMPTY_PROFILE);
  assert.ok(e.billingName && e.billingEmail && e.address && e.stateCode);
  assert.equal(e.gstin, undefined);
  assert.match(validateProfile({ ...good, billingEmail: 'not-an-email' }).billingEmail!, /valid email/);
  assert.match(validateProfile({ ...good, postalCode: '01234' }).postalCode!, /6 digits/);
  assert.match(validateProfile({ ...good, phone: '12345' }).phone!, /10-digit/);
  assert.equal(validateProfile({ ...good, phone: '+91 98765 43210' }).phone, undefined);
  assert.match(validateProfile({ ...good, stateCode: '29' }).gstin!, /registered in Maharashtra, but the state chosen is Karnataka/);
  assert.match(validateProfile({ ...good, gstin: '27AAPFU0939F1ZX' }).gstin!, /check character/);
  assert.match(validateProfile({ ...good, stateCode: '98' }).stateCode!, /from the list/);
});
