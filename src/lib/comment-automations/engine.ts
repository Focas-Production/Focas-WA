// ============================================================
// Comment automations engine (server-only, service-role).
//
//   processCommentChange          — webhook entry point for one
//                                   `entry[].changes[]` item.
//   handleCommentAutomationTap    — the person tapped the DM button.
//   drainCommentAutomationRetries — cron: retry transient failures and
//                                   recover rows a crashed run left in
//                                   'processing'.
//
// Lifecycle of one comment:
//   1. Parse → ignore our own comments (reply loops) → pick the most
//      specific active rule.
//   2. Claim: INSERT an event row. UNIQUE (channel, comment_id) makes a
//      Meta redelivery a no-op; the partial UNIQUE on dedupe_key makes
//      "once per user per post" race-safe.
//   3. Public reply under the comment (random variant).
//   4. Private reply DM (optionally with a button). Meta returns the
//      PSID / IGSID → contact + conversation are created, the DM is
//      copied into the inbox thread, tags are applied.
//   5. Outcome → completed / partial / failed, or 'retry' with backoff
//      when Meta throttled us or was down.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { supabaseAdmin } from '@/lib/flows/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  GraphApiError,
  checkInstagramFollows,
  isTransientGraphError,
  replyToComment,
  sendPrivateReply,
} from '@/lib/social/graph-api'
import { engineSendSocial, resolveSocialTarget } from '@/lib/social/send'
import {
  CHANNEL_ROW_COLUMNS,
  findOrCreateContact,
  findOrCreateConversation,
  ownerUserId,
  type ChannelRow,
} from '@/lib/social/identity'
import type { InteractiveButtonsPayload } from '@/lib/whatsapp/interactive'
import {
  PRIVATE_REPLY_WINDOW_MS,
  buildTemplateVars,
  composeLinkMessage,
  composeOpeningDm,
  composeOpeningDmWithoutButton,
  dedupeKey,
  nextAttemptAt,
  parseCommentChange,
  parseTapPayload,
  pickRule,
  pickVariant,
  renderTemplate,
  type InboundComment,
  type SocialChange,
  type TemplateVars,
} from './match'
import type { CommentAutomation, CommentAutomationEvent } from './types'

export { isCommentAutomationPayload, type SocialChange } from './match'

const EVENTS = 'comment_automation_events'
const RULES = 'comment_automations'
const DEDUPE_INDEX = 'idx_comment_automation_events_dedupe'
/** A 'processing' row older than this was abandoned by a crashed run. */
const STALE_PROCESSING_MS = 10 * 60_000

type Stat = 'comments_matched' | 'public_replies_sent' | 'dms_sent' | 'button_taps' | 'links_sent'

async function bumpStat(db: SupabaseClient, automationId: string, stat: Stat) {
  const { error } = await db.rpc('bump_comment_automation_stat', {
    p_automation_id: automationId,
    p_stat: stat,
  })
  if (error) console.warn(`[comment-automations] stat ${stat} bump failed:`, error.message)
}

function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.slice(0, 500)
}

// ------------------------------------------------------------
// Webhook entry point
// ------------------------------------------------------------

export async function processCommentChange(row: ChannelRow, change: SocialChange): Promise<void> {
  const comment = parseCommentChange(row.channel, change)
  if (!comment) return

  // Our own public replies come back through this same webhook — never
  // react to them, or two rules could reply to each other forever.
  if (comment.fromId && (comment.fromId === row.external_id || comment.fromId === row.page_id)) return

  const db = supabaseAdmin()
  const { data: rules, error } = await db
    .from(RULES)
    .select('*')
    .eq('social_channel_id', row.id)
    .eq('is_active', true)
  if (error) {
    console.error('[comment-automations] rule lookup failed:', error.message)
    return
  }
  const rule = pickRule((rules ?? []) as CommentAutomation[], comment)
  if (!rule) return

  const event = await claimEvent(db, row, rule, comment)
  if (!event) return

  await bumpStat(db, rule.id, 'comments_matched')
  await runActions(db, row, rule, event)
}

