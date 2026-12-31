// Customers who hide their phone number, from Meta's webhook to the database.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const h = vi.hoisted(() => ({
  db: null as unknown as { from: (t: string) => unknown; rpc: (...a: unknown[]) => unknown },
  pending: [] as Promise<unknown>[],
  events: [] as [string, Record<string, unknown>][],
  rules: vi.fn(async () => ({ replied: false, startAi: false })),
}))
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (fn: () => Promise<unknown>) => h.pending.push(fn()),
}))
vi.mock('@supabase/supabase-js', () => ({
  // The route keeps its client, so look the database up on every call.
  createClient: () => ({ from: (t: string) => h.db.from(t), rpc: (...a: unknown[]) => h.db.rpc(...a) }),
}))
vi.mock('@/lib/whatsapp/webhook-signature', () => ({ verifyMetaWebhookSignature: () => true }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s, isLegacyFormat: () => false }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.rules }))
vi.mock('@/lib/automations/default-replies', () => ({ reopenClosedChat: vi.fn(), runDefaultActions: vi.fn() }))
vi.mock('@/lib/sequences/engine', () => ({ stopSequencesOnReply: vi.fn() }))
vi.mock('@/lib/flows/engine', () => ({ dispatchInboundToFlows: vi.fn(async () => ({ consumed: false })) }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: vi.fn(async () => false) }))
vi.mock('@/lib/triage/dispatch', () => ({ dispatchInboundToTriage: vi.fn() }))
vi.mock('@/lib/forms/store', () => ({ recordReply: vi.fn() }))
vi.mock('@/lib/wallet/wallet', () => ({ refundTemplateCharge: vi.fn(), refundBroadcastMessage: vi.fn() }))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: vi.fn(async (_db: unknown, _account: string, event: string, data: Record<string, unknown>) => {
    h.events.push([event, data])
  }),
}))

import { POST } from './route'

const ID = 'IN.1199669462526114'
const PHONE = '919800000000'
let db: FakeDb & { rpc: ReturnType<typeof vi.fn> }
type Row = Record<string, unknown>
const contacts = () => db.tables.contacts
const messages = () => db.tables.messages
const now = () => String(Math.floor(Date.now() / 1000))

async function deliver(field: string, value: Record<string, unknown>) {
  await POST(new Request('http://x', {
    method: 'POST',
    body: JSON.stringify({ entry: [{ id: 'w', changes: [{ field, value: { metadata: { phone_number_id: 'pn' }, ...value } }] }] }),
  }))
  await Promise.all(h.pending.splice(0))
}
let n = 0
const inbound = (from: { phone?: string; id?: string; username?: string; name?: string }, extra: Row = {}) =>
  deliver('messages', {
    contacts: [{ profile: { name: from.name ?? 'Asha', username: from.username }, wa_id: from.phone, user_id: from.id }],
    messages: [{ id: `wamid.${++n}`, from: from.phone, from_user_id: from.id, timestamp: now(), type: 'text', text: { body: 'hi' }, ...extra }],
  })
const contact = (row: Row) => ({ account_id: 'a', user_id: 'o', phone: '', name: 'Asha', ...row })

beforeEach(() => {
  h.events = []
  h.rules.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const base = createFakeDb({
    whatsapp_config: [{ account_id: 'a', user_id: 'o', phone_number_id: 'pn', access_token: 't' }],
    contacts: [], conversations: [], messages: [], contact_notes: [],
  })
  const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '')
  // The unique indexes of migrations 022 and 068.
  const taken = (self: Row | null, row: Row) =>
    base.tables.contacts.some((c) => c !== self && c.account_id === (row.account_id ?? self?.account_id) &&
      ((row.wa_user_id && c.wa_user_id === row.wa_user_id) || (row.phone && digits(c.phone) === digits(row.phone))))
      ? { code: '23505', message: 'duplicate key' } : null
  base.onInsert = (table, row) => {
    if (table === 'conversations') row.channel ??= 'whatsapp' // the column's default
    return table === 'contacts' ? taken(null, row) : null
  }
  base.onUpdate = (table, self, patch) => (table === 'contacts' ? taken(self, patch) : null)
  db = Object.assign(base, {
    // What merge_contacts() does, as far as these tests look.
    rpc: vi.fn(async (_fn: string, a: { p_keep_id: string; p_drop_id: string }) => {
      const keep = contacts().find((c) => c.id === a.p_keep_id)!
      const drop = contacts().find((c) => c.id === a.p_drop_id)!
      base.tables.contacts = contacts().filter((c) => c !== drop)
      keep.phone ||= drop.phone
      return { data: true, error: null }
    }),
  })
  h.db = db as unknown as typeof h.db
})

