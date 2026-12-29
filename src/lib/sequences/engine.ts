import { supabaseAdmin } from '@/lib/automations/admin-client'
import { runSingleAction } from '@/lib/automations/engine'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { REPLY_WINDOW_MINUTES, type SequenceStepType } from './validate'

interface ClaimedStep {
  enrollment_id: string
  account_id: string
  sequence_id: string
  user_id: string
  contact_id: string
  conversation_id: string | null
  step_id: string
  step_type: SequenceStepType
  step_config: Record<string, unknown>
}

type Outcome = { status: 'sent' | 'skipped' | 'failed'; detail: string | null }

async function runClaimed(step: ClaimedStep): Promise<Outcome> {
  const db = supabaseAdmin()
  const { data: contact, error } = await db
    .from('contacts')
    .select('allow_campaign')
    .eq('id', step.contact_id)
    .eq('account_id', step.account_id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!contact) return { status: 'skipped', detail: 'the contact was deleted' }
  if (contact.allow_campaign === false) {
    await stopEnrollments({ accountId: step.account_id, ids: [step.enrollment_id], reason: 'opted_out' })
    return { status: 'skipped', detail: 'the contact opted out of campaigns' }
  }

  const conversationId =
    step.conversation_id ??
    (await findOrCreateConversationRow(db, step.account_id, step.contact_id, step.user_id))

  if (step.step_type !== 'send_template') {
    const { data: last, error: lastError } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
    if (lastError) throw new Error(lastError.message)
    const at = last?.[0]?.created_at as string | undefined
    if (!at || Date.now() - new Date(at).getTime() >= REPLY_WINDOW_MINUTES * 60_000) {
      return {
        status: 'skipped',
        detail: 'the customer has not written in the last 24 hours, so only a template can be sent',
      }
    }
  }

  const detail = await runSingleAction({
    accountId: step.account_id,
    userId: step.user_id,
    contactId: step.contact_id,
    conversationId,
    stepType: step.step_type,
    config: step.step_config,
  })
  return { status: 'sent', detail }
}

/** Send the messages that are due. Called from the cron route; overlapping
 *  calls never take the same step. A failed message doesn't end the sequence. */
export async function processDueSequenceSteps(budgetMs = 20_000): Promise<number> {
  const db = supabaseAdmin()
  const startedAt = Date.now()
  let sent = 0
  // An empty batch can also mean that everyone in it was moved to the next
  // sending hours, so look a few more times.
  let empty = 0
  while (Date.now() - startedAt < budgetMs && empty < 3) {
    // Small: claimed steps must all be sent before the request ends.
    const { data, error } = await db.rpc('claim_due_sequence_steps', { p_limit: 20 })
    if (error) {
      console.error('[sequences] claim failed:', error.message)
      break
    }
    const steps = (data ?? []) as ClaimedStep[]
    empty = steps.length === 0 ? empty + 1 : 0
    const results = await Promise.all(
      steps.map(async (step) => {
        const outcome: Outcome = await runClaimed(step).catch((err) => ({
          status: 'failed',
          detail: err instanceof Error ? err.message : String(err),
        }))
        return { step, outcome }
      }),
    )
    if (results.length === 0) continue
    sent += results.filter((r) => r.outcome.status === 'sent').length
    const { error: logError } = await db.from('sequence_sends').insert(
      results.map(({ step, outcome }) => ({
        account_id: step.account_id,
        sequence_id: step.sequence_id,
        enrollment_id: step.enrollment_id,
        step_id: step.step_id,
        status: outcome.status,
        detail: outcome.detail?.slice(0, 500) ?? null,
      })),
    )
    if (logError) console.error('[sequences] log failed:', logError.message)
  }
  return sent
}

/** Put one contact into a sequence (rules). Throws when it can't start. */
export async function startSequence(args: {
  accountId: string
  sequenceId: string
  contactId: string
  conversationId: string | null
}): Promise<string> {
  const db = supabaseAdmin()
  const { data: sequence, error } = await db
    .from('sequences')
    .select('name, is_active')
    .eq('id', args.sequenceId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!sequence) throw new Error('the sequence no longer exists')
  if (!sequence.is_active) throw new Error(`the sequence "${sequence.name}" is switched off`)
  const { data: added, error: enrollError } = await db.rpc('enroll_in_sequence', {
    p_sequence_id: args.sequenceId,
    p_contact_ids: [args.contactId],
    p_conversation_id: args.conversationId,
  })
  if (enrollError) throw new Error(enrollError.message)
  return added
    ? `added to "${sequence.name}"`
    : `not added to "${sequence.name}": already in it, or opted out of campaigns`
}

/** End active enrollments: the given ones, or this contact's. */
export async function stopEnrollments(args: {
  accountId: string
  reason: 'opted_out' | 'manual' | 'rule'
  ids?: string[]
  contactId?: string
  sequenceId?: string
}): Promise<number> {
  if (!args.ids && !args.contactId) throw new Error('nothing to stop')
  let query = supabaseAdmin()
    .from('sequence_enrollments')
    .update({
      status: 'stopped',
      end_reason: args.reason,
      ended_at: new Date().toISOString(),
      next_step_id: null,
      next_run_at: null,
    })
    .eq('account_id', args.accountId)
    .eq('status', 'active')
  if (args.ids) query = query.in('id', args.ids)
  if (args.contactId) query = query.eq('contact_id', args.contactId)
  if (args.sequenceId) query = query.eq('sequence_id', args.sequenceId)
  const { data, error } = await query.select('id')
  if (error) throw new Error(error.message)
  return data?.length ?? 0
}

/** A message arrived: leave the sequences that end on a reply. Call before the
 *  rules run, which may start a new one from this message. Never throws. */
export async function stopSequencesOnReply(accountId: string, contactId: string): Promise<void> {
  try {
    const { error } = await supabaseAdmin().rpc('stop_sequences_on_reply', {
      p_account_id: accountId,
      p_contact_id: contactId,
    })
    if (error) throw new Error(error.message)
  } catch (err) {
    console.error('[sequences] stop on reply failed:', err)
  }
}
