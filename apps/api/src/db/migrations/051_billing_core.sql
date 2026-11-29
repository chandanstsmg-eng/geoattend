-- Billing core (docs/billing/DESIGN.md): plans, subscriptions with their instalment schedule, GST invoices and credit
-- notes with gap-free numbers, payment receipts, the billing ledger, the company's billing contact and the reminder log.
-- Rollback: docs/migrations/051_rollback.sql.
--
-- Additive only. No price is seeded: plans are configured by the platform. A company without a subscription keeps
-- working exactly as before on its edition (migration 032); nothing here changes an existing row's meaning.
--
-- Who may touch what:
--   * billing_plans and invoice_sequences are platform data: the restricted company login has no rights on them.
--   * subscriptions, subscription_instalments, invoices, payment_receipts, billing_ledger_entries and billing_reminders
--     belong to a company (org_id, row-level security). The company login may only READ them: every money change is
--     made by the platform or the billing job on the owner login, so no company request can change its own plan,
--     discount, schedule or balance, whatever it sends.
--   * company_billing_profiles: the company may read and change its own (its billing contact, address and GSTIN).
--   * The billing standing copied onto organizations (amount due, next due date, past-due date, read-only) can be read
--     by the company and changed only by the platform, like the other platform fields (032).

-- ── Plans (platform) ──
CREATE TABLE billing_plans (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                 TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]{1,40}$'),
  name                 TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  description          TEXT CHECK (length(description) <= 1000),
  billing_type         TEXT NOT NULL CHECK (billing_type IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'ANNUAL_MONTHLY_INSTALMENTS', 'CUSTOM', 'TRIAL')),
  term_months          INT NOT NULL CHECK (term_months BETWEEN 0 AND 120),
  trial_days           INT CHECK (trial_days BETWEEN 1 AND 366),
  price_paise          BIGINT NOT NULL CHECK (price_paise >= 0),           -- total for the term, excluding GST
  instalments          INT NOT NULL DEFAULT 1 CHECK (instalments BETWEEN 0 AND 120),
  edition_code         TEXT NOT NULL REFERENCES editions(code),
  features             JSONB CHECK (features IS NULL OR jsonb_typeof(features) = 'object'),  -- NULL: the edition's
  employee_limit       INT CHECK (employee_limit >= 0),
  supervisor_limit     INT CHECK (supervisor_limit >= 0),
  gst_rate_bp          INT NOT NULL CHECK (gst_rate_bp BETWEEN 0 AND 10000),  -- basis points (1800 = 18 %)
  sac_code             TEXT CHECK (sac_code ~ '^[0-9]{4,8}$'),               -- configured, never invented
  grace_days           INT CHECK (grace_days BETWEEN 0 AND 90),              -- NULL: platform default
  auto_renew           BOOLEAN NOT NULL DEFAULT false,
  renewal_advance_days INT NOT NULL DEFAULT 7 CHECK (renewal_advance_days BETWEEN 0 AND 90),
  is_active            BOOLEAN NOT NULL DEFAULT true,
  sort_order           INT NOT NULL DEFAULT 0,
  created_by           UUID REFERENCES platform_admins(id),
  updated_by           UUID REFERENCES platform_admins(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT billing_plans_trial CHECK (
    (billing_type = 'TRIAL' AND price_paise = 0 AND trial_days IS NOT NULL AND instalments = 0)
    OR (billing_type <> 'TRIAL' AND term_months >= 1 AND instalments >= 1)),
  CONSTRAINT billing_plans_instalments_fit CHECK (billing_type = 'TRIAL' OR instalments <= term_months OR billing_type = 'CUSTOM')
);

-- ── Gap-free numbers (platform): one counter per kind and financial year, taken inside the issuing transaction ──
CREATE TABLE invoice_sequences (
  kind       TEXT NOT NULL CHECK (kind IN ('TAX_INVOICE', 'CREDIT_NOTE', 'RECEIPT')),
  fy         TEXT NOT NULL CHECK (fy ~ '^[0-9]{4}-[0-9]{2}$'),
  last_value BIGINT NOT NULL CHECK (last_value >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, fy)
);