describe('messages without a phone number', () => {
  it('puts every message of one customer in one chat', async () => {
    await inbound({ id: ID, username: 'asha.r' })
    await inbound({ id: ID, username: 'asha.r' })
    await inbound({ id: ID, username: 'asha.r' })
    expect(contacts()).toMatchObject([{ phone: '', wa_user_id: ID, wa_username: 'asha.r', name: 'Asha' }])
    expect(db.tables.conversations).toHaveLength(1)
    expect(messages()).toHaveLength(3)
  })

  it('tells API subscribers who wrote', async () => {
    await inbound({ id: ID, username: 'asha.r' })
    const data = h.events.find(([e]) => e === 'message.received')![1]
    expect(data).toMatchObject({ phone: '', user_id: ID, username: 'asha.r', sender_name: 'Asha' })
  })

  it('keeps two hidden customers apart, also with the same name', async () => {
    await inbound({ id: 'IN.1' })
    await inbound({ id: 'IN.2' })
    expect(contacts()).toHaveLength(2)
  })

  it('survives two first messages at the same moment', async () => {
    await Promise.all([inbound({ id: ID }), inbound({ id: ID })])
    expect(contacts()).toHaveLength(1)
    expect(messages()).toHaveLength(2)
  })

  it('finds a known contact once they hide the number, and still reports the number', async () => {
    await inbound({ phone: PHONE, id: ID })
    await inbound({ id: ID })
    expect(contacts()).toMatchObject([{ phone: PHONE, wa_user_id: ID }])
    expect(h.events.filter(([e]) => e === 'message.received')[1][1]).toMatchObject({ phone: PHONE, wa_id: PHONE })
  })

  it('names the contact by username or a plain label when there is no name', async () => {
    await inbound({ id: 'IN.1', username: 'ravi', name: '' })
    await inbound({ id: 'IN.2', name: '' })
    expect(contacts().map((c) => c.name)).toEqual(['@ravi', 'WhatsApp customer'])
  })
})