/**
 * Insert the event row that owns this comment. Returns null when this
 * comment was already claimed (Meta redelivery) or the person already
 * got this rule's DM for this post.
 */
async function claimEvent(
  db: SupabaseClient,
  row: ChannelRow,
  rule: CommentAutomation,
  comment: InboundComment,
): Promise<CommentAutomationEvent | null> {
  const base = {
    account_id: row.account_id,
    automation_id: rule.id,
    social_channel_id: row.id,
    channel: row.channel,
    comment_id: comment.commentId,
    post_id: comment.postId,
    parent_comment_id: comment.parentCommentId,
    commenter_id: comment.fromId,
    commenter_username: comment.fromUsername,
    commenter_name: comment.fromName,
    comment_text: comment.text.slice(0, 2000),
  }

  const { data, error } = await db
    .from(EVENTS)
    .insert({
      ...base,
      dedupe_key: rule.once_per_user ? dedupeKey(rule.id, comment.postId, comment.fromId) : null,
      status: 'processing',
      attempts: 1,
    })
    .select('*')
    .single()
  if (!error) return data as CommentAutomationEvent

  if (!isUniqueViolation(error)) {
    console.error('[comment-automations] event claim failed:', error.message)
    return null
  }
  if (error.message?.includes(DEDUPE_INDEX)) {
    // Already engaged on this post — keep a visible "skipped" trail.
    // A conflict on comment_id here just means a redelivery; ignore it.
    await db.from(EVENTS).insert({
      ...base,
      dedupe_key: null,
      status: 'skipped',
      skip_reason: 'already_engaged',
    })
  }
  return null
}

// ------------------------------------------------------------
// Actions
// ------------------------------------------------------------

interface ActionOutcome {
  update: Partial<CommentAutomationEvent>
  attempted: number
  succeeded: number
  transient: boolean
}

async function runActions(
  db: SupabaseClient,
  row: ChannelRow,
  rule: CommentAutomation,
  event: CommentAutomationEvent,
): Promise<void> {
  let pageToken: string
  try {
    pageToken = decrypt(row.page_access_token)
  } catch (err) {
    await finalize(db, event, { update: { dm_error: `Token decrypt failed: ${errorMessage(err)}` }, attempted: 1, succeeded: 0, transient: false })
    return
  }

  const vars = buildTemplateVars({ username: event.commenter_username, name: event.commenter_name })
  const outcome: ActionOutcome = { update: {}, attempted: 0, succeeded: 0, transient: false }

  // 1) Public reply ------------------------------------------------
  if (rule.public_reply_enabled) {
    outcome.attempted++
    if (event.public_reply_id) {
      outcome.succeeded++
    } else {
      const variant = pickVariant(rule.public_replies ?? [])
      const text = variant ? renderTemplate(variant, vars) : ''
      if (!text) {
        outcome.update.public_reply_error = 'No public reply configured'
      } else {
        try {
          const { id } = await replyToComment({
            channel: row.channel,
            commentId: event.comment_id,
            pageAccessToken: pageToken,
            message: text,
          })
          outcome.update.public_reply_id = id
          outcome.update.public_reply_error = null
          outcome.succeeded++
          await bumpStat(db, rule.id, 'public_replies_sent')
        } catch (err) {
          outcome.update.public_reply_error = errorMessage(err)
          if (isTransientGraphError(err)) outcome.transient = true
        }
      }
    }
  }

  // 2) Private reply DM --------------------------------------------
  if (rule.dm_enabled) {
    outcome.attempted++
    if (event.dm_message_id) {
      outcome.succeeded++
    } else {
      const dm = await sendOpeningDm(row, rule, event, pageToken, vars)
      if (dm.ok) {
        outcome.update.dm_message_id = dm.messageId
        outcome.update.recipient_id = dm.recipientId
        outcome.update.dm_error = null
        outcome.succeeded++
        await bumpStat(db, rule.id, 'dms_sent')

        if (dm.recipientId) {
          const linked = await linkContact(db, row, rule, event, dm)
          if (linked) {
            outcome.update.contact_id = linked.contactId
            outcome.update.conversation_id = linked.conversationId
          }
        }
      } else {
        outcome.update.dm_error = dm.error
        if (dm.transient) outcome.transient = true
      }
    }
  }

  await finalize(db, event, outcome)
}