-- ── The company's billing contact (buyer details on its invoices) ──
CREATE TABLE company_billing_profiles (
  org_id              UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  billing_name        TEXT CHECK (length(billing_name) <= 200),
  billing_email       TEXT CHECK (length(billing_email) <= 200),
  phone               TEXT CHECK (length(phone) <= 40),
  address             TEXT CHECK (length(address) <= 500),
  state_code          TEXT CHECK (state_code ~ '^[0-9]{2}$'),
  postal_code         TEXT CHECK (length(postal_code) <= 20),
  gstin               TEXT CHECK (gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  updated_by_user     UUID REFERENCES users(id),
  updated_by_platform UUID REFERENCES platform_admins(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Subscriptions: a plan assigned to a company for a term; one current per company ──
CREATE TABLE subscriptions (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id                  UUID NOT NULL REFERENCES billing_plans(id),
  plan_snapshot            JSONB NOT NULL CHECK (jsonb_typeof(plan_snapshot) = 'object'),
  status                   TEXT NOT NULL CHECK (status IN ('TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED')),
  starts_on                DATE NOT NULL,
  ends_on                  DATE NOT NULL,
  billing_frequency        TEXT NOT NULL CHECK (billing_frequency IN ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'ANNUAL', 'CUSTOM', 'NONE')),
  list_price_paise         BIGINT NOT NULL CHECK (list_price_paise >= 0),
  discount_paise           BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  discount_reason          TEXT CHECK (length(discount_reason) <= 500),
  discount_by              UUID REFERENCES platform_admins(id),
  commitment_paise         BIGINT NOT NULL CHECK (commitment_paise >= 0),
  grace_days               INT NOT NULL CHECK (grace_days BETWEEN 0 AND 90),
  auto_renew               BOOLEAN NOT NULL DEFAULT false,
  current                  BOOLEAN NOT NULL DEFAULT true,
  previous_subscription_id UUID REFERENCES subscriptions(id),
  suspended_reason         TEXT CHECK (length(suspended_reason) <= 500),
  status_before_suspend    TEXT,
  cancelled_at             TIMESTAMPTZ,
  cancel_reason            TEXT CHECK (length(cancel_reason) <= 500),
  expiry_notice_sent_at    TIMESTAMPTZ,
  created_by               UUID REFERENCES platform_admins(id),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_dates CHECK (ends_on >= starts_on),
  CONSTRAINT subscriptions_commitment CHECK (commitment_paise = list_price_paise - discount_paise),
  CONSTRAINT subscriptions_discount_reason CHECK (discount_paise = 0 OR (discount_reason IS NOT NULL AND discount_by IS NOT NULL))
);
CREATE UNIQUE INDEX subscriptions_one_current ON subscriptions (org_id) WHERE current;
CREATE INDEX subscriptions_org_idx ON subscriptions (org_id, starts_on DESC);
CREATE INDEX subscriptions_ends_idx ON subscriptions (ends_on) WHERE current;

-- ── Invoices and credit notes: never edited once issued (a trigger keeps them so) ──
CREATE TABLE invoices (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  number              TEXT NOT NULL UNIQUE CHECK (length(number) BETWEEN 1 AND 16),
  kind                TEXT NOT NULL CHECK (kind IN ('TAX_INVOICE', 'CREDIT_NOTE')),
  fy                  TEXT NOT NULL CHECK (fy ~ '^[0-9]{4}-[0-9]{2}$'),
  subscription_id     UUID REFERENCES subscriptions(id),
  instalment_id       UUID,
  related_invoice_id  UUID REFERENCES invoices(id),
  issue_date          DATE NOT NULL,
  due_date            DATE,
  period_from         DATE,
  period_to           DATE,
  seller              JSONB NOT NULL CHECK (jsonb_typeof(seller) = 'object'),
  buyer               JSONB NOT NULL CHECK (jsonb_typeof(buyer) = 'object'),
  lines               JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  supply_type         TEXT NOT NULL CHECK (supply_type IN ('INTRA_STATE', 'INTER_STATE', 'NO_GST')),
  place_of_supply     TEXT CHECK (place_of_supply ~ '^[0-9]{2}$'),
  gst_rate_bp         INT NOT NULL CHECK (gst_rate_bp BETWEEN 0 AND 10000),
  taxable_paise       BIGINT NOT NULL CHECK (taxable_paise >= 0),
  cgst_paise          BIGINT NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise          BIGINT NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  igst_paise          BIGINT NOT NULL DEFAULT 0 CHECK (igst_paise >= 0),
  total_paise         BIGINT NOT NULL CHECK (total_paise >= 0),
  paid_paise          BIGINT NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),
  credited_paise      BIGINT NOT NULL DEFAULT 0 CHECK (credited_paise >= 0),
  status              TEXT NOT NULL CHECK (status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID')),
  reason              TEXT CHECK (length(reason) <= 500),
  void_reason         TEXT CHECK (length(void_reason) <= 500),
  voided_at           TIMESTAMPTZ,
  voided_by           UUID REFERENCES platform_admins(id),
  created_by          UUID REFERENCES platform_admins(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invoices_total CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise),
  CONSTRAINT invoices_gst_split CHECK ((supply_type = 'NO_GST' AND cgst_paise = 0 AND sgst_paise = 0 AND igst_paise = 0)
    OR (supply_type = 'INTRA_STATE' AND igst_paise = 0) OR (supply_type = 'INTER_STATE' AND cgst_paise = 0 AND sgst_paise = 0)),
  CONSTRAINT invoices_settled CHECK (kind = 'CREDIT_NOTE' OR paid_paise + credited_paise <= total_paise),
  CONSTRAINT invoices_credit_note CHECK (kind = 'TAX_INVOICE' OR (related_invoice_id IS NOT NULL AND paid_paise = 0 AND credited_paise = 0))
);
CREATE INDEX invoices_org_idx ON invoices (org_id, issue_date DESC);
CREATE INDEX invoices_open_idx ON invoices (due_date) WHERE status IN ('ISSUED', 'PARTIALLY_PAID') AND kind = 'TAX_INVOICE';
CREATE INDEX invoices_related_idx ON invoices (related_invoice_id) WHERE related_invoice_id IS NOT NULL;

-- ── The payment schedule ──
CREATE TABLE subscription_instalments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  seq             INT NOT NULL CHECK (seq >= 1),
  due_on          DATE NOT NULL,
  period_from     DATE NOT NULL,
  period_to       DATE NOT NULL,
  amount_paise    BIGINT NOT NULL CHECK (amount_paise >= 0),   -- excluding GST
  paid_paise      BIGINT NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),
  credited_paise  BIGINT NOT NULL DEFAULT 0 CHECK (credited_paise >= 0),
  status          TEXT NOT NULL CHECK (status IN ('SCHEDULED', 'DUE', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'WAIVED', 'CANCELLED')),
  invoice_id      UUID REFERENCES invoices(id),
  waived_reason   TEXT CHECK (length(waived_reason) <= 500),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, seq),
  CONSTRAINT instalments_period CHECK (period_to >= period_from),
  CONSTRAINT instalments_settled CHECK (paid_paise + credited_paise <= amount_paise)
);
CREATE INDEX instalments_due_idx ON subscription_instalments (due_on) WHERE status IN ('SCHEDULED', 'DUE', 'PARTIALLY_PAID', 'OVERDUE');
CREATE INDEX instalments_org_idx ON subscription_instalments (org_id, due_on);
ALTER TABLE invoices ADD CONSTRAINT invoices_instalment_fk FOREIGN KEY (instalment_id) REFERENCES subscription_instalments(id);

