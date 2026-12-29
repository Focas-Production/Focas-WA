-- ============================================================
-- 061_rules_materials_routing.sql
--
--   1. automations.sort_order  — user-defined rule order.
--      automations.next_run_at — due time for `time_based` rules, which
--      could previously be saved but were never fired by anything.
--   2. reply_materials         — reusable text / media replies.
--   3. teams + team_members    — chat routing, with a real round robin.
--   4. default_action_settings — working hours + default replies.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- 1. Rule order + schedule ------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'automations'
      AND column_name = 'sort_order'
  ) THEN
    ALTER TABLE automations ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
    -- Oldest first: the order the engine effectively ran them in.
    -- Guarded by the column check so a re-run never undoes a user's order.
    UPDATE automations a
       SET sort_order = r.rn
      FROM (
        SELECT id, row_number() OVER (
          PARTITION BY account_id ORDER BY created_at, id
        ) AS rn
        FROM automations
      ) r
     WHERE r.id = a.id;
  END IF;
END $$;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS next_run_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_automations_account_order
  ON automations (account_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_automations_due
  ON automations (next_run_at)
  WHERE is_active = TRUE AND trigger_type = 'time_based';

-- Reorder in one statement. Ids from another account are ignored, and
-- rules missing from the list (created meanwhile) go after the listed ones.
CREATE OR REPLACE FUNCTION reorder_automations(
  p_account_id UUID,
  p_ids UUID[]
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE automations a
     SET sort_order = r.rn
    FROM (
      SELECT x.id, row_number() OVER (
        ORDER BY array_position(p_ids, x.id) NULLS LAST, x.sort_order, x.created_at
      ) AS rn
      FROM automations x
      WHERE x.account_id = p_account_id
    ) r
   WHERE r.id = a.id
     AND a.account_id = p_account_id;
$$;

REVOKE ALL ON FUNCTION reorder_automations(UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION reorder_automations(UUID, UUID[]) TO service_role;

-- 2. Reply material -------------------------------------------
CREATE TABLE IF NOT EXISTS reply_materials (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Author / audit only. SET NULL so a member leaving keeps the library.
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind TEXT NOT NULL
    CHECK (kind IN ('text', 'document', 'image', 'video', 'sticker')),
  -- Message body for 'text'; caption for image / video / document.
  content_text TEXT,
  media_url TEXT,
  filename TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT reply_materials_content_check CHECK (
    (kind = 'text' AND length(btrim(coalesce(content_text, ''))) > 0)
    OR (kind <> 'text' AND length(btrim(coalesce(media_url, ''))) > 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_reply_materials_account
  ON reply_materials (account_id, kind, created_at DESC);

-- 3. Teams ----------------------------------------------------
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_account_name
  ON teams (account_id, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS team_members (
  team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Round-robin cursor: the longest-waiting member is next.
  last_assigned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id)
);

-- Pick and stamp the next member atomically. The lock on the team row
-- serialises concurrent claims so two chats never get the same turn.
-- Members who left the account, and viewers (who cannot reply), are skipped.
CREATE OR REPLACE FUNCTION claim_next_team_member(
  p_account_id UUID,
  p_team_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM 1 FROM teams
   WHERE id = p_team_id AND account_id = p_account_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT tm.user_id INTO v_user
    FROM team_members tm
    JOIN profiles p
      ON p.user_id = tm.user_id
     AND p.account_id = p_account_id
     AND p.account_role <> 'viewer'
   WHERE tm.team_id = p_team_id
   ORDER BY tm.last_assigned_at NULLS FIRST, tm.created_at, tm.user_id
   LIMIT 1;

  IF v_user IS NOT NULL THEN
    UPDATE team_members
       SET last_assigned_at = clock_timestamp()
     WHERE team_id = p_team_id AND user_id = v_user;
  END IF;
  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION claim_next_team_member(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_next_team_member(UUID, UUID) TO service_role;

-- Same, across the whole account (round robin without a team).
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_auto_assigned_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION claim_next_account_member(p_account_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM 1 FROM accounts WHERE id = p_account_id FOR NO KEY UPDATE;
  SELECT user_id INTO v_user
    FROM profiles
   WHERE account_id = p_account_id AND account_role <> 'viewer'
   ORDER BY last_auto_assigned_at NULLS FIRST, created_at, user_id
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    UPDATE profiles SET last_auto_assigned_at = clock_timestamp()
     WHERE user_id = v_user;
  END IF;
  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION claim_next_account_member(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_next_account_member(UUID) TO service_role;

-- 4. Default actions ------------------------------------------
CREATE TABLE IF NOT EXISTS default_action_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  -- { "mon": [["09:00","18:00"]], ... }; a missing day is closed.
  -- NULL = hours not configured, so no hours-based reply is sent.
  working_hours JSONB,
  -- { "<channel>": { "<action>": { "enabled": bool, "material_id": uuid } } }
  actions JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- RLS ---------------------------------------------------------
-- Any member reads. Agents manage materials; admins manage routing and
-- account-wide defaults.
ALTER TABLE reply_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE default_action_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reply_materials_select ON reply_materials;
CREATE POLICY reply_materials_select ON reply_materials FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS reply_materials_write ON reply_materials;
CREATE POLICY reply_materials_write ON reply_materials FOR ALL
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS teams_select ON teams;
CREATE POLICY teams_select ON teams FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS teams_write ON teams;
CREATE POLICY teams_write ON teams FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS team_members_select ON team_members;
CREATE POLICY team_members_select ON team_members FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM teams t
    WHERE t.id = team_members.team_id AND is_account_member(t.account_id)
  ));
DROP POLICY IF EXISTS team_members_write ON team_members;
CREATE POLICY team_members_write ON team_members FOR ALL
  USING (EXISTS (
    SELECT 1 FROM teams t
    WHERE t.id = team_members.team_id AND is_account_member(t.account_id, 'admin')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM teams t
    WHERE t.id = team_members.team_id AND is_account_member(t.account_id, 'admin')
  ));

DROP POLICY IF EXISTS default_action_settings_select ON default_action_settings;
CREATE POLICY default_action_settings_select ON default_action_settings FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS default_action_settings_write ON default_action_settings;
CREATE POLICY default_action_settings_write ON default_action_settings FOR ALL
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON reply_materials;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON reply_materials
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON teams;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON teams
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON default_action_settings;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON default_action_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