type OpeningDmResult =
  | { ok: true; messageId: string; recipientId: string | null; text: string; buttonTitle: string | null; payload: string | null }
  | { ok: false; error: string; transient: boolean }

async function sendOpeningDm(
  row: ChannelRow,
  rule: CommentAutomation,
  event: CommentAutomationEvent,
  pageToken: string,
  vars: TemplateVars,
): Promise<OpeningDmResult> {
  if (Date.now() - new Date(event.created_at).getTime() > PRIVATE_REPLY_WINDOW_MS) {
    return { ok: false, error: 'Meta only allows a private reply within 7 days of the comment.', transient: false }
  }

  const dm = composeOpeningDm(rule, event.id, vars)
  if (!dm.text) return { ok: false, error: 'No DM text configured', transient: false }

  const send = (text: string, button: typeof dm.button) =>
    sendPrivateReply({
      pageId: row.page_id,
      pageAccessToken: pageToken,
      commentId: event.comment_id,
      text,
      quickReplies: button ? [button] : undefined,
    })

  try {
    const res = await send(dm.text, dm.button)
    return {
      ok: true,
      messageId: res.messageId,
      recipientId: res.recipientId,
      text: dm.text,
      buttonTitle: dm.button?.title ?? null,
      payload: dm.button?.payload ?? null,
    }
  } catch (err) {
    // Meta has rejected quick replies on private replies for some
    // accounts / API versions with "invalid parameter" (code 100). Fall
    // back to a plain DM with the link folded in, so the person still
    // gets what they asked for (the follow gate is skipped in that case).
    if (dm.button && err instanceof GraphApiError && err.code === 100) {
      const plain = composeOpeningDmWithoutButton(rule, vars)
      try {
        const res = await send(plain, null)
        console.warn('[comment-automations] DM button rejected, sent plain DM instead:', err.message)
        return { ok: true, messageId: res.messageId, recipientId: res.recipientId, text: plain, buttonTitle: null, payload: null }
      } catch (err2) {
        return { ok: false, error: errorMessage(err2), transient: isTransientGraphError(err2) }
      }
    }
    return { ok: false, error: errorMessage(err), transient: isTransientGraphError(err) }
  }
}

/**
 * Turn the commenter into a contact, copy the DM into their inbox
 * thread, and apply the rule's tags. Best-effort: the DM already went
 * out, so failures here are logged, never surfaced as a failed event.
 */