-- ── Receipts: one per verified payment ──
CREATE TABLE payment_receipts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  number        TEXT NOT NULL UNIQUE CHECK (length(number) BETWEEN 1 AND 16),
  invoice_id    UUID NOT NULL REFERENCES invoices(id),
  payment_id    TEXT NOT NULL UNIQUE CHECK (length(payment_id) BETWEEN 1 AND 200),
  amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),
  applied_paise BIGINT NOT NULL CHECK (applied_paise >= 0),
  credit_paise  BIGINT NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
  method        TEXT NOT NULL CHECK (length(method) <= 60),
  provider      TEXT NOT NULL CHECK (provider IN ('RAZORPAY', 'STRIPE', 'MANUAL', 'MOCK')),
  reference     TEXT NOT NULL CHECK (length(reference) <= 200),
  paid_at       TIMESTAMPTZ NOT NULL,
  issued_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT receipts_split CHECK (amount_paise = applied_paise + credit_paise)
);
CREATE INDEX payment_receipts_org_idx ON payment_receipts (org_id, issued_at DESC);

-- ── The billing ledger: every movement of money, append-only ──
--   PAYMENT        verified payment applied to an invoice (payment_id unique)
--   CREDIT         the part of a payment beyond what the invoice needed, held as credit
--   CREDIT_APPLIED credit used on a later invoice
--   REFUND         refund against an invoice (credit note); REFUND_CREDIT refund out of held credit
--   PAYMENT_FAILED a failed attempt (amount 0, attempt_id unique)
--   ADJUSTMENT     a platform correction recorded for the audit trail (amount 0 unless stated)
CREATE TABLE billing_ledger_entries (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('PAYMENT', 'CREDIT', 'CREDIT_APPLIED', 'REFUND', 'REFUND_CREDIT', 'PAYMENT_FAILED', 'ADJUSTMENT')),
  invoice_id          UUID REFERENCES invoices(id),
  amount_paise        BIGINT NOT NULL CHECK (amount_paise >= 0),
  payment_id          TEXT CHECK (length(payment_id) <= 200),
  refund_id           TEXT CHECK (length(refund_id) <= 200),
  attempt_id          TEXT CHECK (length(attempt_id) <= 200),
  credit_note_id      UUID REFERENCES invoices(id),
  receipt_id          UUID REFERENCES payment_receipts(id),
  method              TEXT CHECK (length(method) <= 60),
  provider            TEXT CHECK (length(provider) <= 20),
  reference           TEXT CHECK (length(reference) <= 200),
  reason              TEXT CHECK (length(reason) <= 500),
  occurred_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_platform UUID REFERENCES platform_admins(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX billing_ledger_payment_uq ON billing_ledger_entries (payment_id) WHERE kind = 'PAYMENT';
CREATE UNIQUE INDEX billing_ledger_credit_uq ON billing_ledger_entries (payment_id) WHERE kind = 'CREDIT';
CREATE UNIQUE INDEX billing_ledger_refund_uq ON billing_ledger_entries (refund_id, kind) WHERE kind IN ('REFUND', 'REFUND_CREDIT');
CREATE UNIQUE INDEX billing_ledger_failed_uq ON billing_ledger_entries (attempt_id) WHERE kind = 'PAYMENT_FAILED';
CREATE INDEX billing_ledger_org_idx ON billing_ledger_entries (org_id, occurred_at DESC);
CREATE INDEX billing_ledger_invoice_idx ON billing_ledger_entries (invoice_id) WHERE invoice_id IS NOT NULL;

-- ── Reminders sent: each offset at most once per instalment ──
CREATE TABLE billing_reminders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  instalment_id    UUID NOT NULL REFERENCES subscription_instalments(id) ON DELETE CASCADE,
  invoice_id       UUID REFERENCES invoices(id),
  offset_days      INT NOT NULL CHECK (offset_days BETWEEN -90 AND 90),
  recipient        TEXT CHECK (length(recipient) <= 200),
  email_message_id TEXT,
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (instalment_id, offset_days)
);
CREATE INDEX billing_reminders_org_idx ON billing_reminders (org_id, sent_at DESC);

