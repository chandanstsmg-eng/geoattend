import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskTail, payDetailRows } from './pay-identity.ts';

test('numbers are shown by their last 4 only', () => {
  assert.equal(maskTail('100123456789'), '•••• 6789');
  assert.equal(maskTail('ABCDE1234F'), '•••• 234F');
  assert.equal(maskTail(null), 'Not added');
  assert.equal(maskTail('  '), 'Not added');
});

test('bank row only for bank payments; nothing shown in full', () => {
  const p = { pfNumber: 'MH/BAN/1/2', uan: '100123456789', esiNumber: null, pan: 'ABCDE1234F', aadhaarLast4: '9012', paymentMode: 'BANK' as const, bankName: 'SBI', bankAccountLast4: '4321' };
  const rows = payDetailRows(p);
  assert.deepEqual(rows.find((r) => r.label === 'Bank account'), { label: 'Bank account', value: 'SBI •••• 4321' });
  assert.ok(!JSON.stringify(rows).includes('100123456789') && !JSON.stringify(rows).includes('ABCDE1234F'));
  assert.ok(!payDetailRows({ ...p, paymentMode: 'CASH' }).some((r) => r.label === 'Bank account'));
});
