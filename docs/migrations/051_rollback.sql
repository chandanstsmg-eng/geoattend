-- Rollback of 051_billing_core. DESTROYS billing data (plans, subscriptions, schedules, invoices, credit notes,
-- receipts, the billing ledger, billing contacts, reminder log). Export invoices first: issued tax invoices must be kept
-- for the statutory period (CGST Act s.36: 72 months from the annual return due date) — keep the export.
-- Companies keep their edition, limits, modules and subscription dates (migration 032 columns are left as they are).
BEGIN;
DROP TRIGGER IF EXISTS organizations_billing_fields ON organizations;
DROP FUNCTION IF EXISTS organizations_billing_fields_guard();
ALTER TABLE organizations
  DROP COLUMN IF EXISTS billing_due_paise,
  DROP COLUMN IF EXISTS billing_next_due_on,
  DROP COLUMN IF EXISTS billing_past_due_since,
  DROP COLUMN IF EXISTS billing_read_only;
DROP TABLE IF EXISTS billing_reminders;
DROP TABLE IF EXISTS billing_ledger_entries;
DROP TABLE IF EXISTS payment_receipts;
ALTER TABLE IF EXISTS invoices DROP CONSTRAINT IF EXISTS invoices_instalment_fk;
DROP TABLE IF EXISTS subscription_instalments;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS company_billing_profiles;
DROP TABLE IF EXISTS invoice_sequences;
DROP TABLE IF EXISTS billing_plans;
DROP FUNCTION IF EXISTS invoices_issued_immutable();
DROP FUNCTION IF EXISTS billing_append_only();
DELETE FROM platform_settings WHERE key IN ('billing', 'billing_reminders', 'billing_invoicing');
DELETE FROM schema_migrations WHERE version = '051_billing_core';
COMMIT;
