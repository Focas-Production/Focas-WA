import { beforeEach, describe, expect, it, vi } from 'vitest'

// Rules end to end against an in-memory table store: ordering, filters,
// the new steps, scheduled fan-out and default replies.
type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  writes: [] as { table: string; type: string; payload: unknown; filters: [string, unknown][] }[],
  rpcs: [] as [string, Record<string, unknown>][],
  rpcResults: {} as Record<string, { data?: unknown; error?: { message: string } | null }>,
  sent: [] as unknown[],
  startFlow: vi.fn(),
}))

vi.mock('./admin-client', () => {
  function from(table: string) {
    const filters: [string, unknown][] = []
    const tests: ((r: Row) => boolean)[] = []
    let type = 'select'
    let payload: unknown
    let order: string | null = null
    let window: [number, number] | null = null
    const get = (r: Row, k: string) =>
      k.split('.').reduce<unknown>((v, p) => (v as Row | undefined)?.[p], r)
    const run = () => {
      let rows = (h.tables[table] ?? []).filter((r) => tests.every((t) => t(r)))
      if (type === 'insert') {
        rows = (Array.isArray(payload) ? payload : [payload]) as Row[]
        rows = rows.map((r, i) => ({ id: `${table}-${i}`, ...r }))
        ;(h.tables[table] ??= []).push(...rows)
      }
      if (type === 'update') rows.forEach((r) => Object.assign(r, payload))
      if (type !== 'select') h.writes.push({ table, type, payload, filters })
      if (order) rows = [...rows].sort((a, b) => Number(a[order!] ?? 0) - Number(b[order!] ?? 0))
      if (window) rows = rows.slice(window[0], window[1] + 1)
      return rows
    }
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: unknown) => ((type = 'insert'), (payload = p), b),
      update: (p: unknown) => ((type = 'update'), (payload = p), b),
      eq: (k: string, v: unknown) => {
        filters.push([k, v])
        tests.push((r) => get(r, k) === v)
        return b
      },
      is: (k: string, v: unknown) => (tests.push((r) => (get(r, k) ?? null) === v), b),
      gte: (k: string, v: string) => (tests.push((r) => String(get(r, k)) >= v), b),
      lte: (k: string, v: string) => (tests.push((r) => r[k] != null && String(r[k]) <= v), b),
      in: (k: string, v: unknown[]) => (tests.push((r) => v.includes(get(r, k))), b),
      order: (k: string) => ((order = k), b),
      limit: () => b,
      range: (x: number, y: number) => ((window = [x, y]), b),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (f: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(f),
    }
    return b
  }
  return {
    supabaseAdmin: () => ({
      from,
      rpc: async (name: string, args: Record<string, unknown>) => {
        h.rpcs.push([name, args])
        return { data: null, error: null, ...h.rpcResults[name] }
      },
    }),
  }
})
vi.mock('./meta-send', () => ({
  engineSendText: vi.fn(async (a: { text: string }) => (h.sent.push(a.text), { whatsapp_message_id: 'm' })),
  engineSendTemplate: vi.fn(),
  engineSendInteractive: vi.fn(),
}))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: vi.fn(async (a: { text: string }) => (h.sent.push(a.text), { whatsapp_message_id: 'm' })),
  engineSendMedia: vi.fn(async (a: unknown) => (h.sent.push(a), { whatsapp_message_id: 'm' })),
}))
vi.mock('@/lib/whatsapp/typing-ack', () => ({ ackInboundWithTyping: vi.fn() }))
vi.mock('@/lib/flows/engine', () => ({ startFlowForContact: h.startFlow }))

import { resumePendingExecution, runAutomationsForTrigger } from './engine'
import { enqueueDueSchedules, computeNextRunAt } from './scheduled'
import { reopenClosedChat, runDefaultActions, sendDueFollowUps } from './default-replies'

const A = 'acct'
const NOW = new Date('2026-12-28T06:00:00Z') // Monday 11:30 in Kolkata
let n = 0
function rule(step_type: string, step_config: object, extra: Row = {}) {
  const id = `r${++n}`
  h.tables.automations.push({
    id, account_id: A, user_id: 'u', name: id, is_active: true,
    trigger_type: 'new_message_received', trigger_config: {}, sort_order: n, ...extra,
  })
  h.tables.automation_steps.push({
    id: `s${n}`, automation_id: id, step_type, step_config, position: 0, parent_step_id: null, branch: null,
  })
  return id
}
const fire = (text = 'hello', triggerType = 'new_message_received') =>
  runAutomationsForTrigger({
    accountId: A,
    triggerType: triggerType as 'new_message_received',
    contactId: 'c1',
    context: { message_text: text, conversation_id: 'conv' },
  })
