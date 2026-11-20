-- Rollback of 035_platform_sessions_and_two_factor. Company data is not touched.
-- Lost: platform administrators' second factors and recovery codes (they sign in with their password alone again),
-- login steps in progress, and the "require a second factor" platform setting. Two console tabs refreshing at the
-- same instant can again end a platform sign-in.
-- Take a backup first. The code from this release reads these tables and columns, so deploy the earlier code too.
BEGIN;
DELETE FROM platform_settings WHERE key = 'security';
DROP TABLE IF EXISTS platform_login_challenges;
DROP TABLE IF EXISTS platform_admin_recovery_codes;
ALTER TABLE platform_admins
  DROP CONSTRAINT IF EXISTS platform_admins_totp_enabled,
  DROP COLUMN IF EXISTS totp_last_step,
  DROP COLUMN IF EXISTS totp_pending_at,
  DROP COLUMN IF EXISTS totp_pending_box,
  DROP COLUMN IF EXISTS totp_enabled_at,
  DROP COLUMN IF EXISTS totp_secret_box;
DROP INDEX IF EXISTS platform_sessions_replaced_by_idx;
ALTER TABLE platform_sessions DROP COLUMN IF EXISTS successor_box, DROP COLUMN IF EXISTS rotation_key_hash;
DELETE FROM schema_migrations WHERE version = '035_platform_sessions_and_two_factor';
COMMIT;
