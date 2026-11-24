import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aadhaarToLast4, companyToForm, formToCompany, formToIdentity, identityToForm, missingLabel, statusFields } from './pay-identity.ts';

const blank = identityToForm(null);

test('valid values are tidied: spaces and dashes go, letters are upper-cased', () => {
  const r = formToIdentity({ ...blank, uan: '1001 2345 6789', pan: 'abcde 1234 f', bankIfsc: 'sbin0001234', esiNumber: '12-3456-7890', bankAccountNumber: '1234 5678 9012', paymentMode: 'BANK' });
  assert.deepEqual(r.errors, {});
  assert.equal(r.value!.uan, '100123456789');
  assert.equal(r.value!.pan, 'ABCDE1234F');
  assert.equal(r.value!.bankIfsc, 'SBIN0001234');
  assert.equal(r.value!.esiNumber, '1234567890');
  assert.equal(r.value!.bankAccountNumber, '123456789012');
});

test('each rule matches the API', () => {
  const r = formToIdentity({ ...blank, uan: '12345', esiNumber: '123456789012', pan: 'ABCD1234F', bankIfsc: 'SBIN1001234', bankAccountNumber: '12345', aadhaarLast4: '12a4' });
  assert.match(r.errors.uan!, /12 digits/);
  assert.match(r.errors.esiNumber!, /10 or 17/);
  assert.match(r.errors.pan!, /ABCDE1234F/);
  assert.match(r.errors.bankIfsc!, /11 characters/);
  assert.match(r.errors.bankAccountNumber!, /6 to 18/);
  assert.ok(r.errors.aadhaarLast4);
  assert.equal(r.value, null);
  assert.deepEqual(formToIdentity({ ...blank, esiNumber: '12345678901234567' }).errors, {});
  assert.deepEqual(formToIdentity({ ...blank, pfNumber: 'kn/blr/0012345/000/0000042' }).errors, {});
  assert.match(formToIdentity({ ...blank, pfNumber: 'KN.BLR#12' }).errors.pfNumber!, /letters, digits/);
});

test('a full Aadhaar never leaves the browser: only its last 4 digits are sent', () => {
  assert.deepEqual(aadhaarToLast4('1234 5678 9012'), { value: '9012', truncated: true });
  assert.deepEqual(aadhaarToLast4('9012'), { value: '9012', truncated: false });
  const r = formToIdentity({ ...blank, aadhaarLast4: '123456789012' });
  assert.equal(r.value!.aadhaarLast4, '9012');
  assert.ok(!JSON.stringify(r.value).includes('12345678'));
});

test('blank fields clear, an empty account number keeps the stored one, payment mode defaults to bank', () => {
  const r = formToIdentity(blank);
  assert.equal(r.value!.pan, null);
  assert.equal(r.value!.paymentMode, 'BANK');
  assert.ok(!('bankAccountNumber' in r.value!));
});

test('missing-details check: fields asked of the status endpoint follow the deductions in use', () => {
  assert.deepEqual(statusFields(), ['bankAccount', 'bankIfsc', 'pan']);
  assert.deepEqual(statusFields({ pf: true, esi: true }), ['bankAccount', 'bankIfsc', 'pan', 'uan', 'esiNumber']);
  assert.equal(missingLabel('bankIfsc'), 'IFSC');
  assert.equal(missingLabel('bankAccount'), 'bank account');
  assert.equal(missingLabel('somethingNew'), 'somethingNew');
});

test('company payslip details: formats as the API checks them', () => {
  const ok = formToCompany({ ...companyToForm(null), tan: 'muma12345b', companyPan: 'ABCDE1234F', esiEmployerCode: '12345678901234567', pfEstablishmentCode: 'MH/BAN/0012345/000', legalName: ' Acme   Pvt Ltd ' });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.value!.tan, 'MUMA12345B');
  assert.equal(ok.value!.pfEstablishmentCode, 'MHBAN0012345000');
  assert.equal(ok.value!.legalName, 'Acme Pvt Ltd');
  const bad = formToCompany({ ...companyToForm(null), tan: 'MUM12345B', esiEmployerCode: '1234', pfEstablishmentCode: 'MHBAN12' });
  assert.ok(bad.errors.tan && bad.errors.esiEmployerCode && bad.errors.pfEstablishmentCode);
  assert.equal(companyToForm(null).showBankOnPayslip, true);
});
