import type { SupabaseClient } from '@supabase/supabase-js'

import { isCallingOn, type CallingFlags } from '@/lib/calls/eligibility'
import { isPendingCallId } from '@/lib/calls/outbound'
import { isLive, isStillRinging, isValidSdp, type CallStatus, type WhatsAppCall } from '@/lib/calls/types'
import { sendCallAction } from '@/lib/whatsapp/calling-api'
import { decrypt } from '@/lib/whatsapp/encryption'

export const CALL_ACTIONS = [
  'claim',
  'release',
  'pre_accept',
  'accept',
  'reject',
  'end',
  'get_answer',
] as const
export type CallAction = (typeof CALL_ACTIONS)[number]

export type CallActionResult =
  | { ok: true; sdp_offer?: string; sdp_answer?: string }
  | { ok: false; status: number; error: string }

const fail = (status: number, error: string): CallActionResult => ({ ok: false, status, error })

const TAKEN = 'This call was already answered or has ended.'

/**
 * Agent actions on a call. Every state change is a conditional
 * UPDATE (`… WHERE status = <expected>`), so when two agents press Answer
 * together exactly one gets the call.
 *
 *   ringing → claim → connecting → accept → in_progress → end → completed
 *      └ reject → rejected   └ release → ringing
 *
 * Calls we placed (see placeCall) only use `get_answer` and `end`.
 *
 * `db` must be the service-role client; the caller has already checked
 * that `userId` is an agent+ of `accountId`.
 */
