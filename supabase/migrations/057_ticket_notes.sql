-- ============================================================
-- 057_ticket_notes — internal staff notes on support tickets
--
-- Notes are for the team only; they are never sent to the student.
-- Written from the CRM Tickets page (agent+) and from the LMS admin
-- via the public API (`source = 'lms'`). Adding/removing a note bumps
-- the ticket's updated_at so the `ticket.updated` webhook + the LMS
-- catch-up sync carry the new note list.
--
-- All writes go through server routes; RLS only grants members read.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS ticket_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ticket_id    uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  -- CRM user who wrote it (null for LMS/API notes).
  author_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Display name at the time of writing (CRM profile name or LMS admin name).
  author_name  text,
  source       text NOT NULL DEFAULT 'crm' CHECK (source IN ('crm', 'lms')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ticket_notes_ticket
  ON ticket_notes (ticket_id, created_at);

ALTER TABLE ticket_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ticket_notes_select ON ticket_notes;
CREATE POLICY ticket_notes_select ON ticket_notes FOR SELECT
  USING (is_account_member(account_id));
-- No write policies: notes are written by server routes (service role).