describe('number and id together', () => {
  it('links the id to an existing contact', async () => {
    contacts().push(contact({ id: 'c1', phone: '+91 98000 00000' }))
    await inbound({ phone: PHONE, id: ID })
    expect(contacts()).toMatchObject([{ id: 'c1', wa_user_id: ID }])
  })

  it('adds the number to a contact that had none', async () => {
    contacts().push(contact({ id: 'c1', wa_user_id: ID }))
    await inbound({ phone: PHONE, id: ID })
    expect(contacts()).toMatchObject([{ id: 'c1', phone: PHONE }])
    expect(db.rpc).not.toHaveBeenCalled()
  })

  it('joins the two contacts of one person, keeping the one with the number', async () => {
    contacts().push(contact({ id: 'hidden', wa_user_id: ID }), contact({ id: 'known', phone: PHONE }))
    await inbound({ phone: PHONE, id: ID })
    expect(db.rpc).toHaveBeenCalledWith('merge_contacts', { p_account_id: 'a', p_keep_id: 'known', p_drop_id: 'hidden' })
    expect(contacts()).toMatchObject([{ id: 'known', wa_user_id: ID }])
  })

  it('never joins two contacts that both have a number', async () => {
    contacts().push(contact({ id: 'c1', phone: '919811111111', wa_user_id: ID }), contact({ id: 'c2', phone: PHONE }))
    await inbound({ phone: PHONE, id: ID })
    expect(db.rpc).not.toHaveBeenCalled()
    expect(contacts()).toMatchObject([{ id: 'c1', wa_user_id: null }, { id: 'c2', wa_user_id: ID }])
  })

  it('does not mix up people whose numbers only end alike', async () => {
    contacts().push(contact({ id: 'c1', phone: '4419800000000', wa_user_id: 'GB.9' }))
    await inbound({ phone: PHONE, id: ID })
    expect(contacts()).toHaveLength(2)
    expect(contacts()[0].wa_user_id).toBe('GB.9')
  })

  it('still delivers the message when joining fails', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    contacts().push(contact({ id: 'hidden', wa_user_id: ID }), contact({ id: 'known', phone: PHONE }))
    await inbound({ phone: PHONE, id: ID })
    expect(messages()).toHaveLength(1)
    expect(db.tables.conversations[0].contact_id).toBe('known')
  })

  it('works as before without ids or without migration 068', async () => {
    await inbound({ phone: PHONE })
    expect(contacts()[0]).not.toHaveProperty('wa_user_id')
    const from = db.from
    db.from = (table) => {
      const q = from(table)
      const eq = q.eq.bind(q)
      q.eq = (col, v) => {
        if (col !== 'wa_user_id') return eq(col, v)
        const error = { code: '42703', message: 'column does not exist' }
        return { limit: async () => ({ data: null, error }) } as unknown as typeof q
      }
      return q
    }
    await inbound({ phone: PHONE, id: ID })
    await inbound({ phone: '919822222222', id: 'IN.3' })
    expect(contacts()).toHaveLength(2)
    expect(contacts().every((c) => !('wa_user_id' in c))).toBe(true)
    expect(messages()).toHaveLength(3)
  })
})

describe('learning the id from delivery reports', () => {
  const status = (s: Row) => deliver('messages', { statuses: [{ id: 'wamid.x', timestamp: now(), status: 'delivered', ...s }] })
  it('saves it for the number we messaged', async () => {
    contacts().push(contact({ id: 'c1', phone: PHONE, phone_normalized: PHONE }))
    await status({ recipient_id: PHONE, recipient_user_id: ID })
    expect(contacts()[0].wa_user_id).toBe(ID)
  })
  it('joins with the hidden contact when that already has the id', async () => {
    contacts().push(contact({ id: 'hidden', wa_user_id: ID }), contact({ id: 'known', phone: PHONE, phone_normalized: PHONE }))
    await status({ recipient_id: PHONE, recipient_user_id: ID })
    expect(contacts()).toMatchObject([{ id: 'known', wa_user_id: ID }])
  })
  it('accepts reports without a number and never creates contacts', async () => {
    await status({ recipient_user_id: ID })
    await status({ recipient_id: PHONE, recipient_user_id: ID })
    expect(contacts()).toHaveLength(0)
  })
})

describe('delivery reports out of order', () => {
  it.each([
    [['sent', 'delivered', 'read'], 'read'],
    [['read', 'delivered', 'sent'], 'read'],
    [['failed', 'sent'], 'failed'],
    [['delivered', 'failed'], 'delivered'],
    [['delivered', 'something_new'], 'delivered'],
  ])('%j ends as %s', async (reports, final) => {
    messages().push({ id: 'm', message_id: 'wamid.x', status: 'sent' })
    for (const status of reports) await deliver('messages', { statuses: [{ id: 'wamid.x', timestamp: now(), status }] })
    expect(messages()[0].status).toBe(final)
  })
})

