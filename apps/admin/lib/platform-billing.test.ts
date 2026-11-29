import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  termEnd,
  dueText,
  fmtINR,
  fmtINRCompact,
  fmtRateBp,
  groupIndian,
  gstEnabled,
  gstinChecksumOk,
  instalmentSplit,
  instalmentStatus,
  INSTALMENT_STATUS,
  invoiceNumberPreview,
  monthLabel,
  monthlyValuePaise,
  offsetLabel,
  offsetsText,
  paiseCell,
  paiseToInput,
  parseOffsets,
  percentToBp,
  rupeesToPaise,
  scheduleTotals,
  splitText,
  statusLabel,
  toCsv,
  validateDiscount,
  validateManualPayment,
  validatePlan,
  validateRefund,
  validateSeller,
  hasErrors,
  type PlanForm,
  type SellerForm,
} from './platform-billing.ts';

test('Indian digit grouping', () => {
  assert.equal(groupIndian('0'), '0');
  assert.equal(groupIndian('999'), '999');
  assert.equal(groupIndian('1000'), '1,000');
  assert.equal(groupIndian('100000'), '1,00,000');
  assert.equal(groupIndian('12345678'), '1,23,45,678');
  assert.equal(groupIndian('123456789012'), '1,23,45,67,89,012');
});

test('rupees from paise: whole rupees without decimals, paise always with two', () => {
  assert.equal(fmtINR(2_400_000), '₹24,000');
  assert.equal(fmtINR(14_741_290), '₹1,47,412.90');
  assert.equal(fmtINR(5), '₹0.05');
  assert.equal(fmtINR(0), '₹0');
  assert.equal(fmtINR(-50_000), '−₹500');
  assert.equal(fmtINR(2_400_000, { decimals: 'always' }), '₹24,000.00');
  assert.equal(fmtINR(14_741_290, { decimals: 'never' }), '₹1,47,413');
  assert.equal(fmtINR(null), '—');
  assert.equal(fmtINR(undefined), '—');
  assert.equal(fmtINR(Number.NaN), '—');
});

test('compact amounts for tiles use K, lakh and crore', () => {
  assert.equal(fmtINRCompact(95_000), '₹950');
  assert.equal(fmtINRCompact(1_250_000), '₹12.5K');
  assert.equal(fmtINRCompact(32_000_000), '₹3.2L');
  assert.equal(fmtINRCompact(10_500_000_000), '₹10.5Cr');
  assert.equal(fmtINRCompact(-32_000_000), '−₹3.2L');
});

test('typed rupees become paise; nonsense is refused', () => {
  assert.equal(rupeesToPaise('24000'), 2_400_000);
  assert.equal(rupeesToPaise('24,000'), 2_400_000);
  assert.equal(rupeesToPaise('₹ 1,47,412.9'), 14_741_290);
  assert.equal(rupeesToPaise('0.05'), 5);
  assert.equal(rupeesToPaise('1.234'), null);
  assert.equal(rupeesToPaise('-5'), null);
  assert.equal(rupeesToPaise(''), null);
  assert.equal(rupeesToPaise('abc'), null);
  assert.equal(paiseToInput(2_400_000), '24000');
  assert.equal(paiseToInput(247), '2.47');
  assert.equal(paiseToInput(null), '');
  // Round trip
  for (const p of [0, 1, 99, 100, 14_741_290]) assert.equal(rupeesToPaise(paiseToInput(p)), p);
});

test('GST rates in basis points', () => {
  assert.equal(fmtRateBp(1800), '18%');
  assert.equal(fmtRateBp(1250), '12.5%');
  assert.equal(fmtRateBp(0), '0%');
  assert.equal(percentToBp('18'), 1800);
  assert.equal(percentToBp('12.5%'), 1250);
  assert.equal(percentToBp('101'), null);
  assert.equal(percentToBp('x'), null);
});

