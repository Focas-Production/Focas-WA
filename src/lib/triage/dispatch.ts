import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAiConfig } from '@/lib/ai/config'
import { buildConversationContext } from '@/lib/ai/context'
import { logAiUsage } from '@/lib/ai/usage'
import type { ChatMessage } from '@/lib/ai/types'
import { checkRateLimit } from '@/lib/rate-limit'
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'
import {
  classifyConversation,
  PRIORITY_RANK,
  type TicketPriority,
  type TriageResult,
} from './classify'
import { sendHighPriorityAlert } from './alert'
import { emitTicketEvent } from '@/lib/tickets/server'

/** How many recent text messages the classifier sees. */
const TRIAGE_CONTEXT_MESSAGES = 10
/** Account-wide cap on classifier calls; over it, tickets are still
 *  created (as normal) but without an AI call. */
const TRIAGE_RATE_LIMIT = { limit: 120, windowMs: 60_000 }

interface TriageArgs {
  accountId: string
  conversationId: string
  contactId: string
  contactName: string
  contactPhone: string
  /** Text of the inbound message, or a `[image]`-style placeholder. */
  latestText: string
}

interface TriageSettingsRow {
  enabled: boolean
  alert_phone: string | null
  alert_template_name: string | null
  alert_template_language: string
  instructions: string | null
  /** Migration 056. Undefined (column not yet added) counts as ON. */
  alert_enabled?: boolean
}

interface OpenTicket {
  id: string
  priority: TicketPriority
  message_count: number
  alert_sent_at: string | null
}

function digits(phone: string | null | undefined): string {
  return phone ? sanitizePhoneForMeta(phone).replace(/\D/g, '') : ''
}

/**
 * AI triage for a freshly-arrived inbound message: classify priority,
 * open/update the conversation's ticket, and alert the staff number
 * when it becomes HIGH.
 *
 * Never messages the customer. Never throws — runs inside the
 * webhook's `after()` block and must not affect the 200 to Meta.
 */
export async function dispatchInboundToTriage(args: TriageArgs): Promise<void> {
  try {
    const db = supabaseAdmin()

    const { data: settings } = await db
      .from('triage_settings')
      // '*' (not a column list) so a deploy that lands before migration
      // 056 still works — a missing `alert_enabled` just reads as ON.
      .select('*')
      .eq('account_id', args.accountId)
      .maybeSingle<TriageSettingsRow>()
    if (!settings?.enabled) return

    // Don't ticket the staff alert number itself (e.g. staff replying
    // to an alert).
    if (settings.alert_phone && digits(settings.alert_phone) === digits(args.contactPhone)) {
      return
    }

    const result = await classify(db, args, settings.instructions)
    const upserted = await upsertTicket(db, args, result)
    if (!upserted) return
    const { ticket, created } = upserted

    if (
      ticket.priority === 'high' &&
      !ticket.alert_sent_at &&
      settings.alert_enabled !== false &&
      settings.alert_phone &&
      settings.alert_template_name
    ) {
      await alertOnce(db, args, ticket.id, settings, result)
    }

    // Tell webhook subscribers (e.g. the LMS admin) — after the alert
    // step so the payload carries the final alert state.
    await emitTicketEvent(
      db,
      args.accountId,
      ticket.id,
      created ? 'ticket.created' : 'ticket.updated',
    )
  } catch (err) {
    console.error('[triage] dispatch failed:', err)
  }
}

async function classify(
  db: SupabaseClient,
  args: TriageArgs,
  instructions: string | null,
): Promise<TriageResult> {
  const fallback = (reason: string): TriageResult => ({
    priority: 'normal',
    category: 'general',
    summary: '',
    reason,
  })

  // Triage has its own on/off switch, so it doesn't require the AI
  // assistant's master switch — only a saved key.
  const config = await loadAiConfig(db, args.accountId, { requireActive: false })
  if (!config) return fallback('AI is not configured (Settings → AI)')

  if (!checkRateLimit(`triage:${args.accountId}`, TRIAGE_RATE_LIMIT).success) {
    return fallback('AI triage rate limit reached — review manually')
  }

  let messages: ChatMessage[] = await buildConversationContext(
    db,
    args.conversationId,
    TRIAGE_CONTEXT_MESSAGES,
  )
  // Media without a caption isn't in the text context — add a marker so
  // the model knows the student just sent something.
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'user' || last.content !== args.latestText.trim()) {
    messages = [...messages, { role: 'user', content: args.latestText }]
  }

  try {
    const { usage, ...result } = await classifyConversation({
      config,
      messages,
      instructions,
    })
    void logAiUsage(db, {
      accountId: args.accountId,
      conversationId: args.conversationId,
      mode: 'triage',
      provider: config.provider,
      model: config.model,
      usage,
    })
    return result
  } catch (err) {
    console.error('[triage] classify failed:', err)
    return fallback('AI classification failed — review manually')
  }
}

