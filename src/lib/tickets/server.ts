// ============================================================
// Tickets — shared server-side read/update + webhook fan-out.
//
// Every ticket change (AI triage, a CRM agent, the public API) goes
// through here so subscribers (e.g. the LMS admin) always receive a
// `ticket.created` / `ticket.updated` webhook with the full ticket.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'

export const TICKET_SELECT =
  'id, conversation_id, contact_id, priority, status, category, summary, reason, last_message_text, message_count, alert_sent_at, alert_error, resolved_at, last_message_at, created_at, updated_at, contacts(name, phone)'

export type DbPriority = 'high' | 'normal' | 'low'
export type TicketStatus = 'open' | 'in_progress' | 'resolved'

export interface TicketRow {
  id: string
  conversation_id: string
  contact_id: string | null
  priority: DbPriority
  status: TicketStatus
  category: string | null
  summary: string | null
  reason: string | null
  last_message_text: string | null
  message_count: number
  alert_sent_at: string | null
  alert_error: string | null
  resolved_at: string | null
  last_message_at: string
  created_at: string
  updated_at: string
  contacts: { name: string | null; phone: string | null } | null
}

/** Public priority vocabulary: the team says "medium", the DB says "normal". */
export type PublicPriority = 'high' | 'medium' | 'low'

export function toPublicPriority(p: DbPriority): PublicPriority {
  return p === 'normal' ? 'medium' : p
}

/** Accepts high / medium / normal / low (any case); null when invalid. */
export function parsePriority(value: unknown): DbPriority | null {
  if (typeof value !== 'string') return null
  const v = value.trim().toLowerCase()
  if (v === 'high' || v === 'low') return v
  if (v === 'medium' || v === 'normal') return 'normal'
  return null
}

export function parseStatus(value: unknown): TicketStatus | null {
  if (typeof value !== 'string') return null
  const v = value.trim().toLowerCase().replace(/[\s-]/g, '_')
  return v === 'open' || v === 'in_progress' || v === 'resolved' ? v : null
}

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '')
}

export interface TicketNote {
  id: string
  ticket_id: string
  body: string
  author_id: string | null
  author_name: string | null
  source: 'crm' | 'lms'
  created_at: string
}

export const NOTE_SELECT = 'id, ticket_id, body, author_id, author_name, source, created_at'
export const MAX_NOTE_LENGTH = 2000
/** Max ticket ids per notes query (keeps the GET URL short). */
export const NOTE_ID_BATCH = 100

/**
 * Notes for a set of tickets, oldest first, grouped by ticket id.
 * Tolerant: if the notes table is missing (migration 057 not applied)
 * or the read fails, tickets simply come back without notes.
 */
export async function loadNotes(
  db: SupabaseClient,
  accountId: string,
  ticketIds: string[],
): Promise<Map<string, TicketNote[]>> {
  const out = new Map<string, TicketNote[]>()
  if (ticketIds.length === 0) return out
  try {
    // Batched: ids go in the query string, and hundreds of uuids in one
    // GET can exceed proxy URL limits.
    for (let i = 0; i < ticketIds.length; i += NOTE_ID_BATCH) {
      const { data, error } = await db
        .from('ticket_notes')
        .select(NOTE_SELECT)
        .eq('account_id', accountId)
        .in('ticket_id', ticketIds.slice(i, i + NOTE_ID_BATCH))
        .order('created_at', { ascending: true })
      if (error || !data) return out
      for (const n of data as TicketNote[]) {
        const list = out.get(n.ticket_id) ?? []
        list.push(n)
        out.set(n.ticket_id, list)
      }
    }
  } catch {
    // fall through with whatever we have
  }
  for (const list of out.values()) list.sort((a, b) => a.created_at.localeCompare(b.created_at))
  return out
}

function serializeNote(n: TicketNote) {
  return {
    id: n.id,
    body: n.body,
    author_name: n.author_name,
    source: n.source,
    created_at: n.created_at,
  }
}

