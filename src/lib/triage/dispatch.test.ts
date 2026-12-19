import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFakeDb, type FakeDb } from './fake-db'
import type { AiConfig, ChatMessage } from '@/lib/ai/types'

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  generateReply: vi.fn(),
  logAiUsage: vi.fn(),
  sendHighPriorityAlert: vi.fn(),
  rateLimitOk: true,
}))

vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => h.db }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai/context', () => ({
  buildConversationContext: h.buildConversationContext,
}))
vi.mock('@/lib/ai/generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: h.logAiUsage }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: h.rateLimitOk }),
}))
vi.mock('./alert', () => ({ sendHighPriorityAlert: h.sendHighPriorityAlert }))
const emitTicketEvent = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tickets/server', () => ({ emitTicketEvent }))
// If anything in the triage path ever tried to message the customer it
// would go through one of these — they must never be called.
const customerSend = vi.hoisted(() => vi.fn())
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: customerSend }))
vi.mock('@/lib/automations/meta-send', () => ({
  engineSendText: customerSend,
  engineSendTemplate: customerSend,
}))

import { dispatchInboundToTriage } from './dispatch'

const ACCOUNT = 'acct-1'
const ARGS = {
  accountId: ACCOUNT,
  conversationId: 'conv-1',
  contactId: 'contact-1',
  contactName: 'Pradeep',
  contactPhone: '+917305568390',
  latestText: 'Can I pay 2nd due amount today?',
}

const AI: AiConfig = {
  provider: 'openai',
  model: 'gpt-test',
  apiKey: 'sk',
  systemPrompt: null,
  isActive: false,
  autoReplyEnabled: false,
  autoReplyMaxPerConversation: 3,
  handoffAgentId: null,
  embeddingsApiKey: null,
}

function settings(over: Record<string, unknown> = {}) {
  return {
    account_id: ACCOUNT,
    enabled: true,
    alert_phone: '+919999900000',
    alert_template_name: 'ticket_high_alert',
    alert_template_language: 'en',
    instructions: null,
    ...over,
  }
}

function aiSays(priority: string, summary = `${priority} summary`, category = 'payment') {
  h.generateReply.mockResolvedValueOnce({
    text: JSON.stringify({ priority, category, summary, reason: `${priority} reason` }),
    handoff: false,
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  })
}

const tickets = () => h.db.tables.tickets ?? []

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks keeps queued mockResolvedValueOnce answers; drop them
  // so a test that never reaches the AI can't leak into the next one.
  h.generateReply.mockReset()
  h.rateLimitOk = true
  h.db = createFakeDb({ triage_settings: [settings()], tickets: [] })
  h.loadAiConfig.mockResolvedValue(AI)
  h.buildConversationContext.mockResolvedValue([
    { role: 'user', content: 'Can I pay 2nd due amount today?' },
  ] satisfies ChatMessage[])
  h.sendHighPriorityAlert.mockResolvedValue('wamid.alert')
  vi.unstubAllEnvs()
})

describe('TRIAGE_IGNORE_PHONES (owner / admin numbers)', () => {
  it('an ignored number never gets a ticket, an AI call or an alert', async () => {
    vi.stubEnv('TRIAGE_IGNORE_PHONES', '+91 73055 68390, 9000000000')
    aiSays('high')
    await dispatchInboundToTriage(ARGS) // ARGS phone is +917305568390
    expect(tickets()).toHaveLength(0)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
    expect(emitTicketEvent).not.toHaveBeenCalled()
  })

  it('matches without country code too', async () => {
    vi.stubEnv('TRIAGE_IGNORE_PHONES', '7305568390')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(0)
  })

  it('does not touch an open ticket the number already has', async () => {
    aiSays('normal')
    await dispatchInboundToTriage(ARGS)
    vi.stubEnv('TRIAGE_IGNORE_PHONES', '917305568390')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Payment failed' })
    expect(tickets()[0]).toMatchObject({ message_count: 1, last_message_text: ARGS.latestText })
  })

  it('other students are still ticketed', async () => {
    vi.stubEnv('TRIAGE_IGNORE_PHONES', '919000000000')
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
  })
})

