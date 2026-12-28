-- ============================================================
-- 060_whatsapp_outbound_calls — calling customers from the CRM
--
-- Extends 059 (run that first):
--   - new statuses for calls we place:
--       dialing → ringing → in_progress → completed
--                        └ no_answer | rejected | cancelled | failed
--   - whatsapp_calls.answer_ready: tells the agent's browser that
--     Meta's half of the audio handshake has arrived
--   - whatsapp_call_sessions.sdp_answer: that handshake (service role
--     only, deleted when the call ends)
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE whatsapp_calls
  ADD COLUMN IF NOT EXISTS answer_ready boolean NOT NULL DEFAULT false;

ALTER TABLE whatsapp_calls DROP CONSTRAINT IF EXISTS whatsapp_calls_status_check;
ALTER TABLE whatsapp_calls ADD CONSTRAINT whatsapp_calls_status_check
  CHECK (status IN ('ringing', 'connecting', 'in_progress', 'completed',
                    'missed', 'rejected', 'failed',
                    'dialing', 'no_answer', 'cancelled'));

ALTER TABLE whatsapp_call_sessions
  ADD COLUMN IF NOT EXISTS sdp_answer text,
  ALTER COLUMN sdp_offer DROP NOT NULL;
