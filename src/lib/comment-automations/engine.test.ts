import { beforeEach, describe, expect, it, vi } from 'vitest'

// ------------------------------------------------------------
// Mocks: a minimal fake Supabase client + every side-effect module.
// ------------------------------------------------------------

const h = vi.hoisted(() => ({
  state: {
    rules: [] as Record<string, unknown>[],
    eventInsertError: null as null | { code: string; message: string },
    event: null as Record<string, unknown> | null,
    rule: null as Record<string, unknown> | null,
    contact: { name: 'Jane Doe', instagram_username: 'jane' } as Record<string, unknown> | null,
    inserts: [] as { table: string; payload: unknown }[],
    updates: [] as { table: string; payload: Record<string, unknown> }[],
    rpcs: [] as string[],
  },
}))

vi.mock('@/lib/flows/admin-client', () => {
  const { state } = h
  function resolve(ops: { table: string; type: string; payload?: unknown }) {
    if (ops.table === 'comment_automations') {
      return { data: ops.type === 'select' && state.rule ? state.rule : state.rules, error: null }
    }
    if (ops.table === 'comment_automation_events') {
      if (ops.type === 'insert') {
        state.inserts.push({ table: ops.table, payload: ops.payload })
        const p = ops.payload as Record<string, unknown>
        if (p.status === 'skipped') return { data: null, error: null }
        if (state.eventInsertError) return { data: null, error: state.eventInsertError }
        return {
          data: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', created_at: new Date().toISOString(), follow_gate_hits: 0, ...p },
          error: null,
        }
      }
      if (ops.type === 'update') {
        state.updates.push({ table: ops.table, payload: ops.payload as Record<string, unknown> })
        return { data: null, error: null }
      }
      return { data: state.event, error: null }
    }
    if (ops.table === 'contacts') return { data: state.contact, error: null }
    if (ops.type === 'insert') state.inserts.push({ table: ops.table, payload: ops.payload })
    if (ops.type === 'update') state.updates.push({ table: ops.table, payload: ops.payload as Record<string, unknown> })
    return { data: null, error: null }
  }
  function builder(table: string) {
    const ops = { table, type: 'select', payload: undefined as unknown }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'lt', 'lte', 'in', 'is', 'or', 'order', 'limit']) b[m] = () => b
    b.insert = (p: unknown) => ((ops.type = 'insert'), (ops.payload = p), b)
    b.update = (p: unknown) => ((ops.type = 'update'), (ops.payload = p), b)
    b.single = () => Promise.resolve(resolve(ops))
    b.maybeSingle = () => Promise.resolve(resolve(ops))
    b.then = (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(resolve(ops)).then(f, r)
    return b
  }
  return {
    supabaseAdmin: () => ({
      from: builder,
      rpc: (_fn: string, args: { p_stat: string }) => {
        state.rpcs.push(args.p_stat)
        return Promise.resolve({ error: null })
      },
    }),
  }
})

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => `plain:${s}` }))

const graph = vi.hoisted(() => ({
  replyToComment: vi.fn(),
  sendPrivateReply: vi.fn(),
  checkInstagramFollows: vi.fn(),
}))
vi.mock('@/lib/social/graph-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/social/graph-api')>('@/lib/social/graph-api')
  return { ...actual, ...graph }
})

const identity = vi.hoisted(() => ({
  ownerUserId: vi.fn(async () => 'owner-1'),
  findOrCreateContact: vi.fn(async () => ({ contact: { id: 'contact-1', phone: '', name: '@jane' }, wasCreated: true })),
  findOrCreateConversation: vi.fn(async () => ({ conversation: { id: 'conv-1' }, created: true })),
}))
vi.mock('@/lib/social/identity', () => ({ ...identity, CHANNEL_ROW_COLUMNS: '*' }))

const crm = vi.hoisted(() => ({
  addContactTagAndDispatch: vi.fn(async () => ({ added: true, dispatched: true })),
  dispatchWebhookEvent: vi.fn(async () => undefined),
  engineSendSocial: vi.fn(async () => ({ whatsapp_message_id: 'm-sent' })),
  resolveSocialTarget: vi.fn(async () => ({ channel: 'instagram', pageAccessToken: 'TOKEN' })),
}))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: crm.addContactTagAndDispatch }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: crm.dispatchWebhookEvent }))
vi.mock('@/lib/social/send', () => ({
  engineSendSocial: crm.engineSendSocial,
  resolveSocialTarget: crm.resolveSocialTarget,
}))

import { GraphApiError } from '@/lib/social/graph-api'
import { handleCommentAutomationTap, processCommentChange } from './engine'