async function linkContact(
  db: SupabaseClient,
  row: ChannelRow,
  rule: CommentAutomation,
  event: CommentAutomationEvent,
  dm: Extract<OpeningDmResult, { ok: true }>,
): Promise<{ contactId: string; conversationId: string } | null> {
  try {
    const userId = await ownerUserId(row)
    if (!userId || !dm.recipientId) return null

    const contactOutcome = await findOrCreateContact(row, dm.recipientId, userId, {
      username: event.commenter_username,
      name: event.commenter_name,
    })
    if (!contactOutcome) return null
    const contact = contactOutcome.contact

    if (contactOutcome.wasCreated) {
      await dispatchWebhookEvent(db, row.account_id, 'contact.created', {
        contact_id: contact.id,
        phone: contact.phone,
        name: contact.name,
        channel: row.channel,
        source: 'comment',
      })
    }

    const convOutcome = await findOrCreateConversation(row, contact.id, userId)
    if (!convOutcome) return { contactId: contact.id, conversationId: '' }
    const conversationId = convOutcome.conversation.id as string

    const interactive: InteractiveButtonsPayload | null =
      dm.buttonTitle && dm.payload
        ? { kind: 'buttons', body: dm.text, buttons: [{ id: dm.payload, title: dm.buttonTitle }] }
        : null

    const { error: msgErr } = await db.from('messages').insert({
      conversation_id: conversationId,
      sender_type: 'bot',
      content_type: interactive ? 'interactive' : 'text',
      content_text: dm.text,
      interactive_payload: interactive,
      message_id: dm.messageId,
      status: 'sent',
    })
    if (msgErr) console.error('[comment-automations] DM copy into thread failed:', msgErr.message)

    await db
      .from('conversations')
      .update({
        last_message_text: dm.text.slice(0, 500),
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId)

    await dispatchWebhookEvent(db, row.account_id, 'message.sent', {
      conversation_id: conversationId,
      contact_id: contact.id,
      channel: row.channel,
      whatsapp_message_id: dm.messageId,
      content_type: interactive ? 'interactive' : 'text',
      text: dm.text,
      media_url: null,
      sender_type: 'bot',
      source: 'comment_automation',
      comment_id: event.comment_id,
      post_id: event.post_id,
    })

    for (const tagId of rule.tag_ids ?? []) {
      try {
        await addContactTagAndDispatch({
          db,
          accountId: row.account_id,
          contactId: contact.id,
          tagId,
          context: { conversation_id: conversationId },
        })
      } catch (err) {
        console.warn('[comment-automations] tagging failed:', errorMessage(err))
      }
    }

    return { contactId: contact.id, conversationId }
  } catch (err) {
    console.error('[comment-automations] contact link failed:', err)
    return null
  }
}

async function finalize(db: SupabaseClient, event: CommentAutomationEvent, outcome: ActionOutcome) {
  const update: Record<string, unknown> = { ...outcome.update }
  const retryAt = outcome.transient ? nextAttemptAt(event.attempts) : null

  if (retryAt) {
    update.status = 'retry'
    update.next_attempt_at = retryAt.toISOString()
  } else {
    update.next_attempt_at = null
    update.status =
      outcome.succeeded === 0
        ? 'failed'
        : outcome.succeeded < outcome.attempted
          ? 'partial'
          : 'completed'
    // A failed attempt shouldn't lock the person out of this post for
    // good: release the once-per-user claim so a new comment can retry.
    if (update.status === 'failed') update.dedupe_key = null
  }

  const { error } = await db.from(EVENTS).update(update).eq('id', event.id)
  if (error) console.error('[comment-automations] event finalize failed:', error.message)
}

// ------------------------------------------------------------
// Button tap
// ------------------------------------------------------------

/**
 * The person tapped the DM's button (a quick reply carrying the event
 * id). Optionally enforce the follow gate, then send the link message.
 * Returns true when the payload belonged to a live event.
 */
export async function handleCommentAutomationTap(args: {
  row: ChannelRow
  contactId: string
  conversationId: string
  recipientId: string
  payload: string
}): Promise<boolean> {
  const eventId = parseTapPayload(args.payload)
  if (!eventId) return false

  const db = supabaseAdmin()
  const { data: eventData } = await db
    .from(EVENTS)
    .select('*')
    .eq('id', eventId)
    .eq('account_id', args.row.account_id)
    .maybeSingle()
  const event = eventData as CommentAutomationEvent | null
  if (!event?.automation_id) return false

  const { data: ruleData } = await db.from(RULES).select('*').eq('id', event.automation_id).maybeSingle()
  const rule = ruleData as CommentAutomation | null
  if (!rule) return false

  const firstTap = !event.button_tapped_at
  if (firstTap) {
    await db
      .from(EVENTS)
      .update({
        button_tapped_at: new Date().toISOString(),
        contact_id: event.contact_id ?? args.contactId,
        conversation_id: event.conversation_id ?? args.conversationId,
      })
      .eq('id', event.id)
    await bumpStat(db, rule.id, 'button_taps')
  }

  const target = await resolveSocialTarget(db, args.row.account_id, args.conversationId)
  if (!target) return false

  const { data: contact } = await db
    .from('contacts')
    .select('name, instagram_username')
    .eq('id', args.contactId)
    .maybeSingle()
  const vars = buildTemplateVars({
    username: contact?.instagram_username ?? event.commenter_username,
    name: contact?.name && !contact.name.startsWith('@') ? contact.name : event.commenter_name,
  })

  if (rule.require_follow && args.row.channel === 'instagram') {
    // Fail open when Meta won't say (null): better to send the link
    // than to strand someone who did follow.
    const follows = await checkInstagramFollows({
      igsid: args.recipientId,
      pageAccessToken: target.pageAccessToken,
    })
    if (follows === false) {
      const gate: InteractiveButtonsPayload = {
        kind: 'buttons',
        body: renderTemplate(rule.follow_gate_text || 'Please follow us first, then tap below 👇', vars),
        buttons: [{ id: args.payload, title: (rule.follow_gate_button || "I'm following ✅").slice(0, 20) }],
      }
      await engineSendSocial(db, args.row.account_id, target, { kind: 'interactive', payload: gate })
      await db
        .from(EVENTS)
        .update({ follow_gate_hits: (event.follow_gate_hits ?? 0) + 1 })
        .eq('id', event.id)
      return true
    }
  }

  const link = composeLinkMessage(rule, vars)
  if (!link) return true
  await engineSendSocial(db, args.row.account_id, target, { kind: 'text', text: link })
  if (!event.link_sent_at) {
    await db.from(EVENTS).update({ link_sent_at: new Date().toISOString() }).eq('id', event.id)
    await bumpStat(db, rule.id, 'links_sent')
  }
  return true
}

// ------------------------------------------------------------
// Retries (called from the automations cron)
// ------------------------------------------------------------

export async function drainCommentAutomationRetries(limit = 25): Promise<{ processed: number }> {
  const db = supabaseAdmin()
  const nowIso = new Date().toISOString()
  const staleIso = new Date(Date.now() - STALE_PROCESSING_MS).toISOString()

  const { data: due, error } = await db
    .from(EVENTS)
    .select('*')
    .or(`and(status.eq.retry,next_attempt_at.lte.${nowIso}),and(status.eq.processing,updated_at.lt.${staleIso})`)
    .order('created_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('[comment-automations] retry scan failed:', error.message)
    return { processed: 0 }
  }

  let processed = 0
  for (const candidate of (due ?? []) as CommentAutomationEvent[]) {
    // Conditional claim so overlapping cron runs can't double-send.
    let claim = db
      .from(EVENTS)
      .update({ status: 'processing', attempts: candidate.attempts + 1 })
      .eq('id', candidate.id)
      .eq('status', candidate.status)
    if (candidate.status === 'processing') claim = claim.lt('updated_at', staleIso)
    const { data: claimed } = await claim.select('*').maybeSingle()
    if (!claimed) continue
    const event = claimed as CommentAutomationEvent

    try {
      await retryEvent(db, event)
    } catch (err) {
      console.error('[comment-automations] retry failed:', err)
      await finalize(db, event, { update: { dm_error: errorMessage(err) }, attempted: 1, succeeded: 0, transient: true })
    }
    processed++
  }
  return { processed }
}

async function retryEvent(db: SupabaseClient, event: CommentAutomationEvent) {
  const giveUp = (reason: string) =>
    db.from(EVENTS).update({ status: 'failed', skip_reason: reason, dedupe_key: null, next_attempt_at: null }).eq('id', event.id)

  if (!event.automation_id || !event.social_channel_id) return giveUp('automation_or_channel_removed')

  const [{ data: ruleData }, { data: rowData }] = await Promise.all([
    db.from(RULES).select('*').eq('id', event.automation_id).maybeSingle(),
    db.from('social_channels').select(`${CHANNEL_ROW_COLUMNS}, status`).eq('id', event.social_channel_id).maybeSingle(),
  ])
  const rule = ruleData as CommentAutomation | null
  if (!rule || !rule.is_active) return giveUp('automation_paused')
  if (!rowData || rowData.status !== 'connected') return giveUp('channel_disconnected')

  await runActions(db, rowData as ChannelRow, rule, event)
}
