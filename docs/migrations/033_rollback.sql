-- Rollback of 033_employment_type. The employees themselves stay; only whether each is in-house or contract staff,
-- and the agency of contract staff, are lost, so reports can no longer be split by them.
-- Take a backup first. The code from this release reads and writes these columns, so deploy the earlier code too.
BEGIN;
DROP INDEX IF EXISTS employee_profiles_employment_type_idx;
ALTER TABLE employee_profiles
  DROP CONSTRAINT IF EXISTS employee_profiles_contractor_agency_check,
  DROP CONSTRAINT IF EXISTS employee_profiles_employment_type_check,
  DROP COLUMN IF EXISTS contractor_agency,
  DROP COLUMN IF EXISTS employment_type;
DELETE FROM schema_migrations WHERE version = '033_employment_type';
COMMIT;
