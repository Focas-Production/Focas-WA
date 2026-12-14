import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const dispatchWebhookEvent = vi.hoisted(() => vi.fn())
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent }))

import {
  addTicketNote,
  deleteTicketNote,
  loadNotes,
  readPublicTicket,
  emitTicketEvent,
  parsePriority,
  parseStatus,
  serializeTicket,
  updateTicket,
  type TicketRow,
} from './server'

const ACCOUNT = 'acct-1'
let db: FakeDb
const client = () => db as unknown as SupabaseClient

function row(over: Partial<TicketRow> = {}): Record<string, unknown> & TicketRow {
  return {
    id: 't-1',
    account_id: ACCOUNT,
    conversation_id: 'conv-1',
    contact_id: 'c-1',
    priority: 'high',
    status: 'open',
    category: 'payment',
    summary: 'Wants to pay 2nd installment',
    reason: 'payment',
    last_message_text: 'Can I pay 2nd installment?',
    message_count: 2,
    alert_sent_at: null,
    alert_error: null,
    resolved_at: null,
    last_message_at: '2026-12-14T08:00:00.000Z',
    created_at: '2026-12-14T08:00:00.000Z',
    updated_at: '2026-12-14T08:00:00.000Z',
    contacts: { name: 'Dinesh S', phone: '+917305504500' },
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.NEXT_PUBLIC_SITE_URL = 'https://wa.focasedu.online/'
  db = createFakeDb({ tickets: [row()] })
})

describe('parsing', () => {
  it('maps medium ↔ normal and rejects junk', () => {
    expect(parsePriority('Medium')).toBe('normal')
    expect(parsePriority('normal')).toBe('normal')
    expect(parsePriority('HIGH')).toBe('high')
    expect(parsePriority('urgent')).toBeNull()
    expect(parsePriority(3)).toBeNull()
  })

  it('accepts in_progress spelled several ways', () => {
    expect(parseStatus('in progress')).toBe('in_progress')
    expect(parseStatus('In-Progress')).toBe('in_progress')
    expect(parseStatus('resolved')).toBe('resolved')
    expect(parseStatus('pending')).toBeNull()
  })
})

describe('serializeTicket', () => {
  it('exposes medium (not normal), the contact, and a CRM deep link', () => {
    const t = serializeTicket(row({ priority: 'normal' }))
    expect(t.priority).toBe('medium')
    expect(t.contact).toEqual({ id: 'c-1', name: 'Dinesh S', phone: '+917305504500' })
    expect(t.crm_url).toBe('https://wa.focasedu.online/inbox?c=conv-1')
  })

  it('crm_url is null when the site URL is not configured', () => {
    process.env.NEXT_PUBLIC_SITE_URL = ''
    expect(serializeTicket(row()).crm_url).toBeNull()
  })
})

