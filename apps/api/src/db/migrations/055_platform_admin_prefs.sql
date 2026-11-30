-- Platform console preferences (docs/platform-dash/BRIEF.md): each platform administrator's dashboard layout and
-- which console notifications they have read. Rollback: docs/migrations/055_rollback.sql.
--
-- Additive only: one new table and one partial index; nothing existing changes meaning.
--
-- Who may touch what: platform data, like platform_admins (032). The restricted company login gets no rights on it.
-- Notifications themselves are not stored: the API derives them from billing, payments, jobs and e-mail rows each
-- time (modules/platform/insights.ts); only the read marks of their stable ids live here, pruned to the ids that
-- still exist whenever they are written, so the row stays small.
CREATE TABLE platform_admin_prefs (
  admin_id           UUID PRIMARY KEY REFERENCES platform_admins(id) ON DELETE CASCADE,
  -- { "order": ["kpis", ...], "hidden": [...] }; NULL: the default layout. Validated by the API against known widgets.
  dashboard          JSONB CHECK (dashboard IS NULL OR jsonb_typeof(dashboard) = 'object'),
  -- { "<notification id>": "<read at, ISO>" }
  notification_reads JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(notification_reads) = 'object'),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The console's activity timeline reads a handful of company-log actions newest first (sign-ups, subscription
-- expiry and automatic renewal); without this it would walk the whole company audit log to find them.
CREATE INDEX audit_logs_platform_activity_idx ON audit_logs (created_at DESC, id DESC)
  WHERE action IN ('organization.signup', 'billing.subscription.expired', 'billing.subscription.auto_renew');
