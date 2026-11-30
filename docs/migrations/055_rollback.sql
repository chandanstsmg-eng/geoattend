-- Rollback of 055_platform_admin_prefs. Removes the platform console's per-administrator dashboard layout and
-- notification read marks (nothing else refers to them), and the activity index on audit_logs. No company data changes.
BEGIN;
DROP INDEX IF EXISTS audit_logs_platform_activity_idx;
DROP TABLE IF EXISTS platform_admin_prefs;
DELETE FROM schema_migrations WHERE version = '055_platform_admin_prefs';
COMMIT;