test('status labels: known codes have a label and tone, unknown codes read as words', () => {
  assert.deepEqual(statusLabel(INSTALMENT_STATUS, 'PARTIALLY_PAID'), { label: 'Partly paid', tone: 'amber' });
  assert.equal(statusLabel(INSTALMENT_STATUS, 'OVERDUE').tone, 'red');
  assert.deepEqual(statusLabel(INSTALMENT_STATUS, 'ON_HOLD'), { label: 'On hold', tone: 'gray' });
  assert.equal(statusLabel(INSTALMENT_STATUS, null).label, '—');
});

test('an unpaid instalment past its due date shows Overdue even before the nightly job', () => {
  const i = (status: string, dueOn: string, paid = 0) => ({ status, dueOn, amountPaise: 200_000, paidPaise: paid });
  assert.equal(instalmentStatus(i('DUE', '2026-11-28'), '2026-11-29'), 'OVERDUE');
  assert.equal(instalmentStatus(i('DUE', '2026-11-29'), '2026-11-29'), 'DUE');
  assert.equal(instalmentStatus(i('SCHEDULED', '2026-12-29'), '2026-11-29'), 'SCHEDULED');
  assert.equal(instalmentStatus(i('DUE', '2026-12-29', 50_000), '2026-11-29'), 'PARTIALLY_PAID');
  assert.equal(instalmentStatus(i('DUE', '2026-10-01', 200_000), '2026-11-29'), 'PAID');
  assert.equal(instalmentStatus(i('WAIVED', '2026-10-01'), '2026-11-29'), 'WAIVED');
  assert.equal(instalmentStatus(i('PAID', '2026-10-01'), '2026-11-29'), 'PAID');
});

test('schedule month labels, due text and totals', () => {
  assert.equal(monthLabel('2026-11-05'), 'Nov 2026');
  assert.equal(monthLabel('2027-01-31'), 'Jan 2027');
  assert.equal(dueText('2026-11-29', '2026-11-29'), 'Due today');
  assert.equal(dueText('2026-12-02', '2026-11-29'), 'Due in 3 days');
  assert.equal(dueText('2026-11-28', '2026-11-29'), '1 day overdue');
  const rows = [
    { status: 'PAID', dueOn: '2026-10-01', amountPaise: 200_000, paidPaise: 200_000 },
    { status: 'DUE', dueOn: '2026-11-01', amountPaise: 200_000, paidPaise: 50_000 },
    { status: 'SCHEDULED', dueOn: '2026-12-01', amountPaise: 200_000, paidPaise: 0 },
    { status: 'WAIVED', dueOn: '2027-01-01', amountPaise: 200_000, paidPaise: 0 },
  ];
  assert.deepEqual(scheduleTotals(rows, '2026-11-29'), { totalPaise: 600_000, paidPaise: 250_000, pendingPaise: 350_000, overduePaise: 150_000 });
});

