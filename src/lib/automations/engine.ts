import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  InteractiveReplyTriggerConfig,
  TagTriggerConfig,
  SendMessageStepConfig,
  SendButtonsStepConfig,
  SendListStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
  ReplyMaterial,
  RuleFilters,
  SendMaterialStepConfig,
  SequenceStepConfig,
  StartAiStepConfig,
  StartFlowStepConfig,
} from '@/types'
import { loadAgent } from '@/lib/ai/agents'
import { supabaseAdmin } from './admin-client'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { MAX_TAG_CHAIN_DEPTH, getTagChainDepth } from '@/lib/contacts/tag-chain'
import { engineSendText, engineSendTemplate, engineSendInteractive } from './meta-send'
import { engineSendCatalog } from '@/lib/flows/meta-send'
import { sendReplyMaterial } from './default-replies'
import { matchesKeywords } from './keyword-match'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { ackInboundWithTyping } from '@/lib/whatsapp/typing-ack'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { isWithinTimeWindow } from '@/lib/automations/time-of-day'

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  /** Raw message text, for keyword_match + message_content conditions. */
  message_text?: string
  /** Conversation the event belongs to, if any. */
  conversation_id?: string
  /** Arbitrary variables accumulated during execution. */
  vars?: Record<string, unknown>
  /** The tag id that was added, for tag_added trigger. */
  tag_id?: string
  /** Agent the conversation was assigned to, for conversation_assigned. */
  agent_id?: string
  /** Button / list-row id the customer tapped, for interactive_reply. */
  interactive_reply_id?: string
  /** Meta wamid of the inbound message that fired a message-level
   *  trigger. Lets send steps light "typing…" (a read-ack of that
   *  message) right before replying. Absent for relationship / CRM
   *  triggers (tag_added, conversation_assigned, …), which have no
   *  inbound to acknowledge. */
  inbound_message_id?: string
}

export interface DispatchInput {
  /** Account-level tenancy key. Drives the lookup of which active
   *  automations to fire — `automations.account_id` is the tenant
   *  isolation after migration 017. Replaces the previous `userId`
   *  field; the per-automation user_id is read off each row when
   *  needed (sender identity for outbound messages, log audit). */
  accountId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
}

/** What a dispatch did, so the caller can decide on fallbacks. */
export interface DispatchOutcome {
  /** A message went out to the contact. */
  replied: boolean
  /** A rule asked for the AI agent to take over. */
  startAi: boolean
}

function emptyOutcome(): DispatchOutcome {
  return { replied: false, startAi: false }
}

/**
 * Fire all active automations matching the given trigger for an
 * account, in the order the user arranged them.
 *
 * Must never throw — callers use fire-and-forget from the webhook.
 * All errors are caught and logged; per-automation failures are
 * recorded into automation_logs with status='failed'.
 */
