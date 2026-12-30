-- ============================================================
-- 069_inbox_list_indexes.sql
--
-- The Inbox loads the newest 50 chats, and the menu counts unread ones.
-- Only speeds those up: nothing depends on it.
-- Idempotent — safe to run multiple times.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_conversations_newest
  ON conversations (last_message_at DESC NULLS LAST, id DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_unread
  ON conversations (account_id) WHERE unread_count > 0;
