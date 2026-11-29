-- Payments (docs/billing/DESIGN.md, docs/billing/API-CONTRACT-PAYMENTS.md): gateway orders and payment links, the
-- payments the gateway reports, refunds, bank transfers recorded by a platform administrator, and every webhook
-- received. Money is integer paise. Card data never reaches us: only what the gateway returns about the instrument
-- (method, card network and last four digits, a masked UPI id, the bank or wallet name).
--
-- Company isolation (docs/COMPANY-ISOLATION.md): every table has org_id and the same row-level security as the rest.
-- Requests of a company owner (start a payment, verify the checkout) write payment_orders and payments as the
-- company; refunds and manual payments are written only by platform routes and webhooks (owner login), so the company
-- login may read them but not write them. webhook_events is platform data: the company login may only read the rows
-- of its own company (org_id is set once an event is matched to a company; unmatched events are visible to nobody).
-- Rollback: docs/migrations/052_rollback.sql.

-- ── Orders and payment links: one row per order (or link) created at the gateway for an invoice ──
CREATE TABLE payment_orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID NOT NULL REFERENCES organizations(id),
  invoice_id       UUID NOT NULL,
  gateway          TEXT NOT NULL CHECK (gateway IN ('RAZORPAY', 'MOCK')),
  kind             TEXT NOT NULL DEFAULT 'ORDER' CHECK (kind IN ('ORDER', 'LINK')),
  -- PENDING: our row exists, the gateway call has not answered yet. CREATED/ATTEMPTED: open (payable).
  -- PAID: a captured payment was recorded. SUPERSEDED: the outstanding amount changed, a new order replaced it.
  status           TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CREATED', 'ATTEMPTED', 'PAID', 'SUPERSEDED', 'CANCELLED', 'EXPIRED', 'FAILED')),
  gateway_order_id TEXT,
  gateway_link_id  TEXT,
  short_url        TEXT,
  receipt          TEXT NOT NULL CHECK (length(receipt) BETWEEN 1 AND 40),
  amount_paise     BIGINT NOT NULL CHECK (amount_paise > 0),
  currency         TEXT NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- `<gateway>:<kind>:<receipt>`: the receipt is the invoice number (then /2, /3 … for later orders of the same invoice).
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_by       UUID REFERENCES users(id),
  created_by_platform UUID REFERENCES platform_admins(id),
  cancelled_at     TIMESTAMPTZ,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_orders_gateway_id_check CHECK (status IN ('PENDING', 'FAILED') OR (kind = 'ORDER' AND gateway_order_id IS NOT NULL) OR (kind = 'LINK' AND gateway_link_id IS NOT NULL))
);
CREATE UNIQUE INDEX payment_orders_gateway_order_uniq ON payment_orders (gateway, gateway_order_id) WHERE gateway_order_id IS NOT NULL;
CREATE UNIQUE INDEX payment_orders_gateway_link_uniq ON payment_orders (gateway, gateway_link_id) WHERE gateway_link_id IS NOT NULL;
-- At most one open order (and one open link) per invoice: retries and double clicks reuse it.
CREATE UNIQUE INDEX payment_orders_one_open_uniq ON payment_orders (invoice_id, kind) WHERE status IN ('PENDING', 'CREATED', 'ATTEMPTED');
CREATE INDEX payment_orders_org_idx ON payment_orders (org_id, created_at DESC);

-- ── Payments: one row per payment the gateway reports (failed attempts too), and one per manual payment ──
CREATE TABLE payments (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID NOT NULL REFERENCES organizations(id),
  invoice_id         UUID NOT NULL,
  order_id           UUID REFERENCES payment_orders(id),
  gateway            TEXT NOT NULL CHECK (gateway IN ('RAZORPAY', 'MOCK', 'MANUAL')),
  gateway_payment_id TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED')),
  amount_paise       BIGINT NOT NULL CHECK (amount_paise > 0),
  currency           TEXT NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  refunded_paise     BIGINT NOT NULL DEFAULT 0 CHECK (refunded_paise >= 0),
  fee_paise          BIGINT CHECK (fee_paise >= 0),
  tax_paise          BIGINT CHECK (tax_paise >= 0),
  -- What the gateway says about the instrument. Never a card number, CVV, expiry or full account number.
  method             TEXT CHECK (length(method) <= 40),
  card_network       TEXT CHECK (length(card_network) <= 40),
  card_last4         TEXT CHECK (card_last4 ~ '^[0-9]{4}$'),
  vpa_masked         TEXT CHECK (length(vpa_masked) <= 100),
  bank               TEXT CHECK (length(bank) <= 60),
  wallet             TEXT CHECK (length(wallet) <= 60),
  error_code         TEXT CHECK (length(error_code) <= 100),
  error_description  TEXT CHECK (length(error_description) <= 500),
  error_reason       TEXT CHECK (length(error_reason) <= 200),
  gateway_created_at TIMESTAMPTZ,
  -- Set when we confirmed the capture with the gateway (checkout verify, signed webhook, reconciliation sync) or a
  -- platform administrator recorded the money (MANUAL).
  verified_at        TIMESTAMPTZ,
  verified_via       TEXT CHECK (verified_via IN ('CHECKOUT', 'WEBHOOK', 'SYNC', 'MANUAL')),
  -- Set once the billing ledger recorded it against the invoice (applyVerifiedPayment). Never twice.
  applied_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_refund_check CHECK (refunded_paise <= amount_paise),
  CONSTRAINT payments_applied_check CHECK (applied_at IS NULL OR (verified_at IS NOT NULL AND status IN ('CAPTURED', 'REFUNDED', 'PARTIALLY_REFUNDED')))
);
CREATE UNIQUE INDEX payments_gateway_payment_uniq ON payments (gateway, gateway_payment_id);
CREATE INDEX payments_org_idx ON payments (org_id, created_at DESC);
CREATE INDEX payments_invoice_idx ON payments (invoice_id);
CREATE INDEX payments_created_idx ON payments (gateway, gateway_created_at);

