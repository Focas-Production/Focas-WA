-- ============================================================
-- 067_flow_runs_conversation_index.sql
--
-- The Inbox shows when a chatbot started and ended in a chat, so it looks
-- runs up by conversation. Only speeds that up: nothing depends on it.
-- Idempotent — safe to run multiple times.
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_flow_runs_conversation
  ON flow_runs (conversation_id, started_at DESC);