const lastError = () =>
  JSON.stringify(h.writes.filter((w) => w.table === 'automation_logs' && w.type === 'update'))

beforeEach(() => {
  n = 0
  h.writes = []
  h.rpcs = []
  h.rpcResults = {}
  h.sent = []
  h.startFlow.mockReset().mockResolvedValue({ ok: true })
  h.tables = {
    automations: [], automation_steps: [], automation_logs: [], automation_pending_executions: [],
    contacts: [{ id: 'c1', account_id: A, name: 'Asha' }],
    conversations: [{ id: 'conv', account_id: A, contact_id: 'c1', assigned_agent_id: null, status: 'open' }],
    contact_tags: [], contact_custom_values: [], member_presence: [], default_action_settings: [],
    reply_materials: [
      { id: 'mt', account_id: A, name: 'Hi', kind: 'text', content_text: 'You said {{ message.text }}' },
      { id: 'md', account_id: A, name: 'Doc', kind: 'document', content_text: null, media_url: 'https://x/d.pdf', filename: 'd.pdf' },
      { id: 'other', account_id: 'someone-else', name: 'X', kind: 'text', content_text: 'secret' },
    ],
  }
})

describe('rule outcome and order', () => {
  it('runs in the arranged order and reports the reply', async () => {
    rule('send_message', { text: 'second' }, { sort_order: 2 })
    rule('send_message', { text: 'first' }, { sort_order: 1 })
    expect(await fire()).toEqual({ replied: true, startAi: false })
    expect(h.sent).toEqual(['first', 'second'])
  })
  it('does not count a rule that sent nothing as a reply', async () => {
    rule('close_conversation', {})
    expect((await fire()).replied).toBe(false)
  })
})

describe('filters', () => {
  const kw = (k: string, negate = false) => ({ subject: 'keyword', operand: '', keywords: [k], match_type: 'contains', negate })
  it('needs every condition in a group, and any one group', async () => {
    rule('send_message', { text: 'x' }, { trigger_config: { filters: [[kw('red'), kw('shoe')], [kw('sale')]] } })
    expect((await fire('red hat')).replied).toBe(false)
    expect((await fire('red shoe')).replied).toBe(true)
    expect((await fire('SALE today')).replied).toBe(true)
  })
  it('supports "does not match"', async () => {
    rule('send_message', { text: 'x' }, { trigger_config: { filters: [[kw('stop', true)]] } })
    expect((await fire('please stop')).replied).toBe(false)
    expect((await fire('hello')).replied).toBe(true)
  })
  it.each([[undefined], [[]], [[[]]]])('treats %j as no filter', async (filters) => {
    rule('send_message', { text: 'x' }, { trigger_config: { filters } })
    expect((await fire()).replied).toBe(true)
  })
})

describe('send_material', () => {
  it('sends text with variables filled in', async () => {
    rule('send_material', { material_id: 'mt' })
    await fire('ok')
    expect(h.sent).toEqual(['You said ok'])
  })
  it('sends a file with its name', async () => {
    rule('send_material', { material_id: 'md' })
    await fire()
    expect(h.sent[0]).toMatchObject({ kind: 'document', link: 'https://x/d.pdf', filename: 'd.pdf' })
  })
  it.each(['gone', 'other'])('fails clearly for a deleted or foreign item (%s)', async (id) => {
    rule('send_material', { material_id: id })
    expect((await fire()).replied).toBe(false)
    expect(h.sent).toEqual([])
    expect(lastError()).toContain('was deleted')
  })
})

