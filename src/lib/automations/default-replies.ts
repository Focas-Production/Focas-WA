import type { ReplyMaterial } from '@/types'
import { engineSendMedia, engineSendText } from '@/lib/flows/meta-send'
import { OFFLINE_AFTER_MS } from '@/lib/presence'
import { supabaseAdmin } from './admin-client'
import {
  chooseReply,
  DEFAULT_ACTION_CHANNELS,
  type ChannelActions,
  type DefaultActionChannel,
  type DefaultActionSettings,
  type ReplyAction,
} from './default-actions'
import { isWithinWorkingHours } from './schedule'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** How long before the same reply may go to the same chat again. */
const QUIET_MS: Record<'off_hours' | 'no_agent_online' | 'welcome' | 'fallback', number> = {
  off_hours: 4 * HOUR,
  no_agent_online: 4 * HOUR,
  welcome: HOUR,
  // Just enough that three quick messages get one answer.
  fallback: MINUTE,
}

export interface SendTarget {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
}

/** Send one library item. `text` replaces its stored text (already
 *  interpolated by the caller). Returns Meta's message id. */
export async function sendReplyMaterial(
  material: ReplyMaterial,
  target: SendTarget,
  text: string = material.content_text ?? '',
): Promise<string> {
  if (material.kind === 'text') {
    if (!text.trim()) throw new Error('the reply material is empty')
    return (await engineSendText({ ...target, text })).whatsapp_message_id
  }
  if (!material.media_url) throw new Error('the reply material has no file')
  const sent = await engineSendMedia({
    ...target,
    kind: material.kind,
    link: material.media_url,
    caption: text || undefined,
    filename: material.filename ?? undefined,
  })
  return sent.whatsapp_message_id
}

async function loadSettings(accountId: string): Promise<DefaultActionSettings | null> {
  const { data, error } = await supabaseAdmin()
    .from('default_action_settings')
    .select('timezone, working_hours, actions')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as DefaultActionSettings | null
}

/** Claim, then send. False when it was sent too recently or cannot be. */
async function sendDefault(
  action: ReplyAction,
  materialId: string | undefined,
  target: SendTarget,
  notSince: Date,
): Promise<boolean> {
  if (!materialId) return false
  const db = supabaseAdmin()
  const { data: material, error } = await db
    .from('reply_materials')
    .select('*')
    .eq('id', materialId)
    .eq('account_id', target.accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!material) return false
  const { data: claimed, error: claimErr } = await db.rpc('claim_default_action', {
    p_conversation_id: target.conversationId,
    p_action: action,
    p_not_since: notSince.toISOString(),
  })
  if (claimErr) throw new Error(claimErr.message)
  if (claimed !== true) return false
  await sendReplyMaterial(material as ReplyMaterial, target)
  return true
}

async function anyAgentOnline(accountId: string, now: Date): Promise<boolean> {
  const { data, error } = await supabaseAdmin()
    .from('member_presence')
    .select('user_id')
    .eq('account_id', accountId)
    .eq('status', 'online')
    .gte('last_seen_at', new Date(now.getTime() - OFFLINE_AFTER_MS).toISOString())
    .limit(1)
  if (error) throw new Error(error.message)
  return (data ?? []).length > 0
}

/**
 * Before the bots run: reopen a closed chat the contact wrote back to.
 * With `keep_assignee` off, the chat also goes back to the bots. Never throws.
 */
export async function reopenClosedChat(args: {
  accountId: string
  channel: DefaultActionChannel
  conversation: { id: string; status?: string | null }
}): Promise<void> {
  if (args.conversation.status !== 'closed') return
  try {
    const reopen = (await loadSettings(args.accountId))?.actions?.[args.channel]?.reopen
    if (!reopen?.enabled) return
    const update: Record<string, unknown> = { status: 'open' }
    if (reopen.keep_assignee === false) {
      update.assigned_agent_id = null
      update.ai_autoreply_disabled = false
      update.ai_reply_count = 0
      update.ai_agent_id = null
    }
    const { error } = await supabaseAdmin()
      .from('conversations')
      .update(update)
      .eq('id', args.conversation.id)
      .eq('account_id', args.accountId)
    if (error) throw new Error(error.message)
  } catch (err) {
    console.error('[default actions] reopen failed:', err)
  }
}

