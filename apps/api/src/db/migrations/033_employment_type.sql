-- Every employee is in-house or contract staff, and contract staff can name their contractor or agency, so reports
-- can be split by type and contract staff grouped by agency. Rollback: docs/migrations/033_rollback.sql.
-- Additive: existing rows become IN_HOUSE with no agency (the default), which is what they were treated as before.
-- A NOT NULL column with a constant default is added without rewriting the table (PostgreSQL 11+).
--   employment_type    IN_HOUSE | CONTRACT
--   contractor_agency  the contractor / agency of a CONTRACT employee. Optional for contract staff (it may not be
--                      known when the person is added), always empty for in-house staff, and stored trimmed and
--                      non-empty when given, so "Prime Manpower" and " Prime Manpower " are one agency in reports.
-- Row-level security on employee_profiles (025_company_isolation) is unchanged: the policy covers new columns too.
ALTER TABLE employee_profiles
  ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'IN_HOUSE',
  ADD COLUMN contractor_agency TEXT,
  ADD CONSTRAINT employee_profiles_employment_type_check CHECK (employment_type IN ('IN_HOUSE', 'CONTRACT')),
  ADD CONSTRAINT employee_profiles_contractor_agency_check CHECK (
    contractor_agency IS NULL
    OR (employment_type = 'CONTRACT' AND contractor_agency = btrim(contractor_agency) AND contractor_agency <> '' AND length(contractor_agency) <= 200)
  );
CREATE INDEX employee_profiles_employment_type_idx ON employee_profiles (org_id, employment_type);
