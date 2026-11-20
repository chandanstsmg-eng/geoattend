/**
 * In-house and contract staff on the dashboard: the filter values sent with lists, reports and exports, the
 * fields sent when an employee is saved, and how a choice reads in headings. Pure, so lib/employment.test.ts
 * can check it. The API stores IN_HOUSE | CONTRACT; contract staff may name their contractor or agency.
 */
export type EmploymentType = 'IN_HOUSE' | 'CONTRACT';

export const EMPLOYMENT_OPTIONS: Array<{ value: EmploymentType; label: string }> = [
  { value: 'IN_HOUSE', label: 'In-house' },
  { value: 'CONTRACT', label: 'Contract' },
];

/** Label of a stored value; anything else reads as in-house, the API's default. */
export const employmentLabel = (t: string | null | undefined) => (t === 'CONTRACT' ? 'Contract' : 'In-house');

/**
 * The two query parameters for a filter choice ('' = any). An agency belongs to contract staff only, so it is
 * dropped when in-house staff are asked for (the API would otherwise match nobody).
 */
export function employmentQs(employmentType: string, agency: string): { employmentType?: EmploymentType; agency?: string } {
  const type = employmentType === 'IN_HOUSE' || employmentType === 'CONTRACT' ? employmentType : undefined;
  const a = type === 'IN_HOUSE' ? '' : agency.trim();
  return { ...(type ? { employmentType: type } : {}), ...(a ? { agency: a } : {}) };
}

/** The fields saved with an employee: in-house staff never keep an agency; a blank agency is none. */
export function employmentBody(employmentType: string, agency: string): { employmentType: EmploymentType; contractorAgency: string | null } {
  const type: EmploymentType = employmentType === 'CONTRACT' ? 'CONTRACT' : 'IN_HOUSE';
  return { employmentType: type, contractorAgency: type === 'CONTRACT' ? agency.trim().replace(/\s+/g, ' ') || null : null };
}

/** How a filter choice reads in a heading ('' when nothing is chosen). */
export function employmentFilterLabel(employmentType: string, agency: string) {
  const { employmentType: t, agency: a } = employmentQs(employmentType, agency);
  if (!t && !a) return '';
  return [t ? `${employmentLabel(t)} staff` : 'Contract staff', a].filter(Boolean).join(' · ');
}

/** Attendance rate (0–1, or null) as a whole percentage for display. */
export const ratePct = (r: number | null | undefined) => (r == null ? '—' : `${Math.round(r * 100)}%`);
