-- Rollback of 043_admin_sites_in_company. No data changes: only the database's check that an administrator's sites
-- belong to their company goes (the API's check remains). Any code runs with or without it.
BEGIN;
DROP TRIGGER IF EXISTS admin_sites_in_company ON administrator_profiles;
DROP FUNCTION IF EXISTS admin_sites_in_company();
DELETE FROM schema_migrations WHERE version = '043_admin_sites_in_company';
COMMIT;
