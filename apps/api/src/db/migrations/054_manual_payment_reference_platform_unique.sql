-- One bank reference (UTR, cheque number) is one payment on the whole platform (modules/payments/service.ts
-- recordManualPayment, normalizeReference): compared without white space and without case, so "utr 1234" and
-- "UTR1234" are the same transfer, whichever company it was recorded for. The code checks first (with an advisory
-- lock, for a clear error); this index makes the rule hold even if two writers race or the code changes.
-- Replaces 052's per-company index (org_id, upper(reference)), which the new one covers.
-- Rollback: docs/migrations/054_rollback.sql.

-- Refuse to start with a clear message rather than a bare index error when existing rows already break the rule.
DO $$
DECLARE dup TEXT;
BEGIN
  SELECT upper(regexp_replace(reference, '[[:space:]]', '', 'g')) INTO dup
  FROM manual_payments GROUP BY 1 HAVING count(*) > 1 LIMIT 1;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION 'manual_payments: the bank reference % is recorded more than once (compared without spaces and case). Correct the duplicate before applying 054.', dup;
  END IF;
END $$;

CREATE UNIQUE INDEX manual_payments_reference_platform_uniq
  ON manual_payments ((upper(regexp_replace(reference, '[[:space:]]', '', 'g'))));
DROP INDEX IF EXISTS manual_payments_reference_uniq;
