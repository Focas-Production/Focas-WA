-- ============================================================
-- 062_default_actions.sql
--
-- State behind the default replies (off hours, welcome, waiting, …):
--   default_action_sends   — when each reply last went to a chat, so a
--                            burst of messages gets one reply, not five.
--   claim_default_action   — atomic "may I send this now?".
--   conversations_awaiting_reply — chats the cron should follow up.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS default_action_sends (
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, action)
);

-- Internal bookkeeping: RLS on with no policy = service role only.
ALTER TABLE default_action_sends ENABLE ROW LEVEL SECURITY;

-- TRUE when the action has not been sent to this chat since p_not_since.
CREATE OR REPLACE FUNCTION claim_default_action(
  p_conversation_id UUID,
  p_action TEXT,
  p_not_since TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH claimed AS (
    INSERT INTO default_action_sends AS s (conversation_id, action, sent_at)
    VALUES (p_conversation_id, p_action, clock_timestamp())
    ON CONFLICT (conversation_id, action) DO UPDATE
      SET sent_at = EXCLUDED.sent_at
      WHERE s.sent_at < p_not_since
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;

REVOKE ALL ON FUNCTION claim_default_action(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_default_action(UUID, TEXT, TIMESTAMPTZ) TO service_role;

-- Chats, not closed, whose last customer message falls in
-- (p_after, p_before] with no agent reply since. Bot replies count as an
-- answer too unless p_ignore_bot. Chats already followed up for that same
-- message are left out, so they cannot fill the page and starve others.
CREATE OR REPLACE FUNCTION conversations_awaiting_reply(
  p_account_id UUID,
  p_channel TEXT,
  p_action TEXT,
  p_after TIMESTAMPTZ,
  p_before TIMESTAMPTZ,
  p_ignore_bot BOOLEAN,
  p_limit INTEGER
) RETURNS TABLE (
  conversation_id UUID,
  contact_id UUID,
  user_id UUID,
  last_customer_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id, c.contact_id, c.user_id, m.created_at
    FROM conversations c
    CROSS JOIN LATERAL (
      SELECT x.created_at
        FROM messages x
       WHERE x.conversation_id = c.id AND x.sender_type = 'customer'
       ORDER BY x.created_at DESC
       LIMIT 1
    ) m
   WHERE c.account_id = p_account_id
     AND c.channel = p_channel
     AND c.status <> 'closed'
     AND c.last_message_at > p_after
     AND m.created_at > p_after
     AND m.created_at <= p_before
     AND NOT EXISTS (
       SELECT 1 FROM messages r
        WHERE r.conversation_id = c.id
          AND r.created_at >= m.created_at
          AND r.status <> 'failed'
          AND (r.sender_type = 'agent' OR (r.sender_type = 'bot' AND NOT p_ignore_bot))
     )
     AND NOT EXISTS (
       SELECT 1 FROM default_action_sends s
        WHERE s.conversation_id = c.id AND s.action = p_action AND s.sent_at >= m.created_at
     )
   ORDER BY m.created_at
   LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION conversations_awaiting_reply(UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION conversations_awaiting_reply(UUID, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, INTEGER) TO service_role;
