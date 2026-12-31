-- ============================================================
-- 073_webhook_log_one_year.sql
--
-- Settings → Webhooks → Logs (071) goes back one year instead of 7 to 30 days.
-- The payload, by far the largest part, is removed after 30 days; from then on
-- an event can be looked up but no longer resent.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE webhook_deliveries ALTER COLUMN payload DROP NOT NULL;

-- Nothing without its payload may wait to be sent.
ALTER TABLE webhook_deliveries DROP CONSTRAINT IF EXISTS webhook_deliveries_pending_payload;
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_pending_payload
  CHECK (payload IS NOT NULL OR status <> 'pending');

CREATE INDEX IF NOT EXISTS webhook_deliveries_payload_idx
  ON webhook_deliveries (endpoint_id, created_at) WHERE payload IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_deliveries_test_idx
  ON webhook_deliveries (created_at) WHERE is_test;
CREATE INDEX IF NOT EXISTS webhook_deliveries_resendable_idx
  ON webhook_deliveries (endpoint_id)
  WHERE status IN ('failed', 'held') AND NOT is_test AND payload IS NOT NULL;
DROP INDEX IF EXISTS webhook_deliveries_undelivered_idx;

-- ------------------------------------------------------------
-- A few rows at a time: tests after 7 days, payloads after 30, all after a
-- year. A very busy endpoint keeps its newest 20,000 payloads and 100,000
-- rows, so that it can't fill the database.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION prune_webhook_deliveries(p_limit int)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  e uuid;
  n int;
  total int := 0;
BEGIN
  -- SKIP LOCKED: rows being sent or resent right now wait for the next run, so
  -- the two never block each other.
  WITH old AS (
    SELECT id FROM webhook_deliveries
    WHERE is_test AND created_at < now() - interval '7 days'
    LIMIT p_limit FOR UPDATE SKIP LOCKED
  ) DELETE FROM webhook_deliveries d USING old WHERE d.id = old.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  total := total + n;

  FOR e IN SELECT id FROM webhook_endpoints LOOP
    WITH old AS (
      SELECT id FROM webhook_deliveries
      WHERE endpoint_id = e AND created_at <= GREATEST(now() - interval '1 year', (
        SELECT created_at FROM webhook_deliveries WHERE endpoint_id = e
        ORDER BY created_at DESC OFFSET 100000 LIMIT 1))
      LIMIT p_limit FOR UPDATE SKIP LOCKED
    ) DELETE FROM webhook_deliveries d USING old WHERE d.id = old.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;

    WITH old AS (
      SELECT id FROM webhook_deliveries
      WHERE endpoint_id = e AND payload IS NOT NULL AND status <> 'pending'
        AND created_at <= GREATEST(now() - interval '30 days', (
          SELECT created_at FROM webhook_deliveries
          WHERE endpoint_id = e AND payload IS NOT NULL
          ORDER BY created_at DESC OFFSET 20000 LIMIT 1))
      LIMIT p_limit FOR UPDATE SKIP LOCKED
    ) UPDATE webhook_deliveries d SET payload = NULL FROM old WHERE d.id = old.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
  END LOOP;
  RETURN total;
END;
$$;
REVOKE ALL ON FUNCTION prune_webhook_deliveries(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prune_webhook_deliveries(int) TO service_role;