describe('start_flow / start_ai / assignment', () => {
  it('starts the chatbot in this account', async () => {
    rule('start_flow', { flow_id: 'f1' })
    expect((await fire()).replied).toBe(true)
    expect(h.startFlow).toHaveBeenCalledWith(expect.objectContaining({ accountId: A, flowId: 'f1', conversationId: 'conv' }))
  })
  it('records why a chatbot could not start', async () => {
    h.startFlow.mockResolvedValue({ ok: false, error: 'chatbot is not published' })
    rule('start_flow', { flow_id: 'f1' })
    expect((await fire()).replied).toBe(false)
    expect(lastError()).toContain('not published')
  })
  it('frees the chat for the AI', async () => {
    h.tables.conversations[0].assigned_agent_id = 'agent'
    rule('start_ai', {})
    expect(await fire()).toEqual({ replied: false, startAi: true })
    expect(h.tables.conversations[0]).toMatchObject({ assigned_agent_id: null, ai_autoreply_disabled: false, ai_reply_count: 0 })
  })
  it('starts a named agent, and the general one clears it', async () => {
    h.tables.ai_agents = [{ id: 'ag', account_id: A, name: 'Fees', is_active: true }]
    rule('start_ai', { ai_agent_id: 'ag' })
    expect((await fire()).startAi).toBe(true)
    expect(h.tables.conversations[0].ai_agent_id).toBe('ag')
    h.tables.automation_steps = []
    rule('start_ai', { ai_agent_id: '' })
    await fire()
    expect(h.tables.conversations[0].ai_agent_id).toBeNull()
  })
  it.each([
    ['switched off', { account_id: A, is_active: false }, 'switched off'],
    ["another account's", { account_id: 'other', is_active: true }, 'no longer exists'],
  ])('refuses an agent that is %s and leaves the chat alone', async (_what, row, message) => {
    h.tables.conversations[0].assigned_agent_id = 'agent'
    h.tables.ai_agents = [{ id: 'ag', name: 'Fees', ...row }]
    rule('start_ai', { ai_agent_id: 'ag' })
    expect((await fire()).startAi).toBe(false)
    expect(lastError()).toContain(message)
    expect(h.tables.conversations[0].assigned_agent_id).toBe('agent')
  })
  it('assigns the next team member', async () => {
    h.rpcResults.claim_next_team_member = { data: 'agent-2' }
    rule('assign_conversation', { mode: 'team', team_id: 't' })
    await fire()
    expect(h.tables.conversations[0].assigned_agent_id).toBe('agent-2')
  })
  it('leaves the chat alone when the team is empty', async () => {
    rule('assign_conversation', { mode: 'team', team_id: 't' })
    await fire()
    expect(h.tables.conversations[0].assigned_agent_id).toBeNull()
    expect(lastError()).toContain('no members')
  })
})

describe('scheduled rules', () => {
  const cfg = { schedule: '09:00', timezone: 'Asia/Kolkata', audience_tag_id: 'vip' }
  const scheduled = (extra: Row = {}) =>
    rule('send_message', { text: 'x' }, { trigger_type: 'time_based', trigger_config: cfg, next_run_at: '2026-12-28T03:30:00.000Z', ...extra })
  const tag = (contact_id: string, account_id = A) =>
    h.tables.contact_tags.push({ contact_id, tag_id: 'vip', contacts: { account_id } })

  it('queues one run per tagged contact of this account, then moves on a day', async () => {
    scheduled()
    tag('c1'); tag('c2'); tag('foreign', 'someone-else')
    expect(await enqueueDueSchedules(NOW)).toEqual({ rules: 1, contacts: 2 })
    expect(h.tables.automation_pending_executions.map((r) => r.contact_id)).toEqual(['c1', 'c2'])
    expect(h.tables.automations[0].next_run_at).toBe('2026-12-29T03:30:00.000Z')
    expect(await enqueueDueSchedules(NOW)).toEqual({ rules: 0, contacts: 0 })
  })
  it('handles an audience larger than one page', async () => {
    scheduled()
    for (let i = 0; i < 2301; i++) tag(`c${i}`)
    expect((await enqueueDueSchedules(NOW)).contacts).toBe(2301)
    expect(new Set(h.tables.automation_pending_executions.map((r) => r.contact_id)).size).toBe(2301)
  })
  const resume = (automation_id: string, contact_id: string) =>
    resumePendingExecution({
      id: 'p', automation_id, user_id: 'u', account_id: A, contact_id, log_id: null,
      parent_step_id: null, branch: null, next_step_position: 0, context: {},
    })
  it('opens a chat for a contact who never wrote in', async () => {
    await resume(scheduled(), 'imported')
    expect(h.sent).toEqual(['x'])
    expect(h.tables.conversations.at(-1)).toMatchObject({ contact_id: 'imported', account_id: A, user_id: 'u' })
  })
  it('uses the existing chat when there is one', async () => {
    await resume(scheduled(), 'c1')
    expect(h.sent).toEqual(['x'])
    expect(h.tables.conversations).toHaveLength(1)
  })
  it('does not open chats for other kinds of rule', async () => {
    await resume(rule('send_message', { text: 'x' }, { trigger_type: 'tag_added' }), 'imported')
    expect(h.sent).toEqual([])
    expect(h.tables.conversations).toHaveLength(1)
  })
  it('skips paused rules and rules not due yet', async () => {
    scheduled({ is_active: false })
    scheduled({ next_run_at: '2026-12-28T07:00:00.000Z' })
    scheduled({ next_run_at: null })
    tag('c1')
    expect((await enqueueDueSchedules(NOW)).rules).toBe(0)
  })
  it('only gives active, complete time rules a next run', () => {
    const r = { trigger_type: 'time_based', trigger_config: cfg, is_active: true }
    expect(computeNextRunAt(r, NOW)).toBe('2026-12-29T03:30:00.000Z')
    expect(computeNextRunAt({ ...r, is_active: false }, NOW)).toBeNull()
    expect(computeNextRunAt({ ...r, trigger_type: 'keyword_match' }, NOW)).toBeNull()
    expect(computeNextRunAt({ ...r, trigger_config: { schedule: '09:00' } }, NOW)).toBeNull()
  })
})

