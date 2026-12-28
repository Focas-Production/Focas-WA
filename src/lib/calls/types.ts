export type CallStatus =
  | 'ringing'
  | 'connecting'
  | 'in_progress'
  | 'completed'
  | 'missed'
  | 'rejected'
  | 'failed'
  // Calls we place:
  | 'dialing'
  | 'no_answer'
  | 'cancelled'

export interface WhatsAppCall {
  id: string
  account_id: string
  contact_id: string | null
  wa_call_id: string
  direction: 'inbound' | 'outbound'
  /** The customer's number and name, whichever side called. */
  caller_phone: string | null
  caller_name: string | null
  status: CallStatus
  handled_by: string | null
  started_at: string
  answered_at: string | null
  ended_at: string | null
  duration_seconds: number | null
  error: string | null
  answer_ready?: boolean
}

/** Meta gives up on an unanswered call after roughly 30–60 seconds. */
export const RING_TIMEOUT_MS = 60_000

const LIVE: readonly CallStatus[] = ['dialing', 'ringing', 'connecting', 'in_progress']

export function isLive(status: CallStatus): boolean {
  return LIVE.includes(status)
}

type Timing = Pick<WhatsAppCall, 'status' | 'started_at' | 'direction'>

/** An incoming call that can still be answered. */
export function isStillRinging(call: Timing, now = Date.now()): boolean {
  return (
    call.direction === 'inbound' &&
    call.status === 'ringing' &&
    now - new Date(call.started_at).getTime() < RING_TIMEOUT_MS
  )
}

/**
 * Status to show in lists. If the hang-up webhook never arrived the row
 * still says it's ringing; once it's too old, nobody answered.
 */
export function displayStatus(call: Timing, now = Date.now()): CallStatus {
  const waiting = call.status === 'ringing' || call.status === 'dialing'
  if (!waiting) return call.status
  // Our own calls get slack: dialing time comes before the ringing.
  const limit = call.direction === 'inbound' ? RING_TIMEOUT_MS : RING_TIMEOUT_MS * 2
  if (now - new Date(call.started_at).getTime() < limit) return call.status
  return call.direction === 'inbound' ? 'missed' : 'no_answer'
}

/** 65 → "1:05" */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** A WebRTC session description from the browser. */
export function isValidSdp(sdp: unknown): sdp is string {
  return typeof sdp === 'string' && sdp.startsWith('v=0') && sdp.length <= 20_000
}