describe('a changed phone number', () => {
  const system = (from: string | undefined, sys: Row) =>
    deliver('messages', { messages: [{ id: `wamid.${++n}`, from, timestamp: now(), type: 'system', system: sys }] })
  it('moves the contact to the new number and notes the old one', async () => {
    contacts().push(contact({ id: 'c1', phone: PHONE, wa_user_id: ID }))
    const change = { type: 'user_changed_number', wa_id: '919811111111', user_id: 'IN.2', previous_user_id: ID }
    await system(PHONE, change)
    await system(PHONE, change)
    expect(contacts()).toMatchObject([{ id: 'c1', phone: '919811111111', wa_user_id: 'IN.2' }])
    expect(db.tables.contact_notes).toHaveLength(1)
    expect(db.tables.contact_notes[0].note_text).toContain(PHONE)
    expect(messages()).toHaveLength(0)
    expect(h.rules).not.toHaveBeenCalled()
  })
  it('drops the old number when the new one is hidden: it may become a stranger’s', async () => {
    contacts().push(contact({ id: 'c1', phone: PHONE, wa_user_id: ID }))
    await system(undefined, { type: 'user_changed_user_id', user_id: 'IN.2', previous_user_id: ID })
    expect(contacts()[0]).toMatchObject({ phone: '', wa_user_id: 'IN.2' })
    expect(db.tables.contact_notes[0].note_text).toContain(PHONE)
  })
  it('leaves both contacts when the new number already has one', async () => {
    contacts().push(contact({ id: 'c1', phone: PHONE, wa_user_id: ID }), contact({ id: 'c2', phone: '919811111111' }))
    await system(PHONE, { type: 'user_changed_number', wa_id: '919811111111', user_id: 'IN.2', previous_user_id: ID })
    expect(contacts()).toMatchObject([{ id: 'c1', phone: PHONE }, { id: 'c2', wa_user_id: 'IN.2' }])
  })
  it('ignores changes of unknown customers and other system messages', async () => {
    await system(PHONE, { type: 'user_changed_number', wa_id: '919811111111' })
    await system(PHONE, { type: 'something_else' })
    expect(contacts()).toHaveLength(0)
  })
})

describe('sharing the number', () => {
  const card = (origin: string) => ({ type: 'contacts', text: undefined, contacts: [{ origin, name: { formatted_name: 'Asha' }, phones: [{ phone: '+91 98000 00000', wa_id: PHONE }] }] })
  it('saves the number the customer shares after we ask', async () => {
    contacts().push(contact({ id: 'c1', wa_user_id: ID }))
    await inbound({ id: ID }, card('contact_request'))
    expect(contacts()).toMatchObject([{ id: 'c1', phone: PHONE }])
    expect(messages()[0].content_text).toBe('📱 Shared their phone number: Asha +91 98000 00000')
  })
  it('never takes somebody else’s contact card as the customer’s number', async () => {
    await inbound({ id: ID }, card('other'))
    expect(contacts()[0].phone).toBe('')
    expect(messages()[0].content_text).toBe('👤 Contact: Asha +91 98000 00000')
  })
})

describe('the WhatsApp Business app', () => {
  it('files messages sent from the phone under the hidden customer, keeping their name', async () => {
    contacts().push(contact({ id: 'c1', wa_user_id: ID }))
    await deliver('smb_message_echoes', { contacts: [{ user_id: ID, profile: { username: 'asha.r' } }], message_echoes: [{ id: 'wamid.e', from: '911', to_user_id: ID, timestamp: now(), type: 'text', text: { body: 'yes' } }] })
    expect(contacts()).toMatchObject([{ id: 'c1', name: 'Asha', wa_username: 'asha.r' }])
    expect(messages()).toMatchObject([{ sender_type: 'agent', content_text: 'yes' }])
  })
  it('imports history and the address book without numbers', async () => {
    await deliver('smb_app_state_sync', { state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Asha K', user_id: ID } }] })
    await deliver('history', { history: [{ threads: [{ context: { user_id: ID }, messages: [
      { id: 'h1', from_user_id: ID, timestamp: '1700000000', type: 'text', text: { body: 'q' } },
      { id: 'h2', from: '911234567890', timestamp: '1700000001', type: 'text', text: { body: 'a' } },
    ] }] }] })
    expect(contacts()).toMatchObject([{ name: 'Asha K', wa_user_id: ID }])
    const rows = messages().flatMap((m) => (Array.isArray(m) ? m : Object.values(m).filter((v) => typeof v === 'object' && v))) as Row[]
    expect(rows.map((r) => r.sender_type)).toEqual(['customer', 'agent'])
  })
})