export async function runAutomationsForTrigger(input: DispatchInput): Promise<DispatchOutcome> {
  const outcome = emptyOutcome()
  try {
    const db = supabaseAdmin()

    // Tenant isolation. `contactId` can be caller-supplied (the manual
    // POST /api/automations/engine entrypoint reads it straight from the
    // request body), and every step below runs through the service-role
    // client, which bypasses RLS. So before any step can touch the
    // contact, verify it actually belongs to this account. A foreign or
    // forged id is refused silently — callers are fire-and-forget, and a
    // distinct error would leak whether a given contact UUID exists.
    if (input.contactId) {
      const { data: owned, error: ownErr } = await db
        .from('contacts')
        .select('id')
        .eq('id', input.contactId)
        .eq('account_id', input.accountId)
        .maybeSingle()
      if (ownErr) {
        console.error('[automations] contact ownership check failed:', ownErr)
        return outcome
      }
      if (!owned) {
        console.warn('[automations] contact not in account, refusing dispatch', input.contactId)
        return outcome
      }
    }

    const { data: automations, error } = await db
      .from('automations')
      .select('*')
      .eq('account_id', input.accountId)
      .eq('trigger_type', input.triggerType)
      .eq('is_active', true)
      .order('sort_order', { ascending: true })

    if (error) {
      console.error('[automations] fetch failed:', error)
      return outcome
    }
    if (!automations || automations.length === 0) return outcome

    for (const automation of automations as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      try {
        if (!(await passesFilters(automation, input))) continue
        await executeAutomation(automation, input, outcome)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
  return outcome
}

/**
 * Resume a run that was parked at a wait step. Called from the cron
 * endpoint after it grabs a due `automation_pending_executions` row.
 */
export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  /** Audit-only; the automation row carries account_id for tenancy. */
  user_id: string
  /** Account-scoped lookups read from the automation row, so this
   *  field is just here to mirror the row shape and keep the cron's
   *  pass-through self-documenting. */
  account_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const db = supabaseAdmin()
  const { data: automation, error } = await db
    .from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (error || !automation) {
    console.error('[automations] resume: missing automation', pending.automation_id, error)
    await markPending(pending.id, 'failed')
    return
  }

  try {
    await executeStepsFrom({
      automation: automation as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
      outcome: emptyOutcome(),
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(
  automation: Automation,
  input: DispatchInput,
  outcome: DispatchOutcome,
) {
  const db = supabaseAdmin()

  const { data: log, error: logErr } = await db
    .from('automation_logs')
    .insert({
      automation_id: automation.id,
      // Tenancy: matches automation.account_id (NOT NULL post-017).
      account_id: automation.account_id,
      // Audit: keeps the historical "author of this automation"
      // pointer so logs still attribute to the right user even
      // after teammates join the account.
      user_id: automation.user_id,
      contact_id: input.contactId ?? null,
      trigger_event: input.triggerType,
      steps_executed: [],
      status: 'success',
    })
    .select()
    .single()

  if (logErr || !log) {
    console.error('[automations] cannot create log:', logErr)
    return
  }

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log.id,
    triggerEvent: input.triggerType,
    outcome,
  })

  // Atomic counter update via the SQL function from migration 007.
  // Doing this with a client-side read-modify-write raced when the
  // same automation fired for two contacts simultaneously — both
  // would read N and both write N+1, losing one count permanently.
  const { error: rpcErr } = await db.rpc('increment_automation_execution_count', {
    p_automation_id: automation.id,
  })
  if (rpcErr) {
    console.error('[automations] increment counter failed:', rpcErr)
  }
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
  outcome: DispatchOutcome
  /** Set by runStep for `{{contact.…}}` placeholders. */
  contact?: Record<string, unknown> | null
}

async function executeStepsFrom(args: ExecuteArgs): Promise<void> {
  const db = supabaseAdmin()

  const baseQuery = db
    .from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)
    .order('position', { ascending: true })

  const scoped =
    args.parentStepId === null
      ? baseQuery.is('parent_step_id', null)
      : baseQuery.eq('parent_step_id', args.parentStepId).eq('branch', args.branch ?? 'yes')

  const { data: steps, error: stepsErr } = await scoped

  if (stepsErr) {
    await finalizeLog(args.logId, 'failed', stepsErr.message)
    return
  }
  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null

  for (const step of steps as AutomationStep[]) {
    // `wait` is the suspension point: enqueue and stop processing this
    // scope. The cron endpoint will pick it up later.
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await db.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        // Tenancy: account_id required NOT NULL post-017.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: args.context,
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      })
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return
    }

    try {
      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        // Recurse into the chosen branch at position 0 (children use their
        // own ordering within the branch scope).
        await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
        continue
      }

      const detail = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    // Nested branch — just append results; parent scope decides final status.
    await appendResults(args.logId, results, null, errorMessage)
  }
}

/**
 * Light "typing…" (read-ack) for the inbound that fired this automation,
 * once per execution. Only message-level triggers carry the wamid; the
 * `_typing_acked` var makes chained/nested scopes (branches, tag_added
 * cascades sharing the context) skip repeat acks. Best-effort — the
 * shared helper never throws.
 */