// ------------------------------------------------------------

const ROW = {
  id: 'chan-1',
  account_id: 'acct-1',
  created_by: 'owner-1',
  channel: 'instagram' as const,
  external_id: 'IG_ACCOUNT',
  page_id: 'PAGE',
  page_access_token: 'enc',
}

const EVENT_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

const RULE = {
  id: 'rule-1',
  post_scope: 'any',
  post_ids: [],
  posts: [],
  match_mode: 'keywords',
  keywords: ['link'],
  exclude_keywords: [],
  include_replies: false,
  once_per_user: true,
  public_reply_enabled: true,
  public_replies: ['Check your DMs {{name}}'],
  dm_enabled: true,
  dm_text: 'Hey {{first_name}}!',
  dm_button_title: 'Send it',
  link_text: 'Here you go',
  link_url: 'https://example.com',
  require_follow: false,
  follow_gate_text: 'Follow first',
  follow_gate_button: 'Done',
  tag_ids: ['tag-1'],
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
}

const change = (over: Record<string, unknown> = {}) => ({
  field: 'comments',
  value: { id: 'C1', text: 'LINK please', from: { id: 'U1', username: 'jane' }, media: { id: 'M1' }, ...over },
})

const lastEventUpdate = () =>
  [...h.state.updates].reverse().find((u) => u.table === 'comment_automation_events' && 'status' in u.payload)?.payload

beforeEach(() => {
  Object.assign(h.state, {
    rules: [RULE],
    eventInsertError: null,
    event: null,
    rule: null,
    contact: { name: 'Jane Doe', instagram_username: 'jane' },
    inserts: [],
    updates: [],
    rpcs: [],
  })
  graph.replyToComment.mockResolvedValue({ id: 'R1' })
  graph.sendPrivateReply.mockResolvedValue({ messageId: 'DM1', recipientId: 'IGSID1' })
  graph.checkInstagramFollows.mockResolvedValue(true)
})

describe('processCommentChange', () => {
  it('replies, DMs with a button, links the contact and completes', async () => {
    await processCommentChange(ROW, change())

    const claim = h.state.inserts.find((i) => i.table === 'comment_automation_events')?.payload as Record<string, unknown>
    expect(claim).toMatchObject({ comment_id: 'C1', post_id: 'M1', commenter_id: 'U1', dedupe_key: 'rule-1:M1:U1', status: 'processing' })

    expect(graph.replyToComment).toHaveBeenCalledWith({
      channel: 'instagram',
      commentId: 'C1',
      pageAccessToken: 'plain:enc',
      message: 'Check your DMs @jane',
    })
    expect(graph.sendPrivateReply).toHaveBeenCalledWith({
      pageId: 'PAGE',
      pageAccessToken: 'plain:enc',
      commentId: 'C1',
      text: 'Hey @jane!',
      quickReplies: [{ title: 'Send it', payload: `CA1:${EVENT_ID}` }],
    })

    expect(identity.findOrCreateContact).toHaveBeenCalledWith(ROW, 'IGSID1', 'owner-1', { username: 'jane', name: null })
    const dmCopy = h.state.inserts.find((i) => i.table === 'messages')?.payload as Record<string, unknown>
    expect(dmCopy).toMatchObject({ conversation_id: 'conv-1', sender_type: 'bot', content_type: 'interactive', message_id: 'DM1' })
    expect(crm.addContactTagAndDispatch).toHaveBeenCalledWith(expect.objectContaining({ contactId: 'contact-1', tagId: 'tag-1' }))

    expect(lastEventUpdate()).toMatchObject({
      status: 'completed',
      public_reply_id: 'R1',
      dm_message_id: 'DM1',
      recipient_id: 'IGSID1',
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
    })
    expect(h.state.rpcs).toEqual(['comments_matched', 'public_replies_sent', 'dms_sent'])
  })

  it('ignores the account’s own comments (reply loops)', async () => {
    await processCommentChange(ROW, change({ from: { id: 'IG_ACCOUNT' } }))
    expect(h.state.inserts).toHaveLength(0)
    expect(graph.replyToComment).not.toHaveBeenCalled()
  })

  it('ignores comments no rule matches', async () => {
    await processCommentChange(ROW, change({ text: 'nice pic' }))
    expect(h.state.inserts).toHaveLength(0)
  })

  it('does nothing on a Meta redelivery', async () => {
    h.state.eventInsertError = { code: '23505', message: 'duplicate key value violates unique constraint "comment_automation_events_comment_unique"' }
    await processCommentChange(ROW, change())
    expect(graph.replyToComment).not.toHaveBeenCalled()
    expect(h.state.inserts.filter((i) => (i.payload as { status?: string }).status === 'skipped')).toHaveLength(0)
  })

  it('records a skip when the person was already engaged on this post', async () => {
    h.state.eventInsertError = { code: '23505', message: 'duplicate key value violates unique constraint "idx_comment_automation_events_dedupe"' }
    await processCommentChange(ROW, change())
    expect(graph.sendPrivateReply).not.toHaveBeenCalled()
    const skip = h.state.inserts.find((i) => (i.payload as { status?: string }).status === 'skipped')?.payload
    expect(skip).toMatchObject({ skip_reason: 'already_engaged', dedupe_key: null })
  })

  it('schedules a retry when Meta throttles the DM', async () => {
    graph.sendPrivateReply.mockRejectedValue(new GraphApiError('rate limited', 400, 4))
    await processCommentChange(ROW, change())
    const update = lastEventUpdate()!
    expect(update.status).toBe('retry')
    expect(typeof update.next_attempt_at).toBe('string')
    expect(update.public_reply_id).toBe('R1')
  })

  it('falls back to a plain DM when Meta rejects the button', async () => {
    graph.sendPrivateReply
      .mockRejectedValueOnce(new GraphApiError('Invalid parameter', 400, 100))
      .mockResolvedValueOnce({ messageId: 'DM2', recipientId: 'IGSID1' })
    await processCommentChange(ROW, change())
    expect(graph.sendPrivateReply).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Hey @jane!\n\nHere you go\n\nhttps://example.com', quickReplies: undefined }),
    )
    expect(lastEventUpdate()).toMatchObject({ status: 'completed', dm_message_id: 'DM2' })
  })

  it('fails permanently and releases the once-per-user lock', async () => {
    graph.replyToComment.mockRejectedValue(new GraphApiError('comment deleted', 400, 100))
    graph.sendPrivateReply.mockRejectedValue(new GraphApiError('no permission', 403, 10))
    await processCommentChange(ROW, change())
    expect(lastEventUpdate()).toMatchObject({ status: 'failed', dedupe_key: null, dm_error: 'no permission' })
  })

  it('marks partial success', async () => {
    graph.replyToComment.mockRejectedValue(new GraphApiError('comment deleted', 400, 100))
    await processCommentChange(ROW, change())
    expect(lastEventUpdate()).toMatchObject({ status: 'partial', dm_message_id: 'DM1' })
  })
})