describe('default replies', () => {
  const on = { enabled: true, material_id: 'mt' }
  const settings = (actions: object, working_hours: object | null = null) =>
    h.tables.default_action_settings.push({ account_id: A, timezone: 'Asia/Kolkata', working_hours, actions: { whatsapp: actions } })
  const run = (o: object = {}) =>
    runDefaultActions({
      accountId: A, userId: 'u', conversationId: 'conv', contactId: 'c1', channel: 'whatsapp',
      firstMessage: false, answered: false, botInCharge: false, ...o,
    }, NOW)
  beforeEach(() => { h.rpcResults.claim_default_action = { data: true } })

  it('does nothing without settings, or on another channel', async () => {
    await run()
    settings({ fallback: on })
    await run({ channel: 'instagram' })
    expect(h.sent).toEqual([])
  })
  it('sends the fallback once per claim', async () => {
    settings({ fallback: on })
    await run()
    h.rpcResults.claim_default_action = { data: false }
    await run()
    expect(h.sent).toHaveLength(1)
  })
  it('knows a stale or away heartbeat is not an online agent', async () => {
    settings({ no_agent_online: on })
    h.tables.member_presence = [{ account_id: A, status: 'away', last_seen_at: NOW.toISOString() }]
    await run()
    h.tables.member_presence = [{ account_id: A, status: 'online', last_seen_at: '2026-12-28T05:50:00.000Z' }]
    await run()
    expect(h.sent).toHaveLength(2)
    h.tables.member_presence = [{ account_id: A, status: 'online', last_seen_at: NOW.toISOString() }]
    await run()
    expect(h.sent).toHaveLength(2)
  })
  it('replies off hours on a closed day', async () => {
    settings({ off_hours: on }, { tue: [['09:00', '18:00']] })
    await run()
    expect(h.sent).toHaveLength(1)
  })
  it('never sends another account\'s material', async () => {
    settings({ fallback: { enabled: true, material_id: 'other' } })
    await run()
    expect(h.sent).toEqual([])
  })
  it('routes an unassigned chat to the team, but not while a bot holds it', async () => {
    h.rpcResults.claim_next_team_member = { data: 'agent-1' }
    settings({ route_new: { enabled: true, team_id: 't' } })
    await run({ answered: true, botInCharge: true })
    expect(h.tables.conversations[0].assigned_agent_id).toBeNull()
    await run()
    expect(h.tables.conversations[0].assigned_agent_id).toBe('agent-1')
  })
  it('reopens a closed chat, with or without its agent', async () => {
    settings({ reopen: { enabled: true, keep_assignee: true } })
    const conv = Object.assign(h.tables.conversations[0], { status: 'closed', assigned_agent_id: 'agent' })
    await reopenClosedChat({ accountId: A, channel: 'whatsapp', conversation: { ...conv } as never })
    expect(conv).toMatchObject({ status: 'open', assigned_agent_id: 'agent' })
    h.tables.default_action_settings = []
    settings({ reopen: { enabled: true, keep_assignee: false } })
    conv.status = 'closed'
    await reopenClosedChat({ accountId: A, channel: 'whatsapp', conversation: { ...conv } as never })
    expect(conv).toMatchObject({ status: 'open', assigned_agent_id: null })
  })
  it('follows up waiting chats only in working hours', async () => {
    h.rpcResults.conversations_awaiting_reply = {
      data: [{ conversation_id: 'conv', contact_id: 'c1', user_id: 'u', last_customer_at: '2026-12-28T05:00:00Z' }],
    }
    settings({ waiting: { ...on, minutes: 10 } }, { mon: [['09:00', '18:00']] })
    expect(await sendDueFollowUps(NOW)).toBe(1)
    expect(await sendDueFollowUps(new Date('2026-12-28T18:00:00Z'))).toBe(0)
  })
})