-- ── Issued documents and the ledger are never rewritten ──
CREATE FUNCTION invoices_issued_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued invoice or credit note is never deleted (void it with a credit note)' USING ERRCODE = '42501';
  END IF;
  IF (NEW.number, NEW.kind, NEW.fy, NEW.org_id, NEW.subscription_id, NEW.instalment_id, NEW.related_invoice_id, NEW.issue_date, NEW.due_date,
      NEW.period_from, NEW.period_to, NEW.seller, NEW.buyer, NEW.lines, NEW.supply_type, NEW.place_of_supply, NEW.gst_rate_bp,
      NEW.taxable_paise, NEW.cgst_paise, NEW.sgst_paise, NEW.igst_paise, NEW.total_paise, NEW.created_at, NEW.reason)
     IS DISTINCT FROM
     (OLD.number, OLD.kind, OLD.fy, OLD.org_id, OLD.subscription_id, OLD.instalment_id, OLD.related_invoice_id, OLD.issue_date, OLD.due_date,
      OLD.period_from, OLD.period_to, OLD.seller, OLD.buyer, OLD.lines, OLD.supply_type, OLD.place_of_supply, OLD.gst_rate_bp,
      OLD.taxable_paise, OLD.cgst_paise, OLD.sgst_paise, OLD.igst_paise, OLD.total_paise, OLD.created_at, OLD.reason) THEN
    RAISE EXCEPTION 'An issued invoice is never edited: correct it with a credit note' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'VOID' AND NEW.status <> 'VOID' THEN
    RAISE EXCEPTION 'A void invoice stays void' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_issued_immutable();