describe('updateTicket', () => {
  it('resolves a ticket, stamps resolved_at/by and fires ticket.updated', async () => {
    const r = await updateTicket(client(), {
      accountId: ACCOUNT, ticketId: 't-1', status: 'resolved', userId: 'u-1',
    })
    expect(r.ok).toBe(true)
    expect(db.tables.tickets[0]).toMatchObject({ status: 'resolved', resolved_by: 'u-1' })
    expect(db.tables.tickets[0].resolved_at).toBeTruthy()
    expect(dispatchWebhookEvent).toHaveBeenCalledTimes(1)
    expect(dispatchWebhookEvent.mock.calls[0][2]).toBe('ticket.updated')
    expect(dispatchWebhookEvent.mock.calls[0][3]).toMatchObject({ id: 't-1', status: 'resolved' })
  })

  it('re-opening clears resolved_at/by', async () => {
    db.tables.tickets[0] = row({ status: 'resolved', resolved_at: '2026-12-14T09:00:00Z' })
    await updateTicket(client(), { accountId: ACCOUNT, ticketId: 't-1', status: 'open' })
    expect(db.tables.tickets[0]).toMatchObject({ status: 'open', resolved_at: null, resolved_by: null })
  })

  it('changes priority using the public word "medium"', async () => {
    await updateTicket(client(), { accountId: ACCOUNT, ticketId: 't-1', priority: 'medium' })
    expect(db.tables.tickets[0].priority).toBe('normal')
  })

  it('no change → no write and NO webhook (prevents LMS ↔ CRM echo loops)', async () => {
    const r = await updateTicket(client(), {
      accountId: ACCOUNT, ticketId: 't-1', status: 'open', priority: 'high',
    })
    expect(r.ok).toBe(true)
    expect(dispatchWebhookEvent).not.toHaveBeenCalled()
  })

  it('rejects bad values and empty bodies', async () => {
    for (const args of [{ status: 'pending' }, { priority: 'urgent' }, {}]) {
      const r = await updateTicket(client(), { accountId: ACCOUNT, ticketId: 't-1', ...args })
      expect(r).toMatchObject({ ok: false, code: 'bad_request' })
    }
    expect(dispatchWebhookEvent).not.toHaveBeenCalled()
  })

  it('another account cannot touch the ticket (404)', async () => {
    const r = await updateTicket(client(), { accountId: 'other', ticketId: 't-1', status: 'resolved' })
    expect(r).toMatchObject({ ok: false, code: 'not_found' })
    expect(db.tables.tickets[0].status).toBe('open')
  })

  it('unknown ticket → 404', async () => {
    const r = await updateTicket(client(), { accountId: ACCOUNT, ticketId: 'nope', status: 'resolved' })
    expect(r).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('uses the separate webhook client when given', async () => {
    const hookDb = createFakeDb({ tickets: db.tables.tickets })
    await updateTicket(client(), {
      accountId: ACCOUNT, ticketId: 't-1', status: 'in_progress',
      webhookDb: hookDb as unknown as SupabaseClient,
    })
    expect(dispatchWebhookEvent.mock.calls[0][0]).toBe(hookDb)
  })
})

describe('emitTicketEvent', () => {
  it('sends the full serialized ticket', async () => {
    await emitTicketEvent(client(), ACCOUNT, 't-1', 'ticket.created')
    expect(dispatchWebhookEvent).toHaveBeenCalledWith(
      db, ACCOUNT, 'ticket.created', expect.objectContaining({ id: 't-1', priority: 'high' }),
    )
  })

  it('does nothing for a missing ticket and never throws', async () => {
    await emitTicketEvent(client(), ACCOUNT, 'nope', 'ticket.updated')
    expect(dispatchWebhookEvent).not.toHaveBeenCalled()
    db.failTable = 'tickets'
    await expect(emitTicketEvent(client(), ACCOUNT, 't-1', 'ticket.updated')).resolves.toBeUndefined()
  })
})

describe('ticket notes', () => {
  const note = (over: Record<string, unknown> = {}) => ({
    id: 'n-1', account_id: ACCOUNT, ticket_id: 't-1', body: 'Called student',
    author_id: 'u-1', author_name: 'Kavya', source: 'crm', created_at: '2026-12-14T09:00:00.000Z',
    ...over,
  })

  it('adds a note, bumps the ticket and fires ticket.updated carrying the notes', async () => {
    const before = db.tables.tickets[0].updated_at
    const r = await addTicketNote(client(), {
      accountId: ACCOUNT, ticketId: 't-1', body: '  Payment link sent at 3pm  ',
      authorId: 'u-1', authorName: 'Kavya', source: 'crm',
    })
    expect(r.ok).toBe(true)
    expect(db.tables.ticket_notes[0]).toMatchObject({ body: 'Payment link sent at 3pm', author_name: 'Kavya', source: 'crm' })
    expect(db.tables.tickets[0].updated_at).not.toBe(before)
    expect(dispatchWebhookEvent).toHaveBeenCalledTimes(1)
    const payload = dispatchWebhookEvent.mock.calls[0][3]
    expect(payload.notes).toHaveLength(1)
    expect(payload.notes[0]).toMatchObject({ body: 'Payment link sent at 3pm', author_name: 'Kavya' })
    expect(payload.notes[0]).not.toHaveProperty('author_id') // internal id not exposed
  })

  it('rejects empty, whitespace-only and too-long notes', async () => {
    for (const body of ['', '   ', 'x'.repeat(2001), 42]) {
      const r = await addTicketNote(client(), { accountId: ACCOUNT, ticketId: 't-1', body, source: 'crm' })
      expect(r).toMatchObject({ ok: false, code: 'bad_request' })
    }
    expect(db.tables.ticket_notes ?? []).toHaveLength(0)
    expect(dispatchWebhookEvent).not.toHaveBeenCalled()
  })

  it('cannot add a note to another account\'s ticket', async () => {
    const r = await addTicketNote(client(), { accountId: 'other', ticketId: 't-1', body: 'hi', source: 'lms' })
    expect(r).toMatchObject({ ok: false, code: 'not_found' })
  })

  it('LMS notes keep the LMS admin name and source', async () => {
    await addTicketNote(client(), { accountId: ACCOUNT, ticketId: 't-1', body: 'From LMS', authorName: 'Admin Ravi', source: 'lms' })
    expect(db.tables.ticket_notes[0]).toMatchObject({ source: 'lms', author_name: 'Admin Ravi', author_id: null })
  })

  it('notes come back oldest first, grouped per ticket', async () => {
    db.tables.ticket_notes = [
      note({ id: 'n-2', created_at: '2026-12-14T10:00:00.000Z' }),
      note({ id: 'n-1', created_at: '2026-12-14T09:00:00.000Z' }),
      note({ id: 'n-3', ticket_id: 't-2' }),
    ]
    const m = await loadNotes(client(), ACCOUNT, ['t-1', 't-2'])
    expect(m.get('t-1')!.map((n) => n.id)).toEqual(['n-1', 'n-2'])
    expect(m.get('t-2')!).toHaveLength(1)
  })

  it('missing notes table never breaks reading a ticket', async () => {
    db.failTable = 'ticket_notes'
    const t = await readPublicTicket(client(), ACCOUNT, 't-1')
    expect(t).toMatchObject({ id: 't-1', notes: [] })
  })

  it('deletes when allowed, refuses when not', async () => {
    db.tables.ticket_notes = [note()]
    const denied = await deleteTicketNote(client(), {
      accountId: ACCOUNT, ticketId: 't-1', noteId: 'n-1', canDelete: () => false,
    })
    expect(denied).toMatchObject({ ok: false, code: 'forbidden' })
    expect(db.tables.ticket_notes).toHaveLength(1)

    const ok = await deleteTicketNote(client(), {
      accountId: ACCOUNT, ticketId: 't-1', noteId: 'n-1', canDelete: (n) => n.author_id === 'u-1',
    })
    expect(ok.ok).toBe(true)
    expect(db.tables.ticket_notes).toHaveLength(0)
    expect(dispatchWebhookEvent).toHaveBeenCalledTimes(1)
  })

  it('delete: unknown note, or a note on another ticket → 404', async () => {
    db.tables.ticket_notes = [note({ ticket_id: 't-2' })]
    const r = await deleteTicketNote(client(), {
      accountId: ACCOUNT, ticketId: 't-1', noteId: 'n-1', canDelete: () => true,
    })
    expect(r).toMatchObject({ ok: false, code: 'not_found' })
    expect(db.tables.ticket_notes).toHaveLength(1)
  })
})