/** Stable public shape (API responses + webhook payloads). */
export function serializeTicket(row: TicketRow, notes: TicketNote[] = []) {
  const base = siteUrl()
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    contact: {
      id: row.contact_id,
      name: row.contacts?.name ?? null,
      phone: row.contacts?.phone ?? null,
    },
    priority: toPublicPriority(row.priority),
    status: row.status,
    category: row.category,
    summary: row.summary,
    reason: row.reason,
    last_message_text: row.last_message_text,
    message_count: row.message_count,
    alert_sent_at: row.alert_sent_at,
    alert_error: row.alert_error,
    resolved_at: row.resolved_at,
    last_message_at: row.last_message_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    /** Deep link to the conversation in the CRM inbox. */
    crm_url: base ? `${base}/inbox?c=${row.conversation_id}` : null,
    /** Internal staff notes, oldest first. Never sent to the student. */
    notes: notes.map(serializeNote),
  }
}

/** Ticket + its notes in the public shape (null when not found). */
export async function readPublicTicket(
  db: SupabaseClient,
  accountId: string,
  ticketId: string,
): Promise<PublicTicket | null> {
  const row = await readTicket(db, accountId, ticketId)
  if (!row) return null
  const notes = await loadNotes(db, accountId, [row.id])
  return serializeTicket(row, notes.get(row.id) ?? [])
}

export type PublicTicket = ReturnType<typeof serializeTicket>

export async function readTicket(
  db: SupabaseClient,
  accountId: string,
  ticketId: string,
): Promise<TicketRow | null> {
  const { data } = await db
    .from('tickets')
    .select(TICKET_SELECT)
    .eq('id', ticketId)
    .eq('account_id', accountId)
    .maybeSingle()
  return (data as TicketRow | null) ?? null
}

/** Fire `ticket.created` / `ticket.updated` with the ticket's current
 *  state. Never throws (dispatchWebhookEvent swallows its own errors). */
export async function emitTicketEvent(
  db: SupabaseClient,
  accountId: string,
  ticketId: string,
  event: 'ticket.created' | 'ticket.updated',
): Promise<void> {
  try {
    const ticket = await readPublicTicket(db, accountId, ticketId)
    if (!ticket) return
    await dispatchWebhookEvent(db, accountId, event, ticket)
  } catch (err) {
    console.error('[tickets] webhook emit failed:', err)
  }
}

export type UpdateTicketResult =
  | { ok: true; ticket: TicketRow }
  | { ok: false; code: 'bad_request' | 'not_found' | 'conflict' | 'internal'; message: string }

/**
 * Change a ticket's status and/or priority, then emit `ticket.updated`.
 * `db` must be able to write the row (service-role, or an RLS client
 * whose user is agent+). Scoped by accountId either way.
 */
export async function updateTicket(
  db: SupabaseClient,
  args: {
    accountId: string
    ticketId: string
    status?: unknown
    priority?: unknown
    /** Who resolved it (auth.users id); null for API/LMS changes. */
    userId?: string | null
    /** Client used for the webhook fan-out (needs to read endpoints). */
    webhookDb?: SupabaseClient
  },
): Promise<UpdateTicketResult> {
  const update: Record<string, unknown> = {}

  if (args.status !== undefined) {
    const status = parseStatus(args.status)
    if (!status) {
      return { ok: false, code: 'bad_request', message: 'status must be open, in_progress or resolved' }
    }
    update.status = status
    if (status === 'resolved') {
      update.resolved_at = new Date().toISOString()
      update.resolved_by = args.userId ?? null
    } else {
      update.resolved_at = null
      update.resolved_by = null
    }
  }
  if (args.priority !== undefined) {
    const priority = parsePriority(args.priority)
    if (!priority) {
      return { ok: false, code: 'bad_request', message: 'priority must be high, medium or low' }
    }
    update.priority = priority
  }
  if (Object.keys(update).length === 0) {
    return { ok: false, code: 'bad_request', message: 'Nothing to update — send status and/or priority' }
  }

  const existing = await readTicket(db, args.accountId, args.ticketId)
  if (!existing) return { ok: false, code: 'not_found', message: 'Ticket not found' }

  // Already in the requested state → no write, no webhook (stops an
  // LMS → CRM → LMS echo from looping).
  const unchanged =
    (update.status === undefined || update.status === existing.status) &&
    (update.priority === undefined || update.priority === existing.priority)
  if (unchanged) return { ok: true, ticket: existing }

  const { error } = await db
    .from('tickets')
    .update(update)
    .eq('id', args.ticketId)
    .eq('account_id', args.accountId)
  if (error) {
    if (error.code === '23505') {
      return {
        ok: false,
        code: 'conflict',
        message: 'This conversation already has another open ticket — resolve that one first.',
      }
    }
    console.error('[tickets] update failed:', error)
    return { ok: false, code: 'internal', message: 'Failed to update ticket' }
  }

  await emitTicketEvent(args.webhookDb ?? db, args.accountId, args.ticketId, 'ticket.updated')
  const fresh = await readTicket(db, args.accountId, args.ticketId)
  return fresh
    ? { ok: true, ticket: fresh }
    : { ok: false, code: 'not_found', message: 'Ticket not found' }
}

