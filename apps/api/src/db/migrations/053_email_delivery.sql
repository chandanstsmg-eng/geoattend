-- E-mail outbox and delivery history (docs/billing/DESIGN.md › Email; lib/email). Rollback: docs/migrations/053_rollback.sql.
-- Additive only: three new tables, nothing existing changes.
--
-- Where the rows live. A message belongs to a company (org_id) or to nobody (org_id NULL: a platform mail, or a
-- sign-up before the company exists). Like notifications, the table is company data under row-level security:
--   * the restricted company login may INSERT its own company's messages (billing code queues a mail inside the
--     same transaction that issues the invoice, on that login) and SELECT them; it can never UPDATE or DELETE,
--     never see another company's rows and never see company-less rows;
--   * the sender job, the bounce webhook and the platform e-mail log run on the owner login (they are platform
--     infrastructure across companies, like job bookkeeping in docs/COMPANY-ISOLATION.md) and are the only
--     writers of status. Companies see their history only through filtered API routes.
--
-- Secrets are never stored. A message with contains_secret (templates otp, password_reset, email_change_verify)
-- keeps metadata only: no rendered body, no template data. The subject of those templates never holds the code.
CREATE TABLE email_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID REFERENCES organizations(id) ON DELETE SET NULL,
  template            TEXT NOT NULL CHECK (template IN (
                        'welcome', 'otp', 'password_reset', 'password_changed',
                        'subscription_activated', 'subscription_renewed', 'invoice_generated', 'payment_reminder',
                        'payment_successful', 'payment_failed', 'payment_overdue', 'subscription_expiring',
                        'subscription_suspended', 'subscription_reactivated', 'refund_processed',
                        'email_change_verify', 'account_security_notice')),
  category            TEXT NOT NULL CHECK (category IN ('auth', 'billing', 'system')),
  to_address          TEXT NOT NULL CHECK (length(to_address) BETWEEN 3 AND 320),
  from_address        TEXT NOT NULL,
  reply_to            TEXT,
  subject             TEXT NOT NULL CHECK (length(subject) <= 400),
  dedupe_key          TEXT UNIQUE CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 300),
  status              TEXT NOT NULL DEFAULT 'QUEUED'
                        CHECK (status IN ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED')),
  attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts        INTEGER NOT NULL DEFAULT 6 CHECK (max_attempts BETWEEN 1 AND 20),
  -- QUEUED: when the next attempt is due. SENDING: until when the claim is held (a worker that dies leaves it).
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error          TEXT CHECK (last_error IS NULL OR length(last_error) <= 500),
  provider            TEXT,
  provider_message_id TEXT,
  sent_at             TIMESTAMPTZ,
  bounced_at          TIMESTAMPTZ,
  bounce_type         TEXT,
  contains_secret     BOOLEAN NOT NULL DEFAULT false,
  body_html           TEXT,
  body_text           TEXT,
  -- [{ filename, contentType, sizeBytes, sha256 }]: metadata only; the bytes are in email_attachments.
  attachments         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array'),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT email_messages_secret_not_stored CHECK (NOT contains_secret OR (body_html IS NULL AND body_text IS NULL)),
  CONSTRAINT email_messages_secret_templates CHECK (template NOT IN ('otp', 'password_reset', 'email_change_verify') OR contains_secret)
);
CREATE INDEX email_messages_due_idx ON email_messages (next_attempt_at) WHERE status IN ('QUEUED', 'SENDING');
CREATE INDEX email_messages_org_idx ON email_messages (org_id, created_at DESC);
CREATE INDEX email_messages_created_idx ON email_messages (created_at DESC);
CREATE INDEX email_messages_provider_id_idx ON email_messages (provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX email_messages_to_idx ON email_messages (lower(to_address), created_at DESC);

GRANT SELECT, INSERT ON email_messages TO geoattend_tenant;
ALTER TABLE email_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON email_messages TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org());

-- Attachment bytes (invoice and receipt PDFs) kept so a retry sends exactly what was queued. The bytes are removed
-- (content NULL, purged_at set) once the message is finished and older than EMAIL_ATTACHMENT_RETENTION_DAYS; the
-- invoice itself stays in billing and can always be downloaded or regenerated there.
CREATE TABLE email_attachments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id   UUID NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  position     SMALLINT NOT NULL CHECK (position >= 0),
  filename     TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  content_type TEXT NOT NULL CHECK (length(content_type) BETWEEN 3 AND 100),
  size_bytes   INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10485760),
  sha256       TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content      BYTEA,
  purged_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, position),
  CONSTRAINT email_attachments_purged CHECK ((content IS NULL) = (purged_at IS NOT NULL))
);
ALTER TABLE email_attachments ALTER COLUMN content SET STORAGE EXTERNAL; -- PDFs are compressed already

GRANT SELECT, INSERT ON email_attachments TO geoattend_tenant;
ALTER TABLE email_attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON email_attachments TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM email_messages m WHERE m.id = email_attachments.message_id))
  WITH CHECK (EXISTS (SELECT 1 FROM email_messages m WHERE m.id = email_attachments.message_id));

-- Addresses never mailed again: hard bounces and spam complaints (from the provider's webhook) and manual entries.
-- Platform data. Row-level security with a policy that admits no row: a company login sees none of it (whose
-- addresses bounced is not a company's business), and a mail to a suppressed address is checked on the owner login.
CREATE TABLE email_suppressions (
  address    TEXT PRIMARY KEY CHECK (address = lower(address) AND length(address) BETWEEN 3 AND 320),
  reason     TEXT NOT NULL CHECK (reason IN ('HARD_BOUNCE', 'SPAM_COMPLAINT', 'PROVIDER_INACTIVE', 'MANUAL')),
  source     TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 60),
  details    TEXT CHECK (details IS NULL OR length(details) <= 500),
  message_id UUID REFERENCES email_messages(id) ON DELETE SET NULL,
  created_by UUID REFERENCES platform_admins(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON email_suppressions TO geoattend_tenant;
ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_company_access ON email_suppressions TO geoattend_tenant USING (false);
