import type { SupabaseClient } from '@supabase/supabase-js'

import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { findWhatsAppContact, resolveWhatsAppContact } from '@/lib/contacts/whatsapp-identity'
import { isCallingOn, type CallingFlags } from '@/lib/calls/eligibility'
import { isLive, RING_TIMEOUT_MS, type CallStatus } from '@/lib/calls/types'
import { sendCallAction } from '@/lib/whatsapp/calling-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { isBsuid } from '@/lib/whatsapp/recipient'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'

interface CallEvent {
  id: string
  /** Absent when the caller hides their number behind a username. */
  from?: string
  /** Business-scoped user id (BSUID) of the caller. */
  from_user_id?: string
  event?: string
  direction?: string
  timestamp?: string
  session?: { sdp_type?: string; sdp?: string }
  /** Terminate only. */
  status?: string
  start_time?: string
  end_time?: string
  duration?: number
  errors?: Array<{ message?: string }>
  /** Our own row id, sent along with calls we place. */
  biz_opaque_callback_data?: string
}

/** Progress of a call we placed. */
interface CallStatusEvent {
  id: string
  type?: string
  status?: string
  timestamp?: string
  biz_opaque_callback_data?: string
}

export interface CallsWebhookValue {
  metadata?: { phone_number_id?: string }
  contacts?: Array<{
    profile?: { name?: string; username?: string }
    wa_id?: string
    user_id?: string
  }>
  calls?: CallEvent[]
  statuses?: CallStatusEvent[]
}

/** Who is calling, besides the number in the call itself. */
interface Caller {
  name: string | null
  userId: string | null
  username: string | null
}

interface ConfigRow extends CallingFlags {
  account_id: string
  phone_number_id: string
  access_token: string
  user_id: string
}

/** Meta sends unix seconds as a string. */
function toIso(unixSeconds: string | undefined): string | null {
  const n = Number(unixSeconds)
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null
}

/**
 * Handle the `calls` webhook field. Meta may deliver events twice or out
 * of order (a hang-up can arrive before the call itself), so rows are
 * keyed on Meta's call id and a finished call is never reopened.
 */
export async function handleCallsWebhook(
  db: SupabaseClient,
  value: CallsWebhookValue,
): Promise<void> {
  const phoneNumberId = value.metadata?.phone_number_id
  if (!phoneNumberId || !(value.calls?.length || value.statuses?.length)) return

  const { data: config, error } = await db
    .from('whatsapp_config')
    .select(
      'account_id, user_id, phone_number_id, access_token, is_coexistence, calling_enabled',
    )
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle()
  if (error || !config) {
    console.error('[calls] no config for phone_number_id:', phoneNumberId, error?.message ?? '')
    return
  }
  const row = config as ConfigRow

  for (const status of value.statuses ?? []) await onOutboundStatus(db, row, status)

  for (const call of value.calls ?? []) {
    if (!call.id) continue
    if (call.direction === 'BUSINESS_INITIATED') {
      if (call.event === 'connect') await onOutboundConnect(db, row, call)
      else if (call.event === 'terminate') await onOutboundTerminate(db, row, call)
      continue
    }
    const contact =
      value.contacts?.find((c) =>
        call.from ? c.wa_id === call.from : c.user_id === call.from_user_id,
      ) ?? value.contacts?.[0]
    const caller: Caller = {
      name: contact?.profile?.name ?? null,
      userId: call.from_user_id ?? contact?.user_id ?? null,
      username: contact?.profile?.username ?? null,
    }
    if (call.event === 'connect') await onConnect(db, row, call, caller)
    else if (call.event === 'terminate') await onTerminate(db, row, call, caller)
  }
}

async function resolveContactId(
  db: SupabaseClient,
  config: ConfigRow,
  call: CallEvent,
  caller: Caller,
): Promise<string | null> {
  if (!call.from && !isBsuid(caller.userId)) return null
  try {
    const identity = { phone: call.from, userId: caller.userId, username: caller.username }
    const known = await findWhatsAppContact(db, { accountId: config.account_id, identity })
    if (known) return known.id
    const outcome = await resolveWhatsAppContact(db, {
      accountId: config.account_id,
      ownerUserId: config.user_id,
      identity,
      name: caller.name,
    })
    if (!outcome) return null
    if (outcome.wasCreated) {
      await dispatchWebhookEvent(db, config.account_id, 'contact.created', {
        contact_id: outcome.contact.id,
        phone: outcome.contact.phone,
        name: outcome.contact.name,
        user_id: outcome.contact.wa_user_id ?? null,
        source: 'inbound',
      })
    }
    return outcome.contact.id
  } catch (err) {
    // The call matters more than the contact link.
    console.error('[calls] contact lookup failed:', err)
    return null
  }
}

