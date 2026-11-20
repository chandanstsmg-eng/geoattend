/** In-house and contract staff: the values stored, how people write them, and how they are shown. */
export const EMPLOYMENT_TYPES = ['IN_HOUSE', 'CONTRACT'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = { IN_HOUSE: 'In-house', CONTRACT: 'Contract' };

/** Label of a stored value; anything unknown reads as in-house, the default. */
export const employmentTypeLabel = (t: string | null | undefined) => (t === 'CONTRACT' ? EMPLOYMENT_TYPE_LABELS.CONTRACT : EMPLOYMENT_TYPE_LABELS.IN_HOUSE);

const ALIASES: Record<string, EmploymentType> = {
  inhouse: 'IN_HOUSE',
  internal: 'IN_HOUSE',
  contract: 'CONTRACT',
  contractor: 'CONTRACT',
  contractual: 'CONTRACT',
  outsourced: 'CONTRACT',
};

/**
 * How a person wrote the type (a spreadsheet cell, say) as a stored value: "In-house", "in house", "IN_HOUSE",
 * "Contract", "Contractor"… in any case. Blank: null (the caller decides the default). Anything else: undefined.
 */
export function parseEmploymentType(v: string | null | undefined): EmploymentType | null | undefined {
  const key = (v ?? '').toLowerCase().replace(/[\s_\-.]+/g, '');
  if (!key) return null;
  return ALIASES[key];
}
