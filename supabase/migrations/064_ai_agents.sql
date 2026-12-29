-- ============================================================
-- 064_ai_agents.sql — several AI support agents per account
--
--   ai_agents                   name, language, instructions, on/off
--   ai_knowledge_documents      + agent_id (NULL = every agent may use it),
--                               where it came from (typed, file, webpage)
--   conversations.ai_agent_id   the agent a rule or chatbot started here;
--                               NULL = the account's general assistant
--
-- The search functions gain p_agent_id. It has a default, so the previous
-- app version keeps working while a deploy is in progress.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_agents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description   text CHECK (char_length(description) <= 250),
  -- 'auto' = answer in the customer's language, else a language code.
  language      text NOT NULL DEFAULT 'auto' CHECK (char_length(language) <= 12),
  instructions  text CHECK (char_length(instructions) <= 8000),
  is_active     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, account_id)
);

CREATE INDEX IF NOT EXISTS ai_agents_account_id_idx ON ai_agents (account_id);

ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_agents_select ON ai_agents;
CREATE POLICY ai_agents_select ON ai_agents FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS ai_agents_insert ON ai_agents;
CREATE POLICY ai_agents_insert ON ai_agents FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_agents_update ON ai_agents;
CREATE POLICY ai_agents_update ON ai_agents FOR UPDATE
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_agents_delete ON ai_agents;
CREATE POLICY ai_agents_delete ON ai_agents FOR DELETE
  USING (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.touch_ai_agents()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS ai_agents_updated_at ON ai_agents;
CREATE TRIGGER ai_agents_updated_at
  BEFORE UPDATE ON ai_agents
  FOR EACH ROW EXECUTE FUNCTION public.touch_ai_agents();

-- ------------------------------------------------------------
-- Knowledge: whose it is, and where it came from
-- ------------------------------------------------------------
ALTER TABLE ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS agent_id   uuid,
  ADD COLUMN IF NOT EXISTS source     text NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS source_url text;

ALTER TABLE ai_knowledge_documents
  DROP CONSTRAINT IF EXISTS ai_knowledge_documents_source_check;
ALTER TABLE ai_knowledge_documents
  ADD CONSTRAINT ai_knowledge_documents_source_check
  CHECK (source IN ('text', 'file', 'webpage'));

-- Both columns, so a document can't belong to another account's agent.
ALTER TABLE ai_knowledge_documents
  DROP CONSTRAINT IF EXISTS ai_knowledge_documents_agent_fkey;
ALTER TABLE ai_knowledge_documents
  ADD CONSTRAINT ai_knowledge_documents_agent_fkey
  FOREIGN KEY (agent_id, account_id)
  REFERENCES ai_agents (id, account_id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS ai_knowledge_documents_agent_id_idx
  ON ai_knowledge_documents (agent_id) WHERE agent_id IS NOT NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_agent_id uuid REFERENCES ai_agents(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS conversations_ai_agent_id_idx
  ON conversations (ai_agent_id) WHERE ai_agent_id IS NOT NULL;

-- ------------------------------------------------------------
-- Search. An agent sees its own documents plus the shared ones; without
-- an agent only the shared ones are searched.
-- SECURITY INVOKER as in 032: RLS scopes signed-in callers.
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid, text, integer);
DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid, text, integer);

-- The old version needed every word of the customer's message in one
-- excerpt, so a normal question ("what is the fee for CA foundation?")
-- found nothing. Now any word counts, and rare words count most.
CREATE OR REPLACE FUNCTION public.match_ai_knowledge_fts(
  p_account_id  uuid,
  p_query       text,
  p_match_count integer,
  p_agent_id    uuid DEFAULT NULL
)
RETURNS TABLE (id uuid, content text, rank real) AS $$
  WITH scope AS MATERIALIZED (
    SELECT c.id, c.fts
    FROM ai_knowledge_chunks c
    JOIN ai_knowledge_documents d ON d.id = c.document_id
    WHERE c.account_id = p_account_id
      AND (d.agent_id IS NULL OR d.agent_id = p_agent_id)
  ),
  total AS (SELECT count(*)::numeric AS n FROM scope),
  words AS MATERIALIZED (
    SELECT lexeme
    FROM unnest(to_tsvector('simple', left(p_query, 2000)))
    WHERE char_length(lexeme) > 1
    LIMIT 40
  ),
  hits AS (
    SELECT s.id, u.lexeme, count(*) OVER (PARTITION BY u.lexeme) AS df
    FROM scope s, unnest(s.fts) u
    WHERE u.lexeme IN (SELECT lexeme FROM words)
  ),
  scored AS (
    SELECT h.id, sum(ln(1 + total.n / h.df)) AS score
    FROM hits h, total
    -- In a larger knowledge base a word found in most excerpts ("the",
    -- "is") says nothing about which excerpt is relevant.
    WHERE total.n < 10 OR h.df <= total.n / 2
    GROUP BY h.id
    ORDER BY score DESC, h.id
    LIMIT GREATEST(p_match_count, 0)
  )
  SELECT c.id, c.content, x.score::real AS rank
  FROM scored x JOIN ai_knowledge_chunks c ON c.id = x.id
  ORDER BY x.score DESC, c.id;
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.match_ai_knowledge_semantic(
  p_account_id      uuid,
  p_query_embedding text,
  p_match_count     integer,
  p_agent_id        uuid DEFAULT NULL
)
RETURNS TABLE (id uuid, content text, distance real) AS $$
  -- MATERIALIZED: rank exactly within this account. The shared vector
  -- index returns the nearest rows of ALL accounts and filters
  -- afterwards, which can leave a small account with no result.
  WITH scope AS MATERIALIZED (
    SELECT c.id, c.content, c.embedding
    FROM ai_knowledge_chunks c
    JOIN ai_knowledge_documents d ON d.id = c.document_id
    WHERE c.account_id = p_account_id
      AND c.embedding IS NOT NULL
      AND (d.agent_id IS NULL OR d.agent_id = p_agent_id)
  )
  SELECT s.id, s.content,
         (s.embedding <=> p_query_embedding::vector(1536))::real AS distance
  FROM scope s
  ORDER BY distance
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

REVOKE ALL ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
