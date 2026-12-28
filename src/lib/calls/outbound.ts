import type { SupabaseClient } from '@supabase/supabase-js'

import { isCallingOn, type CallingFlags } from '@/lib/calls/eligibility'
import { isValidSdp } from '@/lib/calls/types'
import {
  callingErrorMessage,
  connectCall,
  sendCallAction,
  type MetaCredentials,
} from '@/lib/whatsapp/calling-api'
import { decrypt } from '@/lib/whatsapp/encryption'
import { isValidE164, sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'

export class CallError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'CallError'
  }
}

export interface CallTarget {
  credentials: MetaCredentials
  wabaId: string | null
  configOwnerId: string
  contact: { id: string; name: string | null }
  /** Digits only, as Meta wants it. */
  phone: string
}

/** Check that this account may call this contact, and load what's needed. */
export async function resolveCallTarget(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<CallTarget> {
  const [{ data: config }, { data: contact }] = await Promise.all([
    db
      .from('whatsapp_config')
      .select('user_id, phone_number_id, waba_id, access_token, is_coexistence, calling_enabled')
      .eq('account_id', accountId)
      .maybeSingle(),
    db
      .from('contacts')
      .select('id, name, phone')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle(),
  ])
  if (!config || !isCallingOn(config as CallingFlags)) {
    throw new CallError(403, 'Calling is not enabled for this number')
  }
  if (!contact) throw new CallError(404, 'Contact not found')
  const phone = sanitizePhoneForMeta(contact.phone ?? '')
  if (!isValidE164(phone)) throw new CallError(400, 'This contact has no valid phone number')
  return {
    credentials: {
      phoneNumberId: config.phone_number_id,
      accessToken: decrypt(config.access_token),
    },
    wabaId: config.waba_id ?? null,
    configOwnerId: config.user_id,
    contact: { id: contact.id, name: contact.name ?? null },
    phone,
  }
}

/** wa_call_id until Meta has given us the real one. */
const PENDING = 'pending:'
export const isPendingCallId = (waCallId: string) => waCallId.startsWith(PENDING)

/**
 * Ring a customer. The row is written before Meta is asked, and its id
 * travels with the call, so webhooks that beat Meta's own response still
 * find it.
 */
export async function placeCall(
  db: SupabaseClient,
  args: { accountId: string; userId: string; contactId: string; sdp: unknown },
): Promise<{ id: string }> {
  if (!isValidSdp(args.sdp)) throw new CallError(400, 'Invalid sdp')
  const target = await resolveCallTarget(db, args.accountId, args.contactId)

  const id = crypto.randomUUID()
  const { error: insertError } = await db.from('whatsapp_calls').insert({
    id,
    account_id: args.accountId,
    contact_id: target.contact.id,
    wa_call_id: `${PENDING}${id}`,
    direction: 'outbound',
    caller_phone: target.phone,
    caller_name: target.contact.name,
    status: 'dialing',
    handled_by: args.userId,
    started_at: new Date().toISOString(),
  })
  if (insertError) {
    throw new Error(
      `could not store outbound call (is migration 060 applied?): ${insertError.message}`,
    )
  }

  let waCallId: string
  try {
    waCallId = await connectCall({
      ...target.credentials,
      to: target.phone,
      offerSdp: args.sdp,
      reference: id,
    })
  } catch (err) {
    const message = callingErrorMessage(err)
    console.error('[calls] connect failed:', err)
    await db
      .from('whatsapp_calls')
      .update({ status: 'failed', error: message, ended_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'dialing')
    throw new CallError(502, message)
  }

  const { data: updated } = await db
    .from('whatsapp_calls')
    .update({ wa_call_id: waCallId })
    .eq('id', id)
    .select('status')
  if (updated?.[0]?.status === 'cancelled') {
    // The agent hung up while Meta was still answering us.
    await sendCallAction({ ...target.credentials, waCallId, action: 'terminate' }).catch((err) =>
      console.error('[calls] could not cancel call:', err),
    )
    throw new CallError(409, 'Call cancelled')
  }
  return { id }
}
