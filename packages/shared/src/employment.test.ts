import { describe, expect, it } from 'vitest';
import { employmentTypeLabel, parseEmploymentType } from './employment';

describe('parseEmploymentType', () => {
  it('reads the usual ways of writing in-house and contract, in any case', () => {
    for (const v of ['In-house', 'in house', 'INHOUSE', 'IN_HOUSE', ' In-House ', 'Internal']) expect(parseEmploymentType(v), v).toBe('IN_HOUSE');
    for (const v of ['Contract', 'CONTRACT', 'contractor', 'Contractual', 'Outsourced']) expect(parseEmploymentType(v), v).toBe('CONTRACT');
  });
  it('blank is null (the default applies) and anything else is not guessed', () => {
    expect(parseEmploymentType('')).toBeNull();
    expect(parseEmploymentType('  ')).toBeNull();
    expect(parseEmploymentType(undefined)).toBeNull();
    expect(parseEmploymentType('Part time')).toBeUndefined();
  });
  it('labels', () => {
    expect(employmentTypeLabel('CONTRACT')).toBe('Contract');
    expect(employmentTypeLabel('IN_HOUSE')).toBe('In-house');
    expect(employmentTypeLabel(null)).toBe('In-house');
  });
});
