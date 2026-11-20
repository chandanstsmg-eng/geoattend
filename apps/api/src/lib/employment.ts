/**
 * In-house and contract staff (migration 033). Every employee is IN_HOUSE or CONTRACT; contract staff may name
 * their contractor or agency. Reports and lists take the same two optional filters:
 *   employmentType  IN_HOUSE | CONTRACT
 *   agency          one agency, compared without regard to case (an agency only ever belongs to contract staff,
 *                   so with employmentType=IN_HOUSE it matches nobody)
 */
import { z } from 'zod';
import { EMPLOYMENT_TYPES, type EmploymentType } from '@geoattend/shared';
import { one, type Queryable } from '../db/pool.js';
import { badRequest } from './errors.js';

export { EMPLOYMENT_TYPES, employmentTypeLabel, parseEmploymentType, type EmploymentType } from '@geoattend/shared';

export interface EmploymentFilter {
  employmentType?: EmploymentType | null;
  agency?: string | null;
}

/** Query parameters shared by the employee list and every report. */
export const employmentQuery = {
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  agency: z.string().trim().min(1).max(200).optional(),
};

/** The two values as query placeholders expect them (null = no filter). */
export const employmentParams = (f: EmploymentFilter = {}) => [f.employmentType ?? null, f.agency?.trim() || null] as const;

/** SQL: the profile row `ep` matches the filter held in `typeParam` / `agencyParam` (null = any). */
export const employmentMatch = (ep: string, typeParam: string, agencyParam: string) =>
  `(${typeParam}::text IS NULL OR ${ep}.employment_type = ${typeParam}::text) AND (${agencyParam}::text IS NULL OR lower(${ep}.contractor_agency) = lower(${agencyParam}::text))`;

/** SQL: the employee in `employeeExpr` matches the filter, for queries that do not join the profile. */
export const employmentFilter = (employeeExpr: string, typeParam: string, agencyParam: string) =>
  `((${typeParam}::text IS NULL AND ${agencyParam}::text IS NULL) OR EXISTS (SELECT 1 FROM employee_profiles ef WHERE ef.user_id = ${employeeExpr} AND ${employmentMatch('ef', typeParam, agencyParam)}))`;

/** The same test on a row already loaded (roster rows carry employment_type and contractor_agency). */
export const matchesEmployment = (r: { employment_type?: string | null; contractor_agency?: string | null }, f: EmploymentFilter = {}) =>
  (!f.employmentType || r.employment_type === f.employmentType) && (!f.agency || (r.contractor_agency ?? '').toLowerCase() === f.agency.trim().toLowerCase());

/** True when either filter is set. */
export const hasEmploymentFilter = (f: EmploymentFilter = {}) => !!(f.employmentType || f.agency?.trim());

/**
 * The type and agency to store, checked together. In-house staff never have an agency; an agency is optional for
 * contract staff. A spelling of an agency the company already uses (ignoring case) is stored as that spelling, so
 * one agency is never split in two in reports.
 */
export async function resolveEmployment(db: Queryable, orgId: string, type: EmploymentType, agency: string | null | undefined, exceptUserId: string | null = null) {
  const name = agency?.trim().replace(/\s+/g, ' ') || null;
  if (type === 'IN_HOUSE' && name) throw badRequest('AGENCY_FOR_IN_HOUSE', 'Only contract staff have an agency. Choose “Contract”, or leave the agency empty.');
  if (!name) return { employmentType: type, contractorAgency: null };
  const known = await one(
    `SELECT contractor_agency FROM employee_profiles WHERE org_id = $1 AND lower(contractor_agency) = lower($2) AND ($3::uuid IS NULL OR user_id <> $3) ORDER BY contractor_agency LIMIT 1`,
    [orgId, name, exceptUserId],
    db,
  );
  return { employmentType: type, contractorAgency: (known?.contractor_agency as string | undefined) ?? name };
}