describe('on / off switch', () => {
  it('does nothing when triage is switched OFF', async () => {
    h.db.tables.triage_settings = [settings({ enabled: false })]
    await dispatchInboundToTriage(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(tickets()).toHaveLength(0)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('does nothing when the account has never saved settings', async () => {
    h.db.tables.triage_settings = []
    await dispatchInboundToTriage(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(tickets()).toHaveLength(0)
  })

  it('works again after being switched back ON', async () => {
    h.db.tables.triage_settings = [settings({ enabled: false })]
    await dispatchInboundToTriage(ARGS)
    h.db.tables.triage_settings = [settings({ enabled: true })]
    aiSays('normal')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
  })

  it('uses the AI key even when the AI assistant master switch is off', async () => {
    aiSays('low')
    await dispatchInboundToTriage(ARGS)
    expect(h.loadAiConfig).toHaveBeenCalledWith(h.db, ACCOUNT, { requireActive: false })
    expect(tickets()[0].priority).toBe('low')
  })
})

describe('ticket creation and priority', () => {
  it('creates a HIGH ticket for a payment question and alerts the staff number once', async () => {
    aiSays('high', 'Wants to pay the 2nd installment today')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({
      priority: 'high',
      category: 'payment',
      summary: 'Wants to pay the 2nd installment today',
      conversation_id: 'conv-1',
      status: 'open',
    })
    expect(tickets()[0].alert_sent_at).toBeTruthy()
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
    const [, , alertSettings, details] = h.sendHighPriorityAlert.mock.calls[0]
    expect(alertSettings.alertPhone).toBe('+919999900000')
    expect(details).toMatchObject({ studentName: 'Pradeep', studentPhone: '+917305568390' })
  })

  it('never messages the student', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    aiSays('low')
    await dispatchInboundToTriage(ARGS)
    expect(customerSend).not.toHaveBeenCalled()
    for (const call of h.sendHighPriorityAlert.mock.calls) {
      expect(call[2].alertPhone).not.toBe(ARGS.contactPhone)
    }
  })

  it('creates LOW / NORMAL tickets without any alert', async () => {
    aiSays('low', 'Will send documents later', 'update')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'I will send documents later' })
    expect(tickets()[0].priority).toBe('low')
    aiSays('normal')
    await dispatchInboundToTriage({ ...ARGS, conversationId: 'conv-2' })
    expect(tickets()[1].priority).toBe('normal')
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('keeps ONE open ticket per conversation and counts messages', async () => {
    aiSays('low')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'I will send documents later' })
    aiSays('low')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'any update on this?' })
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0].message_count).toBe(2)
    expect(tickets()[0].last_message_text).toBe('any update on this?')
  })

  it('escalates LOW → HIGH (info update, then payment question) and alerts', async () => {
    aiSays('low', 'Will send documents later', 'update')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'I will send documents later' })
    aiSays('high', 'Wants to pay 2nd due today')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({
      priority: 'high',
      category: 'payment',
      summary: 'Wants to pay 2nd due today',
    })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('never downgrades an open HIGH ticket (e.g. student then says "ok thanks")', async () => {
    aiSays('high', 'Wants to pay 2nd due today')
    await dispatchInboundToTriage(ARGS)
    await dispatchInboundToTriage({ ...ARGS, latestText: 'ok thanks' })
    expect(tickets()[0]).toMatchObject({
      priority: 'high',
      summary: 'Wants to pay 2nd due today',
      category: 'payment',
      last_message_text: 'Can I pay 2nd due amount today?',
      message_count: 2,
    })
  })

  it('does not re-alert for more HIGH messages on the same ticket', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('does not alert when a human manually set the ticket HIGH and it was already alerted', async () => {
    h.db.tables.tickets = [
      {
        id: 't-1', account_id: ACCOUNT, conversation_id: 'conv-1', status: 'in_progress',
        priority: 'high', message_count: 3, alert_sent_at: '2026-12-14T00:00:00Z',
      },
    ]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
    expect(tickets()[0].status).toBe('in_progress') // status untouched
  })

  it('opens a NEW ticket after the previous one was resolved', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    tickets()[0].status = 'resolved'
    aiSays('high')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Payment failed again' })
    expect(tickets()).toHaveLength(2)
    expect(tickets()[1]).toMatchObject({ status: 'open', priority: 'high' })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(2) // new ticket → new alert
  })

  it('keeps tickets separate per student', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    aiSays('high')
    await dispatchInboundToTriage({ ...ARGS, conversationId: 'conv-2', contactPhone: '+918888800000' })
    expect(tickets()).toHaveLength(2)
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(2)
  })
})

