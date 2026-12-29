-- ============================================================
-- 063_chatbot_steps.sql
--
-- More chatbot steps, time delays, safe saving and statistics.
--   1. flow_nodes.node_type accepts the new step types.
--   2. flow_runs.wake_at: when a run parked on a Time Delay continues.
--   3. replace_flow_nodes(): saves a chatbot's steps in one transaction,
--      so a rejected save can no longer leave the chatbot empty.
--   4. flow_stats() / flow_step_stats(): numbers for the chatbot list and
--      the "Show performance" view.
--
-- Safe to run more than once.
-- ============================================================

ALTER TABLE flow_nodes DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;
ALTER TABLE flow_nodes ADD CONSTRAINT flow_nodes_node_type_check CHECK (
  node_type IN (
    'start', 'send_buttons', 'send_list', 'send_message', 'send_media',
    'collect_input', 'condition', 'set_tag', 'handoff', 'http_fetch', 'end',
    'send_template', 'send_cta_url', 'update_contact', 'assign',
    'chat_status', 'subscription', 'webhook', 'delay', 'start_flow',
    'ai_handover'
  )
);

ALTER TABLE flow_runs ADD COLUMN IF NOT EXISTS wake_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_flow_runs_wake
  ON flow_runs (wake_at)
  WHERE status = 'active' AND wake_at IS NOT NULL;

-- ------------------------------------------------------------
-- Save every step of a chatbot atomically. Service role only: the API
-- route checks the caller's role and ownership first.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION replace_flow_nodes(p_flow_id UUID, p_nodes JSONB)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Two people saving at once: the second waits, then wins as a whole.
  PERFORM 1 FROM flows WHERE id = p_flow_id FOR UPDATE;
  DELETE FROM flow_nodes WHERE flow_id = p_flow_id;
  INSERT INTO flow_nodes (flow_id, node_key, node_type, config, position_x, position_y)
  SELECT p_flow_id, n.node_key, n.node_type, COALESCE(n.config, '{}'::jsonb),
         COALESCE(n.position_x, 0), COALESCE(n.position_y, 0)
  FROM jsonb_to_recordset(p_nodes) AS n(
    node_key TEXT, node_type TEXT, config JSONB, position_x INTEGER, position_y INTEGER
  );
END;
$$;
REVOKE ALL ON FUNCTION replace_flow_nodes(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION replace_flow_nodes(UUID, JSONB) TO service_role;

-- ------------------------------------------------------------
-- Statistics. SECURITY INVOKER: row level security on flow_runs and
-- flow_run_events limits each caller to their own account.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION flow_stats()
RETURNS TABLE (flow_id UUID, triggered BIGINT, finished BIGINT, steps_finished BIGINT)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT r.flow_id,
         COUNT(*),
         COUNT(*) FILTER (WHERE r.status IN ('completed', 'handed_off')),
         COALESCE(SUM(e.steps), 0)::BIGINT
  FROM flow_runs r
  LEFT JOIN LATERAL (
    -- DISTINCT: some steps log more than one node_entered row.
    SELECT COUNT(DISTINCT ev.node_key) AS steps
    FROM flow_run_events ev
    WHERE ev.flow_run_id = r.id AND ev.event_type = 'node_entered'
  ) e ON TRUE
  GROUP BY r.flow_id;
$$;

CREATE OR REPLACE FUNCTION flow_step_stats(p_flow_id UUID)
RETURNS TABLE (node_key TEXT, reached BIGINT, replied BIGINT, failed BIGINT)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT ev.node_key,
         COUNT(DISTINCT ev.flow_run_id) FILTER (WHERE ev.event_type = 'node_entered'),
         COUNT(DISTINCT ev.flow_run_id) FILTER (WHERE ev.event_type = 'reply_received'),
         COUNT(DISTINCT ev.flow_run_id) FILTER (WHERE ev.event_type = 'error')
  FROM flow_run_events ev
  JOIN flow_runs r ON r.id = ev.flow_run_id
  WHERE r.flow_id = p_flow_id AND ev.node_key IS NOT NULL
  GROUP BY ev.node_key;
$$;
REVOKE ALL ON FUNCTION flow_stats() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION flow_step_stats(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION flow_stats() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION flow_step_stats(UUID) TO authenticated, service_role;