async function findOpenTicket(
  db: SupabaseClient,
  conversationId: string,
): Promise<OpenTicket | null> {
  const { data } = await db
    .from('tickets')
    .select('id, priority, message_count, alert_sent_at')
    .eq('conversation_id', conversationId)
    .neq('status', 'resolved')
    .maybeSingle<OpenTicket>()
  return data ?? null
}

/** Create the conversation's open ticket, or fold this message into the
 *  existing one. Priority only escalates while a ticket is open; the
 *  summary follows whichever message set the current priority. */
async function upsertTicket(
  db: SupabaseClient,
  args: TriageArgs,
  result: TriageResult,
): Promise<{ ticket: OpenTicket; created: boolean } | null> {
  const now = new Date().toISOString()
  const lastMessage = args.latestText.slice(0, 1000)

  let existing = await findOpenTicket(db, args.conversationId)

  // No intent (greeting / thanks / ok) → never opens a ticket. On an
  // already-open ticket it's still recorded as the latest message below,
  // without touching priority or summary.
  if (!existing && result.priority === 'none') return null

  if (!existing) {
    const { data, error } = await db
      .from('tickets')
      .insert({
        account_id: args.accountId,
        conversation_id: args.conversationId,
        contact_id: args.contactId,
        priority: result.priority,
        category: result.category,
        summary: result.summary || null,
        reason: result.reason || null,
        last_message_text: lastMessage,
        last_message_at: now,
      })
      .select('id, priority, message_count, alert_sent_at')
      .single<OpenTicket>()
    if (!error && data) return { ticket: data, created: true }
    // 23505 = a concurrent inbound opened the ticket first; update it.
    if (error?.code !== '23505') {
      console.error('[triage] ticket insert failed:', error)
      return null
    }
    existing = await findOpenTicket(db, args.conversationId)
    if (!existing) return null
  }

  const escalates =
    result.priority !== 'none' &&
    PRIORITY_RANK[result.priority] >= PRIORITY_RANK[existing.priority]
  const update: Record<string, unknown> = {
    last_message_text: lastMessage,
    last_message_at: now,
    message_count: existing.message_count + 1,
  }
  if (escalates) {
    update.priority = result.priority
    update.category = result.category
    if (result.summary) update.summary = result.summary
    if (result.reason) update.reason = result.reason
  }
  const { data, error } = await db
    .from('tickets')
    .update(update)
    .eq('id', existing.id)
    .select('id, priority, message_count, alert_sent_at')
    .single<OpenTicket>()
  if (error) {
    console.error('[triage] ticket update failed:', error)
    return null
  }
  return data ? { ticket: data, created: false } : null
}

async function alertOnce(
  db: SupabaseClient,
  args: TriageArgs,
  ticketId: string,
  settings: TriageSettingsRow,
  result: TriageResult,
): Promise<void> {
  // Atomic claim so two concurrent inbounds can't both alert.
  const { data: claimed } = await db
    .from('tickets')
    .update({ alert_sent_at: new Date().toISOString(), alert_error: null })
    .eq('id', ticketId)
    .is('alert_sent_at', null)
    .select('id')
  if (!claimed || claimed.length === 0) return

  try {
    await sendHighPriorityAlert(
      db,
      args.accountId,
      {
        alertPhone: settings.alert_phone!,
        templateName: settings.alert_template_name!,
        templateLanguage: settings.alert_template_language || 'en',
      },
      {
        studentName: args.contactName || args.contactPhone,
        studentPhone: args.contactPhone,
        category: result.category,
        summary: result.summary || args.latestText,
        latestMessage: args.latestText,
      },
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[triage] alert send failed:', msg)
    // Release the claim so the next message (or a manual resend) retries.
    await db
      .from('tickets')
      .update({ alert_sent_at: null, alert_error: msg.slice(0, 500) })
      .eq('id', ticketId)
  }
}
