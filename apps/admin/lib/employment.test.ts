import { test } from 'node:test';
import assert from 'node:assert/strict';
import { employmentBody, employmentFilterLabel, employmentLabel, employmentQs, ratePct } from './employment.ts';

test('no choice sends no filter; a type alone or an agency alone is sent as chosen', () => {
  assert.deepEqual(employmentQs('', ''), {});
  assert.deepEqual(employmentQs('CONTRACT', ''), { employmentType: 'CONTRACT' });
  assert.deepEqual(employmentQs('', ' Sunrise '), { agency: 'Sunrise' });
  assert.deepEqual(employmentQs('CONTRACT', 'Sunrise'), { employmentType: 'CONTRACT', agency: 'Sunrise' });
});

test('in-house staff are never filtered by agency, and unknown types are ignored', () => {
  assert.deepEqual(employmentQs('IN_HOUSE', 'Sunrise'), { employmentType: 'IN_HOUSE' });
  assert.deepEqual(employmentQs('bogus', ''), {});
});

test('saving: in-house drops the agency, a blank agency is none, spaces are tidied', () => {
  assert.deepEqual(employmentBody('IN_HOUSE', 'Sunrise'), { employmentType: 'IN_HOUSE', contractorAgency: null });
  assert.deepEqual(employmentBody('CONTRACT', '   '), { employmentType: 'CONTRACT', contractorAgency: null });
  assert.deepEqual(employmentBody('CONTRACT', '  Sunrise   Facility '), { employmentType: 'CONTRACT', contractorAgency: 'Sunrise Facility' });
  assert.deepEqual(employmentBody('', ''), { employmentType: 'IN_HOUSE', contractorAgency: null });
});

test('labels', () => {
  assert.equal(employmentLabel('CONTRACT'), 'Contract');
  assert.equal(employmentLabel('IN_HOUSE'), 'In-house');
  assert.equal(employmentLabel(null), 'In-house');
  assert.equal(employmentFilterLabel('', ''), '');
  assert.equal(employmentFilterLabel('IN_HOUSE', 'X'), 'In-house staff');
  assert.equal(employmentFilterLabel('CONTRACT', 'Sunrise'), 'Contract staff · Sunrise');
  assert.equal(employmentFilterLabel('', 'Sunrise'), 'Contract staff · Sunrise');
  assert.equal(ratePct(null), '—');
  assert.equal(ratePct(0.876), '88%');
});