export async function performCallAction(
  db: SupabaseClient,
  args: { accountId: string; userId: string; callId: string; action: CallAction; sdp?: unknown },
): Promise<CallActionResult> {
  const { accountId, userId, callId, action } = args

  const { data: callRow } = await db
    .from('whatsapp_calls')
    .select('*')
    .eq('id', callId)
    .eq('account_id', accountId)
    .maybeSingle()
  const call = callRow as WhatsAppCall | null
  if (!call) return fail(404, 'Call not found')

  const { data: config } = await db
    .from('whatsapp_config')
    .select('phone_number_id, access_token, is_coexistence, calling_enabled')
    .eq('account_id', accountId)
    .maybeSingle()
  // An ongoing call can always be hung up, even if calling was just disabled.
  if (!config || (action !== 'end' && !isCallingOn(config as CallingFlags))) {
    return fail(403, 'Calling is not enabled for this number')
  }

  const outbound = call.direction === 'outbound'
  if (outbound !== (action === 'get_answer') && action !== 'end') {
    return fail(400, 'Not possible for this call')
  }

  /** Move the call on only if it's still in `from`; false if we lost. */
  const transition = async (from: CallStatus[], patch: Record<string, unknown>, mine = true) => {
    let q = db.from('whatsapp_calls').update(patch).eq('id', callId).in('status', from)
    if (mine) q = q.eq('handled_by', userId)
    const { data, error } = await q.select('id')
    if (error) throw new Error(`call update failed: ${error.message}`)
    return (data?.length ?? 0) > 0
  }
  const clearSession = () =>
    db.from('whatsapp_call_sessions').delete().eq('call_id', callId)
  const meta = (metaAction: Parameters<typeof sendCallAction>[0]['action'], sdp?: string) =>
    sendCallAction({
      phoneNumberId: config.phone_number_id,
      accessToken: decrypt(config.access_token),
      waCallId: call.wa_call_id,
      action: metaAction,
      sdp,
    })

  switch (action) {
    case 'claim': {
      if (!isStillRinging(call)) return fail(409, TAKEN)
      const { data: session } = await db
        .from('whatsapp_call_sessions')
        .select('sdp_offer')
        .eq('call_id', callId)
        .maybeSingle()
      if (!session) return fail(409, TAKEN)
      const won = await transition(
        ['ringing'],
        { status: 'connecting', handled_by: userId },
        false,
      )
      return won ? { ok: true, sdp_offer: session.sdp_offer as string } : fail(409, TAKEN)
    }

    case 'release':
      return (await transition(['connecting'], { status: 'ringing', handled_by: null }))
        ? { ok: true }
        : fail(409, TAKEN)

    case 'pre_accept':
    case 'accept': {
      const { sdp } = args
      if (!isValidSdp(sdp)) return fail(400, 'Invalid sdp')
      if (call.status !== 'connecting' || call.handled_by !== userId) return fail(409, TAKEN)

      if (action === 'pre_accept') {
        // Optional head start on the audio connection.
        try {
          await meta('pre_accept', sdp)
          return { ok: true }
        } catch (err) {
          console.warn('[calls] pre_accept failed:', err)
          return fail(502, 'pre_accept failed')
        }
      }

      try {
        await meta('accept', sdp)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Meta rejected the call'
        console.error('[calls] accept failed:', message)
        await transition(['connecting'], {
          status: 'failed',
          error: message,
          ended_at: new Date().toISOString(),
        })
        await clearSession()
        await meta('reject').catch(() => {}) // don't leave the customer ringing
        return fail(502, `Could not connect the call: ${message}`)
      }
      const live = await transition(['connecting'], {
        status: 'in_progress',
        answered_at: new Date().toISOString(),
      })
      await clearSession()
      return live ? { ok: true } : fail(409, 'The customer hung up.')
    }

    case 'reject': {
      const won = await transition(
        ['ringing'],
        { status: 'rejected', handled_by: userId, ended_at: new Date().toISOString() },
        false,
      )
      if (!won) return fail(409, TAKEN)
      await clearSession()
      try {
        await meta('reject')
      } catch (err) {
        console.error('[calls] reject failed:', err)
        return fail(502, 'WhatsApp did not confirm the decline; it may ring until it times out.')
      }
      return { ok: true }
    }

    case 'get_answer': {
      if (call.handled_by !== userId) return fail(403, 'This is not your call')
      const { data: session } = await db
        .from('whatsapp_call_sessions')
        .select('sdp_answer')
        .eq('call_id', callId)
        .maybeSingle()
      return session?.sdp_answer
        ? { ok: true, sdp_answer: session.sdp_answer as string }
        : fail(409, 'The call is not connected yet.')
    }

    case 'end': {
      if (call.handled_by !== userId) return fail(403, 'This is not your call')
      if (!isLive(call.status)) return { ok: true } // already over
      const answered = call.status === 'in_progress'
      const pending = isPendingCallId(call.wa_call_id)
      if (!pending) {
        try {
          await meta(answered || outbound ? 'terminate' : 'reject')
        } catch (err) {
          console.error('[calls] hang-up failed:', err)
          return fail(
            502,
            'WhatsApp did not confirm the hang-up. The call will drop by itself shortly.',
          )
        }
      }
      const now = Date.now()
      // Meta's hang-up webhook may land first with the exact duration;
      // the status condition keeps us from overwriting it.
      await transition(answered ? ['in_progress'] : ['dialing', 'ringing', 'connecting'], {
        status: answered ? 'completed' : outbound ? 'cancelled' : 'failed',
        ended_at: new Date(now).toISOString(),
        ...(answered && call.answered_at
          ? {
              duration_seconds: Math.round(
                (now - new Date(call.answered_at).getTime()) / 1000,
              ),
            }
          : {}),
      })
      if (pending) {
        // No Meta id when we looked. Either placeCall now sees the
        // cancelled row and stops the call, or the id has just landed.
        const { data: latest } = await db
          .from('whatsapp_calls')
          .select('wa_call_id')
          .eq('id', callId)
          .maybeSingle()
        if (latest && !isPendingCallId(latest.wa_call_id)) {
          call.wa_call_id = latest.wa_call_id
          await meta('terminate').catch((err) => console.error('[calls] cancel failed:', err))
        }
      }
      await clearSession()
      return { ok: true }
    }
  }
}