describe('only messages with intent become tickets', () => {
  it('greeting / thanks / ok / emoji → NO ticket', async () => {
    for (const text of ['Good morning mam', 'thanks', 'ok', '🙏']) {
      await dispatchInboundToTriage({ ...ARGS, latestText: text })
    }
    expect(tickets()).toHaveLength(0)
    expect(h.generateReply).not.toHaveBeenCalled() // word list, no AI cost
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('greeting first, then a real request → one ticket from the request', async () => {
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Good morning mam' })
    expect(tickets()).toHaveLength(0)
    aiSays('high', 'Wants to pay 2nd due today')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({ priority: 'high', message_count: 1 })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('"ok thanks" on an open ticket is counted but changes nothing else', async () => {
    aiSays('normal', 'Asks for class schedule', 'class')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'When is the next class?' })
    await dispatchInboundToTriage({ ...ARGS, latestText: 'ok thanks' })
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({
      priority: 'normal',
      category: 'class',
      summary: 'Asks for class schedule',
      last_message_text: 'When is the next class?',
      message_count: 2,
    })
  })

  it('production case: "Ok mam" days later never makes the old ticket look new', async () => {
    // Dec 15: real question opens the ticket.
    aiSays('normal', 'Student is asking why their time slot is not conducting any classes.', 'class schedule')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Why this time slot not conduct any classes mam' })
    const opened = { last_message_at: '2026-12-15T08:46:28Z', created_at: '2026-12-15T08:46:28Z' }
    Object.assign(tickets()[0], opened)

    // Dec 19: student only says "Ok mam".
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Ok mam' })
    expect(h.generateReply).toHaveBeenCalledTimes(1) // no AI for "Ok mam"
    expect(tickets()).toHaveLength(1) // no new ticket
    expect(tickets()[0]).toMatchObject({
      ...opened, // not bumped to the top of the queue
      last_message_text: 'Why this time slot not conduct any classes mam',
      message_count: 2,
    })
  })

  it('AI verdict "none" on an open ticket is counted, not treated as activity', async () => {
    aiSays('normal', 'Asks for class schedule', 'class')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'When is the next class?' })
    aiSays('none')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'yes' })
    expect(tickets()[0]).toMatchObject({ last_message_text: 'When is the next class?', message_count: 2 })
  })

  it('a real follow-up question still updates the latest message', async () => {
    aiSays('normal', 'Asks for class schedule', 'class')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'When is the next class?' })
    await dispatchInboundToTriage({ ...ARGS, latestText: 'ok mam' })
    aiSays('normal', 'Asks again', 'class')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Still no class link?' })
    expect(tickets()[0]).toMatchObject({ last_message_text: 'Still no class link?', message_count: 3 })
  })

  it('after a ticket is resolved, a "thank you" does NOT reopen a ticket', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    tickets()[0].status = 'resolved'
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Thank you mam' })
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0].status).toBe('resolved')
  })

  it('LOW intent (an info update) still creates a ticket, without alert', async () => {
    aiSays('low', 'Will join from next week', 'update')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'I will join from next week' })
    expect(tickets()[0].priority).toBe('low')
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })
})

