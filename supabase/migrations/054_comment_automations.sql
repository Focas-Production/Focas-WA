-- ============================================================
-- 054_comment_automations — Comment → DM automations
--
-- When someone comments on an Instagram post/reel or a Facebook Page
-- post, reply publicly under the comment and/or send them a private
-- DM ("private reply"), optionally behind a button tap and a
-- follow-gate. The DM is the hook that opens a conversation in the
-- shared inbox.
--
--   1. `comment_automations` — the rules. One rule belongs to one
--      connected `social_channels` row (an Instagram account, or the
--      Messenger row that represents the Facebook Page).
--   2. `comment_automation_events` — one row per comment a rule
--      acted on (or deliberately skipped). Doubles as:
--        * the idempotency claim — UNIQUE (channel, comment_id)
--          swallows Meta redeliveries;
--        * the "once per user per post" lock — a partial UNIQUE index
--          on `dedupe_key`, so two comments from the same person
--          racing each other can't both get a DM;
--        * the retry queue — status 'retry' + next_attempt_at, drained
--          by the automations cron;
--        * the button-tap lookup — the DM's quick-reply payload
--          carries the event id.
--   3. `bump_comment_automation_stat` — atomic counter increments
--      (same reasoning as 007).
--
-- RLS: members read; agent+ write rules (same bar as automations).
-- Events are written only by the service-role client.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- 1) Rules --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comment_automations (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by             uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- NULL while the channel is disconnected; POST /api/social/channels
  -- re-links rules by (channel, channel_external_id) on reconnect, so
  -- disconnecting a Page never destroys its rules.
  social_channel_id      uuid REFERENCES social_channels(id) ON DELETE SET NULL,
  channel                text NOT NULL CHECK (channel IN ('instagram', 'messenger')),
  channel_external_id    text NOT NULL,
  name                   text NOT NULL,
  is_active              boolean NOT NULL DEFAULT false,

  -- Which posts
  post_scope             text NOT NULL DEFAULT 'any'
                           CHECK (post_scope IN ('any', 'specific')),
  post_ids               text[] NOT NULL DEFAULT '{}',
  -- Cached previews for the UI: [{id, caption, thumbnail_url, permalink, media_type, timestamp}]
  posts                  jsonb NOT NULL DEFAULT '[]'::jsonb,

  -- Which comments
  match_mode             text NOT NULL DEFAULT 'any'
                           CHECK (match_mode IN ('any', 'keywords')),
  keywords               text[] NOT NULL DEFAULT '{}',
  exclude_keywords       text[] NOT NULL DEFAULT '{}',
  include_replies        boolean NOT NULL DEFAULT false,
  once_per_user          boolean NOT NULL DEFAULT true,

  -- Public reply under the comment (one variant picked at random)
  public_reply_enabled   boolean NOT NULL DEFAULT true,
  public_replies         text[] NOT NULL DEFAULT '{}',

  -- Private DM
  dm_enabled             boolean NOT NULL DEFAULT true,
  dm_text                text,
  -- When set, the DM carries a quick-reply button; the link message
  -- goes out only after the tap. NULL → link message is folded into
  -- the opening DM.
  dm_button_title        text,
  link_text              text,
  link_url               text,

  -- Follow gate (Instagram only): before the link, check the person
  -- follows the account; if not, send follow_gate_text + a retry button.
  require_follow         boolean NOT NULL DEFAULT false,
  follow_gate_text       text,
  follow_gate_button     text,

  -- Tags applied to the commenter's contact (fires tag_added automations)
  tag_ids                uuid[] NOT NULL DEFAULT '{}',

  -- Counters (bumped atomically via bump_comment_automation_stat)
  comments_matched       integer NOT NULL DEFAULT 0,
  public_replies_sent    integer NOT NULL DEFAULT 0,
  dms_sent               integer NOT NULL DEFAULT 0,
  button_taps            integer NOT NULL DEFAULT 0,
  links_sent             integer NOT NULL DEFAULT 0,
  last_triggered_at      timestamptz,

  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_comment_automations_relink
  ON comment_automations (account_id, channel, channel_external_id);

CREATE INDEX IF NOT EXISTS idx_comment_automations_account
  ON comment_automations (account_id, created_at DESC);
-- Webhook hot path: active rules for the channel a comment arrived on.
CREATE INDEX IF NOT EXISTS idx_comment_automations_active_channel
  ON comment_automations (social_channel_id) WHERE is_active = true;

ALTER TABLE comment_automations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comment_automations_select ON comment_automations;
CREATE POLICY comment_automations_select ON comment_automations FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS comment_automations_insert ON comment_automations;
CREATE POLICY comment_automations_insert ON comment_automations FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS comment_automations_update ON comment_automations;
CREATE POLICY comment_automations_update ON comment_automations FOR UPDATE
  USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS comment_automations_delete ON comment_automations;
CREATE POLICY comment_automations_delete ON comment_automations FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at ON comment_automations;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON comment_automations
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 2) Events -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comment_automation_events (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  automation_id        uuid REFERENCES comment_automations(id) ON DELETE CASCADE,
  social_channel_id    uuid REFERENCES social_channels(id) ON DELETE SET NULL,
  channel              text NOT NULL CHECK (channel IN ('instagram', 'messenger')),

  comment_id           text NOT NULL,
  post_id              text,
  parent_comment_id    text,
  commenter_id         text,
  commenter_username   text,
  commenter_name       text,
  comment_text         text,

  -- "{automation}:{post}:{commenter}" when once_per_user applies.
  dedupe_key           text,

  status               text NOT NULL DEFAULT 'processing'
                         CHECK (status IN ('processing', 'retry', 'completed', 'partial', 'failed', 'skipped')),
  skip_reason          text,

  public_reply_id      text,
  public_reply_error   text,
  dm_message_id        text,
  dm_error             text,
  -- PSID / IGSID Meta returns from the private reply.
  recipient_id         text,
  contact_id           uuid REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id      uuid REFERENCES conversations(id) ON DELETE SET NULL,

  button_tapped_at     timestamptz,
  follow_gate_hits     integer NOT NULL DEFAULT 0,
  link_sent_at         timestamptz,

  attempts             integer NOT NULL DEFAULT 0,
  next_attempt_at      timestamptz,

  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),

  -- Comment ids are globally unique per platform.
  CONSTRAINT comment_automation_events_comment_unique UNIQUE (channel, comment_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_comment_automation_events_dedupe
  ON comment_automation_events (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_comment_automation_events_automation
  ON comment_automation_events (automation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comment_automation_events_retry
  ON comment_automation_events (next_attempt_at)
  WHERE status IN ('retry', 'processing');

ALTER TABLE comment_automation_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS comment_automation_events_select ON comment_automation_events;
CREATE POLICY comment_automation_events_select ON comment_automation_events FOR SELECT
  USING (is_account_member(account_id));
-- No write policies: only the service-role client writes events.

DROP TRIGGER IF EXISTS set_updated_at ON comment_automation_events;
CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON comment_automation_events
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 3) Atomic counters ----------------------------------------------------
CREATE OR REPLACE FUNCTION bump_comment_automation_stat(
  p_automation_id uuid,
  p_stat text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_stat = 'comments_matched' THEN
    UPDATE comment_automations
       SET comments_matched = comments_matched + 1, last_triggered_at = now()
     WHERE id = p_automation_id;
  ELSIF p_stat = 'public_replies_sent' THEN
    UPDATE comment_automations SET public_replies_sent = public_replies_sent + 1 WHERE id = p_automation_id;
  ELSIF p_stat = 'dms_sent' THEN
    UPDATE comment_automations SET dms_sent = dms_sent + 1 WHERE id = p_automation_id;
  ELSIF p_stat = 'button_taps' THEN
    UPDATE comment_automations SET button_taps = button_taps + 1 WHERE id = p_automation_id;
  ELSIF p_stat = 'links_sent' THEN
    UPDATE comment_automations SET links_sent = links_sent + 1 WHERE id = p_automation_id;
  ELSE
    RAISE EXCEPTION 'unknown stat %', p_stat;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION bump_comment_automation_stat(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION bump_comment_automation_stat(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION bump_comment_automation_stat(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION bump_comment_automation_stat(uuid, text) TO service_role;
