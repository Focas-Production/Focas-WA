-- ============================================================
-- 055_ticket_triage — AI priority triage + support tickets
--
-- Every inbound customer message is read by the account's AI (the BYO
-- key from `ai_configs`) and classified high / normal / low. Each
-- conversation has at most ONE open ticket: new messages re-triage it
-- (priority only ever escalates while the ticket is open). When a
-- ticket first becomes HIGH, an approved WhatsApp template is sent to
-- a single staff "alert" number. The student is NEVER messaged by
-- this feature.
--
--   1. `triage_settings` — one row per account (on/off, alert phone,
--      alert template, extra instructions for the classifier).
--   2. `tickets` — the queue the team works from.
--
-- RLS: members read; agent+ update tickets; admin+ write settings.
-- Tickets are created only by the service-role client (webhook).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- 1) Settings -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS triage_settings (
  account_id               uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled                  boolean NOT NULL DEFAULT false,
  -- Staff number that receives the HIGH-priority alert (E.164, e.g. +9198...).
  alert_phone              text,
  -- Approved template sent to alert_phone. Body variables are filled in
  -- order: {{1}} student name, {{2}} student phone, {{3}} category,
  -- {{4}} AI summary, {{5}} latest message. Use as many as you need.
  alert_template_name      text,
  alert_template_language  text NOT NULL DEFAULT 'en',
  -- Extra business rules appended to the classifier prompt.
  instructions             text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE triage_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS triage_settings_select ON triage_settings;
CREATE POLICY triage_settings_select ON triage_settings FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS triage_settings_insert ON triage_settings;
CREATE POLICY triage_settings_insert ON triage_settings FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS triage_settings_update ON triage_settings;
CREATE POLICY triage_settings_update ON triage_settings FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON triage_settings;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON triage_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 2) Tickets ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tickets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id     uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id          uuid REFERENCES contacts(id) ON DELETE SET NULL,

  priority            text NOT NULL DEFAULT 'normal'
                        CHECK (priority IN ('high', 'normal', 'low')),
  status              text NOT NULL DEFAULT 'open'
                        CHECK (status IN ('open', 'in_progress', 'resolved')),
  category            text,
  summary             text,
  reason              text,
  last_message_text   text,
  message_count       integer NOT NULL DEFAULT 1,

  -- HIGH alert bookkeeping (sent at most once per ticket).
  alert_sent_at       timestamptz,
  alert_error         text,

  resolved_at         timestamptz,
  resolved_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  last_message_at     timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- One open (not resolved) ticket per conversation. Also makes the
-- webhook's insert race-safe: a concurrent second insert fails and the
-- loser re-reads + updates instead.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_one_open_per_conversation
  ON tickets (conversation_id) WHERE status <> 'resolved';

CREATE INDEX IF NOT EXISTS idx_tickets_account_queue
  ON tickets (account_id, status, priority, last_message_at DESC);

ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tickets_select ON tickets;
CREATE POLICY tickets_select ON tickets FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS tickets_update ON tickets;
CREATE POLICY tickets_update ON tickets FOR UPDATE
  USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS tickets_delete ON tickets;
CREATE POLICY tickets_delete ON tickets FOR DELETE
  USING (is_account_member(account_id, 'admin'));
-- No INSERT policy: only the service-role client (webhook) creates tickets.

DROP TRIGGER IF EXISTS set_updated_at ON tickets;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Realtime so the Tickets page updates live.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'tickets'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE tickets;
  END IF;
END $$;

-- 3) Usage log: allow the new 'triage' mode ------------------------------
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c
  FROM pg_constraint
  WHERE conrelid = 'ai_usage_log'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%mode%';
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ai_usage_log DROP CONSTRAINT %I', c);
  END IF;
  ALTER TABLE ai_usage_log
    ADD CONSTRAINT ai_usage_log_mode_check
    CHECK (mode IN ('auto_reply', 'draft', 'triage'));
END $$;
