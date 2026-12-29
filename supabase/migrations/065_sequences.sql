-- ============================================================
-- 065_sequences.sql — sequences (drip campaigns)
--
--   sequences              name, on/off, stop on reply, sending hours
--   sequence_steps         message + how long to wait before it
--   sequence_enrollments   one contact going through one sequence
--   sequence_sends         what happened at each step
--
-- The cron route claims due steps with claim_due_sequence_steps(), which
-- moves the contact on BEFORE the message goes out: after a crash one
-- message may be missing, but none is ever sent twice.
--
-- Reads go through RLS; every write goes through the service role.
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS sequences (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  is_active      boolean NOT NULL DEFAULT false,
  stop_on_reply  boolean NOT NULL DEFAULT true,
  -- All three set, or none (= any time of day).
  send_from      time,
  send_to        time,
  timezone       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sequences_hours_check CHECK (
    num_nulls(send_from, send_to, timezone) IN (0, 3)
    AND (send_from IS NULL OR send_from <> send_to)
  )
);
CREATE INDEX IF NOT EXISTS sequences_account_id_idx ON sequences (account_id);

CREATE TABLE IF NOT EXISTS sequence_steps (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id    uuid NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  position       integer NOT NULL,
  delay_minutes  integer NOT NULL CHECK (delay_minutes BETWEEN 0 AND 525600),
  step_type      text NOT NULL CHECK (step_type IN ('send_template', 'send_message', 'send_material')),
  step_config    jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS sequence_steps_sequence_idx ON sequence_steps (sequence_id, position);

CREATE TABLE IF NOT EXISTS sequence_enrollments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sequence_id      uuid NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  contact_id       uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  conversation_id  uuid REFERENCES conversations(id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'completed', 'stopped')),
  -- Why it stopped: replied, opted_out, manual, rule.
  end_reason       text,
  next_step_id     uuid REFERENCES sequence_steps(id) ON DELETE SET NULL,
  next_run_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz
);
-- A contact can go through a sequence again, but not twice at once.
CREATE UNIQUE INDEX IF NOT EXISTS sequence_enrollments_one_active
  ON sequence_enrollments (sequence_id, contact_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS sequence_enrollments_due
  ON sequence_enrollments (next_run_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS sequence_enrollments_list
  ON sequence_enrollments (sequence_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sequence_enrollments_contact
  ON sequence_enrollments (contact_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS sequence_sends (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  sequence_id    uuid NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  enrollment_id  uuid NOT NULL REFERENCES sequence_enrollments(id) ON DELETE CASCADE,
  step_id        uuid REFERENCES sequence_steps(id) ON DELETE SET NULL,
  status         text NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  detail         text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sequence_sends_sequence_idx ON sequence_sends (sequence_id, step_id);
CREATE INDEX IF NOT EXISTS sequence_sends_enrollment_idx ON sequence_sends (enrollment_id, created_at DESC);

ALTER TABLE sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE sequence_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE sequence_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sequence_sends ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sequences_select ON sequences;
CREATE POLICY sequences_select ON sequences FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS sequence_steps_select ON sequence_steps;
CREATE POLICY sequence_steps_select ON sequence_steps FOR SELECT
  USING (EXISTS (SELECT 1 FROM sequences s WHERE s.id = sequence_id AND is_account_member(s.account_id)));
DROP POLICY IF EXISTS sequence_enrollments_select ON sequence_enrollments;
CREATE POLICY sequence_enrollments_select ON sequence_enrollments FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS sequence_sends_select ON sequence_sends;
CREATE POLICY sequence_sends_select ON sequence_sends FOR SELECT
  USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Save every step at once. Steps keep their id, so people already in the
-- sequence stay at the same message when steps are added or moved. Whoever
-- was waiting for a removed step continues with the one that came after it.
-- p_steps: [{ id?, delay_minutes, step_type, step_config }]
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_sequence_steps(p_sequence_id uuid, p_steps jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  kept uuid[];
BEGIN
  -- Same lock as claiming, so no step is claimed halfway through a save.
  PERFORM 1 FROM sequences WHERE id = p_sequence_id FOR UPDATE;

  SELECT coalesce(array_agg(s.id), '{}') INTO kept
  FROM sequence_steps s
  JOIN jsonb_array_elements(p_steps) e ON e->>'id' = s.id::text
  WHERE s.sequence_id = p_sequence_id;

  UPDATE sequence_enrollments en
  SET next_step_id = (
        SELECT n.id FROM sequence_steps n
        WHERE n.sequence_id = p_sequence_id AND n.position > old.position AND n.id = ANY (kept)
        ORDER BY n.position LIMIT 1
      )
  FROM sequence_steps old
  WHERE en.sequence_id = p_sequence_id AND en.status = 'active'
    AND old.id = en.next_step_id AND NOT old.id = ANY (kept);

  DELETE FROM sequence_steps WHERE sequence_id = p_sequence_id AND NOT id = ANY (kept);

  INSERT INTO sequence_steps (id, sequence_id, position, delay_minutes, step_type, step_config)
  SELECT CASE WHEN (e->>'id') = ANY (kept::text[]) THEN (e->>'id')::uuid ELSE gen_random_uuid() END,
         p_sequence_id, ord - 1, (e->>'delay_minutes')::integer, e->>'step_type',
         coalesce(e->'step_config', '{}'::jsonb)
  FROM jsonb_array_elements(p_steps) WITH ORDINALITY AS t(e, ord)
  ON CONFLICT (id) DO UPDATE
    SET position = excluded.position, delay_minutes = excluded.delay_minutes,
        step_type = excluded.step_type, step_config = excluded.step_config;
END;
$$;

-- ------------------------------------------------------------
-- Add contacts: the given ids, or everyone with a tag. Skips people who are
-- already in it or don't want campaigns. Returns how many were added.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enroll_in_sequence(
  p_sequence_id     uuid,
  p_contact_ids     uuid[],
  p_tag_id          uuid DEFAULT NULL,
  p_conversation_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql SECURITY INVOKER SET search_path = public
AS $$
  WITH first AS (
    SELECT s.account_id, st.id, st.delay_minutes
    FROM sequences s JOIN sequence_steps st ON st.sequence_id = s.id
    WHERE s.id = p_sequence_id AND s.is_active
    ORDER BY st.position LIMIT 1
  ),
  added AS (
    INSERT INTO sequence_enrollments
      (account_id, sequence_id, contact_id, conversation_id, next_step_id, next_run_at)
    SELECT f.account_id, p_sequence_id, c.id, p_conversation_id, f.id,
           now() + make_interval(mins => f.delay_minutes)
    FROM first f JOIN contacts c ON c.account_id = f.account_id
    WHERE c.allow_campaign
      AND (c.id = ANY (coalesce(p_contact_ids, '{}'))
           OR EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id = p_tag_id))
    ON CONFLICT (sequence_id, contact_id) WHERE status = 'active' DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer FROM added;
$$;

-- ------------------------------------------------------------
-- Take the due steps and move each contact on to the next one.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_sequence_steps(p_limit integer)
RETURNS TABLE (
  enrollment_id uuid, account_id uuid, sequence_id uuid, user_id uuid,
  contact_id uuid, conversation_id uuid, step_id uuid, step_type text, step_config jsonb
)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  r record;
  step sequence_steps;
  following sequence_steps;
  here timestamp;
BEGIN
  FOR r IN
    SELECT en.id, en.account_id, en.sequence_id, s.user_id, en.contact_id, en.conversation_id,
           en.next_step_id, s.send_from, s.send_to, s.timezone
    FROM sequence_enrollments en
    JOIN sequences s ON s.id = en.sequence_id AND s.is_active
    WHERE en.status = 'active' AND en.next_run_at <= now()
    ORDER BY en.next_run_at
    LIMIT p_limit
    FOR UPDATE OF en SKIP LOCKED
    FOR SHARE OF s SKIP LOCKED
  LOOP
    IF r.timezone IS NOT NULL THEN
      here := now() AT TIME ZONE r.timezone;
      IF NOT (CASE WHEN r.send_from < r.send_to
                   THEN here::time >= r.send_from AND here::time < r.send_to
                   ELSE here::time >= r.send_from OR here::time < r.send_to END) THEN
        UPDATE sequence_enrollments en
        SET next_run_at = (CASE WHEN here::time < r.send_from THEN here::date ELSE here::date + 1 END
                           + r.send_from) AT TIME ZONE r.timezone
        WHERE en.id = r.id;
        CONTINUE;
      END IF;
    END IF;

    SELECT * INTO step FROM sequence_steps st WHERE st.id = r.next_step_id;
    following := NULL;
    IF step.id IS NOT NULL THEN
      SELECT * INTO following FROM sequence_steps st
      WHERE st.sequence_id = r.sequence_id AND st.position > step.position
      ORDER BY st.position LIMIT 1;
    END IF;

    UPDATE sequence_enrollments en
    SET next_step_id = following.id,
        next_run_at  = now() + make_interval(mins => following.delay_minutes),
        status       = CASE WHEN following.id IS NULL THEN 'completed' ELSE 'active' END,
        ended_at     = CASE WHEN following.id IS NULL THEN now() END
    WHERE en.id = r.id;

    IF step.id IS NOT NULL THEN
      enrollment_id := r.id; account_id := r.account_id; sequence_id := r.sequence_id;
      user_id := r.user_id; contact_id := r.contact_id; conversation_id := r.conversation_id;
      step_id := step.id; step_type := step.step_type; step_config := step.step_config;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.stop_sequences_on_reply(p_account_id uuid, p_contact_id uuid)
RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = public
AS $$
  UPDATE sequence_enrollments en
  SET status = 'stopped', end_reason = 'replied', ended_at = now(),
      next_step_id = NULL, next_run_at = NULL
  FROM sequences s
  WHERE s.id = en.sequence_id AND s.stop_on_reply
    AND en.account_id = p_account_id AND en.contact_id = p_contact_id AND en.status = 'active';
$$;

-- Numbers for the list and the editor. Invoker rights: RLS picks the account.
CREATE OR REPLACE FUNCTION public.sequence_stats()
RETURNS TABLE (sequence_id uuid, steps bigint, active bigint, completed bigint, stopped bigint, sent bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  SELECT s.id,
         (SELECT count(*) FROM sequence_steps st WHERE st.sequence_id = s.id),
         count(en.id) FILTER (WHERE en.status = 'active'),
         count(en.id) FILTER (WHERE en.status = 'completed'),
         count(en.id) FILTER (WHERE en.status = 'stopped'),
         (SELECT count(*) FROM sequence_sends x WHERE x.sequence_id = s.id AND x.status = 'sent')
  FROM sequences s LEFT JOIN sequence_enrollments en ON en.sequence_id = s.id
  GROUP BY s.id;
$$;

CREATE OR REPLACE FUNCTION public.sequence_step_stats(p_sequence_id uuid)
RETURNS TABLE (step_id uuid, sent bigint, skipped bigint, failed bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  SELECT x.step_id,
         count(*) FILTER (WHERE x.status = 'sent'),
         count(*) FILTER (WHERE x.status = 'skipped'),
         count(*) FILTER (WHERE x.status = 'failed')
  FROM sequence_sends x
  WHERE x.sequence_id = p_sequence_id AND x.step_id IS NOT NULL
  GROUP BY x.step_id;
$$;

REVOKE ALL ON FUNCTION public.replace_sequence_steps(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enroll_in_sequence(uuid, uuid[], uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_due_sequence_steps(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stop_sequences_on_reply(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_sequence_steps(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.enroll_in_sequence(uuid, uuid[], uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_due_sequence_steps(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.stop_sequences_on_reply(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.sequence_stats() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sequence_step_stats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sequence_stats() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sequence_step_stats(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
