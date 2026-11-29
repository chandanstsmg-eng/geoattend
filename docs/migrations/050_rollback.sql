-- Rollback of 050_otp_and_account_security. Removes one-time codes, pending e-mail/mobile changes, account deletion
-- requests, the verified e-mail/mobile columns and the sign-in browser column. LOSES: open codes (people ask again),
-- verified mobiles (reset by SMS stops working until re-verified), and the deletion-request history — export
-- account_deletion_requests first if any exist. Deploy code from before 050 afterwards: this release needs it.
BEGIN;
DROP TABLE IF EXISTS account_deletion_requests;
DROP TABLE IF EXISTS account_contact_changes;
DROP TABLE IF EXISTS otp_challenges;
DROP INDEX IF EXISTS users_phone_uq;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_phone_verified_check;
ALTER TABLE users DROP COLUMN IF EXISTS phone_verified_at, DROP COLUMN IF EXISTS phone, DROP COLUMN IF EXISTS email_verified_at;
ALTER TABLE refresh_tokens DROP COLUMN IF EXISTS user_agent;
-- The company setting is ordinary settings data; older code ignores the key, so it may stay.
DELETE FROM schema_migrations WHERE version = '050_otp_and_account_security';
COMMIT;
