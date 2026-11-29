-- One-time codes (OTP), verified e-mail and mobile, pending contact changes, account deletion requests, and the
-- browser/app recorded with each sign-in. Rollback: docs/migrations/050_rollback.sql. Design: docs/billing/DESIGN.md › OTP.
--
-- Additive: no existing row changes meaning. The only data written is users.email_verified_at for people who have
-- already proven their address by using a one-time link sent to it (an accepted invitation or a used reset link).
-- The company setting for sign-in codes (security.loginOtp: OFF | ADMINS | ALL) lives in application_settings like
-- every other company setting (key 'security'); with no row, it is OFF, as today.

-- ── Verified e-mail and mobile on the account ──
-- users.phone is the account's VERIFIED sign-in/recovery mobile in E.164 (+919876543210), set only after a code sent
-- to it was entered. The contact phones in employee_profiles / administrator_profiles stay as they are (free text,
-- never verified) and are not copied here: an unverified number must never receive password-reset codes.
ALTER TABLE users
  ADD COLUMN email_verified_at TIMESTAMPTZ,
  ADD COLUMN phone             TEXT CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD COLUMN phone_verified_at TIMESTAMPTZ,
  ADD CONSTRAINT users_phone_verified_check CHECK ((phone IS NULL) = (phone_verified_at IS NULL));
-- One account per verified mobile, so a reset code by SMS always names one person.
CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;

UPDATE users u SET email_verified_at = t.used_at
FROM (SELECT user_id, min(used_at) AS used_at FROM account_tokens WHERE used_at IS NOT NULL GROUP BY user_id) t
WHERE t.user_id = u.id AND u.email_verified_at IS NULL;

-- ── One-time codes ──
-- Security data, not a company's: like platform_login_challenges, only the owner login reaches it (sign-up and
-- password reset have no company yet) and the restricted login has no rights on it (test/isolation.test.ts lists it).
-- The code is never stored: code_hash = HMAC-SHA256(key derived from OTP_SECRET or JWT_SECRET, id:code). The address
-- or number likewise only as destination_hash. ticket_hash is the SHA-256 of the challenge token the client holds.
CREATE TABLE otp_challenges (
  id               UUID PRIMARY KEY,
  purpose          TEXT NOT NULL CHECK (purpose IN ('SIGNUP', 'EMAIL_VERIFY', 'PHONE_VERIFY', 'LOGIN', 'PASSWORD_RESET', 'SENSITIVE_CHANGE')),
  channel          TEXT NOT NULL CHECK (channel IN ('EMAIL', 'SMS')),
  destination_hash TEXT NOT NULL,
  user_id          UUID REFERENCES users(id) ON DELETE CASCADE,
  ticket_hash      TEXT NOT NULL UNIQUE,
  code_hash        TEXT NOT NULL,
  -- The address or number itself, encrypted (lib/field-crypto.ts), so "Resend code" can reach it again.
  destination_box  TEXT NOT NULL,
  expires_at       TIMESTAMPTZ NOT NULL,
  attempts         INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts     INT NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  resend_after     TIMESTAMPTZ NOT NULL,
  consumed_at      TIMESTAMPTZ,
  superseded_at    TIMESTAMPTZ,
  -- A challenge answered for an unknown account: same answer and limits, its code is never sent and never matches.
  decoy            BOOLEAN NOT NULL DEFAULT false,
  -- Non-secret details the next step needs (login: client, device id, platform, model).
  context          JSONB NOT NULL DEFAULT '{}',
  ip               TEXT,
  device_id        TEXT CHECK (length(device_id) <= 128),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT (consumed_at IS NOT NULL AND superseded_at IS NOT NULL))
);
-- Rate limits count recent challenges per destination, account, device and network address.
CREATE INDEX otp_challenges_destination_idx ON otp_challenges (destination_hash, created_at DESC);
CREATE INDEX otp_challenges_user_idx ON otp_challenges (user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX otp_challenges_device_idx ON otp_challenges (device_id, created_at DESC) WHERE device_id IS NOT NULL;
CREATE INDEX otp_challenges_ip_idx ON otp_challenges (ip, created_at DESC) WHERE ip IS NOT NULL;
-- Superseding: the open challenge for the same purpose and destination.
CREATE INDEX otp_challenges_open_idx ON otp_challenges (purpose, destination_hash) WHERE consumed_at IS NULL AND superseded_at IS NULL;

-- ── Pending e-mail and mobile changes ──
-- The new address or number waits here until the code sent to it is entered (then users is updated and completed_at
-- set). Belongs to a company through the user, like account_tokens.
CREATE TABLE account_contact_changes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('EMAIL', 'PHONE')),
  new_value    TEXT NOT NULL CHECK (length(new_value) BETWEEN 3 AND 200),
  challenge_id UUID NOT NULL UNIQUE REFERENCES otp_challenges(id) ON DELETE CASCADE,
  expires_at   TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX account_contact_changes_user_idx ON account_contact_changes (user_id, kind) WHERE completed_at IS NULL AND cancelled_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON account_contact_changes TO geoattend_tenant;
ALTER TABLE account_contact_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON account_contact_changes TO geoattend_tenant
  USING (EXISTS (SELECT 1 FROM users o WHERE o.id = account_contact_changes.user_id))
  WITH CHECK (EXISTS (SELECT 1 FROM users o WHERE o.id = account_contact_changes.user_id));

-- ── Account deletion requests ──
-- Recorded, never executed by the API: attendance and payroll records have legal retention. The company owner (and
-- TimeSync support, for an owner's own request) decides; the history is kept.
CREATE TABLE account_deletion_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID NOT NULL REFERENCES organizations(id),
  user_id         UUID NOT NULL REFERENCES users(id),
  status          TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'ACKNOWLEDGED', 'COMPLETED', 'REJECTED', 'CANCELLED')),
  reason          TEXT CHECK (length(reason) <= 1000),
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at     TIMESTAMPTZ,
  resolved_by     UUID REFERENCES users(id),
  resolution_note TEXT CHECK (length(resolution_note) <= 1000),
  CHECK ((status IN ('REQUESTED', 'ACKNOWLEDGED')) = (resolved_at IS NULL))
);
-- At most one open request per person.
CREATE UNIQUE INDEX account_deletion_requests_open_key ON account_deletion_requests (user_id) WHERE status IN ('REQUESTED', 'ACKNOWLEDGED');
CREATE INDEX account_deletion_requests_org_idx ON account_deletion_requests (org_id, requested_at DESC);
GRANT SELECT, INSERT, UPDATE ON account_deletion_requests TO geoattend_tenant;
ALTER TABLE account_deletion_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON account_deletion_requests TO geoattend_tenant
  USING (org_id = app_org())
  WITH CHECK (org_id = app_org()
              AND EXISTS (SELECT 1 FROM users p WHERE p.id = account_deletion_requests.user_id AND p.org_id = account_deletion_requests.org_id)
              AND (account_deletion_requests.resolved_by IS NULL OR EXISTS (SELECT 1 FROM users p WHERE p.id = account_deletion_requests.resolved_by)));

-- ── What each sign-in was made from (GET /auth/sessions) ──
ALTER TABLE refresh_tokens ADD COLUMN user_agent TEXT CHECK (length(user_agent) <= 300);
