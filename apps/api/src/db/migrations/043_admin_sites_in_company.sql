-- An administrator's sites (administrator_profiles.site_ids) must be workplaces of the administrator's own company.
-- Rollback: docs/migrations/043_rollback.sql. Multi-tenant audit finding T-06 (docs/audit/DATABASE_AUDIT_REPORT.md).
--
-- site_ids is an array, so no foreign key can check it; only the API did. This trigger refuses, on any login, an insert
-- or a change of site_ids naming a workplace that is not in the administrator's company (or does not exist). On the
-- restricted login another company's workplaces are invisible, so they fail the same check. SECURITY INVOKER.
--
-- Additive: no row changes. A database already holding such a site stops the migration, changing nothing: correct the
-- administrator's sites first. To see them:
--   SELECT ap.user_id, s.id FROM administrator_profiles ap JOIN users u ON u.id = ap.user_id, unnest(ap.site_ids) s(id)
--   WHERE NOT EXISTS (SELECT 1 FROM workplaces w WHERE w.id = s.id AND w.org_id = u.org_id);
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM administrator_profiles ap JOIN users u ON u.id = ap.user_id, unnest(ap.site_ids) s(id)
   WHERE NOT EXISTS (SELECT 1 FROM workplaces w WHERE w.id = s.id AND w.org_id = u.org_id);
  IF n > 0 THEN
    RAISE EXCEPTION '% administrator site assignment(s) name a workplace outside the administrator''s company. Correct them first (see the comment at the top of 043_admin_sites_in_company.sql).', n;
  END IF;
END $$;

CREATE FUNCTION admin_sites_in_company() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF cardinality(COALESCE(NEW.site_ids, '{}')) > 0 AND EXISTS (
       SELECT 1 FROM unnest(NEW.site_ids) AS s(id)
       WHERE NOT EXISTS (SELECT 1 FROM workplaces w JOIN users u ON u.id = NEW.user_id
                         WHERE w.id = s.id AND w.org_id = u.org_id)) THEN
    RAISE EXCEPTION 'site_ids must be workplaces of the administrator''s company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER admin_sites_in_company BEFORE INSERT OR UPDATE OF site_ids ON administrator_profiles
  FOR EACH ROW EXECUTE FUNCTION admin_sites_in_company();