describe('WhatsApp alert on/off switch', () => {
  it('alert switch OFF → HIGH ticket is created but no template is sent', async () => {
    h.db.tables.triage_settings = [settings({ alert_enabled: false })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()[0].priority).toBe('high')
    expect(tickets()[0].alert_sent_at ?? null).toBeNull()
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('alert switched back ON → a non-HIGH follow-up ("hello?") does NOT alert', async () => {
    h.db.tables.triage_settings = [settings({ alert_enabled: false })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    h.db.tables.triage_settings = [settings({ alert_enabled: true })]
    aiSays('normal')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'any update?' })
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('alert switched back ON → the next HIGH message on that ticket sends the alert', async () => {
    h.db.tables.triage_settings = [settings({ alert_enabled: false })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    h.db.tables.triage_settings = [settings({ alert_enabled: true })]
    aiSays('high')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'Payment failed, please help' })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('missing alert_enabled column (migration 056 not applied) counts as ON', async () => {
    const row = settings()
    delete (row as Record<string, unknown>).alert_enabled
    h.db.tables.triage_settings = [row]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('ticket system OFF overrides alert ON', async () => {
    h.db.tables.triage_settings = [settings({ enabled: false, alert_enabled: true })]
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(0)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })
})

describe('alerts', () => {
  it('creates the HIGH ticket but sends nothing when no alert number is set', async () => {
    h.db.tables.triage_settings = [settings({ alert_phone: null })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()[0].priority).toBe('high')
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('creates the HIGH ticket but sends nothing when no template is set', async () => {
    h.db.tables.triage_settings = [settings({ alert_template_name: null })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('records a failed alert and retries it on the next HIGH message only', async () => {
    h.sendHighPriorityAlert.mockRejectedValueOnce(new Error('Insufficient wallet balance'))
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()[0].alert_sent_at).toBeNull()
    expect(tickets()[0].alert_error).toBe('Insufficient wallet balance')

    aiSays('low')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'any update?' })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1) // low follow-up: no retry
    expect(tickets()[0].alert_error).toBe('Insufficient wallet balance') // still visible

    aiSays('high')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'please reply, payment is urgent' })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(2)
    expect(tickets()[0].alert_sent_at).toBeTruthy()
    expect(tickets()[0].alert_error).toBeNull()
  })

  it('ignores messages from the staff alert number itself (any phone format)', async () => {
    await dispatchInboundToTriage({ ...ARGS, contactPhone: '919999900000' })
    await dispatchInboundToTriage({ ...ARGS, contactPhone: '+91 99999 00000' })
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(tickets()).toHaveLength(0)
  })
})

describe('AI failures fall back to NORMAL (a human still sees it)', () => {
  it('no AI key configured → NORMAL ticket, no AI call, no alert', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToTriage(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(tickets()[0]).toMatchObject({ priority: 'normal' })
    expect(String(tickets()[0].reason)).toMatch(/not configured/)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })

  it('AI provider error / timeout → NORMAL ticket', async () => {
    h.generateReply.mockRejectedValueOnce(new Error('timeout'))
    await dispatchInboundToTriage(ARGS)
    expect(tickets()[0]).toMatchObject({ priority: 'normal' })
    expect(String(tickets()[0].reason)).toMatch(/failed/)
  })

  it('AI returns non-JSON → NORMAL ticket', async () => {
    h.generateReply.mockResolvedValueOnce({ text: 'This looks urgent!', handoff: false, usage: null })
    await dispatchInboundToTriage(ARGS)
    expect(tickets()[0].priority).toBe('normal')
  })

  it('rate limit hit (message burst) → NORMAL ticket without an AI call', async () => {
    h.rateLimitOk = false
    await dispatchInboundToTriage(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(tickets()[0].priority).toBe('normal')
  })

  it('logs token usage as "triage"', async () => {
    aiSays('normal')
    await dispatchInboundToTriage(ARGS)
    expect(h.logAiUsage).toHaveBeenCalledWith(
      h.db,
      expect.objectContaining({ mode: 'triage', conversationId: 'conv-1' }),
    )
  })
})

describe('message content', () => {
  it('adds a placeholder for media without caption so the AI knows something arrived', async () => {
    aiSays('normal')
    await dispatchInboundToTriage({ ...ARGS, latestText: '[image]' })
    const sent = h.generateReply.mock.calls[0][0].messages[0].content as string
    expect(sent).toContain('Student: [image]')
    expect(tickets()[0].last_message_text).toBe('[image]')
  })

  it('does not duplicate the latest message when it is already in context', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    const sent = h.generateReply.mock.calls[0][0].messages[0].content as string
    expect(sent.match(/Can I pay 2nd due amount today\?/g)).toHaveLength(1)
  })

  it('stores very long messages truncated to 1000 chars', async () => {
    aiSays('normal')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'x'.repeat(5000) })
    expect(String(tickets()[0].last_message_text)).toHaveLength(1000)
  })

  it('passes the academy custom rules to the AI', async () => {
    h.db.tables.triage_settings = [settings({ instructions: 'ICAI exam forms are HIGH' })]
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(h.generateReply.mock.calls[0][0].systemPrompt).toContain('ICAI exam forms are HIGH')
  })
})

describe('webhook events (LMS sync)', () => {
  it('emits ticket.created for a new ticket, then ticket.updated for later messages', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    aiSays('none')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'ok' })
    const id = tickets()[0].id
    expect(emitTicketEvent.mock.calls.map((c) => [c[2], c[3]])).toEqual([
      [id, 'ticket.created'],
      [id, 'ticket.updated'],
    ])
  })

  it('emits after the alert step so the payload has the alert state', async () => {
    const order: string[] = []
    h.sendHighPriorityAlert.mockImplementationOnce(async () => {
      order.push('alert')
      return 'wamid'
    })
    emitTicketEvent.mockImplementationOnce(async () => {
      order.push('emit')
    })
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(order).toEqual(['alert', 'emit'])
  })

  it('emits nothing when no ticket is created (greeting) or triage is off', async () => {
    aiSays('none')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'hi' })
    h.db.tables.triage_settings = [settings({ enabled: false })]
    await dispatchInboundToTriage(ARGS)
    expect(emitTicketEvent).not.toHaveBeenCalled()
  })
})

