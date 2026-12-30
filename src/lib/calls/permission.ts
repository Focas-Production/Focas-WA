import type { SupabaseClient } from '@supabase/supabase-js'

import { CallError, resolveCallTarget } from '@/lib/calls/outbound'
import { getMetaRatePaise } from '@/lib/wallet/meta-rates'
import {
  chargeTemplateSend,
  refundTemplateCharge,
  stampChargeReference,
  WalletError,
} from '@/lib/wallet/wallet'
import {
  callingErrorMessage,
  getCallPermission,
  getPermissionTemplate,
  PERMISSION_TEMPLATE,
  sendCallPermissionRequest,
  sendPermissionTemplate,
  type CallPermission,
} from '@/lib/whatsapp/calling-api'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'

const WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_BODY = 1024

/**
 * Is Meta's 24-hour service window open? A customer message opens it,
 * and so does a call: theirs (answered or not), or ours once answered.
 */
export async function isWindowOpen(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MS).toISOString()
  const { data: calls } = await db
    .from('whatsapp_calls')
    .select('direction, answered_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .gte('started_at', since)
  if (calls?.some((c) => c.direction === 'inbound' || c.answered_at)) return true

  const { data: conversations } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('channel', 'whatsapp')
  if (!conversations?.length) return false
  const { data: messages } = await db
    .from('messages')
    .select('id')
    .in(
      'conversation_id',
      conversations.map((c) => c.id),
    )
    .eq('sender_type', 'customer')
    .gte('created_at', since)
    .limit(1)
  return !!messages?.length
}

export interface CallPermissionState extends CallPermission {
  /**
   * How a request would go out now: a normal message, the approved
   * template, or not at all because that template isn't approved yet.
   */
  requestVia: 'message' | 'template' | 'unavailable'
}

export async function getCallPermissionState(
  db: SupabaseClient,
  args: { accountId: string; contactId: string },
): Promise<CallPermissionState> {
  const target = await resolveCallTarget(db, args.accountId, args.contactId)
  try {
    const permission = await getCallPermission({ ...target.credentials, to: target.recipient })
    let requestVia: CallPermissionState['requestVia'] = 'message'
    if (!permission.canCall && !(await isWindowOpen(db, args.accountId, args.contactId))) {
      const template = target.wabaId
        ? await getPermissionTemplate(target.wabaId, target.credentials.accessToken)
        : null
      requestVia = template?.status === 'APPROVED' ? 'template' : 'unavailable'
    }
    return { ...permission, requestVia }
  } catch (err) {
    throw new CallError(502, callingErrorMessage(err))
  }
}

/** Ask the customer to allow calls, and show the request in the chat. */
export async function requestCallPermission(
  db: SupabaseClient,
  args: { accountId: string; userId: string; contactId: string; body: unknown },
): Promise<void> {
  const { accountId, contactId, userId } = args
  const target = await resolveCallTarget(db, accountId, contactId)
  const to = { ...target.credentials, to: target.recipient }

  let wamid: string
  let text: string
  const viaMessage = await isWindowOpen(db, accountId, contactId)

  if (viaMessage) {
    text = typeof args.body === 'string' ? args.body.trim() : ''
    if (!text || text.length > MAX_BODY) {
      throw new CallError(400, `Write a message of up to ${MAX_BODY} characters`)
    }
    try {
      wamid = await sendCallPermissionRequest({ ...to, body: text })
    } catch (err) {
      throw new CallError(502, callingErrorMessage(err))
    }
  } else {
    text = PERMISSION_TEMPLATE.body
    const template = target.wabaId
      ? await getPermissionTemplate(target.wabaId, target.credentials.accessToken).catch(
          (err) => {
            throw new CallError(502, callingErrorMessage(err))
          },
        )
      : null
    if (template?.status !== 'APPROVED') {
      throw new CallError(
        409,
        'The last customer message is over 24 hours old, so this needs an approved template. An admin can set it up in Settings → Calling.',
      )
    }

    // Same prepaid flow as any other template: debit, send, refund on failure.
    const reference = `prep:${crypto.randomUUID()}`
    try {
      await chargeTemplateSend({
        accountId,
        reference,
        category: template.category,
        pricePaise: getMetaRatePaise(template.category),
        description: `Template "${PERMISSION_TEMPLATE.name}" to ${target.recipient}`,
        templateName: PERMISSION_TEMPLATE.name,
        source: 'inbox',
        createdBy: userId,
      })
    } catch (err) {
      if (err instanceof WalletError && err.code === 'insufficient_balance') {
        throw new CallError(402, err.message)
      }
      throw err
    }
    try {
      wamid = await sendPermissionTemplate(to)
    } catch (err) {
      await refundTemplateCharge(reference, 'Meta send failed')
      throw new CallError(502, callingErrorMessage(err))
    }
    await stampChargeReference(reference, wamid)
  }

  // Sent. A failure from here on must not make the agent send it again.
  try {
    const conversationId = await findOrCreateConversationRow(
      db,
      accountId,
      contactId,
      target.configOwnerId,
    )
    const { error } = await db.from('messages').insert({
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: viaMessage ? 'text' : 'template',
      content_text: `📞 ${text}`,
      template_name: viaMessage ? null : PERMISSION_TEMPLATE.name,
      message_id: wamid,
      status: 'sent',
    })
    if (error) throw new Error(error.message)
    const now = new Date().toISOString()
    await db
      .from('conversations')
      .update({ last_message_text: `📞 ${text}`, last_message_at: now, updated_at: now })
      .eq('id', conversationId)
  } catch (err) {
    console.error('[calls] permission request sent but not saved to the chat:', err)
  }
}

export interface CallPermissionReply {
  response?: string
  is_permanent?: boolean
  expiration_timestamp?: string | number
  response_source?: string
}

/** Chat text for the customer's answer to a permission request. */
export function describePermissionReply(
  reply: CallPermissionReply,
  repliedAtSeconds: number,
): string {
  if (reply.response !== 'accept') {
    return reply.response_source === 'automatic'
      ? '📞 WhatsApp turned off calls to this customer after several unanswered calls'
      : '📞 Did not allow WhatsApp calls'
  }
  if (reply.is_permanent) return '📞 Allowed WhatsApp calls'
  const days = Math.round((Number(reply.expiration_timestamp) - repliedAtSeconds) / 86_400)
  return days > 0
    ? `📞 Allowed WhatsApp calls for ${days} ${days === 1 ? 'day' : 'days'}`
    : '📞 Allowed WhatsApp calls for a limited time'
}
