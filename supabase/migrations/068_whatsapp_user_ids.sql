-- ============================================================
-- 068_whatsapp_user_ids — customers who hide their phone number
--
-- WhatsApp usernames let a customer write without showing their number.
-- Meta then identifies them only by a business-scoped user id (BSUID,
-- e.g. "IN.1199669462526114"). This migration
--
--   1. stores that id and the username on contacts, one contact per id;
--   2. adds merge_contacts(): joins two contacts that turn out to be the
--      same person (service role only);
--   3. fills in ids already known: the ids of messages sent from the
--      WhatsApp Business app contain them. Contacts without a number that
--      share an id (one was created per message before) become one.
--
-- Contacts have phone = '' when the number is unknown (as in 051).
-- Idempotent — safe to run multiple times. Run it before deploying the code.
-- ============================================================

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS wa_user_id  text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS wa_username text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_wa_user_id
  ON contacts (account_id, wa_user_id)
  WHERE wa_user_id IS NOT NULL;

-- The BSUID inside a WhatsApp message id, or NULL when it holds a phone
-- number or can't be read. Same layout as src/lib/whatsapp/wamid.ts:
-- 0x1c 0x18 <length> <chat id> ... The fifth base64 character is Q-W when the
-- chat id starts with a letter, so phone numbers are skipped without decoding.
CREATE OR REPLACE FUNCTION public.wamid_user_id(p_wamid text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE
  v_bytes bytea;
  v_id    text;
BEGIN
  IF p_wamid IS NULL OR p_wamid !~ '^wamid\.HB..[Q-W]' THEN RETURN NULL; END IF;
  v_bytes := decode(substr(p_wamid, 7), 'base64');
  v_id := convert_from(substring(v_bytes FROM 4 FOR get_byte(v_bytes, 2)), 'UTF8');
  RETURN CASE WHEN v_id ~ '^[A-Z]{2}\.[A-Za-z0-9]{1,128}$' THEN v_id END;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- Moves everything of p_drop_id to p_keep_id, then deletes p_drop_id.
-- Values already on the kept contact win; an opt-out on either one stays.
CREATE OR REPLACE FUNCTION public.merge_contacts(p_account_id uuid, p_keep_id uuid, p_drop_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_drop   contacts%ROWTYPE;
  v_from   conversations%ROWTYPE;
  v_to     conversations%ROWTYPE;
BEGIN
  IF p_keep_id = p_drop_id THEN RETURN false; END IF;
  -- Fixed lock order, so two merges at once can't deadlock.
  PERFORM 1 FROM contacts
    WHERE account_id = p_account_id AND id IN (p_keep_id, p_drop_id)
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_drop FROM contacts WHERE id = p_drop_id AND account_id = p_account_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM contacts WHERE id = p_keep_id AND account_id = p_account_id
  ) THEN
    RETURN false;
  END IF;

  -- One running chatbot per contact: the kept contact's goes on.
  UPDATE flow_runs SET status = 'paused_by_agent', ended_at = now(), end_reason = 'contact_merged'
    WHERE contact_id = p_drop_id AND status = 'active'
      AND EXISTS (SELECT 1 FROM flow_runs k WHERE k.contact_id = p_keep_id AND k.status = 'active');

  FOR v_from IN SELECT * FROM conversations WHERE contact_id = p_drop_id LOOP
    SELECT * INTO v_to FROM conversations
      WHERE account_id = p_account_id AND contact_id = p_keep_id AND channel = v_from.channel
      ORDER BY created_at LIMIT 1;
    IF NOT FOUND THEN
      UPDATE conversations SET contact_id = p_keep_id WHERE id = v_from.id;
      CONTINUE;
    END IF;

    -- One open ticket per chat: the kept chat's stays open.
    UPDATE tickets SET status = 'resolved', resolved_at = now()
      WHERE conversation_id = v_from.id AND status <> 'resolved'
        AND EXISTS (SELECT 1 FROM tickets k WHERE k.conversation_id = v_to.id AND k.status <> 'resolved');
    DELETE FROM default_action_sends d
      WHERE d.conversation_id = v_from.id
        AND EXISTS (SELECT 1 FROM default_action_sends k
                    WHERE k.conversation_id = v_to.id AND k.action = d.action);

    UPDATE messages                  SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE message_reactions         SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE deals                     SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE flow_runs                 SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE notifications             SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE ai_usage_log              SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE tickets                   SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE default_action_sends      SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE comment_automation_events SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE sequence_enrollments      SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE wa_form_sends             SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE wa_form_responses         SET conversation_id = v_to.id WHERE conversation_id = v_from.id;
    UPDATE automation_pending_executions
      SET context = jsonb_set(context, '{conversation_id}', to_jsonb(v_to.id::text))
      WHERE contact_id = p_drop_id AND context->>'conversation_id' = v_from.id::text;

    UPDATE conversations SET
      unread_count = COALESCE(v_to.unread_count, 0) + COALESCE(v_from.unread_count, 0),
      assigned_agent_id = COALESCE(v_to.assigned_agent_id, v_from.assigned_agent_id),
      ai_autoreply_disabled = v_to.ai_autoreply_disabled OR v_from.ai_autoreply_disabled,
      ad_referral = COALESCE(v_to.ad_referral, v_from.ad_referral),
      updated_at = now()
      WHERE id = v_to.id;
    -- The chat with the latest message sets the preview and the status.
    IF v_from.last_message_at IS NOT NULL
       AND v_from.last_message_at > COALESCE(v_to.last_message_at, '-infinity') THEN
      UPDATE conversations SET
        last_message_text = v_from.last_message_text,
        last_message_at = v_from.last_message_at,
        status = v_from.status
        WHERE id = v_to.id;
    END IF;
    DELETE FROM conversations WHERE id = v_from.id;
  END LOOP;

  UPDATE sequence_enrollments e
    SET status = 'stopped', end_reason = 'manual', ended_at = now(), next_step_id = NULL, next_run_at = NULL
    WHERE e.contact_id = p_drop_id AND e.status = 'active'
      AND EXISTS (SELECT 1 FROM sequence_enrollments k
                  WHERE k.contact_id = p_keep_id AND k.sequence_id = e.sequence_id AND k.status = 'active');
  DELETE FROM contact_tags t WHERE t.contact_id = p_drop_id
    AND EXISTS (SELECT 1 FROM contact_tags k WHERE k.contact_id = p_keep_id AND k.tag_id = t.tag_id);
  DELETE FROM contact_custom_values c WHERE c.contact_id = p_drop_id
    AND EXISTS (SELECT 1 FROM contact_custom_values k
                WHERE k.contact_id = p_keep_id AND k.custom_field_id = c.custom_field_id);

  UPDATE contact_tags                  SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE contact_custom_values         SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE contact_notes                 SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE deals                         SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE broadcast_recipients          SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE automation_logs               SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE automation_pending_executions SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE flow_runs                     SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE notifications                 SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE tickets                       SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE comment_automation_events     SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE whatsapp_calls                SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE sequence_enrollments          SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE wa_form_sends                 SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE wa_form_responses             SET contact_id = p_keep_id WHERE contact_id = p_drop_id;
  UPDATE message_reactions             SET actor_id = p_keep_id
    WHERE actor_type = 'customer' AND actor_id = p_drop_id;

  -- Deleted first: its ids are unique per account and move over next.
  DELETE FROM contacts WHERE id = p_drop_id;
  UPDATE contacts SET
    phone              = CASE WHEN phone = '' THEN v_drop.phone ELSE phone END,
    name               = COALESCE(NULLIF(name, ''), v_drop.name),
    email              = COALESCE(email, v_drop.email),
    company            = COALESCE(company, v_drop.company),
    avatar_url         = COALESCE(avatar_url, v_drop.avatar_url),
    wa_user_id         = COALESCE(wa_user_id, v_drop.wa_user_id),
    wa_username        = COALESCE(wa_username, v_drop.wa_username),
    messenger_psid     = COALESCE(messenger_psid, v_drop.messenger_psid),
    instagram_igsid    = COALESCE(instagram_igsid, v_drop.instagram_igsid),
    instagram_username = COALESCE(instagram_username, v_drop.instagram_username),
    allow_campaign             = allow_campaign AND v_drop.allow_campaign,
    allow_api_templates        = allow_api_templates AND v_drop.allow_api_templates,
    allow_automation_templates = allow_automation_templates AND v_drop.allow_automation_templates,
    updated_at         = now()
    WHERE id = p_keep_id;
  RETURN true;
END;
$$;

ALTER FUNCTION public.merge_contacts(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.merge_contacts(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_contacts(uuid, uuid, uuid) TO service_role;

-- Fill in what past messages already tell us.
DO $$
DECLARE
  r RECORD;
  v_drop uuid;
BEGIN
  FOR r IN
    WITH known AS (
      -- Each contact's id, from its newest message that carries one.
      SELECT DISTINCT ON (c.id)
             c.id, c.account_id, c.created_at, m.user_id, m.created_at AS seen_at,
             c.phone = '' AND c.messenger_psid IS NULL AND c.instagram_igsid IS NULL AS nameless
      FROM (SELECT conversation_id, created_at, wamid_user_id(message_id) AS user_id
            FROM messages WHERE message_id ~ '^wamid\.HB..[Q-W]') m
      JOIN conversations v ON v.id = m.conversation_id AND v.channel = 'whatsapp'
      JOIN contacts c ON c.id = v.contact_id
      WHERE m.user_id IS NOT NULL AND c.wa_user_id IS NULL
      ORDER BY c.id, m.created_at DESC
    )
    SELECT account_id, user_id,
           -- Best first: has a number, then most recently active.
           array_agg(id ORDER BY nameless, seen_at DESC, id) AS ids,
           array_agg(id ORDER BY id) FILTER (WHERE nameless) AS nameless_ids
    FROM known GROUP BY account_id, user_id
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM contacts WHERE account_id = r.account_id AND wa_user_id = r.user_id
    );
    UPDATE contacts SET wa_user_id = r.user_id WHERE id = r.ids[1];
    -- Only contacts without a number are joined: two numbers are two contacts.
    FOREACH v_drop IN ARRAY COALESCE(r.nameless_ids, '{}') LOOP
      PERFORM merge_contacts(r.account_id, r.ids[1], v_drop);
    END LOOP;
  END LOOP;
END $$;