async function onConnect(
  db: SupabaseClient,
  config: ConfigRow,
  call: CallEvent,
  caller: Caller,
) {
  if (!isCallingOn(config)) return
  const offer = call.session?.sdp
  if (!offer) return

  const startedAt = toIso(call.timestamp) ?? new Date().toISOString()
  const stale = Date.now() - new Date(startedAt).getTime() >= RING_TIMEOUT_MS
  const id = crypto.randomUUID()
  const contactId = await resolveContactId(db, config, call, caller)

  if (!stale) {
    const { error } = await db
      .from('whatsapp_call_sessions')
      .insert({ call_id: id, sdp_offer: offer })
    if (error) {
      console.error('[calls] could not store call offer:', error.message)
      return
    }
  }

  const { error } = await db.from('whatsapp_calls').insert({
    id,
    account_id: config.account_id,
    contact_id: contactId,
    wa_call_id: call.id,
    direction: 'inbound',
    caller_phone: call.from ?? null,
    caller_name: caller.name,
    status: stale ? 'missed' : 'ringing',
    started_at: startedAt,
  })
  if (error) {
    // Redelivery, or the hang-up got here first.
    await db.from('whatsapp_call_sessions').delete().eq('call_id', id)
    if (!isUniqueViolation(error)) {
      console.error('[calls] could not store call:', error.message)
    }
  }
}

interface ExistingCall {
  id: string
  status: CallStatus
  answered_at: string | null
}

async function findCall(db: SupabaseClient, waCallId: string): Promise<ExistingCall | null> {
  const { data } = await db
    .from('whatsapp_calls')
    .select('id, status, answered_at')
    .eq('wa_call_id', waCallId)
    .maybeSingle()
  return data as ExistingCall | null
}

/** Meta reports unanswered calls as COMPLETED with no start time. */
export function finalStatus(
  call: Pick<CallEvent, 'status' | 'start_time' | 'duration'>,
  existing: Pick<ExistingCall, 'status' | 'answered_at'> | null,
  unanswered: 'missed' | 'no_answer' = 'missed',
): CallStatus {
  if (existing?.status === 'rejected') return 'rejected'
  if (existing?.status === 'failed' || call.status?.toUpperCase() === 'FAILED') return 'failed'
  return call.start_time || call.duration || existing?.answered_at ? 'completed' : unanswered
}

function endDetails(call: CallEvent) {
  return {
    ended_at: toIso(call.end_time) ?? toIso(call.timestamp) ?? new Date().toISOString(),
    ...(typeof call.duration === 'number' ? { duration_seconds: call.duration } : {}),
    ...(call.errors?.[0]?.message ? { error: call.errors[0].message } : {}),
  }
}

async function onTerminate(
  db: SupabaseClient,
  config: ConfigRow,
  call: CallEvent,
  caller: Caller,
) {
  const details = endDetails(call)

  let existing = await findCall(db, call.id)
  if (!existing) {
    if (!isCallingOn(config)) return
    const { error } = await db.from('whatsapp_calls').insert({
      account_id: config.account_id,
      contact_id: await resolveContactId(db, config, call, caller),
      wa_call_id: call.id,
      direction: 'inbound',
      caller_phone: call.from ?? null,
      caller_name: caller.name,
      status: finalStatus(call, null),
      started_at: toIso(call.start_time) ?? details.ended_at,
      ...details,
    })
    if (!error) return
    if (!isUniqueViolation(error)) {
      console.error('[calls] could not store ended call:', error.message)
      return
    }
    // The call event landed in between; close that row instead.
    existing = await findCall(db, call.id)
    if (!existing) return
  }

  const { error } = await db
    .from('whatsapp_calls')
    .update({ status: finalStatus(call, existing), ...details })
    .eq('id', existing.id)
  if (error) console.error('[calls] could not close call:', error.message)
  await db.from('whatsapp_call_sessions').delete().eq('call_id', existing.id)
}

