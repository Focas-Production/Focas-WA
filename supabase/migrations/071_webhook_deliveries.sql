-- ============================================================
-- 071_webhook_deliveries.sql
--
-- Outbound webhooks (028) become durable: every event is stored per
-- endpoint, retried for about 24 hours, and shown in Settings → Webhooks →
-- Logs. The retry schedule lives in src/lib/webhooks/deliver.ts; retries run
-- inside the existing /api/automations/cron.
--
-- An endpoint is paused when its address is gone (HTTP 410) or nothing got
-- through for 24 hours. Admins are notified, and events that happen while it
-- is paused are kept as 'held' so they can be sent once it is fixed. An
-- endpoint a person switched off keeps nothing.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE webhook_endpoints
  -- 'gone' | 'failing' when paused by the system; NULL when a person did it.
  ADD COLUMN IF NOT EXISTS paused_reason text,
  -- First failure since the last success.
  ADD COLUMN IF NOT EXISTS failing_since timestamptz;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint_id      uuid NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event            text NOT NULL,
  -- The exact JSON sent: the same bytes, and so the same event id, every time.
  payload          text NOT NULL,
  is_test          boolean NOT NULL DEFAULT false,
  -- pending: being sent, or waiting for next_attempt_at
  status           text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivered', 'failed', 'held')),
  attempts         integer NOT NULL DEFAULT 0,
  -- An attempt under way moves this ahead, so if the server dies halfway the
  -- next run picks the delivery up again.
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  response_status  integer,
  error            text,
  last_attempt_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx
  ON webhook_deliveries (endpoint_id, next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS webhook_deliveries_undelivered_idx
  ON webhook_deliveries (endpoint_id) WHERE status IN ('failed', 'held') AND NOT is_test;
CREATE INDEX IF NOT EXISTS webhook_deliveries_account_idx
  ON webhook_deliveries (account_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint_idx
  ON webhook_deliveries (endpoint_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_created_idx
  ON webhook_deliveries (created_at);

-- Payloads hold customer messages: admins only, and only the server writes.
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_deliveries_select ON webhook_deliveries;
CREATE POLICY webhook_deliveries_select ON webhook_deliveries FOR SELECT
  USING (is_account_member(account_id, 'admin'));

-- ------------------------------------------------------------
-- Switching an endpoint on or off, by whichever route.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION webhook_endpoint_changed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.is_active AND (NOT OLD.is_active OR NEW.url <> OLD.url) THEN
    NEW.paused_reason := NULL;
    NEW.failing_since := NULL;
    NEW.failure_count := 0;
  ELSIF OLD.is_active AND NOT NEW.is_active THEN
    -- Nothing will retry these now; list them as failed so they can be resent.
    UPDATE webhook_deliveries
    SET status = 'failed', error = COALESCE(error, 'switched_off')
    WHERE endpoint_id = NEW.id AND status = 'pending' AND NOT is_test;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS webhook_endpoint_changed ON webhook_endpoints;
CREATE TRIGGER webhook_endpoint_changed
  BEFORE UPDATE OF is_active, url ON webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION webhook_endpoint_changed();

-- Endpoints the old rule switched off after 15 failures in a row.
UPDATE webhook_endpoints SET paused_reason = 'failing'
WHERE NOT is_active AND failure_count >= 15 AND paused_reason IS NULL;

-- ------------------------------------------------------------
-- Take due deliveries. Safe to run at the same time twice. A failing
-- endpoint gets few, so its slow timeouts can't hold up the healthy ones.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION claim_webhook_deliveries(p_healthy int, p_failing int)
RETURNS TABLE (
  id uuid, endpoint_id uuid, event text, payload text, attempts int,
  url text, secret text
)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  WITH due AS (
    SELECT d.id, e.url, e.secret
    FROM webhook_endpoints e
    CROSS JOIN LATERAL (
      SELECT w.id FROM webhook_deliveries w
      WHERE w.endpoint_id = e.id AND w.status = 'pending' AND NOT w.is_test
        AND w.next_attempt_at <= now()
      ORDER BY w.next_attempt_at
      LIMIT CASE WHEN e.failing_since IS NULL THEN p_healthy ELSE p_failing END
      FOR UPDATE SKIP LOCKED
    ) d
    WHERE e.is_active
  )
  UPDATE webhook_deliveries w
  SET attempts = w.attempts + 1, next_attempt_at = now() + interval '2 minutes'
  FROM due WHERE w.id = due.id
  RETURNING w.id, w.endpoint_id, w.event, w.payload, w.attempts, due.url, due.secret;
$$;

-- ------------------------------------------------------------
-- Store how an attempt went. p_retry_at NULL = no further retry.
-- Locks the endpoint before the delivery, like the trigger above.
-- p_url: a result for an address that was replaced meanwhile says nothing
-- about the new one.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION record_webhook_attempt(
  p_id uuid, p_url text, p_ok boolean, p_status int, p_error text, p_retry_at timestamptz
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  e webhook_endpoints;
  test boolean;
  reason text;
BEGIN
  SELECT w.* INTO e FROM webhook_endpoints w
  WHERE w.id = (SELECT endpoint_id FROM webhook_deliveries WHERE id = p_id)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE webhook_deliveries SET
    -- Switched off while this was under way: it already counts as failed.
    status = CASE WHEN p_ok THEN 'delivered'
                  WHEN p_retry_at IS NULL OR NOT e.is_active THEN 'failed'
                  ELSE 'pending' END,
    next_attempt_at = COALESCE(p_retry_at, next_attempt_at),
    response_status = p_status, error = p_error, last_attempt_at = now()
  WHERE id = p_id AND (p_ok OR status <> 'delivered')
  RETURNING is_test INTO test;
  IF NOT FOUND THEN RETURN; END IF;

  IF p_ok THEN
    UPDATE webhook_endpoints
    SET last_delivery_at = now(),
        failure_count = CASE WHEN e.is_active THEN 0 ELSE failure_count END,
        failing_since = NULL
    WHERE id = e.id AND url = p_url;
  ELSIF NOT test AND e.is_active AND e.url = p_url THEN
    reason := CASE
      WHEN p_status = 410 THEN 'gone'
      WHEN e.failing_since <= now() - interval '24 hours' THEN 'failing' END;
    UPDATE webhook_endpoints
    SET failure_count = failure_count + 1,
        failing_since = COALESCE(failing_since, now()),
        paused_reason = reason,
        is_active = reason IS NULL
    WHERE id = e.id;

    IF reason IS NOT NULL THEN
      BEGIN
        INSERT INTO notifications (account_id, user_id, type, title, body)
        SELECT e.account_id, p.user_id, 'webhook_paused', 'Webhook paused',
               CASE reason WHEN 'gone' THEN 'This address no longer exists: '
                           ELSE 'Nothing got through for 24 hours: ' END || left(e.url, 200)
        FROM profiles p
        WHERE p.account_id = e.account_id AND p.account_role IN ('owner', 'admin');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'webhook pause notification failed: %', SQLERRM;
      END;
    END IF;
  END IF;
END;
$$;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'webhook_paused'));

-- ------------------------------------------------------------
-- Old rows, a few at a time: sent ones and tests after 7 days, the rest 30.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION prune_webhook_deliveries(p_limit int)
RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  WITH gone AS (
    DELETE FROM webhook_deliveries WHERE id IN (
      SELECT id FROM webhook_deliveries
      WHERE created_at < now() - interval '7 days'
        AND (status = 'delivered' OR is_test OR created_at < now() - interval '30 days')
      LIMIT p_limit
    ) RETURNING 1
  ) SELECT count(*)::int FROM gone;
$$;

REVOKE ALL ON FUNCTION webhook_endpoint_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION claim_webhook_deliveries(int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION record_webhook_attempt(uuid, text, boolean, int, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION prune_webhook_deliveries(int) FROM PUBLIC, anon, authenticated;
-- From 028: anyone could switch an endpoint off by knowing its id.
REVOKE ALL ON FUNCTION record_webhook_failure(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_webhook_deliveries(int, int) TO service_role;
GRANT EXECUTE ON FUNCTION record_webhook_attempt(uuid, text, boolean, int, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION prune_webhook_deliveries(int) TO service_role;
GRANT EXECUTE ON FUNCTION record_webhook_failure(uuid, int) TO service_role;
