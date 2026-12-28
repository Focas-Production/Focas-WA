-- ============================================================
-- 059_whatsapp_calls — WhatsApp voice calls (Cloud API Calling)
--
-- Only for numbers that are NOT in coexistence mode (Meta requires the
-- number to be on Cloud API and not in the WhatsApp Business app).
--
--   1. whatsapp_config.is_coexistence — Meta's `is_on_biz_app` flag as
--      last seen; NULL = not checked yet (treated as "calling hidden").
--      whatsapp_config.calling_enabled — the admin's on/off switch.
--   2. whatsapp_calls — call log, one row per Meta call id.
--   3. whatsapp_call_sessions — the short-lived WebRTC offer for a
--      ringing call. Deleted when the call is answered or ends, and
--      readable only by the service role.
--
-- Call audio is never stored.
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS is_coexistence boolean,
  ADD COLUMN IF NOT EXISTS calling_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS whatsapp_calls (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id        uuid REFERENCES contacts(id) ON DELETE SET NULL,
  -- Meta's call id. UNIQUE makes duplicate / out-of-order webhooks safe.
  wa_call_id        text NOT NULL UNIQUE,
  direction         text NOT NULL DEFAULT 'inbound'
                      CHECK (direction IN ('inbound', 'outbound')),
  -- Null when the caller hides their number behind a username.
  caller_phone      text,
  caller_name       text,
  status            text NOT NULL DEFAULT 'ringing'
                      CHECK (status IN ('ringing', 'connecting', 'in_progress',
                                        'completed', 'missed', 'rejected', 'failed')),
  -- Agent who answered or declined.
  handled_by        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  started_at        timestamptz NOT NULL DEFAULT now(),
  answered_at       timestamptz,
  ended_at          timestamptz,
  duration_seconds  integer,
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_calls_account
  ON whatsapp_calls (account_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_whatsapp_calls_contact
  ON whatsapp_calls (contact_id, started_at DESC);

ALTER TABLE whatsapp_calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_calls_select ON whatsapp_calls;
CREATE POLICY whatsapp_calls_select ON whatsapp_calls FOR SELECT
  USING (is_account_member(account_id));
-- No write policies: calls are written by server routes (service role).

CREATE TABLE IF NOT EXISTS whatsapp_call_sessions (
  -- Same id as whatsapp_calls.id. No FK: the offer is stored first, so
  -- it is always there by the time the ringing row reaches a browser.
  call_id     uuid PRIMARY KEY,
  sdp_offer   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- RLS on with no policies = service role only.
ALTER TABLE whatsapp_call_sessions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'whatsapp_calls'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE whatsapp_calls;
  END IF;
END $$;
