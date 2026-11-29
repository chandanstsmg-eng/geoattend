-- Rollback of 054_manual_payment_reference_platform_unique. Puts back 052's per-company rule (the same reference may
-- again be recorded for two different companies). No data changes.
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS manual_payments_reference_uniq ON manual_payments (org_id, upper(reference));
DROP INDEX IF EXISTS manual_payments_reference_platform_uniq;
DELETE FROM schema_migrations WHERE version = '054_manual_payment_reference_platform_unique';
COMMIT;