export type NoteResult =
  | { ok: true; note?: TicketNote }
  | { ok: false; code: 'bad_request' | 'not_found' | 'forbidden' | 'internal'; message: string }

/** Bump the ticket so webhooks + the LMS sync pick up the note change. */
async function touchTicket(db: SupabaseClient, accountId: string, ticketId: string) {
  await db
    .from('tickets')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', ticketId)
    .eq('account_id', accountId)
}

/**
 * Add an internal note to a ticket, then emit `ticket.updated`.
 * `db` must be a service-role client (notes have no write policies).
 */
export async function addTicketNote(
  db: SupabaseClient,
  args: {
    accountId: string
    ticketId: string
    body: unknown
    authorId?: string | null
    authorName?: string | null
    source: 'crm' | 'lms'
  },
): Promise<NoteResult> {
  const body = typeof args.body === 'string' ? args.body.trim() : ''
  if (!body) return { ok: false, code: 'bad_request', message: 'Note cannot be empty' }
  if (body.length > MAX_NOTE_LENGTH) {
    return { ok: false, code: 'bad_request', message: `Note is too long (max ${MAX_NOTE_LENGTH} characters)` }
  }
  const ticket = await readTicket(db, args.accountId, args.ticketId)
  if (!ticket) return { ok: false, code: 'not_found', message: 'Ticket not found' }

  const authorName =
    typeof args.authorName === 'string' && args.authorName.trim()
      ? args.authorName.trim().slice(0, 100)
      : null
  const { data, error } = await db
    .from('ticket_notes')
    .insert({
      account_id: args.accountId,
      ticket_id: args.ticketId,
      body,
      author_id: args.authorId ?? null,
      author_name: authorName,
      source: args.source,
    })
    .select(NOTE_SELECT)
    .single()
  if (error || !data) {
    console.error('[tickets] note insert failed:', error)
    return {
      ok: false,
      code: 'internal',
      message: error?.message?.includes('ticket_notes')
        ? 'Notes are not set up yet — run supabase/migrations/057_ticket_notes.sql'
        : 'Failed to save note',
    }
  }
  await touchTicket(db, args.accountId, args.ticketId)
  await emitTicketEvent(db, args.accountId, args.ticketId, 'ticket.updated')
  return { ok: true, note: data as TicketNote }
}

/**
 * Delete a note. `canDelete` decides who may (CRM: author or admin;
 * API/LMS: only notes the LMS wrote). Emits `ticket.updated`.
 */
export async function deleteTicketNote(
  db: SupabaseClient,
  args: {
    accountId: string
    ticketId: string
    noteId: string
    canDelete: (note: TicketNote) => boolean
  },
): Promise<NoteResult> {
  const { data: note } = await db
    .from('ticket_notes')
    .select(NOTE_SELECT)
    .eq('id', args.noteId)
    .eq('ticket_id', args.ticketId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  if (!note) return { ok: false, code: 'not_found', message: 'Note not found' }
  if (!args.canDelete(note as TicketNote)) {
    return { ok: false, code: 'forbidden', message: 'You can only delete your own notes' }
  }
  const { error } = await db
    .from('ticket_notes')
    .delete()
    .eq('id', args.noteId)
    .eq('account_id', args.accountId)
  if (error) {
    console.error('[tickets] note delete failed:', error)
    return { ok: false, code: 'internal', message: 'Failed to delete note' }
  }
  await touchTicket(db, args.accountId, args.ticketId)
  await emitTicketEvent(db, args.accountId, args.ticketId, 'ticket.updated')
  return { ok: true }
}