describe('handleCommentAutomationTap', () => {
  const tap = () =>
    handleCommentAutomationTap({
      row: ROW,
      contactId: 'contact-1',
      conversationId: 'conv-1',
      recipientId: 'IGSID1',
      payload: `CA1:${EVENT_ID}`,
    })

  beforeEach(() => {
    h.state.event = { id: EVENT_ID, automation_id: 'rule-1', button_tapped_at: null, link_sent_at: null, follow_gate_hits: 0 }
    h.state.rule = { ...RULE }
  })

  it('sends the link and records the tap', async () => {
    await expect(tap()).resolves.toBe(true)
    expect(crm.engineSendSocial).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      expect.anything(),
      { kind: 'text', text: 'Here you go\n\nhttps://example.com' },
    )
    expect(h.state.rpcs).toEqual(['button_taps', 'links_sent'])
  })

  it('asks non-followers to follow before sending the link', async () => {
    h.state.rule = { ...RULE, require_follow: true }
    graph.checkInstagramFollows.mockResolvedValue(false)
    await tap()
    const [, , , message] = crm.engineSendSocial.mock.calls[0] as unknown as [unknown, unknown, unknown, { kind: string; payload: { body: string; buttons: { id: string; title: string }[] } }]
    expect(message.kind).toBe('interactive')
    expect(message.payload.body).toBe('Follow first')
    expect(message.payload.buttons).toEqual([{ id: `CA1:${EVENT_ID}`, title: 'Done' }])
    expect(h.state.rpcs).not.toContain('links_sent')
  })

  it('fails open when Meta will not report follow status', async () => {
    h.state.rule = { ...RULE, require_follow: true }
    graph.checkInstagramFollows.mockResolvedValue(null)
    await tap()
    expect(crm.engineSendSocial).toHaveBeenCalledWith(expect.anything(), 'acct-1', expect.anything(), expect.objectContaining({ kind: 'text' }))
  })

  it('ignores malformed payloads', async () => {
    await expect(
      handleCommentAutomationTap({ row: ROW, contactId: 'c', conversationId: 'v', recipientId: 'r', payload: 'CA1:nope' }),
    ).resolves.toBe(false)
    expect(crm.engineSendSocial).not.toHaveBeenCalled()
  })
})
