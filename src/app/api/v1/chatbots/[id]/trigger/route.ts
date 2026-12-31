import type { NextResponse } from 'next/server'
import { withIdempotency } from '@/lib/api/v1/idempotency'
import { fail, ok, toApiErrorResponse } from '@/lib/api/v1/respond'
import { requireApiKey, type ApiKeyContext } from '@/lib/auth/api-context'
import { findContactByRecipient } from '@/lib/contacts/whatsapp-identity'
import { TriggerError, triggerChatbot } from '@/lib/flows/trigger'
import { isValidE164, sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'
import { isBsuid } from '@/lib/whatsapp/recipient'

export const maxDuration = 60

/**
 * POST /api/v1/chatbots/{id}/trigger — start a chatbot for a phone number.
 * Body: { "to": "+14155550123", "replace_running": false }
 * `to` needs its country code. Send an `Idempotency-Key` to retry safely.
 *
 * Never creates a contact: only someone who wrote in the last 24 hours can
 * be sent a chatbot, and that person already is one.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const ctx = await requireApiKey(request, 'messages:send')
    return await withIdempotency(request, ctx, () => trigger(request, ctx, id))
  } catch (err) {
    return toApiErrorResponse(err)
  }
}

async function trigger(
  request: Request,
  { supabase, accountId, keyId }: ApiKeyContext,
  id: string,
): Promise<NextResponse> {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400)
    }
    if (body.replace_running !== undefined && typeof body.replace_running !== 'boolean') {
      return fail('bad_request', "'replace_running' must be true or false", 400)
    }
    const given = typeof body.to === 'string' ? body.to.trim() : ''
    const to = isBsuid(given) ? given : sanitizePhoneForMeta(given)
    if (!isBsuid(to) && !isValidE164(to)) {
      return fail('bad_request', "'to' must be a valid phone number in E.164 format (e.g. +14155550123)", 400)
    }

    const { contact, missingCountryCode } = await findContactByRecipient(supabase, accountId, given)
    if (!contact) {
      return fail(
        'contact_not_found',
        missingCountryCode
          ? 'No contact has this phone number. Include the country code (e.g. +14155550123).'
          : 'No contact has this phone number or user id.',
        404,
      )
    }
    const { data: conversations, error } = await supabase
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contact.id)
      .eq('channel', 'whatsapp')
      .order('created_at')
      .limit(1)
    if (error) {
      console.error('[api/v1/chatbots] conversation lookup failed:', error.message)
      return fail('internal', 'Internal server error', 500)
    }
    const conversationId = conversations?.[0]?.id as string | undefined
    if (!conversationId) return fail('conversation_not_found', 'This contact has no WhatsApp conversation.', 404)

    const { runId } = await triggerChatbot({
      accountId,
      flowId: id,
      conversationId,
      replaceRunning: body.replace_running === true,
      startedBy: { source: 'api', id: keyId },
    })
    return ok({ run_id: runId, chatbot_id: id, contact_id: contact.id, conversation_id: conversationId }, 201)
  } catch (err) {
    if (err instanceof TriggerError) return fail(err.code, err.message, err.status)
    return toApiErrorResponse(err)
  }
}
