-- Platform console: refresh retries that do not end the sign-in, and a second factor (TOTP) for platform
-- administrators. Rollback: docs/migrations/035_rollback.sql.
--
-- Additive only: nullable columns, two new tables and one new platform setting. No existing row changes meaning;
-- a platform administrator without a second factor signs in exactly as before until one is set up (or the
-- platform setting security.requireTwoFactor is switched on, which this migration leaves off).
-- Like every platform table (migration 032), the restricted company login (geoattend_tenant) gets no rights here.

-- ── Refresh retries (the same fix migration 030 made for company sign-ins) ──
--   rotation_key_hash  SHA-256 of the one-time request id sent with the refresh that rotated this token
--   successor_box      the new token, AES-256-GCM encrypted with a key derived from THIS (old) raw token and that
--                      request id. Only hashes of raw tokens are stored, so a copy of the database cannot open it.
ALTER TABLE platform_sessions ADD COLUMN rotation_key_hash TEXT, ADD COLUMN successor_box TEXT;
CREATE INDEX platform_sessions_replaced_by_idx ON platform_sessions (replaced_by) WHERE successor_box IS NOT NULL;

-- ── Second factor: time-based one-time codes (RFC 6238) ──
--   totp_secret_box   the secret, AES-256-GCM encrypted with a key derived from JWT_SECRET (never stored in clear)
--   totp_pending_box  a secret being set up, until the first code from it is confirmed
--   totp_last_step    the 30-second step of the last code accepted: a code is never accepted twice
ALTER TABLE platform_admins
  ADD COLUMN totp_secret_box  TEXT,
  ADD COLUMN totp_enabled_at  TIMESTAMPTZ,
  ADD COLUMN totp_pending_box TEXT,
  ADD COLUMN totp_pending_at  TIMESTAMPTZ,
  ADD COLUMN totp_last_step   BIGINT,
  ADD CONSTRAINT platform_admins_totp_enabled CHECK ((totp_enabled_at IS NULL) = (totp_secret_box IS NULL));

-- One-time recovery codes, for a lost phone. Stored only as SHA-256 hashes (each code has 50 random bits).
CREATE TABLE platform_admin_recovery_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id   UUID NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL UNIQUE,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX platform_admin_recovery_codes_admin_idx ON platform_admin_recovery_codes (admin_id) WHERE used_at IS NULL;

-- The step between a correct password and the code: a short-lived, single-use ticket (stored as a hash),
-- with a count of wrong codes. No session exists until the code is right.
CREATE TABLE platform_login_challenges (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id   UUID NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  used_at    TIMESTAMPTZ,
  ip         TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX platform_login_challenges_admin_idx ON platform_login_challenges (admin_id);

-- Off, as today. When on, a platform administrator without a second factor can do nothing but set one up.
INSERT INTO platform_settings (key, value) VALUES ('security', '{"requireTwoFactor": false}') ON CONFLICT (key) DO NOTHING;