async function ackTypingOnce(args: ExecuteArgs): Promise<void> {
  const wamid = args.context.inbound_message_id
  if (!wamid) return
  const vars = (args.context.vars ??= {})
  if (vars._typing_acked) return
  vars._typing_acked = true
  await ackInboundWithTyping(supabaseAdmin(), {
    accountId: args.automation.account_id,
    inboundMessageId: wamid,
  })
}

/**
 * Run one rule action outside a rule. Chatbot steps that do the same job
 * (send a template, assign, update the contact, …) go through here, so both
 * builders behave identically. Throws when the action fails.
 */
export async function runSingleAction(args: {
  accountId: string
  userId: string
  contactId: string
  conversationId: string
  stepType: AutomationStep['step_type']
  config: Record<string, unknown>
  vars?: Record<string, unknown>
}): Promise<string> {
  return runStep(
    { step_type: args.stepType, step_config: args.config } as unknown as AutomationStep,
    {
      automation: { account_id: args.accountId, user_id: args.userId } as Automation,
      contactId: args.contactId,
      context: { conversation_id: args.conversationId, vars: args.vars },
      parentStepId: null,
      branch: null,
      startPosition: 0,
      logId: null,
      triggerEvent: 'chatbot',
      outcome: emptyOutcome(),
    },
  )
}

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<string> {
  const db = supabaseAdmin()
  // Looked up only when a text uses it, and fresh each time: an earlier step
  // may have changed the contact.
  if (args.contactId && JSON.stringify(step.step_config ?? {}).includes('contact.')) {
    const { data } = await db
      .from('contacts')
      .select('name, phone, email, company')
      .eq('id', args.contactId)
      .eq('account_id', args.automation.account_id)
      .maybeSingle()
    args.contact = data
  }

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (!args.contactId) throw new Error('send_message needs a contact')
      const text = interpolate(cfg.text, args)
      if (!text.trim()) throw new Error('send_message has empty text')
      const conversationId = await resolveConversationId(args)
      await ackTypingOnce(args)
      const { whatsapp_message_id } = await engineSendText({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      args.outcome.replied = true
      return `sent via Meta (${whatsapp_message_id})`
    }

    case 'send_buttons':
    case 'send_list': {
      const payload = step.step_config as SendButtonsStepConfig | SendListStepConfig
      if (!args.contactId) throw new Error(`${step.step_type} needs a contact`)
      // Validate against Meta's limits before the network call so a bad
      // payload surfaces as a clear failed-step detail rather than a raw
      // Meta 400 mid-conversation.
      const check = validateInteractivePayload(payload)
      if (!check.ok) throw new Error(check.error)
      const conversationId = await resolveConversationId(args)
      await ackTypingOnce(args)
      const { whatsapp_message_id } = await engineSendInteractive({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        payload,
      })
      args.outcome.replied = true
      return `interactive sent via Meta (${whatsapp_message_id})`
    }

    case 'send_catalog': {
      if (!args.contactId) throw new Error('send_catalog needs a contact')
      const cfg = step.step_config as Record<string, unknown>
      const { whatsapp_message_id } = await engineSendCatalog({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId: await resolveConversationId(args),
        contactId: args.contactId,
        config: { ...cfg, text: interpolate(String(cfg.text ?? ''), args) },
      })
      args.outcome.replied = true
      return `catalog sent via Meta (${whatsapp_message_id})`
    }

    case 'send_material': {
      const cfg = step.step_config as SendMaterialStepConfig
      if (!args.contactId) throw new Error('send_material needs a contact')
      if (!cfg.material_id) throw new Error('send_material needs a reply material')
      const { data, error } = await db
        .from('reply_materials')
        .select('*')
        .eq('id', cfg.material_id)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      if (error) throw new Error(`reply material lookup failed: ${error.message}`)
      if (!data) throw new Error('the reply material was deleted')
      const id = await sendMaterial(data as ReplyMaterial, args)
      args.outcome.replied = true
      return `"${(data as ReplyMaterial).name}" sent via Meta (${id})`
    }

    case 'start_flow': {
      const cfg = step.step_config as StartFlowStepConfig
      if (!args.contactId) throw new Error('start_flow needs a contact')
      if (!cfg.flow_id) throw new Error('start_flow needs a chatbot')
      const conversationId = await resolveConversationId(args)
      // Loaded lazily: the flow engine imports this module through the
      // tag dispatcher, and most runs never start a chatbot.
      const { startFlowForContact } = await import('@/lib/flows/engine')
      const started = await startFlowForContact({
        accountId: args.automation.account_id,
        flowId: cfg.flow_id,
        contactId: args.contactId,
        conversationId,
        inboundMessageId: args.context.inbound_message_id,
        startedBy: { source: 'rule', id: args.automation.id, name: args.automation.name },
      })
      if (!started.ok) throw new Error(started.error)
      args.outcome.replied = true
      return 'chatbot started'
    }

    case 'start_sequence':
    case 'stop_sequence': {
      const { sequence_id } = step.step_config as SequenceStepConfig
      if (!args.contactId) throw new Error(`${step.step_type} needs a contact`)
      // Loaded lazily: the sequence engine sends through this module.
      const { startSequence, stopEnrollments } = await import('@/lib/sequences/engine')
      const accountId = args.automation.account_id
      if (step.step_type === 'stop_sequence') {
        const stopped = await stopEnrollments({
          accountId,
          contactId: args.contactId,
          sequenceId: sequence_id || undefined,
          reason: 'rule',
        })
        return stopped ? `stopped ${stopped} sequence(s)` : 'the contact was in no sequence'
      }
      if (!sequence_id) throw new Error('start_sequence needs a sequence')
      return startSequence({
        accountId,
        sequenceId: sequence_id,
        contactId: args.contactId,
        conversationId: args.context.conversation_id ?? null,
      })
    }

    case 'start_ai': {
      if (!args.contactId) throw new Error('start_ai needs a contact')
      const cfg = step.step_config as StartAiStepConfig
      let agentName = 'the AI agent'
      if (cfg.ai_agent_id) {
        const agent = await loadAgent(db, args.automation.account_id, cfg.ai_agent_id)
        if (!agent) throw new Error('the AI agent no longer exists')
        if (!agent.is_active) throw new Error(`the AI agent "${agent.name}" is switched off`)
        agentName = agent.name
      }
      const conversationId = await resolveConversationId(args)
      // The AI only answers unassigned chats, so hand it the thread and
      // give it a fresh reply allowance.
      const { error } = await db
        .from('conversations')
        .update({
          ai_autoreply_disabled: false,
          ai_reply_count: 0,
          assigned_agent_id: null,
          ai_agent_id: cfg.ai_agent_id || null,
        })
        .eq('id', conversationId)
        .eq('account_id', args.automation.account_id)
      if (error) throw new Error(`could not hand over to AI: ${error.message}`)
      args.outcome.startAi = true
      return `handed to ${agentName}`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (!args.contactId) throw new Error('send_template needs a contact')
      if (!cfg.template_name) throw new Error('send_template needs template_name')
      const conversationId = await resolveConversationId(args)
      await ackTypingOnce(args)
      const variables = Object.fromEntries(
        Object.entries(cfg.variables ?? {}).map(([k, v]) => [k, interpolate(String(v), args)]),
      )
      const { whatsapp_message_id } = await engineSendTemplate({
        accountId: args.automation.account_id,
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        variables,
        automationId: args.automation.id,
      })
      args.outcome.replied = true
      return `template sent via Meta (${whatsapp_message_id})`
    }

    case 'add_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('add_tag needs contact + tag_id')
      const added = await addContactTagIfAbsent(db, {
        accountId: args.automation.account_id,
        contactId: args.contactId,
        tagId: cfg.tag_id,
      })
      if (!added) return `tag ${cfg.tag_id} already present`

      const depth = getTagChainDepth(args.context)
      if (depth >= MAX_TAG_CHAIN_DEPTH) {
        console.warn('[automations] tag_added chain depth limit reached', {
          automationId: args.automation.id,
          contactId: args.contactId,
          tagId: cfg.tag_id,
          depth,
        })
        return `tag ${cfg.tag_id} added; tag_added dispatch skipped at depth ${depth}`
      }

      const chained = await runAutomationsForTrigger({
        accountId: args.automation.account_id,
        triggerType: 'tag_added',
        contactId: args.contactId,
        context: {
          ...args.context,
          tag_id: cfg.tag_id,
          vars: {
            ...(args.context.vars ?? {}),
            _tag_chain_depth: depth + 1,
          },
        },
      })
      args.outcome.replied ||= chained.replied
      args.outcome.startAi ||= chained.startAi
      return `tag ${cfg.tag_id} added and tag_added dispatched`
    }

    case 'remove_tag': {
      // See add_tag: tenant scoping relies on the runAutomationsForTrigger
      // ownership guard, since contact_tags carries no account_id.
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('remove_tag needs contact + tag_id')
      await db
        .from('contact_tags')
        .delete()
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.tag_id)
      return `tag ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('assign_conversation needs a contact')
      let agentId = cfg.agent_id
      if (cfg.mode === 'round_robin') {
        const { data, error } = await db.rpc('claim_next_account_member', {
          p_account_id: args.automation.account_id,
        })
        if (error) throw new Error(`round robin failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
      } else if (cfg.mode === 'team') {
        if (!cfg.team_id) throw new Error('assign_conversation needs a team')
        const { data, error } = await db.rpc('claim_next_team_member', {
          p_account_id: args.automation.account_id,
          p_team_id: cfg.team_id,
        })
        if (error) throw new Error(`team routing failed: ${error.message}`)
        agentId = (data as string | null) ?? undefined
        if (!agentId) throw new Error('the team was deleted or has no members who can reply')
      }
      if (!agentId) return 'no agent resolved'
      const { error: assignErr } = await db
        .from('conversations')
        .update({ assigned_agent_id: agentId })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      if (assignErr) throw new Error(`assignment failed: ${assignErr.message}`)
      return `assigned to ${agentId}`
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('update_contact_field needs a contact')
      // Resolve workflow variables ({{ vars.* }}, {{ message.text }}) so custom
      // values can be populated dynamically from the triggering context.
      const value = interpolate(cfg.value, args)

      // Custom fields are encoded as `custom:<custom_field_id>`; anything else
      // is a built-in contact column.
      if (cfg.field.startsWith('custom:')) {
        const customFieldId = cfg.field.slice('custom:'.length)
        if (!customFieldId) {
          return `field ${cfg.field} not writable from automations`
        }
        // Defense in depth: the service-role client bypasses RLS, so confirm
        // the field definition belongs to this account before writing.
        const { data: field } = await db
          .from('custom_fields')
          .select('id')
          .eq('id', customFieldId)
          .eq('account_id', args.automation.account_id)
          .maybeSingle()
        if (!field) {
          return `field ${cfg.field} not writable from automations`
        }
        // Upsert on the table's UNIQUE(contact_id, custom_field_id) so repeated
        // runs overwrite rather than duplicate. Tenancy is enforced above and,
        // for the contact side, by the entry-point ownership guard.
        await db
          .from('contact_custom_values')
          .upsert(
            { contact_id: args.contactId, custom_field_id: customFieldId, value },
            { onConflict: 'contact_id,custom_field_id' },
          )
        return `custom field updated`
      }

      const allowed = new Set(['name', 'email', 'company'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      // Defense in depth: scope the service-role write to the account so
      // a future caller that skips the entry-point ownership guard still
      // cannot write across tenants.
      await db
        .from('contacts')
        .update({ [cfg.field]: value, updated_at: new Date().toISOString() })
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('create_deal needs pipeline + stage')
      // Match the account's configured default currency rather than
      // the static `deals.currency` DB default — keeps automation-
      // created deals consistent with the one-currency-per-account
      // rule (issue #218). Fall back to USD if the row is somehow
      // missing the value (pre-021 forks).
      const { data: acct } = await db
        .from('accounts')
        .select('default_currency')
        .eq('id', args.automation.account_id)
        .maybeSingle()
      await db.from('deals').insert({
        // Tenancy + audit, same split as automation_logs above.
        account_id: args.automation.account_id,
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: interpolate(cfg.title, args),
        value: cfg.value ?? 0,
        currency: acct?.default_currency ?? 'USD',
        status: 'open',
      })
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('send_webhook needs url')
      // SSRF guard: the URL and headers are account-controlled and the
      // server makes the request, so refuse any destination that resolves
      // to a private / loopback / link-local / reserved address. Mirrors
      // the webhook_endpoints delivery path (see lib/webhooks/deliver.ts).
      if (!(await isDeliverableUrl(cfg.url))) {
        throw new Error('send_webhook: destination not allowed')
      }
      const body = cfg.body_template ? interpolate(cfg.body_template, args) : JSON.stringify(args.context)
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
        body,
        // Do NOT follow redirects — a public URL could 3xx-bounce to an
        // internal address, defeating the guard above. Bound the request
        // so a hung/slow internal host can't tie up the runner.
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`webhook returned ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('close_conversation needs a contact')
      await db
        .from('conversations')
        .update({ status: 'closed', updated_at: new Date().toISOString() })
        .eq('account_id', args.automation.account_id)
        .eq('contact_id', args.contactId)
      return 'conversation closed'
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

/**
 * Pick the conversation a send-type step should use. Prefer the id the
 * webhook handed us (it's the one that just got the inbound message);
 * fall back to the contact's conversation for resumed/wait paths and
 * manual engine POSTs. Throws if none exists — send steps have
 * no meaningful target without a conversation.
 */
async function resolveConversationId(args: ExecuteArgs): Promise<string> {
  const fromCtx = args.context.conversation_id
  if (fromCtx) return fromCtx
  if (!args.contactId) throw new Error('cannot resolve conversation: no contact')
  // A contact can have one thread per channel (WhatsApp / Instagram /
  // Messenger, migration 051) — reply on the most recently active one.
  const { data: rows, error } = await supabaseAdmin()
    .from('conversations')
    .select('id')
    .eq('account_id', args.automation.account_id)
    .eq('contact_id', args.contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
  if (error) throw new Error(`conversation lookup failed: ${error.message}`)
  const data = rows?.[0]
  if (!data?.id && args.automation.trigger_type === 'time_based') {
    // A schedule targets a tagged audience, which usually includes
    // imported contacts who have never written in. Open their chat.
    return findOrCreateConversationRow(
      supabaseAdmin(),
      args.automation.account_id,
      args.contactId,
      args.automation.user_id,
    )
  }
  if (!data?.id) {
    const prefix = args.triggerEvent === 'tag_added'
      ? 'tag_added automation cannot send'
      : 'cannot send'
    throw new Error(`${prefix}: contact has no existing conversation`)
  }
  return data.id as string
}

export function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    return matchesKeywords((ctx?.message_text ?? '').toString(), cfg)
  }

  // Match on the tapped button / list-row id (exact). Lets multi-step
  // menus be chained: automation A sends buttons, automation B fires on
  // the reply id and sends the next step.
  if (automation.trigger_type === 'interactive_reply') {
    const cfg = automation.trigger_config as InteractiveReplyTriggerConfig
    const replyId = ctx?.interactive_reply_id
    if (!replyId || !Array.isArray(cfg?.reply_ids) || cfg.reply_ids.length === 0) {
      return false
    }
    return cfg.reply_ids.includes(replyId)
  }

  if (automation.trigger_type === 'tag_added') {
    const cfg = automation.trigger_config as TagTriggerConfig
    const tagId = ctx?.tag_id
    return Boolean(tagId && cfg?.tag_id && cfg.tag_id === tagId)
  }

  return true
}

/** The rule's optional "continue only if" block: any group, all of it. */
async function passesFilters(automation: Automation, input: DispatchInput): Promise<boolean> {
  const filters = (automation.trigger_config as { filters?: RuleFilters } | null)?.filters
  const groups = Array.isArray(filters) ? filters.filter((g) => g?.length > 0) : []
  if (groups.length === 0) return true

  const args = {
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
  }
  for (const group of groups) {
    let all = true
    for (const condition of group) {
      if (!(await evaluateCondition(condition, args))) {
        all = false
        break
      }
    }
    if (all) return true
  }
  return false
}

/** Send one library item. Returns Meta's message id. */
async function sendMaterial(material: ReplyMaterial, args: ExecuteArgs): Promise<string> {
  const target = {
    accountId: args.automation.account_id,
    userId: args.automation.user_id,
    conversationId: await resolveConversationId(args),
    contactId: args.contactId!,
  }
  await ackTypingOnce(args)
  return sendReplyMaterial(material, target, interpolate(material.content_text ?? '', args))
}

type ConditionArgs = Pick<ExecuteArgs, 'automation' | 'contactId' | 'context'>

async function evaluateCondition(cfg: ConditionStepConfig, args: ConditionArgs): Promise<boolean> {
  const met = await conditionHolds(cfg, args)
  return cfg.negate ? !met : met
}

async function conditionHolds(cfg: ConditionStepConfig, args: ConditionArgs): Promise<boolean> {
  const db = supabaseAdmin()
  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      // contact_tags has no account_id column (its RLS keys off the parent
      // contact), so tenant scoping here relies on the contact-ownership
      // guard in runAutomationsForTrigger.
      const { count } = await db
        .from('contact_tags')
        .select('id', { count: 'exact', head: true })
        .eq('contact_id', args.contactId)
        .eq('tag_id', cfg.operand)
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      if (cfg.operand.startsWith('custom:')) {
        // The inner join keeps the read inside this account.
        const { data } = await db
          .from('contact_custom_values')
          .select('value, custom_fields!inner(account_id)')
          .eq('contact_id', args.contactId)
          .eq('custom_field_id', cfg.operand.slice('custom:'.length))
          .eq('custom_fields.account_id', args.automation.account_id)
          .maybeSingle()
        const stored = (data as { value?: unknown } | null)?.value
        return stored != null && String(stored) === String(cfg.value ?? '')
      }
      // Scope to the account so the condition can't be turned into a
      // cross-tenant read oracle via the service-role client.
      const { data } = await db
        .from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .eq('account_id', args.automation.account_id)
        .maybeSingle()
      const v = (data as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'keyword':
      return matchesKeywords((args.context.message_text ?? '').toString(), cfg)
    case 'time_of_day':
      // operand form "HH:mm-HH:mm" in cfg.timezone (server clock when unset).
      return isWithinTimeWindow(cfg.operand, new Date(), cfg.timezone)
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

function interpolate(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const [ns, prop] = String(key).split('.')
    if (ns === 'message' && prop === 'text') return String(args.context.message_text ?? '')
    if (ns === 'contact' && prop) return String(args.contact?.[prop] ?? '')
    if (ns === 'vars' && prop) return String(args.context.vars?.[prop] ?? '')
    return ''
  })
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  if (!logId) return
  const db = supabaseAdmin()
  const { data: existing } = await db
    .from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  // Only overwrite status on the outermost scope — nested branches pass null.
  if (status !== null) {
    update.status = status
  }
  if (errorMessage) update.error_message = errorMessage
  await db.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  if (!logId) return
  await supabaseAdmin()
    .from('automation_logs')
    .update({ status, error_message: errorMessage })
    .eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  await supabaseAdmin()
    .from('automation_pending_executions')
    .update({ status })
    .eq('id', id)
}