CREATE FUNCTION billing_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
CREATE TRIGGER billing_ledger_append_only BEFORE UPDATE OR DELETE ON billing_ledger_entries FOR EACH ROW EXECUTE FUNCTION billing_append_only();
CREATE TRIGGER payment_receipts_append_only BEFORE UPDATE OR DELETE ON payment_receipts FOR EACH ROW EXECUTE FUNCTION billing_append_only();

-- ── The billing standing on the company's own row (lib/company.ts reads it) ──
ALTER TABLE organizations
  ADD COLUMN billing_due_paise      BIGINT NOT NULL DEFAULT 0 CHECK (billing_due_paise >= 0),
  ADD COLUMN billing_next_due_on    DATE,
  ADD COLUMN billing_past_due_since DATE,
  ADD COLUMN billing_read_only      BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION organizations_billing_fields_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'geoattend_tenant' AND
     (NEW.billing_due_paise, NEW.billing_next_due_on, NEW.billing_past_due_since, NEW.billing_read_only)
     IS DISTINCT FROM
     (OLD.billing_due_paise, OLD.billing_next_due_on, OLD.billing_past_due_since, OLD.billing_read_only) THEN
    RAISE EXCEPTION 'A company''s billing standing is managed by the platform' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organizations_billing_fields BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION organizations_billing_fields_guard();

-- ── Company isolation (docs/COMPANY-ISOLATION.md) ──
GRANT SELECT ON subscriptions, subscription_instalments, invoices, payment_receipts, billing_ledger_entries, billing_reminders TO geoattend_tenant;
GRANT SELECT, INSERT, UPDATE ON company_billing_profiles TO geoattend_tenant;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_instalments ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_billing_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON subscriptions TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON subscription_instalments TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON invoices TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON payment_receipts TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON billing_ledger_entries TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON billing_reminders TO geoattend_tenant USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY company_isolation ON company_billing_profiles TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org() AND updated_by_platform IS NULL
              AND (updated_by_user IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = company_billing_profiles.updated_by_user)));

-- ── Settings: everything about the seller is empty until the platform enters it (never invented) ──
INSERT INTO platform_settings (key, value) VALUES
  ('billing', '{"legalName": null, "tradeName": null, "address": null, "stateCode": null, "gstin": null, "pan": null, "email": null, "phone": null, "paymentInstructions": null, "bankDetails": null, "supportEmail": null, "supportPhone": null, "signatory": null}'),
  ('billing_reminders', '{"enabled": true, "offsets": [-7, -3, -1, 0, 1, 3, 7], "notifyPlatformAdmins": true}'),
  ('billing_invoicing', '{"invoicePrefix": "TS", "creditNotePrefix": "TSCN", "receiptPrefix": "TSRC", "issueAdvanceDays": 7}')
ON CONFLICT (key) DO NOTHING;