-- ── Refunds (platform administrators; or seen on the gateway first and learnt from its webhook) ──
CREATE TABLE refunds (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID NOT NULL REFERENCES organizations(id),
  payment_id        UUID NOT NULL REFERENCES payments(id),
  invoice_id        UUID NOT NULL,
  gateway           TEXT NOT NULL CHECK (gateway IN ('RAZORPAY', 'MOCK', 'MANUAL')),
  gateway_refund_id TEXT,
  amount_paise      BIGINT NOT NULL CHECK (amount_paise > 0),
  status            TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED')),
  reason            TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  created_by        UUID REFERENCES platform_admins(id),
  error             TEXT CHECK (length(error) <= 500),
  -- Set once the billing ledger issued the credit note (applyRefund). Never twice.
  applied_at        TIMESTAMPTZ,
  credit_note_id    UUID,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT refunds_applied_check CHECK (applied_at IS NULL OR status = 'PROCESSED')
);
CREATE UNIQUE INDEX refunds_gateway_refund_uniq ON refunds (gateway, gateway_refund_id) WHERE gateway_refund_id IS NOT NULL;
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
CREATE INDEX refunds_org_idx ON refunds (org_id, created_at DESC);

-- ── Money received outside the gateway (bank transfer, cheque), recorded by a platform administrator ──
CREATE TABLE manual_payments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID NOT NULL REFERENCES organizations(id),
  payment_id   UUID NOT NULL UNIQUE REFERENCES payments(id),
  invoice_id   UUID NOT NULL,
  method       TEXT NOT NULL CHECK (method IN ('bank_transfer', 'cheque', 'cash', 'upi_direct')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  -- The bank's reference (UTR / cheque number). Unique per company: the same transfer cannot be recorded twice.
  reference    TEXT NOT NULL CHECK (length(reference) BETWEEN 3 AND 100),
  received_on  DATE NOT NULL,
  proof_note   TEXT NOT NULL CHECK (length(proof_note) BETWEEN 3 AND 1000),
  recorded_by  UUID NOT NULL REFERENCES platform_admins(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX manual_payments_reference_uniq ON manual_payments (org_id, upper(reference));

-- ── Every webhook delivery: signature checked, stored once per event id, processed once ──
CREATE TABLE webhook_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway        TEXT NOT NULL CHECK (gateway IN ('RAZORPAY', 'MOCK')),
  -- The gateway's event id (x-razorpay-event-id). Unique among events whose signature was valid; an invalid delivery
  -- is kept for the record but can never block (or stand in for) the real event with the same id.
  event_id       TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  event_type     TEXT CHECK (length(event_type) <= 100),
  signature_valid BOOLEAN NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  -- Only for valid signatures (what the gateway sent us; for audits and reprocessing). NULL for invalid ones.
  payload        JSONB,
  org_id         UUID REFERENCES organizations(id),
  received_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at   TIMESTAMPTZ,
  result         TEXT CHECK (length(result) <= 200),
  attempts       INT NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  last_error     TEXT CHECK (length(last_error) <= 500),
  CONSTRAINT webhook_events_payload_check CHECK (signature_valid OR payload IS NULL)
);
CREATE UNIQUE INDEX webhook_events_event_uniq ON webhook_events (gateway, event_id) WHERE signature_valid;
CREATE INDEX webhook_events_received_idx ON webhook_events (received_at DESC);

-- The invoices table belongs to migration 051 (billing-core). Reference it when it is there.
DO $$
BEGIN
  IF to_regclass('public.invoices') IS NOT NULL THEN
    ALTER TABLE payment_orders ADD CONSTRAINT payment_orders_invoice_fk FOREIGN KEY (invoice_id) REFERENCES invoices(id);
    ALTER TABLE payments ADD CONSTRAINT payments_invoice_fk FOREIGN KEY (invoice_id) REFERENCES invoices(id);
    ALTER TABLE refunds ADD CONSTRAINT refunds_invoice_fk FOREIGN KEY (invoice_id) REFERENCES invoices(id);
    ALTER TABLE manual_payments ADD CONSTRAINT manual_payments_invoice_fk FOREIGN KEY (invoice_id) REFERENCES invoices(id);
  END IF;
END $$;

-- ── Company isolation ──
GRANT SELECT, INSERT, UPDATE ON payment_orders, payments TO geoattend_tenant;
GRANT SELECT ON refunds, manual_payments, webhook_events TO geoattend_tenant;
ALTER TABLE payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE manual_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_isolation ON payment_orders TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND (payment_orders.created_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = payment_orders.created_by))
              AND payment_orders.created_by_platform IS NULL);

CREATE POLICY company_isolation ON payments TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND payments.gateway <> 'MANUAL'
              AND (payments.order_id IS NULL OR EXISTS (SELECT 1 FROM payment_orders o WHERE o.id = payments.order_id AND o.org_id = payments.org_id AND o.invoice_id = payments.invoice_id)));

CREATE POLICY company_isolation ON refunds TO geoattend_tenant USING (org_id = app_org());
CREATE POLICY company_isolation ON manual_payments TO geoattend_tenant USING (org_id = app_org());
CREATE POLICY company_isolation ON webhook_events TO geoattend_tenant USING (org_id = app_org());