// ------------------------------------------------------------
// Calls we placed. The row exists before Meta is asked (placeCall), so
// here we only ever move it forward.
// ------------------------------------------------------------

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * Not every webhook carries our reference, and Meta's can arrive before
 * its call id is saved, so an unknown id is looked up again for a bit.
 */
const RETRY_DELAYS_MS = [300, 700, 1500, 2500]

async function findOutbound(
  db: SupabaseClient,
  config: ConfigRow,
  event: { id: string; biz_opaque_callback_data?: string },
): Promise<ExistingCall | null> {
  const reference = event.biz_opaque_callback_data
  const [column, value] =
    reference && UUID.test(reference) ? ['id', reference] : ['wa_call_id', event.id]
  for (let attempt = 0; ; attempt++) {
    const { data } = await db
      .from('whatsapp_calls')
      .select('id, status, answered_at')
      .eq('account_id', config.account_id)
      .eq('direction', 'outbound')
      .eq(column, value)
      .maybeSingle()
    if (data) return data as ExistingCall
    if (attempt >= RETRY_DELAYS_MS.length) {
      console.warn('[calls] webhook for unknown outbound call:', event.id)
      return null
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
  }
}

/** Meta's half of the audio handshake; the customer's phone is next. */
async function onOutboundConnect(db: SupabaseClient, config: ConfigRow, call: CallEvent) {
  const existing = await findOutbound(db, config, call)
  if (!existing) return

  if (!isLive(existing.status)) {
    // We already gave up (cancelled, or our request timed out): stop
    // Meta from ringing a customer with nobody on the line.
    await sendCallAction({
      phoneNumberId: config.phone_number_id,
      accessToken: decrypt(config.access_token),
      waCallId: call.id,
      action: 'terminate',
    }).catch((err) => console.error('[calls] could not stop orphaned call:', err))
    return
  }

  const answer = call.session?.sdp
  if (!answer) return
  const { error } = await db
    .from('whatsapp_call_sessions')
    .insert({ call_id: existing.id, sdp_answer: answer })
  if (error) {
    if (!isUniqueViolation(error)) {
      console.error('[calls] could not store call answer:', error.message)
    }
    return
  }
  await db.from('whatsapp_calls').update({ answer_ready: true }).eq('id', existing.id)
}

async function onOutboundStatus(db: SupabaseClient, config: ConfigRow, event: CallStatusEvent) {
  if (!event.id || (event.type && event.type !== 'call')) return
  const at = toIso(event.timestamp) ?? new Date().toISOString()
  // Only forward moves: a late RINGING must not undo an answer.
  const moves: Record<string, { from: CallStatus[]; patch: Record<string, unknown> }> = {
    RINGING: { from: ['dialing'], patch: { status: 'ringing' } },
    ACCEPTED: {
      from: ['dialing', 'ringing'],
      patch: { status: 'in_progress', answered_at: at },
    },
    REJECTED: {
      // Its hang-up event may arrive first and look like "no answer".
      from: ['dialing', 'ringing', 'no_answer'],
      patch: { status: 'rejected', ended_at: at },
    },
  }
  const move = moves[event.status?.toUpperCase() ?? '']
  if (!move) return
  const existing = await findOutbound(db, config, event)
  if (!existing) return
  const { error } = await db
    .from('whatsapp_calls')
    .update(move.patch)
    .eq('id', existing.id)
    .in('status', move.from)
  if (error) console.error('[calls] could not update call status:', error.message)
}

async function onOutboundTerminate(db: SupabaseClient, config: ConfigRow, call: CallEvent) {
  const existing = await findOutbound(db, config, call)
  if (!existing) return
  const status =
    existing.status === 'cancelled' ? 'cancelled' : finalStatus(call, existing, 'no_answer')
  const { error } = await db
    .from('whatsapp_calls')
    .update({ status, ...endDetails(call) })
    .eq('id', existing.id)
  if (error) console.error('[calls] could not close call:', error.message)
  await db.from('whatsapp_call_sessions').delete().eq('call_id', existing.id)
}