/** After chatbots, rules and AI have had their turn. Never throws. */
export async function runDefaultActions(
  args: SendTarget & {
    channel: DefaultActionChannel
    firstMessage: boolean
    /** A chatbot, rule or the AI replied to this message. */
    answered: boolean
    /** A chatbot or the AI is holding the conversation. */
    botInCharge: boolean
  },
  now: Date = new Date(),
): Promise<void> {
  try {
    const settings = await loadSettings(args.accountId)
    const actions = settings?.actions?.[args.channel]
    if (!settings || !actions) return
    const db = supabaseAdmin()

    // Read now, not before the rules: one of them may have assigned it.
    const { data: conv, error } = await db
      .from('conversations')
      .select('assigned_agent_id')
      .eq('id', args.conversationId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!conv) return

    const reply = chooseReply(actions, {
      open: settings.working_hours
        ? isWithinWorkingHours(settings.working_hours, settings.timezone, now)
        : null,
      agentOnline: actions.no_agent_online?.enabled
        ? await anyAgentOnline(args.accountId, now)
        : true,
      firstMessage: args.firstMessage,
      answered: args.answered,
      assigned: !!conv.assigned_agent_id,
    })
    if (reply && reply in QUIET_MS) {
      const target: SendTarget = {
        accountId: args.accountId,
        userId: args.userId,
        conversationId: args.conversationId,
        contactId: args.contactId,
      }
      const quiet = QUIET_MS[reply as keyof typeof QUIET_MS]
      // A failed send must not stop the chat from reaching a person.
      await sendDefault(
        reply,
        actions[reply]?.material_id,
        target,
        new Date(now.getTime() - quiet),
      ).catch((err) => console.error(`[default actions] ${reply} failed:`, err))
    }

    if (!args.botInCharge && !conv.assigned_agent_id) {
      await routeToTeam(args.accountId, args.conversationId, actions)
    }
  } catch (err) {
    console.error('[default actions] failed:', err)
  }
}

async function routeToTeam(
  accountId: string,
  conversationId: string,
  actions: ChannelActions,
): Promise<void> {
  const teamId = actions.route_new?.enabled ? actions.route_new.team_id : undefined
  if (!teamId) return
  const db = supabaseAdmin()
  const { data: agentId, error } = await db.rpc('claim_next_team_member', {
    p_account_id: accountId,
    p_team_id: teamId,
  })
  if (error) throw new Error(error.message)
  if (!agentId) return
  const { error: assignErr } = await db
    .from('conversations')
    .update({ assigned_agent_id: agentId })
    .eq('id', conversationId)
    .eq('account_id', accountId)
    // An agent may have picked it up meanwhile.
    .is('assigned_agent_id', null)
  if (assignErr) throw new Error(assignErr.message)
}

/** Meta's reply window; stay clear of its edge. */
const WINDOW_MS = 24 * HOUR - 5 * MINUTE
const WINDOW_CLOSING_MS = 23 * HOUR
const FOLLOW_UPS_PER_RUN = 50

/** Cron: "still waiting" and "24 hours almost up" replies. Never throws. */
export async function sendDueFollowUps(
  now: Date = new Date(),
  deadline: number = Date.now() + 15_000,
): Promise<number> {
  let sent = 0
  const db = supabaseAdmin()
  const { data, error } = await db
    .from('default_action_settings')
    .select('account_id, timezone, working_hours, actions')
  if (error) {
    console.error('[default actions] follow-up scan failed:', error.message)
    return 0
  }

  for (const row of (data ?? []) as (DefaultActionSettings & { account_id: string })[]) {
    const open = row.working_hours
      ? isWithinWorkingHours(row.working_hours, row.timezone, now)
      : true
    for (const channel of DEFAULT_ACTION_CHANNELS) {
      const actions = row.actions?.[channel]
      const due: { action: 'waiting' | 'window_closing'; ageMs: number }[] = []
      // Overnight messages are followed up at opening time.
      if (actions?.waiting?.enabled && open) {
        due.push({ action: 'waiting', ageMs: (actions.waiting.minutes ?? 10) * MINUTE })
      }
      if (actions?.window_closing?.enabled) {
        due.push({ action: 'window_closing', ageMs: WINDOW_CLOSING_MS })
      }
      for (const { action, ageMs } of due) {
        if (Date.now() >= deadline) return sent
        const { data: chats, error: chatErr } = await db.rpc('conversations_awaiting_reply', {
          p_account_id: row.account_id,
          p_channel: channel,
          p_action: action,
          p_after: new Date(now.getTime() - WINDOW_MS).toISOString(),
          p_before: new Date(now.getTime() - ageMs).toISOString(),
          p_ignore_bot: action === 'window_closing',
          p_limit: FOLLOW_UPS_PER_RUN,
        })
        if (chatErr) {
          console.error(`[default actions] ${action} scan failed:`, chatErr.message)
          continue
        }
        for (const chat of (chats ?? []) as {
          conversation_id: string
          contact_id: string
          user_id: string
          last_customer_at: string
        }[]) {
          if (Date.now() >= deadline) return sent
          try {
            const ok = await sendDefault(
              action,
              actions?.[action]?.material_id,
              {
                accountId: row.account_id,
                userId: chat.user_id,
                conversationId: chat.conversation_id,
                contactId: chat.contact_id,
              },
              new Date(chat.last_customer_at),
            )
            if (ok) sent++
          } catch (err) {
            console.error(`[default actions] ${action} failed:`, chat.conversation_id, err)
          }
        }
      }
    }
  }
  return sent
}