test('term end dates: the day before the same date, clamped at month ends', () => {
  assert.equal(termEnd('2026-12-01', 12), '2027-11-30');
  assert.equal(termEnd('2026-11-29', 1), '2026-12-28');
  assert.equal(termEnd('2027-01-31', 1), '2027-02-27');
  assert.equal(termEnd('2028-01-31', 1), '2028-02-28', 'leap year');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('annual ₹24,000 paid monthly is 12 × ₹2,000; remainders go on the last instalment', () => {
  assert.deepEqual(instalmentSplit(2_400_000, 12), Array(12).fill(200_000));
  assert.equal(splitText(2_400_000, 12), '12 × ₹2,000');
  assert.equal(splitText(2_400_000, 1), '₹24,000 once');
  const odd = instalmentSplit(1_000_000, 3);
  assert.equal(odd.reduce((a, b) => a + b, 0), 1_000_000);
  assert.deepEqual(odd, [333_333, 333_333, 333_334]);
  assert.equal(splitText(1_000_000, 3), '2 × ₹3,333.33 + ₹3,333.34');
  assert.equal(splitText(0, 0), 'No payment');
  assert.equal(monthlyValuePaise(2_400_000, 12), 200_000);
  assert.equal(monthlyValuePaise(100, 0), 0);
});

const plan = (o: Partial<PlanForm> = {}): PlanForm => ({
  code: 'STANDARD_ANNUAL',
  name: 'Standard annual',
  billingType: 'ANNUAL_MONTHLY_INSTALMENTS',
  termMonths: '12',
  price: '24000',
  instalments: '12',
  editionCode: 'STANDARD',
  employeeLimit: '50',
  supervisorLimit: '',
  gstRate: '18',
  sacCode: '',
  graceDays: '7',
  autoRenew: true,
  isActive: true,
  description: '',
  ...o,
});

test('plan form: a complete plan passes; each bad field is named', () => {
  assert.equal(hasErrors(validatePlan(plan())), false);
  assert.ok(validatePlan(plan({ code: 'bad code' })).code);
  assert.ok(validatePlan(plan({ name: '' })).name);
  assert.ok(validatePlan(plan({ price: '12.345' })).price);
  assert.ok(validatePlan(plan({ price: '0' })).price, 'a paid plan cannot be free');
  assert.equal(validatePlan(plan({ billingType: 'TRIAL', price: '0', instalments: '0' })).price, undefined);
  assert.ok(validatePlan(plan({ instalments: '13' })).instalments, 'not more instalments than months');
  assert.ok(validatePlan(plan({ instalments: '0' })).instalments);
  assert.ok(validatePlan(plan({ termMonths: '0' })).termMonths);
  assert.ok(validatePlan(plan({ editionCode: '' })).editionCode);
  assert.ok(validatePlan(plan({ employeeLimit: '-1' })).employeeLimit);
  assert.ok(validatePlan(plan({ gstRate: '' })).gstRate);
  assert.equal(validatePlan(plan({ gstRate: '0' })).gstRate, undefined);
  assert.ok(validatePlan(plan({ sacCode: '99A' })).sacCode);
  assert.equal(validatePlan(plan({ sacCode: '998314' })).sacCode, undefined);
  assert.ok(validatePlan(plan({ graceDays: '91' })).graceDays);
});

test('discount needs an amount within the value and a reason', () => {
  assert.equal(hasErrors(validateDiscount({ amount: '2000', reason: 'Launch offer' }, 2_400_000)), false);
  assert.ok(validateDiscount({ amount: '30000', reason: 'Launch offer' }, 2_400_000).amount);
  assert.ok(validateDiscount({ amount: '2000', reason: 'x' }, 2_400_000).reason);
  assert.ok(validateDiscount({ amount: 'ten', reason: 'Launch offer' }, 2_400_000).amount);
});

test('manual bank transfer: invoice, amount up to outstanding, UTR, date not in the future', () => {
  const ok = { invoiceId: 'inv1', amount: '2000', reference: 'UTR123456', paidOn: '2026-11-28', note: '' };
  assert.equal(hasErrors(validateManualPayment(ok, 200_000, '2026-11-29')), false);
  assert.ok(validateManualPayment({ ...ok, invoiceId: '' }, 200_000, '2026-11-29').invoiceId);
  assert.ok(validateManualPayment({ ...ok, amount: '2000.01' }, 200_000, '2026-11-29').amount);
  assert.ok(validateManualPayment({ ...ok, amount: '0' }, 200_000, '2026-11-29').amount);
  assert.ok(validateManualPayment({ ...ok, reference: '' }, 200_000, '2026-11-29').reference);
  assert.ok(validateManualPayment({ ...ok, paidOn: '2026-11-30' }, 200_000, '2026-11-29').paidOn);
  assert.equal(validateManualPayment({ ...ok, amount: '999999' }, null, '2026-11-29').amount, undefined, 'unknown outstanding: not capped here');
});

test('refund: at most the refundable amount, with a reason', () => {
  assert.equal(hasErrors(validateRefund({ amount: '500', reason: 'Duplicate payment' }, 200_000)), false);
  assert.ok(validateRefund({ amount: '2500', reason: 'Duplicate payment' }, 200_000).amount);
  assert.ok(validateRefund({ amount: '500', reason: '' }, 200_000).reason);
});

test('reminder offsets: parsed, de-duplicated, sorted, bounded', () => {
  assert.deepEqual(parseOffsets('-7, -3, -1, 0, +1, +3, +7').offsets, [-7, -3, -1, 0, 1, 3, 7]);
  assert.deepEqual(parseOffsets('3 -1 3 0').offsets, [-1, 0, 3]);
  assert.deepEqual(parseOffsets('−7').offsets, [-7], 'a typographic minus is accepted');
  assert.ok(parseOffsets('').error);
  assert.ok(parseOffsets('1.5').error);
  assert.ok(parseOffsets('a').error);
  assert.ok(parseOffsets('-91').error);
  assert.ok(parseOffsets(Array.from({ length: 16 }, (_, i) => String(i)).join(',')).error);
  assert.equal(offsetsText([-7, 0, 3]), '-7, 0, +3');
  assert.equal(offsetLabel(-1), '1 day before');
  assert.equal(offsetLabel(0), 'On the due date');
  assert.equal(offsetLabel(7), '7 days after');
});

test('GSTIN check character', () => {
  assert.equal(gstinChecksumOk('27AAPFU0939F1ZV'), true);
  assert.equal(gstinChecksumOk('27AAPFU0939F1ZW'), false);
  assert.equal(gstinChecksumOk('27AAPFU0939F1Z'), false);
});

const seller = (o: Partial<SellerForm> = {}): SellerForm => ({ legalName: '', tradeName: '', address: '', stateCode: '', gstin: '', pan: '', email: '', phone: '', paymentInstructions: '', invoicePrefix: '', ...o });

test('seller profile: empty is allowed (no GST on invoices); a GSTIN needs name, address, matching state and PAN', () => {
  assert.equal(hasErrors(validateSeller(seller())), false);
  assert.equal(gstEnabled(seller()), false);
  assert.equal(gstEnabled({ gstin: '  ' }), false);
  const full = seller({ legalName: 'Example Pvt Ltd', address: 'Pune', stateCode: '27', gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F' });
  assert.equal(hasErrors(validateSeller(full)), false);
  assert.equal(gstEnabled(full), true);
  const noName = validateSeller({ ...full, legalName: '', address: '' });
  assert.ok(noName.legalName && noName.address);
  assert.match(validateSeller({ ...full, stateCode: '29' }).gstin ?? '', /state 27/);
  assert.ok(validateSeller({ ...full, pan: 'AAPFU0939G' }).gstin);
  assert.ok(validateSeller({ ...full, gstin: '27AAPFU0939F1ZW' }).gstin);
  assert.ok(validateSeller(seller({ pan: 'ABC' })).pan);
  assert.ok(validateSeller(seller({ stateCode: '45' })).stateCode);
  assert.ok(validateSeller(seller({ email: 'x' })).email);
  assert.ok(validateSeller(seller({ invoicePrefix: 'TOO-LONG-PREFIX' })).invoicePrefix);
});

test('invoice number preview follows the Indian financial year', () => {
  assert.equal(invoiceNumberPreview('TS', '2026-11-29'), 'TS/2026-27/0001');
  assert.equal(invoiceNumberPreview('TS/', '2027-03-31', 42), 'TS/2026-27/0042');
  assert.equal(invoiceNumberPreview('', '2027-04-01'), '2027-28/0001');
});

test('CSV: quoted when needed, formulas neutralised, paise as plain numbers', () => {
  assert.equal(toCsv(['a', 'b'], [['x,y', 'say "hi"']]), 'a,b\r\n"x,y","say ""hi"""\r\n');
  assert.equal(toCsv(['a'], [['=HYPERLINK(1)']]), "a\r\n'=HYPERLINK(1)\r\n");
  assert.equal(toCsv(['a'], [[null]]), 'a\r\n\r\n');
  assert.equal(paiseCell(14_741_290), '147412.90');
  assert.equal(paiseCell(null), '');
});
