-- ============================================================
-- 066_whatsapp_forms.sql — WhatsApp Flows, ad details, Google Sheets
--
-- Meta calls these "Flows", a name this CRM already uses for chatbots, so
-- in the database and the code they are "forms".
--
--   wa_forms             the form, its questions and its state at Meta
--   wa_form_sends        one row per form sent; its id is the flow_token,
--                        which is how an answer is matched to its contact
--   wa_form_responses    answers, readable (option titles, not ids)
--   conversations.ad_referral   the ad a customer last came from
--   google_connections   service account used by the Google Sheets step
--
-- Reads go through RLS; every write goes through the service role.
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS wa_forms (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  category       text NOT NULL DEFAULT 'OTHER' CHECK (category IN (
                   'SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION',
                   'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER')),
  status         text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'published', 'retired')),
  -- NULL for a form made elsewhere and only listed here.
  screens        jsonb,
  meta_flow_id   text,
  -- The form asks a server of its own for its first screen.
  has_endpoint   boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, meta_flow_id),
  UNIQUE (id, account_id)
);

CREATE TABLE IF NOT EXISTS wa_form_sends (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  form_id          uuid NOT NULL,
  contact_id       uuid REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id  uuid REFERENCES conversations(id) ON DELETE SET NULL,
  flow_run_id      uuid REFERENCES flow_runs(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (form_id, account_id) REFERENCES wa_forms (id, account_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS wa_form_sends_form_idx ON wa_form_sends (form_id);

CREATE TABLE IF NOT EXISTS wa_form_responses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  form_id          uuid NOT NULL,
  send_id          uuid REFERENCES wa_form_sends(id) ON DELETE SET NULL,
  contact_id       uuid REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id  uuid REFERENCES conversations(id) ON DELETE SET NULL,
  -- Kept here so a response still says who answered once the contact is gone.
  phone            text,
  contact_name     text,
  answers          jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Meta repeats webhooks: the same message is stored once.
  message_id       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, message_id),
  FOREIGN KEY (form_id, account_id) REFERENCES wa_forms (id, account_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS wa_form_responses_form_idx
  ON wa_form_responses (form_id, created_at DESC);

ALTER TABLE wa_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_form_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_form_responses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wa_forms_select ON wa_forms;
CREATE POLICY wa_forms_select ON wa_forms FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS wa_form_sends_select ON wa_form_sends;
CREATE POLICY wa_form_sends_select ON wa_form_sends FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS wa_form_responses_select ON wa_form_responses;
CREATE POLICY wa_form_responses_select ON wa_form_responses FOR SELECT USING (is_account_member(account_id));

-- SECURITY INVOKER: row level security limits callers to their account.
-- "completed" counts forms, not answers: a form can be sent in twice.
CREATE OR REPLACE FUNCTION wa_form_stats()
RETURNS TABLE (form_id uuid, triggered bigint, completed bigint, responses bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT f.id,
         (SELECT count(*) FROM wa_form_sends s WHERE s.form_id = f.id),
         (SELECT count(DISTINCT r.send_id) FROM wa_form_responses r WHERE r.form_id = f.id),
         (SELECT count(*) FROM wa_form_responses r WHERE r.form_id = f.id)
  FROM wa_forms f;
$$;

-- One page of answers, searched across name, phone and every answer.
CREATE OR REPLACE FUNCTION search_wa_form_responses(
  p_form_id uuid,
  p_query text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid, contact_id uuid, conversation_id uuid, phone text, contact_name text,
  answers jsonb, created_at timestamptz, total bigint
)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT r.id, r.contact_id, r.conversation_id, r.phone, r.contact_name,
         r.answers, r.created_at, count(*) OVER ()
  FROM wa_form_responses r
  WHERE r.form_id = p_form_id
    AND (p_from IS NULL OR r.created_at >= p_from)
    AND (p_to IS NULL OR r.created_at < p_to)
    AND (
      COALESCE(btrim(p_query), '') = ''
      -- strpos, not LIKE: % and _ in the search box mean themselves.
      OR strpos(lower(COALESCE(r.contact_name, '')), lower(btrim(p_query))) > 0
      OR strpos(COALESCE(r.phone, ''), btrim(p_query)) > 0
      OR EXISTS (
        SELECT 1 FROM jsonb_each_text(r.answers) a
        WHERE strpos(lower(a.value), lower(btrim(p_query))) > 0
      )
    )
  ORDER BY r.created_at DESC, r.id
  LIMIT LEAST(GREATEST(p_limit, 1), 1000) OFFSET GREATEST(p_offset, 0);
$$;

-- ------------------------------------------------------------
-- New chatbot steps
-- ------------------------------------------------------------
ALTER TABLE flow_nodes DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;
ALTER TABLE flow_nodes ADD CONSTRAINT flow_nodes_node_type_check CHECK (
  node_type IN (
    'start', 'send_buttons', 'send_list', 'send_message', 'send_media',
    'collect_input', 'condition', 'set_tag', 'handoff', 'http_fetch', 'end',
    'send_template', 'send_cta_url', 'update_contact', 'assign',
    'chat_status', 'subscription', 'webhook', 'delay', 'start_flow',
    'ai_handover', 'send_form', 'send_catalog', 'collect_utm', 'google_sheet'
  )
);

-- { source_url, source_id, headline, body, ctwa_clid, …, at }
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ad_referral jsonb;

-- ------------------------------------------------------------
-- Google Sheets: each account brings its own service account.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS google_connections (
  account_id    uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  client_email  text NOT NULL,
  -- Encrypted like the WhatsApp token.
  private_key   text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- No policy on purpose: only the server may read the key.
ALTER TABLE google_connections ENABLE ROW LEVEL SECURITY;
