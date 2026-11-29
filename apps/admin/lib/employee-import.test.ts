import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, IMPORT_TEMPLATE, importColumn, parseCsv, parseImportMode, parseImportType, toImportRows } from './employee-import.ts';

test('CSV: quotes, doubled quotes, tabs and CRLF', () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi"""\r\nd\te,f\n\n'), [['a', 'b, c', 'say "hi"'], ['d', 'e', 'f']]);
});

test('type values in any case and common spellings', () => {
  for (const v of ['In-house', 'in house', 'INHOUSE', 'Inhouse', 'IN_HOUSE', 'internal', 'Permanent']) assert.equal(parseImportType(v), 'IN_HOUSE', v);
  for (const v of ['Contract', 'CONTRACT', 'contractor', 'Contractual', 'outsourced']) assert.equal(parseImportType(v), 'CONTRACT', v);
  assert.equal(parseImportType(''), null);
  assert.equal(parseImportType('  '), null);
  assert.equal(parseImportType('temporary'), undefined);
});

test('header aliases for the two new columns', () => {
  for (const h of ['Employment type', 'TYPE', 'Type*', 'employee type', 'Staff Type']) assert.equal(importColumn(h), 'employmentTypeText', h);
  for (const h of ['Agency', 'Contractor', 'contractor agency', 'Vendor']) assert.equal(importColumn(h), 'contractorAgency', h);
  assert.equal(importColumn('Full name'), 'fullName');
  assert.equal(importColumn('Something else'), undefined);
});

test('the template imports cleanly as one in-house and one contract employee', () => {
  const { rows, missing, problems } = toImportRows(IMPORT_TEMPLATE);
  assert.deepEqual(missing, []);
  assert.deepEqual(problems, []);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.employmentType, 'IN_HOUSE');
  assert.equal(rows[0]!.contractorAgency, undefined);
  assert.deepEqual([rows[1]!.employmentType, rows[1]!.contractorAgency], ['CONTRACT', 'Sunrise Facility Services']);
});

test('without the type column everyone is in-house; an agency alone means contract', () => {
  const r = toImportRows('Name,Email,Code,Agency\nA,a@x.com,1,\nB,b@x.com,2,  Acme  Ltd ');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.rows.map((x) => [x.employmentType, x.contractorAgency]), [['IN_HOUSE', undefined], ['CONTRACT', 'Acme Ltd']]);
});

test('an unknown type, or an agency for in-house staff, is reported by row', () => {
  const r = toImportRows('Name,Email,Code,Type,Agency\nA,a@x.com,1,temp,\nB,b@x.com,2,In-house,Acme\nC,c@x.com,3,contractor,');
  assert.deepEqual(r.problems.map((p) => p.row), [1, 2]);
  assert.match(r.problems[0]!.message, /temp/);
  assert.match(r.problems[1]!.message, /no agency/);
  assert.equal(r.rows[2]!.employmentType, 'CONTRACT');
});

test('missing required columns are named', () => {
  assert.deepEqual(toImportRows('Name,Type\nA,Contract').missing, ['Email', 'Employee ID']);
});

test('optional pay columns are read and tidied; a full Aadhaar is cut to its last 4', () => {
  const r = toImportRows('Name,Email,Code,PAN,UAN,ESI number,IFSC,Account number,Aadhaar,Payment mode,Bank name\nA,a@x.com,1, abcde1234f ,1001 2345 6789,12-3456-7890,sbin0001234,1234 5678 9012,1234 5678 9012,NEFT,  State   Bank ');
  assert.deepEqual(r.problems, []);
  const row = r.rows[0]!;
  assert.equal(row.pan, 'ABCDE1234F');
  assert.equal(row.uan, '100123456789');
  assert.equal(row.esiNumber, '1234567890');
  assert.equal(row.bankIfsc, 'SBIN0001234');
  assert.equal(row.bankAccountNumber, '123456789012');
  assert.equal(row.aadhaar, '9012');
  assert.equal(row.paymentMode, 'BANK');
  assert.equal(row.bankName, 'State Bank');
});

test('payment modes, and blank pay columns are not sent', () => {
  assert.equal(parseImportMode('Cash'), 'CASH');
  assert.equal(parseImportMode('cheque'), 'CHEQUE');
  assert.equal(parseImportMode(''), null);
  assert.equal(parseImportMode('crypto'), undefined);
  const r = toImportRows(IMPORT_TEMPLATE);
  assert.ok(!('pan' in r.rows[0]!) && !('paymentMode' in r.rows[0]!));
  assert.equal(toImportRows('Name,Email,Code,Payment mode\nA,a@x.com,1,crypto').problems.length, 1);
});


test('the results file never hands a spreadsheet a formula', () => {
  assert.equal(csvCell('Asha Rao'), 'Asha Rao');
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  for (const v of ['+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1']) assert.ok(csvCell(v).startsWith(`"'`), JSON.stringify(v));
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell(null), '');
});