describe('robustness', () => {
  it('handles the insert race (two messages at once) by updating the existing ticket', async () => {
    // Simulate another webhook inserting first: our insert hits the
    // unique index, then we must fold into the existing ticket.
    h.db.onInsert = (table) => {
      if (table !== 'tickets') return null
      h.db.tables.tickets.push({
        id: 't-race', account_id: ACCOUNT, conversation_id: 'conv-1', status: 'open',
        priority: 'low', message_count: 1, alert_sent_at: null,
      })
      h.db.onInsert = undefined
      return { code: '23505', message: 'duplicate key' }
    }
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({ id: 't-race', priority: 'high', message_count: 2 })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('never throws, even if the database is down', async () => {
    h.db.failTable = 'triage_settings'
    await expect(dispatchInboundToTriage(ARGS)).resolves.toBeUndefined()
  })

  it('never throws if the ticket insert fails for another reason', async () => {
    h.db.onInsert = () => ({ code: '42P01', message: 'relation "tickets" does not exist' })
    aiSays('high')
    await expect(dispatchInboundToTriage(ARGS)).resolves.toBeUndefined()
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })
})

describe('files / photos / voice notes without any text', () => {
  const PDF = { ...ARGS, latestText: '[document: CA Ashwin Srinivasan Updated Resume.pdf.pdf]', mediaOnly: true }

  it('exact production case: installment ticket resolved, then a PDF → LOW ticket, no AI, no alert', async () => {
    aiSays('high', 'Student is asking whether they can pay the 2nd installment.')
    await dispatchInboundToTriage(ARGS)
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
    tickets()[0].status = 'resolved'

    await dispatchInboundToTriage(PDF)
    expect(h.generateReply).toHaveBeenCalledTimes(1) // only for the first message
    expect(tickets()).toHaveLength(2)
    expect(tickets()[1]).toMatchObject({
      priority: 'low',
      category: 'attachment',
      summary: 'Student sent a document (CA Ashwin Srinivasan Updated Resume.pdf.pdf) without any message.',
    })
    expect(tickets()[1].summary).not.toMatch(/installment/)
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1) // no second alert
  })

  it('a file on an open ticket is recorded but never changes priority or summary', async () => {
    aiSays('normal', 'Asks for the class schedule')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'When is the next class?' })
    await dispatchInboundToTriage(PDF)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({
      priority: 'normal',
      summary: 'Asks for the class schedule',
      last_message_text: PDF.latestText,
      message_count: 2,
    })
    expect(h.generateReply).toHaveBeenCalledTimes(1)
  })

  it('a voice note alone opens a LOW ticket and never alerts', async () => {
    await dispatchInboundToTriage({ ...ARGS, latestText: '[audio]', mediaOnly: true })
    expect(tickets()[0]).toMatchObject({ priority: 'low', summary: 'Student sent a voice message without any message.' })
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
    expect(h.generateReply).not.toHaveBeenCalled()
  })

  it('a photo WITH a caption still goes to the AI and can be HIGH', async () => {
    aiSays('high', 'Payment failed, shared screenshot')
    await dispatchInboundToTriage({ ...ARGS, latestText: '[image] payment failed', mediaOnly: false })
    expect(tickets()[0].priority).toBe('high')
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('media-only respects the Tickets OFF switch', async () => {
    h.db = createFakeDb({ triage_settings: [settings({ enabled: false })], tickets: [] })
    await dispatchInboundToTriage(PDF)
    expect(tickets()).toHaveLength(0)
  })
})

describe('stickers / locations / contact cards alone', () => {
  for (const latestText of ['[sticker]', '[location]', '[contacts]', '[unsupported]']) {
    it(`${latestText} with no open ticket → no ticket, no AI, no alert`, async () => {
      await dispatchInboundToTriage({ ...ARGS, latestText, mediaOnly: true })
      expect(tickets()).toHaveLength(0)
      expect(h.generateReply).not.toHaveBeenCalled()
      expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
      expect(emitTicketEvent).not.toHaveBeenCalled()
    })
  }

  it('a sticker on an open HIGH ticket is recorded, priority stays, no second alert', async () => {
    aiSays('high')
    await dispatchInboundToTriage(ARGS)
    await dispatchInboundToTriage({ ...ARGS, latestText: '[sticker]', mediaOnly: true })
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({ priority: 'high', last_message_text: ARGS.latestText, message_count: 2 })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
  })

  it('photo / video / voice note / document alone each open a LOW ticket', async () => {
    const kinds = ['[image]', '[video]', '[audio]', '[document: fee.pdf]']
    for (const [i, latestText] of kinds.entries()) {
      await dispatchInboundToTriage({ ...ARGS, conversationId: `conv-m${i}`, latestText, mediaOnly: true })
    }
    expect(tickets().map((t) => t.priority)).toEqual(['low', 'low', 'low', 'low'])
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })
})

describe('word list skips the AI for greetings / thanks / ok / emoji', () => {
  it('no AI call, no ticket, no alert, no webhook for plain small talk', async () => {
    for (const text of ['hi', 'Hello sir', 'ok', 'Okkkk mam', 'thank you so much sir', '👍', '🙏🏽🙏🏽', 'good night']) {
      await dispatchInboundToTriage({ ...ARGS, latestText: text })
    }
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.logAiUsage).not.toHaveBeenCalled()
    expect(tickets()).toHaveLength(0)
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
    expect(emitTicketEvent).not.toHaveBeenCalled()
  })

  it('"ok thanks" on an open HIGH ticket: recorded, no AI, priority + summary kept', async () => {
    aiSays('high', 'Wants to pay 2nd due today')
    await dispatchInboundToTriage(ARGS)
    await dispatchInboundToTriage({ ...ARGS, latestText: 'ok thanks 👍' })
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({
      priority: 'high',
      summary: 'Wants to pay 2nd due today',
      last_message_text: ARGS.latestText,
      message_count: 2,
    })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
    expect(emitTicketEvent).toHaveBeenLastCalledWith(expect.anything(), ACCOUNT, tickets()[0].id, 'ticket.updated')
  })

  it('messages with real intent still go to the AI', async () => {
    for (const text of ['ok but my payment failed', 'hi can I pay 2nd installment', 'not ok', 'yes', 'done', '?']) {
      aiSays('none')
      await dispatchInboundToTriage({ ...ARGS, latestText: text })
    }
    expect(h.generateReply).toHaveBeenCalledTimes(6)
  })

  it('word list still respects the Tickets OFF switch (nothing happens)', async () => {
    h.db = createFakeDb({ triage_settings: [settings({ enabled: false })], tickets: [] })
    await dispatchInboundToTriage({ ...ARGS, latestText: 'thanks' })
    expect(tickets()).toHaveLength(0)
    expect(h.generateReply).not.toHaveBeenCalled()
  })
})

