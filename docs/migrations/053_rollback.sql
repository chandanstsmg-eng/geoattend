-- Rollback of 053_email_delivery. Deletes the e-mail outbox and delivery history, queued invoice PDFs and the list of
-- suppressed addresses (hard bounces, complaints). Mail still queued is lost: let the sender finish first.
BEGIN;
DROP TABLE IF EXISTS email_attachments;
DROP TABLE IF EXISTS email_suppressions;
DROP TABLE IF EXISTS email_messages;
DELETE FROM schema_migrations WHERE version = '053_email_delivery';
COMMIT;
