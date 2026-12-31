-- ============================================================
-- 072_api_sends.sql
--
-- Broadcasts → API sends: every template message requested through
-- POST /api/v1/messages, whether it went out, and which API key asked for it.
--
-- One small row per request. The status, text and failure reason of a message
-- that went out are read from `messages`, not copied; only a request refused
-- before reaching WhatsApp (no balance, bad number, …) keeps its own reason.
--
-- Idempotent — safe to run multiple times. Running it again after deploying
-- adds what the previous version sent in between.
-- ============================================================

CREATE TABLE IF NOT EXISTS api_sends (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  api_key_id     uuid REFERENCES api_keys(id) ON DELETE SET NULL,
  template_name  text,
  -- Went out: deleting the contact or chat deletes this too.
  message_id     uuid UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  -- Refused: whom it was for, as far as known, and why.
  contact_id     uuid REFERENCES contacts(id) ON DELETE SET NULL,
  recipient      text,
  error          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((message_id IS NULL) = (error IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS api_sends_account_idx
  ON api_sends (account_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS api_sends_contact_idx
  ON api_sends (contact_id) WHERE contact_id IS NOT NULL;

-- Read and written by the server only.
ALTER TABLE api_sends ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW api_send_log WITH (security_invoker = true) AS
SELECT s.id, s.account_id, s.api_key_id, s.template_name, s.created_at,
       CASE WHEN s.error IS NOT NULL THEN 'failed' ELSE m.status END AS status,
       COALESCE(s.error, m.error_message) AS error,
       m.content_text AS message_text,
       s.recipient,
       c.name AS contact_name, c.phone, c.wa_user_id
FROM api_sends s
LEFT JOIN messages m ON m.id = s.message_id
LEFT JOIN conversations v ON v.id = m.conversation_id
LEFT JOIN contacts c ON c.id = COALESCE(v.contact_id, s.contact_id);

REVOKE ALL ON api_sends, api_send_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON api_sends TO service_role;
GRANT SELECT ON api_send_log TO service_role;

-- Which API key started a broadcast; NULL when a person did.
ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS api_key_id uuid REFERENCES api_keys(id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- Older than 360 days, and per account beyond the newest 50,000 sent and 5,000
-- refused: an integration stuck in a loop can't fill the database, nor push
-- out the messages that did go out.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION prune_api_sends()
RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  -- MATERIALIZED: or Postgres may work out the limits again for every row.
  WITH oldest AS MATERIALIZED (
    SELECT a.id AS account_id, k.refused,
           GREATEST(now() - interval '360 days', (
             SELECT s.created_at FROM api_sends s
             WHERE s.account_id = a.id AND (s.error IS NOT NULL) = k.refused
             ORDER BY s.created_at DESC
             OFFSET k.keep LIMIT 1
           )) AS at
    FROM accounts a CROSS JOIN (VALUES (false, 50000), (true, 5000)) k(refused, keep)
  ), gone AS (
    DELETE FROM api_sends s USING oldest o
    WHERE s.account_id = o.account_id AND (s.error IS NOT NULL) = o.refused
      AND s.created_at <= o.at
    RETURNING 1
  ) SELECT count(*)::int FROM gone;
$$;
REVOKE ALL ON FUNCTION prune_api_sends() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prune_api_sends() TO service_role;

-- Messages already sent through the API, found by their wallet charge.
INSERT INTO api_sends (account_id, api_key_id, template_name, message_id, created_at)
SELECT w.account_id, k.id, COALESCE(m.template_name, w.template_name), m.id,
       COALESCE(m.created_at, w.created_at)
FROM wallet_transactions w
JOIN messages m ON m.message_id = w.reference_id
LEFT JOIN api_keys k ON k.id::text = w.source_ref
WHERE w.source = 'api' AND w.type = 'debit'
  AND w.created_at > now() - interval '360 days'
ON CONFLICT (message_id) DO NOTHING;