describe('template is sent ONLY for a HIGH message', () => {
  const manualHigh = () => {
    // staff set this ticket HIGH by hand (CRM or LMS); no alert sent yet
    h.db.tables.tickets = [
      {
        id: 't-1', account_id: ACCOUNT, conversation_id: 'conv-1', status: 'open',
        priority: 'high', message_count: 1, alert_sent_at: null, summary: 'Set high by staff',
      },
    ]
  }

  for (const [label, msg, ai] of [
    ['"ok" (word list, no AI)', { latestText: 'ok' }, null],
    ['a PDF without text', { latestText: '[document: a.pdf]', mediaOnly: true }, null],
    ['a sticker', { latestText: '[sticker]', mediaOnly: true }, null],
    ['a MEDIUM question', { latestText: 'When is the next class?' }, 'normal'],
    ['a LOW update', { latestText: 'I will join next week' }, 'low'],
    ['AI failure (falls back to Medium)', { latestText: 'some question' }, 'throw'],
  ] as const) {
    it(`manually-HIGH ticket + ${label} → NO template`, async () => {
      manualHigh()
      if (ai === 'throw') h.generateReply.mockRejectedValueOnce(new Error('AI down'))
      else if (ai) aiSays(ai)
      await dispatchInboundToTriage({ ...ARGS, ...msg })
      expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
      expect(tickets()[0].priority).toBe('high') // never downgraded
      expect(tickets()[0].alert_sent_at ?? null).toBeNull()
    })
  }

  it('manually-HIGH ticket + a HIGH message → template sent once, with that message', async () => {
    manualHigh()
    aiSays('high', 'Payment failed twice')
    await dispatchInboundToTriage({ ...ARGS, latestText: 'payment failed twice' })
    expect(h.sendHighPriorityAlert).toHaveBeenCalledTimes(1)
    const [, , , details] = h.sendHighPriorityAlert.mock.calls[0]
    expect(details).toMatchObject({ summary: 'Payment failed twice', latestMessage: 'payment failed twice' })
  })

  it('MEDIUM / LOW / none new tickets never send a template', async () => {
    for (const [i, p] of (['normal', 'low', 'none'] as const).entries()) {
      aiSays(p)
      await dispatchInboundToTriage({ ...ARGS, conversationId: `conv-p${i}`, latestText: `question ${i}` })
    }
    expect(h.sendHighPriorityAlert).not.toHaveBeenCalled()
  })
})
