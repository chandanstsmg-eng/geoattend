-- Rollback of 052_payments. Take a backup first, and deploy the earlier code too (this release's code reads the new
-- tables).
-- Lost: every gateway order and payment link, the record of each payment and refund (gateway ids, method, masked
-- instrument, errors), bank transfers recorded by platform administrators, and the webhook log. The invoices, receipts
-- and credit notes the billing ledger wrote (migration 051) stay, with their paid amounts.
BEGIN;
DROP TABLE IF EXISTS webhook_events;
DROP TABLE IF EXISTS manual_payments;
DROP TABLE IF EXISTS refunds;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS payment_orders;

DELETE FROM schema_migrations WHERE version = '052_payments';
COMMIT;
